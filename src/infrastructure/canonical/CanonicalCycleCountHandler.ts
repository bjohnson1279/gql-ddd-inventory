import {
  CanonicalCycleCountRepository,
  CycleCountNotFoundError,
  CycleCountStateError,
  CycleCountValidationError,
} from './CanonicalCycleCountRepository';

/**
 * Cycle counts move to the shared schema only when STORAGE_MODE=canonical is set explicitly.
 * The repository-wide default (canonical whenever DATABASE_URL is a postgres DSN) would switch
 * existing Prisma deployments, such as docker-compose and the conformance stack, onto tables
 * their database does not have.
 */
export function cycleCountsUseCanonicalStorage(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.STORAGE_MODE || '').trim().toLowerCase() === 'canonical';
}

export interface CycleCountHandlerResult {
  status: number;
  body: any;
}

/**
 * Transport-neutral cycle-count operations for STORAGE_MODE=canonical.
 *
 * `authTenantId` must come from the verified token. A tenantId in the request body is never
 * used to choose where a count is written; one that names another tenant is refused with 403.
 */
export class CanonicalCycleCountHandler {
  constructor(private readonly repo: CanonicalCycleCountRepository) {}

  private static tenantMismatch(authTenantId: string, input: any): CycleCountHandlerResult | null {
    const claimed = input?.tenantId ?? input?.tenant_id;
    if (claimed !== undefined && claimed !== null && claimed !== '' && claimed !== authTenantId) {
      return { status: 403, body: { error: 'Tenant ID mismatch' } };
    }
    return null;
  }

  private static missingTenant(authTenantId: string | undefined | null): CycleCountHandlerResult | null {
    if (typeof authTenantId !== 'string' || authTenantId.trim() === '') {
      return { status: 401, body: { error: 'Invalid or missing authenticated tenant context' } };
    }
    return null;
  }

  private static fromError(err: unknown, fallback: string): CycleCountHandlerResult {
    if (err instanceof CycleCountNotFoundError) return { status: 404, body: { error: err.message } };
    if (err instanceof CycleCountStateError) return { status: 409, body: { error: err.message } };
    if (err instanceof CycleCountValidationError) return { status: 400, body: { error: err.message } };
    return { status: 500, body: { error: fallback } };
  }

  async list(authTenantId: string | undefined | null): Promise<CycleCountHandlerResult> {
    const denied = CanonicalCycleCountHandler.missingTenant(authTenantId);
    if (denied) return denied;
    try {
      return { status: 200, body: await this.repo.list(authTenantId as string) };
    } catch (err) {
      return CanonicalCycleCountHandler.fromError(err, 'Failed to list cycle counts');
    }
  }

  async start(authTenantId: string | undefined | null, input: any, userId?: string | null): Promise<CycleCountHandlerResult> {
    const denied =
      CanonicalCycleCountHandler.missingTenant(authTenantId) ??
      CanonicalCycleCountHandler.tenantMismatch(authTenantId as string, input);
    if (denied) return denied;
    const str = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v : null);
    try {
      const count = await this.repo.start({
        tenantId: authTenantId as string,
        name: str(input?.name)?.trim() ?? 'Cycle Count',
        abcClass: str(input?.abcClass) ?? str(input?.abcClassification) ?? 'A',
        zone: str(input?.zone),
        isBlindCount: Boolean(input?.isBlindCount),
        locationId: str(input?.locationId),
        createdBy: userId ?? null,
      });
      return { status: 201, body: count };
    } catch (err) {
      return CanonicalCycleCountHandler.fromError(err, 'Failed to start cycle count');
    }
  }

  async submit(authTenantId: string | undefined | null, input: any): Promise<CycleCountHandlerResult> {
    const denied =
      CanonicalCycleCountHandler.missingTenant(authTenantId) ??
      CanonicalCycleCountHandler.tenantMismatch(authTenantId as string, input);
    if (denied) return denied;
    const id = input?.id;
    if (typeof id !== 'string' || id === '') {
      return { status: 400, body: { error: 'id is required' } };
    }
    const lines = Array.isArray(input?.countedLines) ? input.countedLines : [];
    try {
      const result = await this.repo.submit(authTenantId as string, id, lines);
      return {
        status: 200,
        body: { id, status: result.count.status, updatedSkus: result.lines.length, lines: result.lines },
      };
    } catch (err) {
      return CanonicalCycleCountHandler.fromError(err, 'Failed to submit cycle count');
    }
  }
}
