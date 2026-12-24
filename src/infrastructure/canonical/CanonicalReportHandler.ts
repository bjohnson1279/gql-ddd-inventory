import { CanonicalReportRepository, ReportValidationError } from './CanonicalReportRepository';

/** As with approvals, reports use the shared schema only when STORAGE_MODE=canonical is set explicitly. */
export function reportsUseCanonicalStorage(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.STORAGE_MODE || '').trim().toLowerCase() === 'canonical';
}

export interface ReportHandlerResult {
  status: number;
  body: any;
}

type Id = string | undefined | null;

const NOT_FOUND: ReportHandlerResult = { status: 404, body: { error: 'Report not found' } };
const isBlank = (value: Id) => typeof value !== 'string' || value.trim() === '';
const orDefault = (value: unknown, fallback: string) => (value === undefined || value === null ? fallback : String(value));

/**
 * Transport-neutral report operations for STORAGE_MODE=canonical.
 *
 * `tenantId` and `actorId` must come from the verified token. A tenantId in the input is never used
 * to choose where anything is read or written; one that names another tenant is refused with 403.
 */
export class CanonicalReportHandler {
  constructor(private readonly repo: CanonicalReportRepository) {}

  private async guard(tenantId: Id, input: any, fn: (tenant: string) => Promise<ReportHandlerResult>): Promise<ReportHandlerResult> {
    if (isBlank(tenantId)) return { status: 401, body: { error: 'Invalid or missing authenticated tenant context' } };
    const claimed = input?.tenantId ?? input?.tenant_id;
    if (claimed !== undefined && claimed !== null && claimed !== '' && claimed !== tenantId) {
      return { status: 403, body: { error: 'Tenant ID mismatch' } };
    }
    try {
      return await fn(tenantId as string);
    } catch (err) {
      if (err instanceof ReportValidationError) return { status: 400, body: { error: err.message } };
      console.error('[CanonicalReportHandler]', err);
      return { status: 500, body: { error: 'Internal server error' } };
    }
  }

  private asActor(tenantId: Id, actorId: Id, input: any, fn: (tenant: string, actor: string) => Promise<ReportHandlerResult>): Promise<ReportHandlerResult> {
    return this.guard(tenantId, input, async (tenant) =>
      isBlank(actorId) ? { status: 401, body: { error: 'Token has no subject' } } : fn(tenant, actorId as string));
  }

  create(tenantId: Id, actorId: Id, input: any): Promise<ReportHandlerResult> {
    return this.asActor(tenantId, actorId, input, async (tenant, actor) => ({
      status: 201, body: { success: true, report: await this.repo.create(tenant, actor, input ?? {}) },
    }));
  }

  list(tenantId: Id): Promise<ReportHandlerResult> {
    return this.guard(tenantId, null, async (tenant) => ({ status: 200, body: { reports: await this.repo.list(tenant) } }));
  }

  /** Runs the report now. The execution comes back finished: COMPLETED, or FAILED with its reason. */
  execute(tenantId: Id, actorId: Id, reportId: string, input: any): Promise<ReportHandlerResult> {
    return this.asActor(tenantId, actorId, input, async (tenant, actor) => {
      const execution = await this.repo.run(tenant, actor, reportId, orDefault(input?.format, 'csv'));
      return execution ? { status: 202, body: { success: true, executionId: execution.id, execution } } : NOT_FOUND;
    });
  }

  executions(tenantId: Id): Promise<ReportHandlerResult> {
    return this.guard(tenantId, null, async (tenant) => ({ status: 200, body: { executions: await this.repo.listExecutions(tenant) } }));
  }

  execution(tenantId: Id, id: string): Promise<ReportHandlerResult> {
    return this.guard(tenantId, null, async (tenant) => {
      const execution = await this.repo.getExecution(tenant, id);
      return execution ? { status: 200, body: { execution } } : NOT_FOUND;
    });
  }

  /** On success the body is {contentType, filename, content}, for the transport to send as a file. */
  content(tenantId: Id, id: string): Promise<ReportHandlerResult> {
    return this.guard(tenantId, null, async (tenant) => {
      const execution = await this.repo.getExecution(tenant, id);
      if (!execution) return NOT_FOUND;
      const file = await this.repo.content(tenant, execution);
      return file ? { status: 200, body: file } : { status: 409, body: { error: execution.error ?? 'Report export is not completed' } };
    });
  }

  schedule(tenantId: Id, actorId: Id, reportId: string, input: any): Promise<ReportHandlerResult> {
    return this.asActor(tenantId, actorId, input, async (tenant, actor) => {
      const cron = typeof input?.cronExpression === 'string' ? input.cronExpression : null;
      const schedule = await this.repo.schedule(
        tenant, actor, reportId, cron, orDefault(input?.format, 'csv'), orDefault(input?.deliveryMethod, 'INTERNAL'));
      return schedule ? { status: 201, body: { success: true, schedule } } : NOT_FOUND;
    });
  }

  schedules(tenantId: Id): Promise<ReportHandlerResult> {
    return this.guard(tenantId, null, async (tenant) => ({ status: 200, body: { schedules: await this.repo.listSchedules(tenant) } }));
  }

  setScheduleActive(tenantId: Id, id: string, input: any): Promise<ReportHandlerResult> {
    return this.guard(tenantId, input, async (tenant) => {
      const active = typeof input?.active === 'boolean' ? input.active : null;
      const schedule = await this.repo.setScheduleActive(tenant, id, active);
      return schedule ? { status: 200, body: { schedule } } : { status: 404, body: { error: 'Schedule not found' } };
    });
  }

  runDue(tenantId: Id): Promise<ReportHandlerResult> {
    return this.guard(tenantId, null, async (tenant) => ({ status: 200, body: { executions: await this.repo.runDue(tenant) } }));
  }
}
