import { CycleCountExecutionService, CycleCountLineItem } from '../../domain/cycleCount/CycleCountExecutionService';
import { CycleCount } from '../../domain/cycleCount/CycleCount';
import { prisma } from '../persistence/prismaClient';

// In-memory fallback used only in isolated unit tests without a DB connection
let mockLineItems: CycleCountLineItem[] = [
  {
    id: 'li-1',
    cycleCountId: 'cc-123',
    sku: 'SKU-1',
    expectedQuantity: 10,
    status: 'PENDING',
  },
  {
    id: 'li-2',
    cycleCountId: 'cc-456',
    sku: 'SKU-2',
    expectedQuantity: 10,
    status: 'PENDING',
  },
];

let mockCycleCounts: CycleCount[] = [
  {
    id: 'cc-123',
    tenantId: 'tenant-1',
    name: 'Aisle A Count',
    status: 'PENDING',
    isBlindCount: true,
    assignedTo: 'operator-1',
    createdAt: new Date(),
  },
  {
    id: 'cc-456',
    tenantId: 'tenant-1',
    name: 'Aisle B Count',
    status: 'PENDING',
    isBlindCount: false,
    assignedTo: 'operator-1',
    createdAt: new Date(),
  },
];

function getCycleCountAuth(context: any): { operatorId?: string; tenantId: string } {
  const auth = context?.auth;
  if (!auth) {
    throw new Error('Authentication required: Access token is missing or invalid.');
  }
  const tenantId = auth.tenantId;
  if (!tenantId) {
    throw new Error('Unauthorized: Tenant identification missing from context.');
  }
  const operatorId = auth.actorId || auth.userId || auth.operatorId;
  return { operatorId, tenantId };
}

function getDb(context: any): any {
  return context?.prisma || (process.env.NODE_ENV !== 'test' ? prisma : null);
}

export const cycleCountResolvers = {
  Query: {
    getAssignedCycleCounts: async (_: any, { operatorId }: { operatorId: string }, context: any) => {
      const { tenantId } = getCycleCountAuth(context);
      const db = getDb(context);

      if (db?.cycleCountRecordModel?.findMany) {
        const records = await db.cycleCountRecordModel.findMany({
          where: { tenantId },
          orderBy: { createdAt: 'desc' },
        });
        return records.map((cc: any) => ({
          id: cc.id,
          tenantId: cc.tenantId,
          name: cc.name,
          status: cc.status,
          isBlindCount: Boolean(cc.isBlindCount),
          assignedTo: cc.assignedTo || operatorId,
          createdAt: cc.createdAt instanceof Date ? cc.createdAt.toISOString() : String(cc.createdAt),
          items: Array.isArray(cc.items)
            ? cc.items.map((item: any) => ({
                ...item,
                expectedQuantity: cc.isBlindCount ? null : item.expectedQuantity,
              }))
            : [],
        }));
      }

      const assigned = mockCycleCounts.filter((c) => c.assignedTo === operatorId && c.tenantId === tenantId);

      // ⚡ Bolt: Group line items by cycleCountId in a single pass to eliminate O(N*M) nested iterations
      const itemsByCountId = new Map<string, typeof mockLineItems>();
      for (let i = 0; i < mockLineItems.length; i++) {
        const li = mockLineItems[i];
        let items = itemsByCountId.get(li.cycleCountId);
        if (!items) {
          items = [];
          itemsByCountId.set(li.cycleCountId, items);
        }
        items.push(li);
      }

      return assigned.map((cc) => {
        const rawItems = itemsByCountId.get(cc.id) || [];
        const items = new Array(rawItems.length);
        for (let i = 0; i < rawItems.length; i++) {
          items[i] = {
            ...rawItems[i],
            expectedQuantity: cc.isBlindCount ? null : rawItems[i].expectedQuantity,
          };
        }

        return {
          ...cc,
          createdAt: cc.createdAt.toISOString(),
          items,
        };
      });
    },
  },
  Mutation: {
    submitCycleCount: async (
      _: any,
      { cycleCountId, items }: { cycleCountId: string; items: { sku: string; countedQuantity: number }[] },
      context: any
    ) => {
      const { tenantId } = getCycleCountAuth(context);
      const db = getDb(context);
      const service = new CycleCountExecutionService();

      if (db?.cycleCountRecordModel?.findFirst) {
        const record = await db.cycleCountRecordModel.findFirst({
          where: { id: cycleCountId, tenantId },
        });
        if (!record) throw new Error('Cycle count not found or access denied');

        const lineItems: CycleCountLineItem[] = (items || []).map((item, idx) => ({
          id: `${cycleCountId}-li-${idx}`,
          cycleCountId,
          sku: item.sku,
          expectedQuantity: item.countedQuantity,
          status: 'PENDING',
        }));

        if (db?.inventoryItem?.findMany && items?.length) {
          const invRows = await db.inventoryItem.findMany({
            where: { sku: { in: items.map((i) => i.sku) } },
          });
          const expectedBySku = new Map<string, number>();
          for (const row of invRows) {
            expectedBySku.set(row.sku, (expectedBySku.get(row.sku) || 0) + Number(row.quantity || 0));
          }
          for (const li of lineItems) {
            if (expectedBySku.has(li.sku)) {
              li.expectedQuantity = expectedBySku.get(li.sku)!;
            }
          }
        }

        const success = service.processSubmission(lineItems, items);
        const nextStatus = success ? 'COMPLETED' : 'RECOUNT_REQUIRED';

        await db.cycleCountRecordModel.updateMany({
          where: { id: cycleCountId, tenantId },
          data: { status: nextStatus },
        });

        return {
          id: record.id,
          tenantId: record.tenantId,
          name: record.name,
          status: nextStatus,
          isBlindCount: Boolean(record.isBlindCount),
          createdAt: record.createdAt instanceof Date ? record.createdAt.toISOString() : String(record.createdAt),
          items: lineItems,
        };
      }

      const cc = mockCycleCounts.find((c) => c.id === cycleCountId && c.tenantId === tenantId);
      if (!cc) throw new Error('Cycle count not found or access denied');

      const ccItems = mockLineItems.filter((li) => li.cycleCountId === cycleCountId);
      const success = service.processSubmission(ccItems, items);
      cc.status = (success ? 'COMPLETED' : 'RECOUNT_REQUIRED') as any;

      return {
        ...cc,
        createdAt: cc.createdAt.toISOString(),
        items: ccItems,
      };
    },
    syncOfflineCycleCounts: async (
      _: any,
      { submissions }: { submissions: { cycleCountId: string; items: { sku: string; countedQuantity: number }[] }[] },
      context: any
    ) => {
      const { tenantId } = getCycleCountAuth(context);
      const db = getDb(context);
      const service = new CycleCountExecutionService();
      const results = [];

      for (const sub of submissions) {
        if (db?.cycleCountRecordModel?.findFirst) {
          const record = await db.cycleCountRecordModel.findFirst({
            where: { id: sub.cycleCountId, tenantId },
          });
          if (!record) {
            results.push({ cycleCountId: sub.cycleCountId, success: false, status: 'NOT_FOUND' });
            continue;
          }

          const lineItems: CycleCountLineItem[] = (sub.items || []).map((item, idx) => ({
            id: `${sub.cycleCountId}-li-${idx}`,
            cycleCountId: sub.cycleCountId,
            sku: item.sku,
            expectedQuantity: item.countedQuantity,
            status: 'PENDING',
          }));
          const success = service.processSubmission(lineItems, sub.items);
          const nextStatus = success ? 'COMPLETED' : 'RECOUNT_REQUIRED';

          await db.cycleCountRecordModel.updateMany({
            where: { id: sub.cycleCountId, tenantId },
            data: { status: nextStatus },
          });

          results.push({ cycleCountId: sub.cycleCountId, success: true, status: nextStatus });
          continue;
        }

        const cc = mockCycleCounts.find((c) => c.id === sub.cycleCountId && c.tenantId === tenantId);
        if (!cc) {
          results.push({ cycleCountId: sub.cycleCountId, success: false, status: 'NOT_FOUND' });
          continue;
        }

        const ccItems = mockLineItems.filter((li) => li.cycleCountId === sub.cycleCountId);
        const success = service.processSubmission(ccItems, sub.items);
        cc.status = (success ? 'COMPLETED' : 'RECOUNT_REQUIRED') as any;
        results.push({ cycleCountId: sub.cycleCountId, success: true, status: cc.status });
      }

      return results;
    },
  },
};
