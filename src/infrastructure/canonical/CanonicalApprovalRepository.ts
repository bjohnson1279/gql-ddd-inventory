import crypto from 'crypto';
import { CanonicalPool, CanonicalQueryClient } from './CanonicalCatalogStockRepository';

const SCHEMA_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_SCHEMAS = new Set(['public', 'pg_catalog', 'information_schema']);
const OPERATORS = new Set(['>=', '>', '<=', '<', '==', '!=']);
const OPEN_STATUSES = new Set(['PENDING', 'ESCALATED']);
const DECISIONS: Record<string, 'APPROVED' | 'REJECTED'> = {
  APPROVE: 'APPROVED',
  APPROVED: 'APPROVED',
  REJECT: 'REJECTED',
  REJECTED: 'REJECTED',
};

const WORKFLOW_COLUMNS =
  'tenant_id, id, name, trigger_event, config, is_active, created_by, created_at, updated_at, version';
const REQUEST_COLUMNS =
  'tenant_id, id, workflow_id, trigger_event, reference_type, reference_id, requester_id, payload, ' +
  'steps, status, current_step, expires_at, created_at, updated_at, decided_at, version';

/** The request or workflow does not exist for the authenticated tenant (HTTP 404). */
export class ApprovalNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApprovalNotFoundError';
  }
}

/** The request is no longer open, the person already decided it, or a unique rule failed (HTTP 409). */
export class ApprovalConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApprovalConflictError';
  }
}

/** The requester tried to decide their own request, or the decider lacks the step's role (HTTP 403). */
export class ApprovalForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApprovalForbiddenError';
  }
}

/** Request input is invalid (HTTP 400). */
export class ApprovalValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApprovalValidationError';
  }
}

export interface ApprovalStep {
  approverRoles: string[];
  requiredCount: number;
  timeoutHours: number;
}

export interface ApprovalThreshold {
  field: string;
  operator: '>=' | '>' | '<=' | '<' | '==' | '!=';
  value: number;
}

export interface ApprovalConfig {
  thresholds: ApprovalThreshold[];
  steps: ApprovalStep[];
}

export interface CanonicalApprovalWorkflow {
  id: string;
  tenantId: string;
  name: string;
  triggerEvent: string;
  config: ApprovalConfig;
  isActive: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface CanonicalApprovalDecision {
  id: string;
  stepIndex: number;
  deciderId: string;
  decision: 'APPROVED' | 'REJECTED';
  notes: string | null;
  decidedAt: string;
}

export interface CanonicalApprovalRequest {
  id: string;
  tenantId: string;
  workflowId: string;
  triggerEvent: string;
  referenceType: string;
  referenceId: string;
  requesterId: string;
  payload: Record<string, any>;
  steps: ApprovalStep[];
  status: string;
  currentStep: number;
  totalSteps: number;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  decidedAt: string | null;
  version: number;
  decisions: CanonicalApprovalDecision[];
}

function toIso(v: unknown): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function toIsoOrNull(v: unknown): string | null {
  return v === null || v === undefined ? null : toIso(v);
}

function parseJson(v: unknown): any {
  return typeof v === 'string' ? JSON.parse(v) : v;
}

function isNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isUniqueViolation(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as any).code === '23505');
}

/** Validates and normalizes a workflow config (object or JSON string) to {thresholds, steps}. */
export function normalizeApprovalConfig(input: unknown): ApprovalConfig {
  let config: any = input;
  if (typeof config === 'string') {
    try {
      config = JSON.parse(config);
    } catch {
      throw new ApprovalValidationError('config must be a JSON object');
    }
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new ApprovalValidationError('config must be an object with steps');
  }
  if (!Array.isArray(config.steps) || config.steps.length === 0) {
    throw new ApprovalValidationError('Approval workflow must define at least one approval step.');
  }
  const steps: ApprovalStep[] = config.steps.map((step: any) => {
    const roles = step?.approverRoles;
    if (!Array.isArray(roles) || roles.length === 0 || !roles.every((r: unknown) => typeof r === 'string' && r.trim() !== '')) {
      throw new ApprovalValidationError('each step needs a nonempty approverRoles list');
    }
    const requiredCount = step.requiredCount ?? 1;
    const timeoutHours = step.timeoutHours ?? 0;
    if (!Number.isInteger(requiredCount) || requiredCount < 1) {
      throw new ApprovalValidationError('requiredCount must be a positive integer');
    }
    if (!isNumber(timeoutHours) || timeoutHours < 0) {
      throw new ApprovalValidationError('timeoutHours must be a nonnegative number');
    }
    return { approverRoles: roles.map((r: string) => r.trim()), requiredCount, timeoutHours };
  });
  const thresholdsIn = config.thresholds ?? [];
  if (!Array.isArray(thresholdsIn)) {
    throw new ApprovalValidationError('thresholds must be a list');
  }
  const thresholds: ApprovalThreshold[] = thresholdsIn.map((c: any) => {
    if (!c || typeof c.field !== 'string' || c.field.trim() === '' || !OPERATORS.has(c.operator) || !isNumber(c.value)) {
      throw new ApprovalValidationError(
        'each threshold needs a field, an operator (>=, >, <=, <, ==, !=) and a numeric value'
      );
    }
    return { field: c.field, operator: c.operator, value: c.value };
  });
  return { thresholds, steps };
}

/** All thresholds must hold (AND); no thresholds means every action needs approval. */
export function approvalThresholdsMet(config: ApprovalConfig, payload: Record<string, any>): boolean {
  return config.thresholds.every((c) => {
    const value = payload?.[c.field];
    if (!isNumber(value)) return false;
    switch (c.operator) {
      case '>=': return value >= c.value;
      case '>': return value > c.value;
      case '<=': return value <= c.value;
      case '<': return value < c.value;
      case '==': return value === c.value;
      case '!=': return value !== c.value;
      default: return false;
    }
  });
}

function normalizeRole(role: unknown): string {
  return typeof role === 'string' ? role.trim().toUpperCase() : '';
}

/**
 * True when any of the decider's roles is one of the step's approverRoles. Roles compare trimmed
 * and case-insensitively, so a token role `warehouse_manager` matches a step role
 * `WAREHOUSE_MANAGER`. No role is implicitly an approver, admin included: a step names every role
 * that may decide it.
 */
export function deciderHoldsStepRole(step: ApprovalStep | undefined, deciderRoles: readonly unknown[]): boolean {
  const allowed = new Set((step?.approverRoles ?? []).map(normalizeRole).filter(Boolean));
  return deciderRoles.some((r) => {
    const role = normalizeRole(r);
    return role !== '' && allowed.has(role);
  });
}

export function normalizeApprovalDecision(decision: unknown): 'APPROVED' | 'REJECTED' {
  const key = typeof decision === 'string' ? decision.trim().toUpperCase() : '';
  const out = DECISIONS[key];
  if (!out) throw new ApprovalValidationError('decision must be APPROVED or REJECTED');
  return out;
}

/**
 * Explicit `inventory.*` repository for migration 0006 (approval_workflows, approval_requests,
 * approval_decisions).
 *
 * Every call runs in one transaction with `inventory.tenant_id` set locally, so forced RLS scopes
 * reads and rejects writes for any other tenant. The tenant, requester and decider always come
 * from the caller's authenticated identity. Approval state lives only in these tables, so a
 * pending request survives a restart and is visible to every backend sharing the schema. A
 * request snapshots its workflow's steps when it opens.
 */
export class CanonicalApprovalRepository {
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

  private mapWorkflow(r: any): CanonicalApprovalWorkflow {
    return {
      id: String(r.id),
      tenantId: String(r.tenant_id),
      name: String(r.name),
      triggerEvent: String(r.trigger_event),
      config: parseJson(r.config),
      isActive: Boolean(r.is_active),
      createdBy: r.created_by === null || r.created_by === undefined ? null : String(r.created_by),
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
      version: Number(r.version),
    };
  }

  private mapRequest(r: any, decisions: CanonicalApprovalDecision[]): CanonicalApprovalRequest {
    const steps = parseJson(r.steps) as ApprovalStep[];
    return {
      id: String(r.id),
      tenantId: String(r.tenant_id),
      workflowId: String(r.workflow_id),
      triggerEvent: String(r.trigger_event),
      referenceType: String(r.reference_type),
      referenceId: String(r.reference_id),
      requesterId: String(r.requester_id),
      payload: parseJson(r.payload),
      steps,
      status: String(r.status),
      currentStep: Number(r.current_step),
      totalSteps: steps.length,
      expiresAt: toIsoOrNull(r.expires_at),
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
      decidedAt: toIsoOrNull(r.decided_at),
      version: Number(r.version),
      decisions,
    };
  }

  private async decisionsFor(
    client: CanonicalQueryClient,
    tenantId: string,
    requestIds: string[]
  ): Promise<Map<string, CanonicalApprovalDecision[]>> {
    const out = new Map<string, CanonicalApprovalDecision[]>(requestIds.map((id) => [id, []]));
    if (requestIds.length === 0) return out;
    const res = await client.query(
      `SELECT id, request_id, step_index, decider_id, decision, notes, decided_at
         FROM ${this.tbl('approval_decisions')}
        WHERE tenant_id = $1 AND request_id = ANY($2::varchar[])
        ORDER BY decided_at, step_index, id`,
      [tenantId, requestIds]
    );
    for (const r of res.rows) {
      out.get(String(r.request_id))?.push({
        id: String(r.id),
        stepIndex: Number(r.step_index),
        deciderId: String(r.decider_id),
        decision: r.decision,
        notes: r.notes === null || r.notes === undefined ? null : String(r.notes),
        decidedAt: toIso(r.decided_at),
      });
    }
    return out;
  }

  private async loadRequest(
    client: CanonicalQueryClient,
    tenantId: string,
    requestId: string,
    lock = false
  ): Promise<CanonicalApprovalRequest | null> {
    const res = await client.query(
      `SELECT ${REQUEST_COLUMNS} FROM ${this.tbl('approval_requests')}
        WHERE tenant_id = $1 AND id = $2${lock ? ' FOR UPDATE' : ''}`,
      [tenantId, requestId]
    );
    const row = res.rows[0];
    if (!row) return null;
    const decisions = await this.decisionsFor(client, tenantId, [requestId]);
    return this.mapRequest(row, decisions.get(requestId) ?? []);
  }

  async createWorkflow(params: {
    tenantId: string;
    name: string;
    triggerEvent: string;
    config: unknown;
    isActive?: boolean;
    createdBy?: string | null;
    id?: string;
  }): Promise<CanonicalApprovalWorkflow> {
    const name = (params.name ?? '').trim();
    const triggerEvent = (params.triggerEvent ?? '').trim();
    if (!name || !triggerEvent) {
      throw new ApprovalValidationError('name and triggerEvent are required');
    }
    const config = normalizeApprovalConfig(params.config);
    try {
      return await this.withTenantTx(params.tenantId, async (client) => {
        const res = await client.query(
          `INSERT INTO ${this.tbl('approval_workflows')}
             (tenant_id, id, name, trigger_event, config, is_active, created_by)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
           RETURNING ${WORKFLOW_COLUMNS}`,
          [
            params.tenantId,
            params.id ?? crypto.randomUUID(),
            name,
            triggerEvent,
            JSON.stringify(config),
            params.isActive ?? true,
            params.createdBy ?? null,
          ]
        );
        return this.mapWorkflow(res.rows[0]);
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ApprovalConflictError(`An active approval workflow already exists for ${triggerEvent}`);
      }
      throw err;
    }
  }

  async listWorkflows(tenantId: string): Promise<CanonicalApprovalWorkflow[]> {
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT ${WORKFLOW_COLUMNS} FROM ${this.tbl('approval_workflows')}
          WHERE tenant_id = $1 ORDER BY created_at DESC, id ASC`,
        [tenantId]
      );
      return res.rows.map((r) => this.mapWorkflow(r));
    });
  }

  /** Flips is_active for a workflow of this tenant; activating fails with 409 if another is active. */
  async setWorkflowActive(tenantId: string, workflowId: string, isActive: boolean): Promise<CanonicalApprovalWorkflow> {
    try {
      return await this.withTenantTx(tenantId, async (client) => {
        const res = await client.query(
          `UPDATE ${this.tbl('approval_workflows')}
              SET is_active = $3, updated_at = now(), version = version + 1
            WHERE tenant_id = $1 AND id = $2
            RETURNING ${WORKFLOW_COLUMNS}`,
          [tenantId, workflowId, isActive]
        );
        if (!res.rows[0]) throw new ApprovalNotFoundError('Workflow not found');
        return this.mapWorkflow(res.rows[0]);
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ApprovalConflictError('Another approval workflow is already active for this trigger');
      }
      throw err;
    }
  }

  /** Replaces a workflow's config. Requests already open keep the steps they snapshotted. */
  async updateWorkflowConfig(tenantId: string, workflowId: string, config: unknown): Promise<CanonicalApprovalWorkflow> {
    const normalized = normalizeApprovalConfig(config);
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `UPDATE ${this.tbl('approval_workflows')}
            SET config = $3::jsonb, updated_at = now(), version = version + 1
          WHERE tenant_id = $1 AND id = $2
          RETURNING ${WORKFLOW_COLUMNS}`,
        [tenantId, workflowId, JSON.stringify(normalized)]
      );
      if (!res.rows[0]) throw new ApprovalNotFoundError('Workflow not found');
      return this.mapWorkflow(res.rows[0]);
    });
  }

  /** Opens a request when the trigger's active workflow applies; returns null when it does not. */
  async openRequest(params: {
    tenantId: string;
    requesterId: string;
    triggerEvent: string;
    referenceType: string;
    referenceId: string;
    payload?: Record<string, any> | null;
  }): Promise<CanonicalApprovalRequest | null> {
    if (typeof params.requesterId !== 'string' || params.requesterId.trim() === '') {
      throw new ApprovalValidationError('an authenticated requester is required');
    }
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const triggerEvent = str(params.triggerEvent);
    const referenceType = str(params.referenceType);
    const referenceId = str(params.referenceId);
    if (!triggerEvent || !referenceType || !referenceId) {
      throw new ApprovalValidationError('triggerEvent, referenceType and referenceId are required');
    }
    const payload = params.payload ?? {};
    if (typeof payload !== 'object' || Array.isArray(payload)) {
      throw new ApprovalValidationError('payload must be an object');
    }
    try {
      return await this.withTenantTx(params.tenantId, async (client) => {
        const wf = await client.query(
          `SELECT ${WORKFLOW_COLUMNS} FROM ${this.tbl('approval_workflows')}
            WHERE tenant_id = $1 AND trigger_event = $2 AND is_active`,
          [params.tenantId, triggerEvent]
        );
        if (!wf.rows[0]) return null;
        const workflow = this.mapWorkflow(wf.rows[0]);
        if (!approvalThresholdsMet(workflow.config, payload)) return null;
        const steps = workflow.config.steps;
        const res = await client.query(
          `INSERT INTO ${this.tbl('approval_requests')}
             (tenant_id, id, workflow_id, trigger_event, reference_type, reference_id, requester_id,
              payload, steps, status, current_step, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, 'PENDING', 0,
                   CASE WHEN $10::double precision > 0 THEN now() + make_interval(secs => $10::double precision * 3600) END)
           RETURNING ${REQUEST_COLUMNS}`,
          [
            params.tenantId,
            crypto.randomUUID(),
            workflow.id,
            triggerEvent,
            referenceType,
            referenceId,
            params.requesterId,
            JSON.stringify(payload),
            JSON.stringify(steps),
            Number(steps[0]?.timeoutHours ?? 0),
          ]
        );
        return this.mapRequest(res.rows[0], []);
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ApprovalConflictError(`An approval request is already open for ${referenceType} ${referenceId}`);
      }
      throw err;
    }
  }

  async listPending(tenantId: string): Promise<CanonicalApprovalRequest[]> {
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT ${REQUEST_COLUMNS} FROM ${this.tbl('approval_requests')}
          WHERE tenant_id = $1 AND status IN ('PENDING', 'ESCALATED')
          ORDER BY created_at DESC, id ASC`,
        [tenantId]
      );
      const ids = res.rows.map((r) => String(r.id));
      const decisions = await this.decisionsFor(client, tenantId, ids);
      return res.rows.map((r) => this.mapRequest(r, decisions.get(String(r.id)) ?? []));
    });
  }

  async getRequest(tenantId: string, requestId: string): Promise<CanonicalApprovalRequest | null> {
    return this.withTenantTx(tenantId, (client) => this.loadRequest(client, tenantId, requestId));
  }

  /**
   * Records one person's decision on the current step and advances the request. A rejection
   * closes the request; an approval closes the step once it has requiredCount approvals, and the
   * request once its last step closes.
   *
   * `deciderRoles` are the roles on the decider's verified token. The decider must hold one of the
   * current step's approverRoles (403 otherwise). The check runs on the row locked FOR UPDATE, so
   * it is made against the step the decision is recorded on even when another decision advances
   * the request concurrently.
   */
  async decide(params: {
    tenantId: string;
    requestId: string;
    deciderId: string;
    deciderRoles: readonly string[];
    decision: unknown;
    notes?: string | null;
  }): Promise<CanonicalApprovalRequest> {
    const verdict = normalizeApprovalDecision(params.decision);
    if (typeof params.deciderId !== 'string' || params.deciderId.trim() === '') {
      throw new ApprovalValidationError('an authenticated decider is required');
    }
    try {
      return await this.withTenantTx(params.tenantId, async (client) => {
        const req = await this.loadRequest(client, params.tenantId, params.requestId, true);
        if (!req) throw new ApprovalNotFoundError('Approval request not found');
        if (!OPEN_STATUSES.has(req.status)) {
          throw new ApprovalConflictError(`Approval request is ${req.status}, not open`);
        }
        if (req.requesterId === params.deciderId) {
          throw new ApprovalForbiddenError('The requester cannot decide their own approval request');
        }
        if (req.decisions.some((d) => d.deciderId === params.deciderId)) {
          throw new ApprovalConflictError('You have already decided this approval request');
        }
        const stepIndex = req.currentStep;
        if (!deciderHoldsStepRole(req.steps[stepIndex], params.deciderRoles ?? [])) {
          const needed = (req.steps[stepIndex]?.approverRoles ?? []).join(', ');
          throw new ApprovalForbiddenError(
            `Step ${stepIndex + 1} of this approval request can only be decided by: ${needed}`
          );
        }

        await client.query(
          `INSERT INTO ${this.tbl('approval_decisions')}
             (tenant_id, id, request_id, step_index, decider_id, decision, notes)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [params.tenantId, crypto.randomUUID(), params.requestId, stepIndex, params.deciderId, verdict, params.notes ?? null]
        );

        let status = req.status;
        let nextStep = stepIndex;
        let timeout = 0;
        if (verdict === 'REJECTED') {
          status = 'REJECTED';
        } else {
          const approvals =
            1 + req.decisions.filter((d) => d.stepIndex === stepIndex && d.decision === 'APPROVED').length;
          if (approvals >= Number(req.steps[stepIndex]?.requiredCount ?? 1)) {
            if (stepIndex + 1 >= req.totalSteps) {
              status = 'APPROVED';
            } else {
              status = 'PENDING';
              nextStep = stepIndex + 1;
              timeout = Number(req.steps[nextStep]?.timeoutHours ?? 0);
            }
          }
        }
        const closed = status === 'APPROVED' || status === 'REJECTED';
        await client.query(
          `UPDATE ${this.tbl('approval_requests')}
              SET status = $3, current_step = $4,
                  decided_at = CASE WHEN $5::boolean THEN now() ELSE decided_at END,
                  expires_at = CASE WHEN $5::boolean THEN NULL
                                    WHEN $6::boolean THEN (CASE WHEN $7::double precision > 0
                                      THEN now() + make_interval(secs => $7::double precision * 3600) END)
                                    ELSE expires_at END,
                  updated_at = now(), version = version + 1
            WHERE tenant_id = $1 AND id = $2`,
          [params.tenantId, params.requestId, status, nextStep, closed, nextStep !== stepIndex, timeout]
        );
        const updated = await this.loadRequest(client, params.tenantId, params.requestId);
        if (!updated) throw new ApprovalNotFoundError('Approval request not found');
        return updated;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ApprovalConflictError('You have already decided this approval request');
      }
      throw err;
    }
  }
}
