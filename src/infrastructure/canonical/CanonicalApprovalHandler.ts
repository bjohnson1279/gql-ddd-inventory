import {
  ApprovalConflictError,
  ApprovalForbiddenError,
  ApprovalNotFoundError,
  ApprovalValidationError,
  CanonicalApprovalRepository,
} from './CanonicalApprovalRepository';

/**
 * Approvals move to the shared schema only when STORAGE_MODE=canonical is set explicitly. The
 * repository-wide default (canonical whenever DATABASE_URL is a postgres DSN) would switch existing
 * Prisma deployments, such as docker-compose and the conformance stack, onto tables their database
 * does not have.
 */
export function approvalsUseCanonicalStorage(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.STORAGE_MODE || '').trim().toLowerCase() === 'canonical';
}

export interface ApprovalHandlerResult {
  status: number;
  body: any;
}

type Id = string | undefined | null;

/**
 * Transport-neutral approval operations for STORAGE_MODE=canonical.
 *
 * `authTenantId` and `actorId` must come from the verified token. A tenantId in the input is never
 * used to choose where anything is written; one that names another tenant is refused with 403.
 */
export class CanonicalApprovalHandler {
  constructor(private readonly repo: CanonicalApprovalRepository) {}

  private static denied(authTenantId: Id, input?: any, actorId?: Id | false): ApprovalHandlerResult | null {
    if (typeof authTenantId !== 'string' || authTenantId.trim() === '') {
      return { status: 401, body: { error: 'Invalid or missing authenticated tenant context' } };
    }
    const claimed = input?.tenantId ?? input?.tenant_id;
    if (claimed !== undefined && claimed !== null && claimed !== '' && claimed !== authTenantId) {
      return { status: 403, body: { error: 'Tenant ID mismatch' } };
    }
    if (actorId !== false && actorId !== undefined && (typeof actorId !== 'string' || actorId.trim() === '')) {
      return { status: 401, body: { error: 'Token has no subject' } };
    }
    return null;
  }

  private static fromError(err: unknown, fallback: string): ApprovalHandlerResult {
    if (err instanceof ApprovalNotFoundError) return { status: 404, body: { error: err.message } };
    if (err instanceof ApprovalConflictError) return { status: 409, body: { error: err.message } };
    if (err instanceof ApprovalForbiddenError) return { status: 403, body: { error: err.message } };
    if (err instanceof ApprovalValidationError) return { status: 400, body: { error: err.message } };
    return { status: 500, body: { error: fallback } };
  }

  async listWorkflows(authTenantId: Id): Promise<ApprovalHandlerResult> {
    const denied = CanonicalApprovalHandler.denied(authTenantId);
    if (denied) return denied;
    try {
      return { status: 200, body: await this.repo.listWorkflows(authTenantId as string) };
    } catch (err) {
      return CanonicalApprovalHandler.fromError(err, 'Failed to list approval workflows');
    }
  }

  async createWorkflow(authTenantId: Id, actorId: Id, input: any): Promise<ApprovalHandlerResult> {
    const denied = CanonicalApprovalHandler.denied(authTenantId, input, actorId ?? null);
    if (denied) return denied;
    try {
      const workflow = await this.repo.createWorkflow({
        tenantId: authTenantId as string,
        name: typeof input?.name === 'string' ? input.name : '',
        triggerEvent: typeof input?.triggerEvent === 'string' ? input.triggerEvent : '',
        config: input?.config,
        isActive: input?.isActive === undefined ? true : Boolean(input.isActive),
        createdBy: actorId as string,
      });
      return { status: 201, body: workflow };
    } catch (err) {
      return CanonicalApprovalHandler.fromError(err, 'Failed to create approval workflow');
    }
  }

  async updateWorkflow(authTenantId: Id, workflowId: string, input: any): Promise<ApprovalHandlerResult> {
    const denied = CanonicalApprovalHandler.denied(authTenantId, input);
    if (denied) return denied;
    try {
      return { status: 200, body: await this.repo.updateWorkflowConfig(authTenantId as string, workflowId, input?.config) };
    } catch (err) {
      return CanonicalApprovalHandler.fromError(err, 'Failed to update approval workflow');
    }
  }

  async setWorkflowActive(authTenantId: Id, workflowId: string, isActive: boolean): Promise<ApprovalHandlerResult> {
    const denied = CanonicalApprovalHandler.denied(authTenantId);
    if (denied) return denied;
    try {
      return { status: 200, body: await this.repo.setWorkflowActive(authTenantId as string, workflowId, isActive) };
    } catch (err) {
      return CanonicalApprovalHandler.fromError(err, 'Failed to update approval workflow');
    }
  }

  /** 201 with the request when an active workflow applies, else 200 {intercepted: false}. */
  async openRequest(authTenantId: Id, actorId: Id, input: any): Promise<ApprovalHandlerResult> {
    const denied = CanonicalApprovalHandler.denied(authTenantId, input, actorId ?? null);
    if (denied) return denied;
    const payload = input?.payload ?? {};
    try {
      const request = await this.repo.openRequest({
        tenantId: authTenantId as string,
        requesterId: actorId as string,
        triggerEvent: input?.triggerEvent,
        referenceType: input?.referenceType,
        referenceId: input?.referenceId,
        payload,
      });
      return request ? { status: 201, body: request } : { status: 200, body: { intercepted: false } };
    } catch (err) {
      return CanonicalApprovalHandler.fromError(err, 'Failed to open approval request');
    }
  }

  async listPending(authTenantId: Id): Promise<ApprovalHandlerResult> {
    const denied = CanonicalApprovalHandler.denied(authTenantId);
    if (denied) return denied;
    try {
      return { status: 200, body: await this.repo.listPending(authTenantId as string) };
    } catch (err) {
      return CanonicalApprovalHandler.fromError(err, 'Failed to list approval requests');
    }
  }

  async getRequest(authTenantId: Id, requestId: string): Promise<ApprovalHandlerResult> {
    const denied = CanonicalApprovalHandler.denied(authTenantId);
    if (denied) return denied;
    try {
      const request = await this.repo.getRequest(authTenantId as string, requestId);
      return request ? { status: 200, body: request } : { status: 404, body: { error: 'Approval request not found' } };
    } catch (err) {
      return CanonicalApprovalHandler.fromError(err, 'Failed to load approval request');
    }
  }

  /** `actorRoles` must come from the verified token; a role in the input is ignored. */
  async decide(
    authTenantId: Id,
    actorId: Id,
    actorRoles: readonly string[],
    requestId: string,
    input: any
  ): Promise<ApprovalHandlerResult> {
    const denied = CanonicalApprovalHandler.denied(authTenantId, input, actorId ?? null);
    if (denied) return denied;
    try {
      const request = await this.repo.decide({
        tenantId: authTenantId as string,
        requestId,
        deciderId: actorId as string,
        deciderRoles: actorRoles,
        decision: input?.decision,
        notes: typeof input?.notes === 'string' ? input.notes : null,
      });
      return { status: 200, body: request };
    } catch (err) {
      return CanonicalApprovalHandler.fromError(err, 'Failed to record approval decision');
    }
  }
}
