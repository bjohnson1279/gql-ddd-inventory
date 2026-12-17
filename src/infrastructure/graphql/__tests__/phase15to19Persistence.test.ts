import { cycleCountResolvers } from '../cycleCountResolvers';
import { supplierPortalResolvers } from '../supplierPortalResolvers';
import { notificationResolvers } from '../notificationResolvers';
import { agingResolvers } from '../agingResolvers';
import { intercompanyResolvers } from '../intercompanyResolvers';
import { inventoryResolvers } from '../../../subgraphs/inventory/inventorySubgraph';

describe('GraphQL Phase 6.2 & 15-19 Prisma Persistence', () => {
  it('cycleCountResolvers queries and persists CycleCountRecordModel via context.prisma', async () => {
    const now = new Date('2026-12-01T00:00:00Z');
    const db = {
      cycleCountRecordModel: {
        findMany: jest.fn().mockResolvedValueOnce([
          { id: 'cc-db-1', tenantId: 't1', name: 'Zone A', status: 'PENDING', isBlindCount: true, createdAt: now, items: [{ sku: 'S1', expectedQuantity: 10 }] },
        ]),
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({ id: 'cc-db-1', tenantId: 't1', name: 'Zone A', status: 'PENDING', isBlindCount: true, createdAt: now })
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: 'cc-db-1', tenantId: 't1', name: 'Zone A', status: 'PENDING', isBlindCount: true, createdAt: now })
          .mockResolvedValueOnce(null),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      inventoryItem: {
        findMany: jest.fn().mockResolvedValueOnce([{ sku: 'S1', quantity: 10 }]),
      },
    };
    const ctx = { auth: { tenantId: 't1', actorId: 'op-1' }, prisma: db };

    const assigned = await cycleCountResolvers.Query.getAssignedCycleCounts(null, { operatorId: 'op-1' }, ctx);
    expect(assigned[0].id).toBe('cc-db-1');
    expect(assigned[0].items[0].expectedQuantity).toBeNull();

    const submitted = await cycleCountResolvers.Mutation.submitCycleCount(null, { cycleCountId: 'cc-db-1', items: [{ sku: 'S1', countedQuantity: 10 }] }, ctx);
    expect(submitted.status).toBe('COMPLETED');
    expect(db.cycleCountRecordModel.updateMany).toHaveBeenCalled();

    await expect(
      cycleCountResolvers.Mutation.submitCycleCount(null, { cycleCountId: 'missing', items: [] }, ctx)
    ).rejects.toThrow('Cycle count not found');

    const synced = await cycleCountResolvers.Mutation.syncOfflineCycleCounts(
      null,
      {
        submissions: [
          { cycleCountId: 'cc-db-1', items: [{ sku: 'S1', countedQuantity: 10 }] },
          { cycleCountId: 'missing', items: [] },
        ],
      },
      ctx
    );
    expect(synced).toEqual([
      { cycleCountId: 'cc-db-1', success: true, status: 'COMPLETED' },
      { cycleCountId: 'missing', success: false, status: 'NOT_FOUND' },
    ]);
  });

  it('supplierPortalResolvers persists POs, scorecards, and ASNs via context.prisma', async () => {
    const now = new Date('2026-12-01T00:00:00Z');
    const db = {
      purchaseOrder: {
        findMany: jest.fn().mockResolvedValueOnce([{ id: 'po-db-1', tenantId: 't1', supplierId: 'sup-1', status: 'ISSUED', createdAt: now }]),
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({ id: 'po-db-1', tenantId: 't1', supplierId: 'sup-1', status: 'ISSUED', createdAt: now })
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: 'po-db-1', tenantId: 't1', supplierId: 'sup-1', status: 'ACKNOWLEDGED', createdAt: now }),
        update: jest.fn().mockResolvedValueOnce({ id: 'po-db-1', tenantId: 't1', supplierId: 'sup-1', status: 'ACKNOWLEDGED', createdAt: now }),
      },
      supplierScorecard: {
        findFirst: jest.fn().mockResolvedValueOnce({ otifScore: 96.4, defectRate: 0.5 }),
      },
      supplierASN: {
        create: jest.fn().mockResolvedValueOnce({ id: 'asn-db-1', createdAt: now }),
      },
    };
    const ctx = { auth: { tenantId: 't1', supplierId: 'sup-1' }, prisma: db };

    const pos = await supplierPortalResolvers.Query.getSupplierPOs(null, null, ctx);
    expect(pos[0].id).toBe('po-db-1');

    const perf = await supplierPortalResolvers.Query.getSupplierPerformance(null, null, ctx);
    expect(perf.otifPercentage).toBe(96.4);

    const ack = await supplierPortalResolvers.Mutation.acknowledgePO(null, { poId: 'po-db-1', expectedDeliveryDate: now.toISOString() }, ctx);
    expect(ack.status).toBe('ACKNOWLEDGED');

    await expect(
      supplierPortalResolvers.Mutation.acknowledgePO(null, { poId: 'missing', expectedDeliveryDate: now.toISOString() }, ctx)
    ).rejects.toThrow('PO not found');

    const asn = await supplierPortalResolvers.Mutation.submitASN(
      null,
      { input: { poId: 'po-db-1', trackingNumber: 'TRK-1', estimatedDeliveryDate: now.toISOString(), items: [{ sku: 'S1', shippedQuantity: 5 }] } },
      ctx
    );
    expect(asn.id).toBe('asn-db-1');
    expect(db.supplierASN.create).toHaveBeenCalled();
  });

  it('notificationResolvers persists read, snooze, and escalate via context.prisma', async () => {
    const now = new Date('2026-12-01T00:00:00Z');
    const db = {
      notification: {
        count: jest.fn().mockResolvedValueOnce(4),
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({ id: 'n1', tenantId: 't1', title: 'Low', message: 'Low stock' })
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: 'n1', tenantId: 't1', title: 'Low', message: 'Low stock' })
          .mockResolvedValueOnce({ id: 'n1', tenantId: 't1', title: 'Low', message: 'Low stock' }),
        update: jest.fn().mockResolvedValue({}),
        create: jest.fn().mockResolvedValueOnce({ id: 'n-esc-1', message: 'Low stock', createdAt: now }),
      },
    };
    const ctx = { auth: { tenantId: 't1', userId: 'u1' }, prisma: db };

    expect(await notificationResolvers.Query.unreadNotificationCount(null, { userId: 'u1' }, ctx)).toBe(4);
    expect(await notificationResolvers.Mutation.markNotificationRead(null, { notificationId: 'n1', userId: 'u1' }, ctx)).toBe(true);
    await expect(
      notificationResolvers.Mutation.markNotificationRead(null, { notificationId: 'missing', userId: 'u1' }, ctx)
    ).rejects.toThrow('Notification not found');
    expect(await notificationResolvers.Mutation.snoozeNotification(null, { notificationId: 'n1', userId: 'u1', hours: 3 }, ctx)).toBe(true);
    const esc = await notificationResolvers.Mutation.escalateNotification(null, { notificationId: 'n1', userId: 'u1', targetManagerId: 'mgr-1' }, ctx);
    expect(esc?.id).toBe('n-esc-1');
  });

  it('agingResolvers and intercompanyResolvers query Prisma cost layers, ledger entries, and stock transfers', async () => {
    const oldDate = new Date(Date.now() - 210 * 86400 * 1000);
    const agingDb = {
      inventoryCostLayer: {
        findMany: jest.fn().mockResolvedValueOnce([{ remainingQuantity: 30, unitCostCents: 500, receivedAt: oldDate }]),
      },
      ledgerEntry: { findMany: jest.fn() },
    };
    const aging = await agingResolvers.Query.analyzeAging(null, { sku: 'SKU-1', locationId: 'WH-1', tenantId: 't1' }, { prisma: agingDb });
    expect(aging.currentQuantity).toBe(30);
    expect(aging.lockedCapitalCents).toBe(15000);

    const ledgerOnlyDb = {
      inventoryCostLayer: { findMany: jest.fn().mockResolvedValueOnce([]) },
      ledgerEntry: { findMany: jest.fn().mockResolvedValueOnce([{ quantity: 12, occurredAt: oldDate }]) },
    };
    const agingLedger = await agingResolvers.Query.analyzeAging(null, { sku: 'SKU-2', locationId: 'WH-1', tenantId: 't1' }, { prisma: ledgerOnlyDb });
    expect(agingLedger.currentQuantity).toBe(12);

    const icDb = {
      stockTransfer: {
        findMany: jest.fn().mockResolvedValueOnce([
          { id: 'tr-db-1', sourceLocationId: 'E1', destinationLocationId: 'E2', items: [{ variantId: 'SKU-1', quantity: 5 }] },
        ]),
      },
    };
    const rev = await intercompanyResolvers.Query.intercompanyConsolidatedRevenue(null, { tenantId: 't1' }, { prisma: icDb });
    expect(typeof rev).toBe('number');
  });

  it('inventorySubgraph queries prisma.inventoryItem for stockLevels, stockLevel, and __resolveReference', async () => {
    const db = {
      inventoryItem: {
        findMany: jest.fn().mockResolvedValueOnce([
          { id: 'inv-1', sku: 'SKU-1', quantity: 42, locationId: 'WH-1', binLocation: 'B1' },
        ]),
        findUnique: jest
          .fn()
          .mockResolvedValueOnce({ id: 'inv-1', sku: 'SKU-1', quantity: 42, locationId: 'WH-1' })
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: 'inv-1', sku: 'SKU-1', quantity: 42, locationId: 'WH-1' }),
      },
    };
    const ctx = { prisma: db };

    const all = await inventoryResolvers.Query.stockLevels(null, null, ctx);
    expect(all).toEqual([{ id: 'inv-1', sku: 'SKU-1', quantity: 42, warehouseId: 'WH-1', binLocation: 'B1' }]);

    const one = await inventoryResolvers.Query.stockLevel(null, { id: 'inv-1' }, ctx);
    expect(one?.sku).toBe('SKU-1');
    expect(await inventoryResolvers.Query.stockLevel(null, { id: 'missing' }, ctx)).toBeNull();

    const ref = await inventoryResolvers.StockLevel.__resolveReference({ id: 'inv-1' }, ctx);
    expect(ref?.quantity).toBe(42);
  });
});
