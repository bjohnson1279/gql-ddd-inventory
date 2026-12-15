import crypto from 'crypto';

const SCHEMA_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_SCHEMAS = new Set(['public', 'pg_catalog', 'information_schema']);

export class CanonicalStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CanonicalStorageError';
  }
}

export class OptimisticConcurrencyError extends CanonicalStorageError {
  constructor(message: string) {
    super(message);
    this.name = 'OptimisticConcurrencyError';
  }
}

export class InsufficientStockError extends CanonicalStorageError {
  constructor(message: string) {
    super(message);
    this.name = 'InsufficientStockError';
  }
}

/** A key that was already used for a different stock mutation (HTTP 422). */
export class IdempotencyKeyReuseError extends CanonicalStorageError {
  constructor(message: string) {
    super(message);
    this.name = 'IdempotencyKeyReuseError';
  }
}

/** A missing, blank or over-long idempotency key (HTTP 400). */
export class InvalidIdempotencyKeyError extends CanonicalStorageError {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidIdempotencyKeyError';
  }
}

export const IDEMPOTENCY_KEY_MAX_LENGTH = 100;

/** Trims a caller's idempotency key and refuses one that is missing, blank or too long. */
export function normalizeIdempotencyKey(raw: unknown): string {
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (!key) {
    throw new InvalidIdempotencyKeyError('An Idempotency-Key header (or mutationId) is required for stock mutations');
  }
  if (key.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
    throw new InvalidIdempotencyKeyError(`Idempotency key must be at most ${IDEMPOTENCY_KEY_MAX_LENGTH} characters`);
  }
  return key;
}

export interface CanonicalQueryClient {
  query(text: string, params?: any[]): Promise<{ rows: any[]; rowCount?: number | null }>;
  release(): void;
}

export interface CanonicalPool {
  connect(): Promise<CanonicalQueryClient>;
}

export interface CanonicalStockRecord {
  tenantId: string;
  variantId: string;
  sku: string;
  locationId: string;
  quantity: string;
  allocated: string;
  inTransit: string;
  version: number;
}

export interface StockMutationParams {
  tenantId: string;
  variantId: string;
  locationId: string;
  quantity: number | string;
  mutationId: string;
  reason?: string;
  expectedVersion?: number;
}

/**
 * The stock row a mutation produced. On a replay, quantity and version are those the original
 * call returned; allocated and inTransit are current.
 */
export interface CanonicalStockMutationResult extends CanonicalStockRecord {
  mutationId: string;
  replayed: boolean;
}

export interface CanonicalStockMovement {
  id: string;
  mutationId: string;
  variantId: string;
  locationId: string;
  quantityDelta: string;
  reason: string;
  occurredAt: string;
}

export class CanonicalCatalogStockRepository {
  public readonly schema: string;

  constructor(private readonly pool: CanonicalPool, schema: string = 'inventory') {
    if (!SCHEMA_RE.test(schema) || RESERVED_SCHEMAS.has(schema)) {
      throw new Error(`Invalid canonical schema name: ${schema}`);
    }
    this.schema = schema;
  }

  private tbl(name: string): string {
    return `"${this.schema}"."${name}"`;
  }

  private async withTenantTx<T>(
    tenantId: string,
    fn: (client: CanonicalQueryClient) => Promise<T>
  ): Promise<T> {
    if (!tenantId || !tenantId.trim()) {
      throw new Error('tenantId is required for canonical RLS context');
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('inventory.tenant_id', $1, true)", [tenantId]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback error
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async ensureTenantAndLocation(
    tenantId: string,
    tenantName: string,
    locationId: string,
    locationName: string
  ): Promise<void> {
    await this.withTenantTx(tenantId, async (client) => {
      await client.query(
        `INSERT INTO ${this.tbl('tenants')} (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`,
        [tenantId, tenantName]
      );
      await client.query(
        `INSERT INTO ${this.tbl('locations')} (tenant_id, id, name) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, id) DO NOTHING`,
        [tenantId, locationId, locationName]
      );
    });
  }

  async upsertProductAndVariant(params: {
    tenantId: string;
    productId: string;
    productName: string;
    variantId: string;
    sku: string;
    variantName: string;
    priceCents: number;
    currency?: string;
    baseUnit?: string;
    description?: string | null;
  }): Promise<void> {
    const currency = (params.currency || 'USD').toUpperCase();
    const baseUnit = params.baseUnit || 'each';
    const description = params.description ?? null;

    await this.withTenantTx(params.tenantId, async (client) => {
      await client.query(
        `INSERT INTO ${this.tbl('products')} (tenant_id, id, name, description)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, id) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description`,
        [params.tenantId, params.productId, params.productName, description]
      );
      await client.query(
        `INSERT INTO ${this.tbl('variants')}
         (tenant_id, id, product_id, sku, name, base_unit, price_cents, currency)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (tenant_id, id) DO UPDATE SET
           sku = EXCLUDED.sku, name = EXCLUDED.name, base_unit = EXCLUDED.base_unit,
           price_cents = EXCLUDED.price_cents, currency = EXCLUDED.currency`,
        [
          params.tenantId,
          params.variantId,
          params.productId,
          params.sku,
          params.variantName,
          baseUnit,
          Math.trunc(params.priceCents),
          currency,
        ]
      );
    });
  }

  async assignBarcode(
    tenantId: string,
    value: string,
    variantId: string,
    isPrimary: boolean = false
  ): Promise<void> {
    await this.withTenantTx(tenantId, async (client) => {
      if (isPrimary) {
        await client.query(
          `UPDATE ${this.tbl('barcodes')} SET is_primary = false
           WHERE tenant_id = $1 AND variant_id = $2 AND is_primary = true`,
          [tenantId, variantId]
        );
      }
      await client.query(
        `INSERT INTO ${this.tbl('barcodes')} (tenant_id, value, variant_id, is_primary)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, value) DO UPDATE SET
           variant_id = EXCLUDED.variant_id, is_primary = EXCLUDED.is_primary`,
        [tenantId, value, variantId, isPrimary]
      );
    });
  }

  async getStockBySku(
    tenantId: string,
    sku: string,
    locationId: string
  ): Promise<CanonicalStockRecord | null> {
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT s.tenant_id, s.variant_id, v.sku, s.location_id,
                s.quantity, s.allocated, s.in_transit, s.version
         FROM ${this.tbl('stock')} s
         JOIN ${this.tbl('variants')} v
           ON s.tenant_id = v.tenant_id AND s.variant_id = v.id
         WHERE s.tenant_id = $1 AND v.sku = $2 AND s.location_id = $3`,
        [tenantId, sku, locationId]
      );
      if (!res.rows.length) return null;
      return this.mapStockRow(res.rows[0]);
    });
  }

  /**
   * Receives stock under an idempotency key (`mutationId`). The first call applies the change and
   * records the resulting quantity and version on its movement. A retry with the same key returns
   * that recorded outcome with `replayed: true` and changes nothing; a key already used for a
   * different variant, location or quantity raises IdempotencyKeyReuseError.
   */
  async receiveStock(params: StockMutationParams): Promise<CanonicalStockMutationResult> {
    return this.applyMovement('receive', params);
  }

  /** Dispatches stock under an idempotency key; see receiveStock for the replay contract. */
  async dispatchStock(params: StockMutationParams): Promise<CanonicalStockMutationResult> {
    return this.applyMovement('dispatch', params);
  }

  /** Resolves a barcode to its variant within the tenant, or null when it is not registered. */
  async findVariantByBarcode(tenantId: string, value: string): Promise<{ variantId: string; sku: string } | null> {
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT b.variant_id, v.sku FROM ${this.tbl('barcodes')} b
         JOIN ${this.tbl('variants')} v ON v.tenant_id = b.tenant_id AND v.id = b.variant_id
         WHERE b.tenant_id = $1 AND b.value = $2`,
        [tenantId, value]
      );
      if (!res.rows.length) return null;
      return { variantId: res.rows[0].variant_id, sku: res.rows[0].sku };
    });
  }

  private async applyMovement(
    direction: 'receive' | 'dispatch',
    params: StockMutationParams
  ): Promise<CanonicalStockMutationResult> {
    const mutationId = normalizeIdempotencyKey(params.mutationId);
    const qtyNum = Number(params.quantity);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      throw new Error(`${direction} quantity must be positive`);
    }
    const qtyStr = String(params.quantity);
    const delta = direction === 'receive' ? qtyStr : `-${qtyStr}`;
    const reason = params.reason || direction;

    return this.withTenantTx(params.tenantId, async (client) => {
      // Serializes every request that carries this key, so a retry racing its original waits for
      // it and then replays instead of failing on the unique (tenant_id, mutation_id) constraint.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `stock-mutation:${params.tenantId}:${mutationId}`,
      ]);
      const prior = await client.query(
        `SELECT variant_id, location_id, quantity_delta, quantity_after, version_after
         FROM ${this.tbl('stock_movements')} WHERE tenant_id = $1 AND mutation_id = $2`,
        [params.tenantId, mutationId]
      );
      if (prior.rows.length > 0) {
        return this.replay(client, params, mutationId, delta, prior.rows[0]);
      }

      const cur = await client.query(
        `SELECT quantity, allocated, in_transit, version FROM ${this.tbl('stock')}
         WHERE tenant_id = $1 AND variant_id = $2 AND location_id = $3 FOR UPDATE`,
        [params.tenantId, params.variantId, params.locationId]
      );

      if (!cur.rows.length) {
        if (direction === 'dispatch') {
          throw new InsufficientStockError('No stock record found for variant/location');
        }
        if (params.expectedVersion !== undefined && params.expectedVersion !== 0) {
          throw new OptimisticConcurrencyError(
            `Expected version ${params.expectedVersion}, but stock row does not exist`
          );
        }
        await client.query(
          `INSERT INTO ${this.tbl('stock')}
           (tenant_id, variant_id, location_id, quantity, allocated, in_transit, version)
           VALUES ($1, $2, $3, $4::numeric, 0, 0, 1)`,
          [params.tenantId, params.variantId, params.locationId, qtyStr]
        );
      } else {
        const row = cur.rows[0];
        const currentVersion = Number(row.version);
        if (params.expectedVersion !== undefined && currentVersion !== params.expectedVersion) {
          throw new OptimisticConcurrencyError(
            `Version mismatch: expected ${params.expectedVersion}, actual ${currentVersion}`
          );
        }
        if (direction === 'dispatch') {
          const available = Number(row.quantity) - Number(row.allocated);
          if (available < qtyNum) {
            throw new InsufficientStockError(
              `Insufficient available stock: requested ${qtyNum}, available ${available}`
            );
          }
        }
        await client.query(
          `UPDATE ${this.tbl('stock')}
           SET quantity = quantity + $1::numeric, version = version + 1
           WHERE tenant_id = $2 AND variant_id = $3 AND location_id = $4 AND version = $5`,
          [delta, params.tenantId, params.variantId, params.locationId, currentVersion]
        );
      }

      const after = await this.loadStockInTx(client, params.tenantId, params.variantId, params.locationId);
      await client.query(
        `INSERT INTO ${this.tbl('stock_movements')}
         (tenant_id, id, mutation_id, variant_id, location_id, quantity_delta, reason, quantity_after, version_after)
         VALUES ($1, $2, $3, $4, $5, $6::numeric, $7, $8::numeric, $9)`,
        [params.tenantId, crypto.randomUUID(), mutationId, params.variantId, params.locationId, delta, reason, after.quantity, after.version]
      );
      return { ...after, mutationId, replayed: false };
    });
  }

  private async replay(
    client: CanonicalQueryClient,
    params: StockMutationParams,
    mutationId: string,
    delta: string,
    prior: any
  ): Promise<CanonicalStockMutationResult> {
    const sameRequest =
      prior.variant_id === params.variantId &&
      prior.location_id === params.locationId &&
      Math.round(Number(prior.quantity_delta) * 1e6) === Math.round(Number(delta) * 1e6);
    if (!sameRequest) {
      throw new IdempotencyKeyReuseError(
        `Idempotency key ${mutationId} was already used for a different stock mutation`
      );
    }
    const current = await this.loadStockInTx(client, params.tenantId, params.variantId, params.locationId);
    if (prior.quantity_after === null || prior.quantity_after === undefined) {
      // Recorded before migration 0007: only the current row is known.
      return { ...current, mutationId, replayed: true };
    }
    return {
      ...current,
      quantity: String(prior.quantity_after),
      version: Number(prior.version_after),
      mutationId,
      replayed: true,
    };
  }

  async listMovements(
    tenantId: string,
    variantId: string,
    locationId?: string
  ): Promise<CanonicalStockMovement[]> {
    return this.withTenantTx(tenantId, async (client) => {
      const params: any[] = [tenantId, variantId];
      let sql = `SELECT id, mutation_id, variant_id, location_id, quantity_delta, reason, occurred_at
                 FROM ${this.tbl('stock_movements')}
                 WHERE tenant_id = $1 AND variant_id = $2`;
      if (locationId) {
        params.push(locationId);
        sql += ` AND location_id = $3`;
      }
      sql += ' ORDER BY occurred_at ASC, id ASC';
      const res = await client.query(sql, params);
      return res.rows.map((r: any) => ({
        id: r.id,
        mutationId: r.mutation_id,
        variantId: r.variant_id,
        locationId: r.location_id,
        quantityDelta: String(r.quantity_delta),
        reason: r.reason,
        occurredAt: r.occurred_at instanceof Date ? r.occurred_at.toISOString() : String(r.occurred_at),
      }));
    });
  }

  private async loadStockInTx(
    client: CanonicalQueryClient,
    tenantId: string,
    variantId: string,
    locationId: string
  ): Promise<CanonicalStockRecord> {
    const res = await client.query(
      `SELECT s.tenant_id, s.variant_id, v.sku, s.location_id,
              s.quantity, s.allocated, s.in_transit, s.version
       FROM ${this.tbl('stock')} s
       JOIN ${this.tbl('variants')} v
         ON s.tenant_id = v.tenant_id AND s.variant_id = v.id
       WHERE s.tenant_id = $1 AND s.variant_id = $2 AND s.location_id = $3`,
      [tenantId, variantId, locationId]
    );
    return this.mapStockRow(res.rows[0]);
  }

  private mapStockRow(row: any): CanonicalStockRecord {
    return {
      tenantId: row.tenant_id,
      variantId: row.variant_id,
      sku: row.sku,
      locationId: row.location_id,
      quantity: String(row.quantity),
      allocated: String(row.allocated),
      inTransit: String(row.in_transit),
      version: Number(row.version),
    };
  }
}
