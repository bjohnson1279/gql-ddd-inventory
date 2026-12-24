import crypto from 'crypto';
import { CanonicalPool } from './CanonicalCatalogStockRepository';

const SCHEMA_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_SCHEMAS = new Set(['public', 'pg_catalog', 'information_schema']);
const INVALID_PARAMETER = '22023';

/** Input the schema's report functions refused; the message is safe to show the caller (HTTP 400). */
export class ReportValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReportValidationError';
  }
}

export interface ReportContent {
  contentType: string;
  filename: string;
  content: string;
}

/**
 * Canonical PostgreSQL (inventory schema) repository for migration 0008: reports.
 *
 * What a report contains, the JSON shapes and the CSV bytes are all defined by functions in the
 * schema, so every backend returns the same thing. This class only opens the tenant's transaction
 * and calls them; nothing here should compute a figure. A null result means the id does not exist
 * for this tenant.
 */
export class CanonicalReportRepository {
  constructor(private readonly pool: CanonicalPool, public readonly schema: string = 'inventory') {
    if (!SCHEMA_RE.test(schema) || RESERVED_SCHEMAS.has(schema)) {
      throw new Error(`Invalid canonical schema name: ${schema}`);
    }
  }

  private async call(tenantId: string, fn: string, args: unknown[] = []): Promise<any[]> {
    if (!tenantId || !tenantId.trim()) {
      throw new Error('tenantId is required for canonical RLS context');
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('inventory.tenant_id', $1, true)", [tenantId]);
      const placeholders = args.map((_, i) => `$${i + 1}`).join(', ');
      const res = await client.query(`SELECT r AS value FROM "${this.schema}".${fn}(${placeholders}) AS r`, args);
      await client.query('COMMIT');
      return res.rows.map((row: any) => row.value);
    } catch (err: any) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback error; the original error is more useful.
      }
      throw err?.code === INVALID_PARAMETER ? new ReportValidationError(err.message) : err;
    } finally {
      client.release();
    }
  }

  async create(tenantId: string, actorId: string, input: { name?: unknown; description?: unknown; type?: unknown; filters?: unknown }): Promise<any> {
    const text = (value: unknown) => (typeof value === 'string' ? value : null);
    const args = [crypto.randomUUID(), text(input.name), text(input.description), text(input.type), JSON.stringify(input.filters ?? {}), actorId];
    return (await this.call(tenantId, 'create_report', args))[0];
  }

  async list(tenantId: string): Promise<any[]> {
    return this.call(tenantId, 'list_reports');
  }

  async run(tenantId: string, actorId: string, reportId: string, format: string): Promise<any | null> {
    return (await this.call(tenantId, 'run_report', [reportId, crypto.randomUUID(), format, actorId]))[0] ?? null;
  }

  async listExecutions(tenantId: string, limit = 100): Promise<any[]> {
    return this.call(tenantId, 'list_report_executions', [limit]);
  }

  async getExecution(tenantId: string, id: string): Promise<any | null> {
    return (await this.call(tenantId, 'get_report_execution', [id]))[0] ?? null;
  }

  /** The finished file, or null when the execution failed or does not exist. */
  async content(tenantId: string, execution: { id: string; format: string }): Promise<ReportContent | null> {
    const content = (await this.call(tenantId, 'report_content', [execution.id]))[0] ?? null;
    if (content === null) return null;
    return {
      contentType: execution.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
      filename: `report-${execution.id}.${execution.format}`,
      content,
    };
  }

  async schedule(tenantId: string, actorId: string, reportId: string, cron: string | null, format: string, delivery: string): Promise<any | null> {
    return (await this.call(tenantId, 'schedule_report', [reportId, crypto.randomUUID(), cron, format, delivery, actorId]))[0] ?? null;
  }

  async listSchedules(tenantId: string): Promise<any[]> {
    return this.call(tenantId, 'list_report_schedules');
  }

  async setScheduleActive(tenantId: string, id: string, active: boolean | null): Promise<any | null> {
    return (await this.call(tenantId, 'set_report_schedule_active', [id, active]))[0] ?? null;
  }

  /** Runs this tenant's due schedules, each at most once, and returns the executions. */
  async runDue(tenantId: string, limit = 20): Promise<any[]> {
    return this.call(tenantId, 'run_due_reports', [limit]);
  }
}
