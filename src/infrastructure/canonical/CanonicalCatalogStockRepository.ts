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

  async receiveStock(params: {
    tenantId: string;
    variantId: string;
    locationId: string;
    quantity: number | string;
    mutationId: string;
    reason?: string;
    expectedVersion?: number;
  }): Promise<CanonicalStockRecord> {
    const qtyNum = Number(params.quantity);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      throw new Error('receive quantity must be positive');
    }
    const qtyStr = String(params.quantity);
    const reason = params.reason || 'receive';

    return this.withTenantTx(params.tenantId, async (client) => {
      const existingMv = await client.query(
        `SELECT id FROM ${this.tbl('stock_movements')} WHERE tenant_id = $1 AND mutation_id = $2`,
        [params.tenantId, params.mutationId]
      );
      if (existingMv.rows.length > 0) {
        return this.loadStockInTx(client, params.tenantId, params.variantId, params.locationId);
      }

      const cur = await client.query(
        `SELECT quantity, allocated, in_transit, version FROM ${this.tbl('stock')}
         WHERE tenant_id = $1 AND variant_id = $2 AND location_id = $3 FOR UPDATE`,
        [params.tenantId, params.variantId, params.locationId]
      );

      if (!cur.rows.length) {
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
        const currentVersion = Number(cur.rows[0].version);
        if (params.expectedVersion !== undefined && currentVersion !== params.expectedVersion) {
          throw new OptimisticConcurrencyError(
            `Version mismatch: expected ${params.expectedVersion}, actual ${currentVersion}`
          );
        }
        await client.query(
          `UPDATE ${this.tbl('stock')}
           SET quantity = quantity + $1::numeric, version = version + 1
           WHERE tenant_id = $2 AND variant_id = $3 AND location_id = $4 AND version = $5`,
          [qtyStr, params.tenantId, params.variantId, params.locationId, currentVersion]
        );
      }

      await client.query(
        `INSERT INTO ${this.tbl('stock_movements')}
         (tenant_id, id, mutation_id, variant_id, location_id, quantity_delta, reason)
         VALUES ($1, $2, $3, $4, $5, $6::numeric, $7)`,
        [params.tenantId, crypto.randomUUID(), params.mutationId, params.variantId, params.locationId, qtyStr, reason]
      );

      return this.loadStockInTx(client, params.tenantId, params.variantId, params.locationId);
    });
  }

  async dispatchStock(params: {
    tenantId: string;
    variantId: string;
    locationId: string;
    quantity: number | string;
    mutationId: string;
    reason?: string;
    expectedVersion?: number;
  }): Promise<CanonicalStockRecord> {
    const qtyNum = Number(params.quantity);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      throw new Error('dispatch quantity must be positive');
    }
    const qtyStr = String(params.quantity);
    const reason = params.reason || 'dispatch';

    return this.withTenantTx(params.tenantId, async (client) => {
      const existingMv = await client.query(
        `SELECT id FROM ${this.tbl('stock_movements')} WHERE tenant_id = $1 AND mutation_id = $2`,
        [params.tenantId, params.mutationId]
      );
      if (existingMv.rows.length > 0) {
        return this.loadStockInTx(client, params.tenantId, params.variantId, params.locationId);
      }

      const cur = await client.query(
        `SELECT quantity, allocated, in_transit, version FROM ${this.tbl('stock')}
         WHERE tenant_id = $1 AND variant_id = $2 AND location_id = $3 FOR UPDATE`,
        [params.tenantId, params.variantId, params.locationId]
      );
      if (!cur.rows.length) {
        throw new InsufficientStockError('No stock record found for variant/location');
      }

      const row = cur.rows[0];
      const currentVersion = Number(row.version);
      if (params.expectedVersion !== undefined && currentVersion !== params.expectedVersion) {
        throw new OptimisticConcurrencyError(
          `Version mismatch: expected ${params.expectedVersion}, actual ${currentVersion}`
        );
      }

      const available = Number(row.quantity) - Number(row.allocated);
      if (available < qtyNum) {
        throw new InsufficientStockError(
          `Insufficient available stock: requested ${qtyNum}, available ${available}`
        );
      }

      await client.query(
        `UPDATE ${this.tbl('stock')}
         SET quantity = quantity - $1::numeric, version = version + 1
         WHERE tenant_id = $2 AND variant_id = $3 AND location_id = $4 AND version = $5`,
        [qtyStr, params.tenantId, params.variantId, params.locationId, currentVersion]
      );

      await client.query(
        `INSERT INTO ${this.tbl('stock_movements')}
         (tenant_id, id, mutation_id, variant_id, location_id, quantity_delta, reason)
         VALUES ($1, $2, $3, $4, $5, -($6::numeric), $7)`,
        [params.tenantId, crypto.randomUUID(), params.mutationId, params.variantId, params.locationId, qtyStr, reason]
      );

      return this.loadStockInTx(client, params.tenantId, params.variantId, params.locationId);
    });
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
