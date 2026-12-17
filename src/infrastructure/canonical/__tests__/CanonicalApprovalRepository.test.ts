import {
  ApprovalConflictError,
  ApprovalForbiddenError,
  ApprovalValidationError,
  CanonicalApprovalRepository,
  approvalThresholdsMet,
  deciderHoldsStepRole,
  normalizeApprovalConfig,
  normalizeApprovalDecision,
} from '../CanonicalApprovalRepository';
import { CanonicalApprovalHandler, approvalsUseCanonicalStorage } from '../CanonicalApprovalHandler';
import { CanonicalPool, CanonicalQueryClient } from '../CanonicalCatalogStockRepository';

/**
 * SQL-shape and state-machine checks only. Real isolation under forced RLS, a NOBYPASSRLS role and
 * a process restart is proven by the parent repository's tests/harness/test_canonical_approvals.py
 * against PostgreSQL 16.
 */
function makeMockPool(responses: Array<{ rows?: any[]; error?: any }>) {
  let idx = 0;
  const calls: Array<{ sql: string; params?: any[] }> = [];
  const client: CanonicalQueryClient = {
    query: jest.fn(async (sql: string, params?: any[]) => {
      calls.push({ sql, params });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.includes('set_config')) {
        return { rows: [], rowCount: 0 };
      }
      const next = responses[idx++] || { rows: [] };
      if (next.error) throw next.error;
      return { rows: next.rows ?? [], rowCount: next.rows?.length ?? 0 };
    }),
    release: jest.fn(),
  };
  const pool: CanonicalPool = { connect: jest.fn(async () => client) };
  return { pool, calls };
}

const STEPS = [
  { approverRoles: ['MANAGER'], requiredCount: 1, timeoutHours: 24 },
  { approverRoles: ['FINANCE'], requiredCount: 1, timeoutHours: 0 },
];
const CONFIG = { thresholds: [{ field: 'totalValueCents', operator: '>=' as const, value: 100000 }], steps: STEPS };
const T = new Date('2026-12-14T00:00:00Z');

const workflowRow = () => ({
  tenant_id: 't1', id: 'wf-1', name: 'POs', trigger_event: 'po.place', config: CONFIG, is_active: true,
  created_by: 'u1', created_at: T, updated_at: T, version: 0,
});
const requestRow = (status = 'PENDING', step = 0) => ({
  tenant_id: 't1', id: 'ar-1', workflow_id: 'wf-1', trigger_event: 'po.place', reference_type: 'PurchaseOrder',
  reference_id: 'PO-1', requester_id: 'u-req', payload: { totalValueCents: 250000 }, steps: STEPS, status,
  current_step: step, expires_at: null, created_at: T, updated_at: T,
  decided_at: status === 'APPROVED' || status === 'REJECTED' ? T : null, version: 0,
});
const decisionRow = (decider = 'u-mgr', step = 0, decision = 'APPROVED') => ({
  id: `ad-${decider}`, request_id: 'ar-1', step_index: step, decider_id: decider, decision, notes: null, decided_at: T,
});

describe('approval config, thresholds and decisions', () => {
  test('normalizes config and rejects malformed ones', () => {
    expect(normalizeApprovalConfig('{"steps":[{"approverRoles":["M"]}]}')).toEqual({
      thresholds: [], steps: [{ approverRoles: ['M'], requiredCount: 1, timeoutHours: 0 }],
    });
    for (const bad of [{}, { steps: [] }, { steps: [{ approverRoles: [] }] }, { steps: [{ approverRoles: ['M'], requiredCount: 0 }] },
      { steps: STEPS, thresholds: [{ field: 'x', operator: '~', value: 1 }] }, 'not json']) {
      expect(() => normalizeApprovalConfig(bad)).toThrow(ApprovalValidationError);
    }
  });

  test('thresholds are ANDed and need numeric values', () => {
    expect(approvalThresholdsMet(CONFIG, { totalValueCents: 100000 })).toBe(true);
    expect(approvalThresholdsMet(CONFIG, { totalValueCents: 99999 })).toBe(false);
    expect(approvalThresholdsMet(CONFIG, { totalValueCents: '250000' })).toBe(false);
    expect(approvalThresholdsMet({ thresholds: [], steps: STEPS }, {})).toBe(true);
  });

  test('decisions accept APPROVE/REJECT aliases only', () => {
    expect(normalizeApprovalDecision('approve')).toBe('APPROVED');
    expect(normalizeApprovalDecision('REJECTED')).toBe('REJECTED');
    expect(() => normalizeApprovalDecision('MAYBE')).toThrow(ApprovalValidationError);
  });

  test('only an explicit STORAGE_MODE=canonical selects the shared tables', () => {
    expect(approvalsUseCanonicalStorage({ STORAGE_MODE: 'canonical' } as any)).toBe(true);
    expect(approvalsUseCanonicalStorage({ DATABASE_URL: 'postgresql://x/y' } as any)).toBe(false);
  });
});

describe('CanonicalApprovalRepository', () => {
  test('rejects reserved schemas and an empty tenant', async () => {
    const { pool } = makeMockPool([]);
    expect(() => new CanonicalApprovalRepository(pool, 'public')).toThrow();
    await expect(new CanonicalApprovalRepository(pool).listPending('')).rejects.toThrow(/tenantId/);
  });

  test('openRequest snapshots the steps, or skips below the threshold', async () => {
    const { pool, calls } = makeMockPool([{ rows: [workflowRow()] }, { rows: [requestRow()] }]);
    const repo = new CanonicalApprovalRepository(pool, 'inventory');
    const req = await repo.openRequest({
      tenantId: 't1', requesterId: 'u-req', triggerEvent: 'po.place', referenceType: 'PurchaseOrder',
      referenceId: 'PO-1', payload: { totalValueCents: 250000 },
    });
    expect(req).toMatchObject({ status: 'PENDING', totalSteps: 2, requesterId: 'u-req' });
    expect(calls.find((c) => c.sql.includes('set_config'))!.params).toEqual(['t1']);
    const insert = calls.find((c) => c.sql.includes('INSERT INTO "inventory"."approval_requests"'))!;
    expect(JSON.parse(insert.params![8])).toEqual(STEPS);
    expect(insert.params![9]).toBe(24);

    const below = makeMockPool([{ rows: [workflowRow()] }]);
    await expect(new CanonicalApprovalRepository(below.pool).openRequest({
      tenantId: 't1', requesterId: 'u-req', triggerEvent: 'po.place', referenceType: 'PurchaseOrder',
      referenceId: 'PO-2', payload: { totalValueCents: 5 },
    })).resolves.toBeNull();
    expect(below.calls.some((c) => c.sql.includes('INSERT'))).toBe(false);
  });

  test('a duplicate open request or active workflow maps to a conflict', async () => {
    const dup = { code: '23505' };
    const { pool } = makeMockPool([{ rows: [workflowRow()] }, { error: dup }]);
    await expect(new CanonicalApprovalRepository(pool).openRequest({
      tenantId: 't1', requesterId: 'u-req', triggerEvent: 'po.place', referenceType: 'PurchaseOrder',
      referenceId: 'PO-1', payload: { totalValueCents: 250000 },
    })).rejects.toBeInstanceOf(ApprovalConflictError);
    const wf = makeMockPool([{ error: dup }]);
    await expect(new CanonicalApprovalRepository(wf.pool).createWorkflow({
      tenantId: 't1', name: 'x', triggerEvent: 'po.place', config: CONFIG,
    })).rejects.toBeInstanceOf(ApprovalConflictError);
  });

  test('decide advances a step under a row lock, then closes on the last approval', async () => {
    const { pool, calls } = makeMockPool([
      { rows: [requestRow()] }, { rows: [] }, { rows: [] }, { rows: [] },
      { rows: [requestRow('PENDING', 1)] }, { rows: [decisionRow()] },
    ]);
    const repo = new CanonicalApprovalRepository(pool);
    const req = await repo.decide({ tenantId: 't1', requestId: 'ar-1', deciderId: 'u-mgr', deciderRoles: ['manager'], decision: 'APPROVE', notes: 'ok' });
    expect([req.status, req.currentStep, req.decisions.length]).toEqual(['PENDING', 1, 1]);
    expect(calls.find((c) => c.sql.includes('FROM "inventory"."approval_requests"'))!.sql).toContain('FOR UPDATE');
    const update = calls.find((c) => c.sql.includes('UPDATE "inventory"."approval_requests"'))!;
    expect(update.params!.slice(2, 6)).toEqual(['PENDING', 1, false, true]);

    const last = makeMockPool([
      { rows: [requestRow('PENDING', 1)] }, { rows: [decisionRow()] }, { rows: [] }, { rows: [] },
      { rows: [requestRow('APPROVED', 1)] }, { rows: [decisionRow(), decisionRow('u-fin', 1)] },
    ]);
    const done = await new CanonicalApprovalRepository(last.pool).decide({ tenantId: 't1', requestId: 'ar-1', deciderId: 'u-fin', deciderRoles: ['FINANCE'], decision: 'APPROVED' });
    expect(done.status).toBe('APPROVED');
    expect(last.calls.find((c) => c.sql.includes('UPDATE "inventory"."approval_requests"'))!.params!.slice(2, 5)).toEqual(['APPROVED', 1, true]);
  });

  test('decide refuses the requester, a repeat decider and a closed request', async () => {
    const self = makeMockPool([{ rows: [requestRow()] }, { rows: [] }]);
    await expect(new CanonicalApprovalRepository(self.pool).decide({ tenantId: 't1', requestId: 'ar-1', deciderId: 'u-req', deciderRoles: ['MANAGER'], decision: 'APPROVED' }))
      .rejects.toBeInstanceOf(ApprovalForbiddenError);
    const again = makeMockPool([{ rows: [requestRow('PENDING', 1)] }, { rows: [decisionRow()] }]);
    await expect(new CanonicalApprovalRepository(again.pool).decide({ tenantId: 't1', requestId: 'ar-1', deciderId: 'u-mgr', deciderRoles: ['MANAGER', 'FINANCE'], decision: 'APPROVED' }))
      .rejects.toBeInstanceOf(ApprovalConflictError);
    const closed = makeMockPool([{ rows: [requestRow('REJECTED')] }, { rows: [] }]);
    await expect(new CanonicalApprovalRepository(closed.pool).decide({ tenantId: 't1', requestId: 'ar-1', deciderId: 'u-fin', deciderRoles: ['FINANCE'], decision: 'APPROVED' }))
      .rejects.toBeInstanceOf(ApprovalConflictError);
  });

  test('decide refuses a decider who holds none of the current step roles, and writes nothing', async () => {
    for (const [roles, decision] of [[['FINANCE'], 'APPROVED'], [['admin'], 'REJECTED'], [[], 'APPROVED']] as const) {
      const { pool, calls } = makeMockPool([{ rows: [requestRow()] }, { rows: [] }]);
      const err = await new CanonicalApprovalRepository(pool)
        .decide({ tenantId: 't1', requestId: 'ar-1', deciderId: 'u-other', deciderRoles: roles, decision })
        .catch((e) => e);
      expect(err).toBeInstanceOf(ApprovalForbiddenError);
      expect(err.message).toContain('MANAGER');
      expect(calls.some((c) => c.sql.includes('INSERT INTO') || c.sql.includes('UPDATE "'))).toBe(false);
      expect(calls.map((c) => c.sql)).toContain('ROLLBACK');
    }
  });

  test('step roles match trimmed and case-insensitively, and only listed roles qualify', () => {
    const step = { approverRoles: ['WAREHOUSE_MANAGER', ' Finance '], requiredCount: 1, timeoutHours: 0 };
    expect(deciderHoldsStepRole(step, ['warehouse_manager'])).toBe(true);
    expect(deciderHoldsStepRole(step, ['viewer', 'FINANCE'])).toBe(true);
    expect(deciderHoldsStepRole(step, ['admin'])).toBe(false);
    expect(deciderHoldsStepRole(step, ['', 42 as any])).toBe(false);
    expect(deciderHoldsStepRole(undefined, ['admin'])).toBe(false);
  });
});

describe('CanonicalApprovalHandler', () => {
  test('maps tenant mismatch, missing subject and repository errors to HTTP statuses', async () => {
    const { pool } = makeMockPool([{ rows: [] }]);
    const handler = new CanonicalApprovalHandler(new CanonicalApprovalRepository(pool));
    expect((await handler.createWorkflow('t1', 'u1', { tenantId: 't2' })).status).toBe(403);
    expect((await handler.decide('t1', null, ['MANAGER'], 'ar-1', { decision: 'APPROVED' })).status).toBe(401);
    expect((await handler.listPending('')).status).toBe(401);
    expect((await handler.decide('t1', 'u1', ['MANAGER'], 'ar-1', { decision: 'MAYBE' })).status).toBe(400);
    expect((await handler.decide('t1', 'u1', ['MANAGER'], 'missing', { decision: 'APPROVED' })).status).toBe(404);

    const roleless = makeMockPool([{ rows: [requestRow()] }, { rows: [] }]);
    const out = await new CanonicalApprovalHandler(new CanonicalApprovalRepository(roleless.pool))
      .decide('t1', 'u-clerk', ['clerk'], 'ar-1', { decision: 'APPROVED', roles: ['MANAGER'] });
    expect(out.status).toBe(403);
  });
});
