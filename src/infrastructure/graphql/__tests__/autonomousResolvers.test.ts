import {
  autonomousResolvers,
  AutonomousSchedulerWorker,
  resetAutonomousFallbackLogs,
} from '../autonomousResolvers';

describe('GraphQL Autonomous Inventory Worker & Resolvers (6.6)', () => {
  beforeEach(() => {
    resetAutonomousFallbackLogs();
  });

  test('AutonomousSchedulerWorker starts, ticks, and stops cleanly', async () => {
    const worker = new AutonomousSchedulerWorker();
    let ticks = 0;
    expect(worker.isRunning).toBe(false);
    worker.start(10, async () => {
      ticks += 1;
      if (ticks === 1) throw new Error('transient');
    });
    worker.start(10, async () => {}); // idempotent
    expect(worker.isRunning).toBe(true);
    await new Promise((r) => setTimeout(r, 45));
    worker.stop();
    expect(worker.isRunning).toBe(false);
    expect(ticks).toBeGreaterThanOrEqual(1);
  });

  test('enforces auth, validates mode/status, and runs approve/reject lifecycle', async () => {
    await expect(autonomousResolvers.Query.autonomousLogs(null, {}, {})).rejects.toThrow(/Authentication required/);

    const ctx = { user: { tenantId: 'tenant-alpha' } };
    await expect(autonomousResolvers.Query.autonomousLogs(null, { status: 'BOGUS' }, ctx)).rejects.toThrow(
      /Unsupported status/
    );
    await expect(
      autonomousResolvers.Mutation.runAutonomousCycle(null, { items: [], mode: 'BOGUS' }, ctx)
    ).rejects.toThrow(/Unsupported autonomous mode/);

    const sampleItem = {
      sku: 'SKU-LOW',
      name: 'Widget',
      currentStock: 2,
      safetyStock: 10,
      avgDailySales: 5,
      supplierLeadTimeDays: 4,
      unitCost: 12.5,
      supplierId: 'sup-1',
    };

    const run = await autonomousResolvers.Mutation.runAutonomousCycle(
      null,
      { items: [sampleItem], mode: 'HUMAN_IN_THE_LOOP' },
      ctx
    );
    expect(run.runCount).toBe(1);
    const id1 = run.logs[0].id;
    expect(run.logs[0].status).toBe('PENDING_APPROVAL');

    const runAuto = await autonomousResolvers.Mutation.runAutonomousCycle(
      null,
      { items: [sampleItem], mode: 'FULLY_AUTONOMOUS' },
      ctx
    );
    expect(runAuto.logs[0].status).toBe('EXECUTED');

    expect(await autonomousResolvers.Query.autonomousLogs(null, {}, ctx)).toHaveLength(2);
    expect(await autonomousResolvers.Query.autonomousLogs(null, { status: 'PENDING_APPROVAL' }, ctx)).toHaveLength(1);

    const approved = await autonomousResolvers.Mutation.approveAutonomousLog(null, { id: id1 }, ctx);
    expect(approved.status).toBe('EXECUTED');
    await expect(autonomousResolvers.Mutation.approveAutonomousLog(null, { id: id1 }, ctx)).rejects.toThrow(/already/);
    await expect(autonomousResolvers.Mutation.approveAutonomousLog(null, { id: 'missing' }, ctx)).rejects.toThrow(
      /not found/
    );

    const run2 = await autonomousResolvers.Mutation.runAutonomousCycle(
      null,
      { items: [sampleItem], mode: 'HUMAN_IN_THE_LOOP' },
      ctx
    );
    const id2 = run2.logs[0].id;
    const rejected = await autonomousResolvers.Mutation.rejectAutonomousLog(null, { id: id2 }, ctx);
    expect(rejected.status).toBe('REJECTED');
    await expect(autonomousResolvers.Mutation.rejectAutonomousLog(null, { id: id2 }, ctx)).rejects.toThrow(/already/);
    await expect(autonomousResolvers.Mutation.rejectAutonomousLog(null, { id: 'missing' }, ctx)).rejects.toThrow(
      /not found/
    );
  });

  test('persists and queries logs via context.prisma', async () => {
    const row = {
      id: 'auto-db-1',
      tenant_id: 'tenant-alpha',
      sku: 'SKU-DB',
      action: 'AUTO_REORDER',
      quantity: 20,
      mode: 'HUMAN_IN_THE_LOOP',
      status: 'PENDING_APPROVAL',
      trigger_source: 'MANUAL',
      created_at: '2026-12-08T00:00:00.000Z',
      decided_at: null,
    };
    const prisma = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(1),
      $queryRawUnsafe: jest
        .fn()
        .mockResolvedValueOnce([row])
        .mockResolvedValueOnce([row])
        .mockResolvedValueOnce([row]),
    };
    const ctx = { tenantId: 'tenant-alpha', prisma };

    expect(await autonomousResolvers.Query.autonomousLogs(null, {}, ctx)).toHaveLength(1);
    expect(await autonomousResolvers.Query.autonomousLogs(null, { status: 'PENDING_APPROVAL' }, ctx)).toHaveLength(1);
    const approved = await autonomousResolvers.Mutation.approveAutonomousLog(null, { id: 'auto-db-1' }, ctx);
    expect(approved.status).toBe('EXECUTED');
  });
});
