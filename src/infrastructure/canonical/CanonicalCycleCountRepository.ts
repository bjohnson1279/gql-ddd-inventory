import crypto from 'crypto';
import { CanonicalPool, CanonicalQueryClient } from './CanonicalCatalogStockRepository';

const SCHEMA_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_SCHEMAS = new Set(['public', 'pg_catalog', 'information_schema']);
const ABC_CLASSES = new Set(['A', 'B', 'C']);
const DECIMAL_RE = /^\d+(\.\d+)?$/;

const COLUMNS =
  'tenant_id, id, name, status, abc_class, zone, location_id, is_blind, created_by, created_at, completed_at, version';

/** The count, or a SKU it names, does not exist for the authenticated tenant (HTTP 404). */
export class CycleCountNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CycleCountNotFoundError';
  }
}

/** The count is not PENDING, or a counted quantity is below allocated stock (HTTP 409). */
export class CycleCountStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CycleCountStateError';
  }
}

/** Request input is invalid (HTTP 400). */
export class CycleCountValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CycleCountValidationError';
  }
}

export interface CanonicalCycleCountRecord {
  id: string;
  tenantId: string;
  name: string;
  status: string;
  abcClass: string;
  zone: string | null;
  locationId: string | null;
  isBlindCount: boolean;
  createdBy: string | null;
  createdAt: string;
  completedAt: string | null;
  version: number;
}

export interface CanonicalCycleCountLineResult {
  sku: string;
  variantId: string;
  locationId: string;
  previousQuantity: string;
  countedQuantity: string;
  stockMovementId: string | null;
}

export interface CountedLineInput {
  sku?: unknown;
  countedQuantity?: unknown;
  locationId?: unknown;
}

interface NormalizedLine {
  sku: string;
  counted: string;
  locationId: string | null;
}

function toIso(v: unknown): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

/** Normalizes a nonnegative decimal string so "8", "8.0" and "8.000000" compare equal. */
function normDecimal(v: string): string {
  const [intPart, frac = ''] = v.trim().split('.', 2);
  const i = intPart.replace(/^\+?0+/, '');
  const f = frac.replace(/0+$/, '');
  return (i === '' ? '0' : i) + (f === '' ? '' : `.${f}`);
}

function toDecimalString(v: unknown): string | null {
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v < 0) return null;
    return String(v).includes('e') ? v.toFixed(6) : String(v);
  }
  if (typeof v === 'string' && DECIMAL_RE.test(v.trim())) {
    return v.trim();
  }
  return null;
}

/**
 * Explicit `inventory.*` repository for migration 0005 (cycle_counts, cycle_count_lines).
 *
 * Every call runs in one transaction with `inventory.tenant_id` set locally, so forced RLS
 * scopes reads and rejects writes for any other tenant. The tenant always comes from the
 * caller's authenticated identity; nothing here accepts a tenant from request input.
 */
export class CanonicalCycleCountRepository {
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

  private async withTenantTx<T>(tenantId: string, fn: (client: CanonicalQueryClient) => Promise<T>): Promise<T> {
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
        // Ignore rollback error; the original error is more useful.
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async start(params: {
    tenantId: string;
    id?: string;
    name: string;
    abcClass?: string;
    zone?: string | null;
    isBlindCount?: boolean;
    locationId?: string | null;
    createdBy?: string | null;
  }): Promise<CanonicalCycleCountRecord> {
    const id = params.id ?? crypto.randomUUID();
    const name = (params.name ?? '').trim();
    if (!id || !name) {
      throw new CycleCountValidationError('cycle count id and name are required');
    }
    const abcClass = (params.abcClass ?? 'A').toUpperCase();
    if (!ABC_CLASSES.has(abcClass)) {
      throw new CycleCountValidationError('abcClass must be A, B or C');
    }
    return this.withTenantTx(params.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO ${this.tbl('cycle_counts')}
           (tenant_id, id, name, status, abc_class, zone, location_id, is_blind, created_by)
         VALUES ($1, $2, $3, 'PENDING', $4, $5, $6, $7, $8)
         RETURNING ${COLUMNS}`,
        [
          params.tenantId,
          id,
          name,
          abcClass,
          params.zone ?? null,
          params.locationId ?? null,
          Boolean(params.isBlindCount),
          params.createdBy ?? null,
        ]
      );
      return this.mapCount(res.rows[0]);
    });
  }

  async list(tenantId: string): Promise<CanonicalCycleCountRecord[]> {
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT ${COLUMNS} FROM ${this.tbl('cycle_counts')}
         WHERE tenant_id = $1 ORDER BY created_at DESC, id ASC`,
        [tenantId]
      );
      return res.rows.map((r) => this.mapCount(r));
    });
  }

  /**
   * Records counted lines and reconciles stock to the counted quantity in one transaction:
   * the count header, stock rows, stock movements and count lines commit or roll back together.
   */
  async submit(
    tenantId: string,
    id: string,
    lines: CountedLineInput[]
  ): Promise<{ count: CanonicalCycleCountRecord; lines: CanonicalCycleCountLineResult[] }> {
    if (!id) {
      throw new CycleCountValidationError('cycle count id is required');
    }
    const normalized: NormalizedLine[] = (Array.isArray(lines) ? lines : []).map((line) => {
      const sku = typeof line?.sku === 'string' ? line.sku.trim() : '';
      const counted = toDecimalString(line?.countedQuantity);
      if (!sku || counted === null) {
        throw new CycleCountValidationError('each counted line needs a sku and a nonnegative countedQuantity');
      }
      const locationId = typeof line.locationId === 'string' && line.locationId !== '' ? line.locationId : null;
      return { sku, counted, locationId };
    });

    return this.withTenantTx(tenantId, async (client) => {
      const head = await client.query(
        `SELECT ${COLUMNS} FROM ${this.tbl('cycle_counts')} WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, id]
      );
      const count = head.rows[0];
      if (!count) {
        throw new CycleCountNotFoundError('Cycle count not found');
      }
      if (count.status !== 'PENDING') {
        throw new CycleCountStateError(`Cycle count is ${count.status}, not PENDING`);
      }

      const seen = new Set<string>();
      const results: CanonicalCycleCountLineResult[] = [];
      for (const line of normalized) {
        const locationId: string = line.locationId ?? count.location_id ?? 'default';
        const v = await client.query(
          `SELECT id FROM ${this.tbl('variants')} WHERE tenant_id = $1 AND sku = $2`,
          [tenantId, line.sku]
        );
        if (!v.rows[0]) {
          throw new CycleCountNotFoundError(`Unknown SKU: ${line.sku}`);
        }
        const variantId = String(v.rows[0].id);
        const key = `${variantId}\0${locationId}`;
        if (seen.has(key)) {
          throw new CycleCountValidationError(`Duplicate counted line for SKU ${line.sku} at ${locationId}`);
        }
        seen.add(key);

        const cur = await client.query(
          `SELECT quantity::text AS quantity, allocated::text AS allocated, version FROM ${this.tbl('stock')}
           WHERE tenant_id = $1 AND variant_id = $2 AND location_id = $3 FOR UPDATE`,
          [tenantId, variantId, locationId]
        );
        const stock = cur.rows[0];
        const previous: string = stock ? String(stock.quantity) : '0';
        if (stock && Number(line.counted) < Number(stock.allocated)) {
          throw new CycleCountStateError(`Counted quantity for SKU ${line.sku} is below its allocated quantity`);
        }

        if (stock) {
          await client.query(
            `UPDATE ${this.tbl('stock')} SET quantity = $1::numeric, version = version + 1
             WHERE tenant_id = $2 AND variant_id = $3 AND location_id = $4 AND version = $5`,
            [line.counted, tenantId, variantId, locationId, Number(stock.version)]
          );
        } else {
          await client.query(
            `INSERT INTO ${this.tbl('stock')} (tenant_id, variant_id, location_id, quantity, version)
             VALUES ($1, $2, $3, $4::numeric, 1)`,
            [tenantId, variantId, locationId, line.counted]
          );
        }

        let movementId: string | null = null;
        if (normDecimal(line.counted) !== normDecimal(previous)) {
          movementId = crypto.randomUUID();
          const mutationId =
            'cycle-count-' + crypto.createHash('sha256').update(`${id}\0${key}`).digest('hex').slice(0, 48);
          await client.query(
            `INSERT INTO ${this.tbl('stock_movements')}
               (tenant_id, id, mutation_id, variant_id, location_id, quantity_delta, reason)
             VALUES ($1, $2, $3, $4, $5, $6::numeric - $7::numeric, 'cycle_count')`,
            [tenantId, movementId, mutationId, variantId, locationId, line.counted, previous]
          );
        }

        await client.query(
          `INSERT INTO ${this.tbl('cycle_count_lines')}
             (tenant_id, cycle_count_id, variant_id, location_id, previous_quantity, counted_quantity, stock_movement_id)
           VALUES ($1, $2, $3, $4, $5::numeric, $6::numeric, $7)`,
          [tenantId, id, variantId, locationId, previous, line.counted, movementId]
        );

        results.push({
          sku: line.sku,
          variantId,
          locationId,
          previousQuantity: previous,
          countedQuantity: line.counted,
          stockMovementId: movementId,
        });
      }

      const done = await client.query(
        `UPDATE ${this.tbl('cycle_counts')}
         SET status = 'COMPLETED', completed_at = now(), version = version + 1
         WHERE tenant_id = $1 AND id = $2
         RETURNING ${COLUMNS}`,
        [tenantId, id]
      );
      return { count: this.mapCount(done.rows[0]), lines: results };
    });
  }

  private mapCount(r: any): CanonicalCycleCountRecord {
    return {
      id: String(r.id),
      tenantId: String(r.tenant_id),
      name: String(r.name),
      status: String(r.status),
      abcClass: String(r.abc_class),
      zone: r.zone != null ? String(r.zone) : null,
      locationId: r.location_id != null ? String(r.location_id) : null,
      isBlindCount: Boolean(r.is_blind),
      createdBy: r.created_by != null ? String(r.created_by) : null,
      createdAt: toIso(r.created_at),
      completedAt: r.completed_at != null ? toIso(r.completed_at) : null,
      version: Number(r.version),
    };
  }
}
