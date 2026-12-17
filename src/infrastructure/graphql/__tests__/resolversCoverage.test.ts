const mockPrisma: any = {
  notification: { findMany: jest.fn() },
  outboxEvent: {
    groupBy: jest.fn(),
    findMany: jest.fn(),
    findUnique: jest.fn(),
    update: jest.fn(),
  },
  webhookSubscription: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
  webhookDelivery: { findMany: jest.fn() },
  auditDiscrepancy: { findMany: jest.fn() },
  cycleCountRecordModel: {
    findMany: jest.fn(),
    create: jest.fn(),
    updateMany: jest.fn(),
  },
  complianceLedgerModel: { findMany: jest.fn() },
  warehouseLocation: { findMany: jest.fn() },
  inventoryItem: {
    findMany: jest.fn(),
    updateMany: jest.fn(),
  },
  lotBatch: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
  },
  inventoryCostLayer: { findMany: jest.fn() },
  shipment: { findMany: jest.fn() },
  user: {
    findFirst: jest.fn(),
    create: jest.fn(),
  },
  role: {
    findUnique: jest.fn(),
    create: jest.fn(),
  },
  userRole: {
    create: jest.fn(),
    deleteMany: jest.fn(),
  },
};

jest.mock('../../persistence/prismaClient', () => ({
  prisma: mockPrisma,
  pool: { end: jest.fn() },
}));

jest.mock('../../utils/security', () => ({
  hashPassword: jest.fn((p: string) => `hashed:${p}`),
  verifyPassword: jest.fn(() => true),
  encryptString: jest.fn((s: string) => `enc:${s}`),
  decryptString: jest.fn((s: string) => s.replace(/^enc:/, '')),
}));

jest.mock('../pubsub', () => ({
  pubsub: {
    asyncIterator: jest.fn((topic: string) => ({ topic })),
    publish: jest.fn(),
  },
}));

import { resolvers } from '../resolvers';
import { computeComplianceHash } from '../conformanceHelpers';

const adminCtx: any = {
  auth: {
    tenantId: 'tenant-1',
    actorId: 'actor-1',
    role: 'admin',
    roles: ['admin'],
    permissions: ['*:*'],
  },
  prisma: mockPrisma,
};

describe('GraphQL resolvers coverage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('Field resolvers', () => {
    it('Product.variants uses loader when present and falls back to parent.variants', async () => {
      const loader = { load: jest.fn().mockResolvedValue([{ id: 'v1' }]) };
      expect(await resolvers.Product.variants({ id: 'p1' }, {}, { loaders: { productVariants: loader } } as any)).toEqual([{ id: 'v1' }]);
      expect(await resolvers.Product.variants({ id: 'p1', variants: [{ id: 'v2' }] }, {}, {} as any)).toEqual([{ id: 'v2' }]);
      expect(await resolvers.Product.variants({ id: 'p1' }, {}, {} as any)).toEqual([]);
    });

    it('ProductVariant.costLayers and externalMappings use loaders or return empty', async () => {
      const costLoader = { load: jest.fn().mockResolvedValue([{ id: 'cl1' }]) };
      const extLoader = { load: jest.fn().mockResolvedValue([{ id: 'em1' }]) };
      expect(await resolvers.ProductVariant.costLayers({ id: 'v1' }, {}, { loaders: { costLayers: costLoader } } as any)).toEqual([{ id: 'cl1' }]);
      expect(await resolvers.ProductVariant.costLayers({ id: 'v1' }, {}, {} as any)).toEqual([]);
      expect(await resolvers.ProductVariant.externalMappings({ id: 'v1' }, {}, { loaders: { externalMappings: extLoader } } as any)).toEqual([{ id: 'em1' }]);
      expect(await resolvers.ProductVariant.externalMappings({ id: 'v1' }, {}, {} as any)).toEqual([]);
    });

    it('Kit.components uses loader or falls back to parent.components', async () => {
      const kitLoader = { load: jest.fn().mockResolvedValue([{ id: 'c1' }]) };
      expect(await resolvers.Kit.components({ id: 'k1' }, {}, { loaders: { kitComponents: kitLoader } } as any)).toEqual([{ id: 'c1' }]);
      expect(await resolvers.Kit.components({ id: 'k1', components: [{ id: 'c2' }] }, {}, {} as any)).toEqual([{ id: 'c2' }]);
      expect(await resolvers.Kit.components({ id: 'k1' }, {}, {} as any)).toEqual([]);
    });
  });

  describe('Auth and permission enforcement', () => {
    it('rejects cross-tenant access and insufficient role on protected queries/subscriptions', async () => {
      await expect(
        resolvers.Query.rfidTags(null, { tenantId: 'other-tenant' }, adminCtx)
      ).rejects.toThrow('Cross-tenant access');

      const viewerCtx: any = {
        auth: { tenantId: 'tenant-1', actorId: 'u1', role: 'viewer', roles: ['viewer'], permissions: [] },
      };
      await expect(
        resolvers.Mutation.deleteWebhookSubscription(null, { id: 'ws-1' }, viewerCtx)
      ).rejects.toThrow('Forbidden');

      expect(() =>
        resolvers.Subscription.webhookDeliveryFailed.subscribe(null, { tenantId: 'tenant-1' }, viewerCtx)
      ).toThrow('Forbidden');
    });
  });

  describe('Analytics, shipping, lot, and stub queries', () => {
    it('calculateShippingRates handles FEDEX and non-FEDEX carriers', async () => {
      const fedex = await resolvers.Query.calculateShippingRates(null, { input: { carrier: 'FEDEX', weightKg: 2 } });
      expect(fedex[0].estimatedDeliveryDays).toBe(2);
      expect(fedex[0].serviceLevel).toBe('GROUND');

      const ups = await resolvers.Query.calculateShippingRates(null, { input: { carrier: 'UPS', serviceLevel: 'EXPRESS', weightKg: 3 } });
      expect(ups[0].estimatedDeliveryDays).toBe(3);
      expect(ups[0].serviceLevel).toBe('EXPRESS');
    });

    it('returns scorecard, copilot, ESG, stub ASN/notifications/aging reports', async () => {
      const scorecard = await resolvers.Query.getSupplierOTIFScorecard(null, { supplierId: 'sup-1' });
      expect(scorecard.supplierId).toBe('sup-1');

      const copilot = await resolvers.Query.queryCopilot(null, { query: 'stockout risk' });
      expect(copilot.intent).toBe('INVENTORY_METRICS_QUERY');

      const esg = await resolvers.Query.getEsgEmissionsReport(null, { tenantId: 'tenant-1' });
      expect(esg.tenantId).toBe('tenant-1');

      expect(await resolvers.Query.getSupplierASNs(null, { tenantId: 'tenant-1', supplierId: 'sup-1' })).toEqual([]);
      expect(await resolvers.Query.getNotifications(null, { tenantId: 'tenant-1', userId: 'u1' })).toEqual([]);
      const aging = await resolvers.Query.generateAgingReport(null, { tenantId: 'tenant-1' });
      expect(aging.buckets).toEqual([]);
    });

    it('getLotBatches and getLotTraceability map prisma records', async () => {
      const now = new Date('2026-01-10T00:00:00Z');
      mockPrisma.lotBatch.findMany.mockResolvedValueOnce([
        {
          id: 'lot-1',
          tenantId: 'tenant-1',
          lotNumber: 'LOT-1',
          variantId: 'var-1',
          status: 'ACTIVE',
          manufacturedDate: now,
          expirationDate: now,
          supplierId: 'sup-1',
          quarantinedAt: now,
          quarantineReason: 'check',
          recalledAt: now,
          createdAt: now,
        },
        {
          id: 'lot-2',
          tenantId: 'tenant-1',
          lotNumber: 'LOT-2',
          variantId: 'var-1',
          status: 'ACTIVE',
          manufacturedDate: null,
          expirationDate: null,
          supplierId: null,
          quarantinedAt: null,
          quarantineReason: null,
          recalledAt: null,
          createdAt: now,
        },
      ]);
      const batches = await resolvers.Query.getLotBatches(null, { variantId: 'var-1' }, adminCtx);
      expect(batches).toHaveLength(2);
      expect(batches[0].manufacturedDate).toBe(now.toISOString());
      expect(batches[1].manufacturedDate).toBeNull();

      mockPrisma.lotBatch.findUnique.mockResolvedValueOnce(null);
      mockPrisma.inventoryCostLayer.findMany.mockResolvedValueOnce([
        { id: 'cl-1', consumedQuantity: 2, initialQuantity: 10 },
      ]);
      mockPrisma.shipment.findMany.mockResolvedValueOnce([
        { id: 'sh-1', destinationAddress: 'NYC', quantity: 2 },
      ]);
      const trace = await resolvers.Query.getLotTraceability(null, { lotNumber: 'LOT-1', variantId: 'var-1' }, adminCtx);
      expect(trace).toBeDefined();
    });
  });

  describe('Notifications, outbox, webhooks, audit, cycle counts, slotting', () => {
    it('notifications maps rows and wraps errors', async () => {
      const now = new Date('2026-01-10T00:00:00Z');
      mockPrisma.notification.findMany.mockResolvedValueOnce([
        { id: 'n1', tenantId: 'tenant-1', title: 'Alert', message: 'Low', type: 'INFO', isRead: false, createdAt: now },
      ]);
      const list = await resolvers.Query.notifications(null, { tenantId: 'tenant-1' }, adminCtx);
      expect(list[0].createdAt).toBe(now.toISOString());

      mockPrisma.notification.findMany.mockRejectedValueOnce(new Error('DB err'));
      await expect(resolvers.Query.notifications(null, { tenantId: 'tenant-1' }, adminCtx)).rejects.toThrow('DB err');
    });

    it('outboxStats, deadLetterEvents, webhookSubscriptions, webhookDeliveries, auditDiscrepancies', async () => {
      const now = new Date('2026-01-10T00:00:00Z');
      mockPrisma.outboxEvent.groupBy.mockResolvedValueOnce([
        { status: 'Pending', _count: { _all: 2 } },
        { status: 'Processing', _count: { _all: 1 } },
        { status: 'Processed', _count: { _all: 5 } },
        { status: 'Failed', _count: { _all: 3 } },
      ]);
      const stats = await resolvers.Query.outboxStats(null, {}, adminCtx);
      expect(stats).toEqual({ pending: 2, processing: 1, processed: 5, failed: 3, total: 11 });

      mockPrisma.outboxEvent.findMany.mockResolvedValueOnce([
        { id: 'e1', eventType: 'X', payload: '{}', status: 'Failed', attempts: 3, lastError: 'boom', createdAt: now, processedAt: now, nextAttemptAt: now },
        { id: 'e2', eventType: 'Y', payload: '{}', status: 'Failed', attempts: 1, lastError: null, createdAt: now, processedAt: null, nextAttemptAt: now },
      ]);
      const dlq = await resolvers.Query.deadLetterEvents(null, { limit: 10 }, adminCtx);
      expect(dlq).toHaveLength(2);
      expect(dlq[1].processedAt).toBeNull();

      mockPrisma.webhookSubscription.findMany.mockResolvedValueOnce([
        { id: 'ws-1', tenantId: 'tenant-1', targetUrl: 'https://example.com', secret: 'enc:mysecret', eventTypes: ['A'], isActive: true },
      ]);
      const subs = await resolvers.Query.webhookSubscriptions(null, {}, adminCtx);
      expect(subs[0].secret).toBe('mysecret');

      mockPrisma.webhookDelivery.findMany.mockResolvedValueOnce([
        { id: 'wd-1', tenantId: 'tenant-1', subscriptionId: 'ws-1', eventType: 'A', payload: '{}', status: 'FAILED', attempts: 2, lastError: 'err', nextAttemptAt: now, processedAt: now, createdAt: now },
        { id: 'wd-2', tenantId: 'tenant-1', subscriptionId: 'ws-1', eventType: 'A', payload: '{}', status: 'PENDING', attempts: 0, lastError: null, nextAttemptAt: now, processedAt: null, createdAt: now },
      ]);
      const delivs = await resolvers.Query.webhookDeliveries(null, {}, adminCtx);
      expect(delivs).toHaveLength(2);

      mockPrisma.auditDiscrepancy.findMany.mockResolvedValueOnce([
        { id: 'ad-1', tenantId: 'tenant-1', type: 'DRIFT', referenceId: 'r1', externalRefId: 'ext-1', description: 'desc', status: 'OPEN', occurredAt: now, resolvedAt: now, resolutionNotes: 'ok' },
        { id: 'ad-2', tenantId: 'tenant-1', type: 'DRIFT', referenceId: 'r2', externalRefId: null, description: 'desc2', status: 'OPEN', occurredAt: now, resolvedAt: null, resolutionNotes: null },
      ]);
      const disc = await resolvers.Query.auditDiscrepancies(null, { tenantId: 'tenant-1', status: 'OPEN' }, adminCtx);
      expect(disc).toHaveLength(2);
    });

    it('complianceLedger, verifyComplianceLedger, reconstructState, replayAudit', async () => {
      const t1 = new Date('2026-01-01T00:00:00Z');
      const t2 = new Date('2026-01-02T00:00:00Z');
      const prev0 = '0'.repeat(64);
      const p1 = JSON.stringify({ sku: 'SKU-1', locationId: 'WH-1', quantity: 10, operation: 'receive' });
      const h1 = computeComplianceHash('tenant-1', 1, 'StockReceived', t1.toISOString(), prev0, p1);
      const p2 = JSON.stringify({ sku: 'SKU-1', locationId: 'WH-1', quantity: 3, operation: 'dispatch' });
      const h2 = computeComplianceHash('tenant-1', 2, 'StockDispatched', t2.toISOString(), h1, p2);

      const validEntries = [
        { id: 'c1', tenantId: 'tenant-1', sequenceNumber: 1, eventType: 'StockReceived', timestamp: t1, hash: h1, previousHash: prev0, payload: p1 },
        { id: 'c2', tenantId: 'tenant-1', sequenceNumber: 2, eventType: 'StockDispatched', timestamp: t2, hash: h2, previousHash: h1, payload: p2 },
      ];

      mockPrisma.complianceLedgerModel.findMany.mockResolvedValueOnce(validEntries);
      const ledger = await resolvers.Query.complianceLedger(null, { tenantId: 'tenant-1' }, adminCtx);
      expect(ledger).toHaveLength(2);

      mockPrisma.complianceLedgerModel.findMany.mockResolvedValueOnce(validEntries);
      expect(await resolvers.Query.verifyComplianceLedger(null, { tenantId: 'tenant-1' }, adminCtx)).toEqual({
        isValid: true,
        failedSequenceNumber: null,
        reason: null,
      });

      mockPrisma.complianceLedgerModel.findMany.mockResolvedValueOnce([
        { ...validEntries[0], previousHash: 'bad-prev' },
      ]);
      const brokenPrev = await resolvers.Query.verifyComplianceLedger(null, { tenantId: 'tenant-1' }, adminCtx);
      expect(brokenPrev.isValid).toBe(false);

      mockPrisma.complianceLedgerModel.findMany.mockResolvedValueOnce([
        { ...validEntries[0], hash: 'tampered-hash' },
      ]);
      const tampered = await resolvers.Query.verifyComplianceLedger(null, { tenantId: 'tenant-1' }, adminCtx);
      expect(tampered.isValid).toBe(false);

      mockPrisma.complianceLedgerModel.findMany.mockResolvedValueOnce([
        ...validEntries,
        { id: 'c3', tenantId: 'tenant-1', sequenceNumber: 3, eventType: 'BadJson', timestamp: t2, hash: 'x', previousHash: h2, payload: '{invalid' },
        { id: 'c4', tenantId: 'tenant-1', sequenceNumber: 4, eventType: 'NoSku', timestamp: t2, hash: 'y', previousHash: 'x', payload: '{}' },
      ]);
      const state = await resolvers.Query.reconstructState(null, { tenantId: 'tenant-1', timestamp: '2026-01-03T00:00:00Z' }, adminCtx);
      expect(state.stockLevels).toEqual([{ sku: 'SKU-1', locationId: 'WH-1', quantity: 7 }]);

      mockPrisma.complianceLedgerModel.findMany.mockResolvedValueOnce(validEntries);
      const replayed = await resolvers.Query.replayAudit(null, { tenantId: 'tenant-1', upToTimestamp: '2026-01-01T12:00:00Z' }, adminCtx);
      expect(replayed).toHaveLength(1);
    });

    it('slottingSuggestions suggests closer aisle locations', async () => {
      mockPrisma.warehouseLocation.findMany.mockResolvedValueOnce([
        { id: 'loc-1', warehouseId: 'WH-1', aisle: '01' },
        { id: 'loc-2', warehouseId: 'WH-1', aisle: '02' },
        { id: 'loc-9', warehouseId: 'WH-1', aisle: '09' },
      ]);
      mockPrisma.inventoryItem.findMany.mockResolvedValueOnce([
        { sku: 'SKU-A', locationId: 'loc-9', quantity: 5 },
        { sku: 'SKU-B', locationId: 'loc-missing', quantity: 2 },
      ]);
      const suggestions = await resolvers.Query.slottingSuggestions(null, {}, adminCtx);
      expect(suggestions).toHaveLength(1);
      expect(suggestions[0].recommendedLocationId).toBe('loc-1');
    });

    it('getCycleCounts, startCycleCount, submitCycleCount, rfidTags, assignRfidTag, cacheStats, clearCache', async () => {
      const now = new Date('2026-01-10T00:00:00Z');
      mockPrisma.cycleCountRecordModel.findMany.mockResolvedValueOnce([
        { id: 'cc-1', tenantId: 'tenant-1', name: 'Q1', status: 'PENDING', abcClassification: 'A', zone: 'Z1', isBlindCount: true, createdAt: now },
      ]);
      const counts = await resolvers.Query.getCycleCounts(null, { tenantId: 'tenant-1' }, adminCtx);
      expect(counts[0].abcClass).toBe('A');

      mockPrisma.cycleCountRecordModel.create.mockResolvedValueOnce({
        id: 'cc-2', tenantId: 'tenant-1', name: 'Q2', status: 'PENDING', abcClassification: 'A', zone: null, isBlindCount: false, createdAt: now,
      });
      const created = await resolvers.Mutation.startCycleCount(null, { tenantId: 'tenant-1', name: 'Q2' }, adminCtx);
      expect(created.id).toBe('cc-2');

      mockPrisma.inventoryItem.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.cycleCountRecordModel.updateMany.mockResolvedValue({ count: 1 });
      expect(await resolvers.Mutation.submitCycleCount(null, {
        id: 'cc-2',
        countedLines: [{ sku: 'SKU-1', countedQuantity: 12 }],
      }, adminCtx)).toBe(true);
      expect(await resolvers.Mutation.submitCycleCount(null, { id: 'cc-2', countedLines: null }, adminCtx)).toBe(true);

      await resolvers.Mutation.assignRfidTag(null, { epc: 'EPC-1', sku: 'SKU-1', serialNumber: 'SN-1' }, adminCtx);
      const tags = await resolvers.Query.rfidTags(null, { tenantId: 'tenant-1' }, adminCtx);
      expect(tags.length).toBeGreaterThanOrEqual(1);

      const cacheStats = await resolvers.Query.cacheStats(null, {}, adminCtx);
      expect(cacheStats).toBeDefined();
      expect(await resolvers.Mutation.clearCache(null, { tenantId: 'tenant-1' }, adminCtx)).toBe(true);
    });
  });

  describe('User, webhook, outbox, and logistics mutations', () => {
    it('inviteUser creates new user and role, rejects duplicates', async () => {
      mockPrisma.user.findFirst.mockResolvedValueOnce(null);
      mockPrisma.user.create.mockResolvedValueOnce({});
      mockPrisma.role.findUnique.mockResolvedValueOnce(null);
      mockPrisma.role.create.mockResolvedValueOnce({});
      mockPrisma.userRole.create.mockResolvedValueOnce({});

      const invited = await resolvers.Mutation.inviteUser(
        null,
        { tenantId: 'tenant-1', email: 'Test@Example.com', role: 'warehouse_operator' },
        adminCtx
      );
      expect(invited.userId).toBeDefined();
      expect(invited.temporaryPassword).toBeDefined();

      mockPrisma.user.findFirst.mockResolvedValueOnce({ id: 'u1' });
      await expect(
        resolvers.Mutation.inviteUser(null, { tenantId: 'tenant-1', email: 'dup@example.com', role: 'admin' }, adminCtx)
      ).rejects.toThrow('User already exists');
    });

    it('updateUserRole updates role and rejects missing user', async () => {
      mockPrisma.user.findFirst.mockResolvedValueOnce({ id: 'u1' });
      mockPrisma.userRole.deleteMany.mockResolvedValueOnce({});
      mockPrisma.role.findUnique.mockResolvedValueOnce(null);
      mockPrisma.role.create.mockResolvedValueOnce({});
      mockPrisma.userRole.create.mockResolvedValueOnce({});

      expect(await resolvers.Mutation.updateUserRole(
        null,
        { tenantId: 'tenant-1', userId: 'u1', role: 'accountant' },
        adminCtx
      )).toBe(true);

      mockPrisma.user.findFirst.mockResolvedValueOnce(null);
      await expect(
        resolvers.Mutation.updateUserRole(null, { tenantId: 'tenant-1', userId: 'missing', role: 'admin' }, adminCtx)
      ).rejects.toThrow('User not found');
    });

    it('retryOutboxEvent retries existing event and throws when missing', async () => {
      mockPrisma.outboxEvent.findUnique.mockResolvedValueOnce({ id: 'ev-1' });
      mockPrisma.outboxEvent.update.mockResolvedValueOnce({});
      expect(await resolvers.Mutation.retryOutboxEvent(null, { id: 'ev-1' }, adminCtx)).toBe(true);

      mockPrisma.outboxEvent.findUnique.mockResolvedValueOnce(null);
      await expect(resolvers.Mutation.retryOutboxEvent(null, { id: 'missing' }, adminCtx)).rejects.toThrow('not found');
    });

    it('webhook subscription CRUD validates URLs and tenant ownership', async () => {
      mockPrisma.webhookSubscription.create.mockResolvedValueOnce({ id: 'ws-1' });
      const created = await resolvers.Mutation.createWebhookSubscription(
        null,
        { targetUrl: 'https://example.com/hook', secret: 's3cr3t', eventTypes: ['STOCK'] },
        adminCtx
      );
      expect(created.id).toBe('ws-1');

      await expect(
        resolvers.Mutation.createWebhookSubscription(null, { targetUrl: 'ftp://bad.com', secret: 's', eventTypes: [] }, adminCtx)
      ).rejects.toThrow('Invalid URL protocol');

      mockPrisma.webhookSubscription.findUnique.mockResolvedValueOnce({ id: 'ws-1', tenantId: 'tenant-1' });
      mockPrisma.webhookSubscription.update.mockResolvedValueOnce({ id: 'ws-1', isActive: false });
      const updated = await resolvers.Mutation.updateWebhookSubscription(
        null,
        { id: 'ws-1', targetUrl: 'https://example.com/hook2', secret: 'new', eventTypes: ['B'], isActive: false },
        adminCtx
      );
      expect(updated.isActive).toBe(false);

      mockPrisma.webhookSubscription.findUnique.mockResolvedValueOnce({ id: 'ws-1', tenantId: 'other-tenant' });
      await expect(
        resolvers.Mutation.updateWebhookSubscription(null, { id: 'ws-1', isActive: true }, adminCtx)
      ).rejects.toThrow('not found');

      mockPrisma.webhookSubscription.findUnique.mockResolvedValueOnce({ id: 'ws-1', tenantId: 'tenant-1' });
      mockPrisma.webhookSubscription.delete.mockResolvedValueOnce({});
      expect(await resolvers.Mutation.deleteWebhookSubscription(null, { id: 'ws-1' }, adminCtx)).toBe(true);

      mockPrisma.webhookSubscription.findUnique.mockResolvedValueOnce(null);
      await expect(
        resolvers.Mutation.deleteWebhookSubscription(null, { id: 'missing' }, adminCtx)
      ).rejects.toThrow('not found');
    });

    it('generateBillOfLading, inspectRMAItem, submitSupplierASN, printZplThermalLabel, runDigitalTwinSimulation, submitASN, markNotificationRead', async () => {
      const bol = await resolvers.Mutation.generateBillOfLading(null, {
        carrier: 'UPS', originAddress: 'NY', destinationAddress: 'LA', weightKg: 12, totalPackages: 3,
      });
      expect(bol.status).toBe('GENERATED');

      const r1 = await resolvers.Mutation.inspectRMAItem(null, { rmaNumber: 'RMA-1', sku: 'S1', disposition: 'RESTOCK', notes: 'good' });
      expect(r1.actionTaken).toContain('available bin');
      const r2 = await resolvers.Mutation.inspectRMAItem(null, { rmaNumber: 'RMA-2', sku: 'S1', disposition: 'REFURBISH' });
      expect(r2.actionTaken).toContain('quarantine');
      const r3 = await resolvers.Mutation.inspectRMAItem(null, { rmaNumber: 'RMA-3', sku: 'S1', disposition: 'SCRAP' });
      expect(r3.actionTaken).toContain('written off');

      const asn = await resolvers.Mutation.submitSupplierASN(null, {
        asnNumber: 'ASN-1', supplierId: 'SUP-1', expectedDelivery: '2026-02-01', lineItemsJson: '[{"sku":"S1"}]',
      });
      expect(asn.itemCount).toBe(1);

      const zpl = await resolvers.Mutation.printZplThermalLabel(null, {
        printerName: 'Zebra-1', labelType: 'sku', barcodeValue: '123456', subtitle: 'Widget',
      });
      expect(zpl.success).toBe(true);

      const sim = await resolvers.Mutation.runDigitalTwinSimulation(null, {
        warehouseId: 'WH-1', orderWaveCount: 4, activePickersCount: 10,
      });
      expect(sim.totalOrdersProcessed).toBe(100);

      const subAsn = await resolvers.Mutation.submitASN(null, {
        tenantId: 'tenant-1', poId: 'po-1', supplierId: 'sup-1', expectedArrivalDate: '2026-02-01', lines: [],
      });
      expect(subAsn.status).toBe('SUBMITTED');
      expect(await resolvers.Mutation.markNotificationRead(null, { id: 'n1' })).toBe(true);
    });
  });

  describe('Subscriptions', () => {
    it('subscribes to barcodeScanned, stockChanged, and webhookDeliveryFailed', () => {
      expect(resolvers.Subscription.barcodeScanned.subscribe(null, { tenantId: 'tenant-1' }, adminCtx)).toBeDefined();
      expect(resolvers.Subscription.stockChanged.subscribe(null, { tenantId: 'tenant-1' }, adminCtx)).toBeDefined();
      expect(resolvers.Subscription.webhookDeliveryFailed.subscribe(null, { tenantId: 'tenant-1' }, adminCtx)).toBeDefined();
    });
  });
});
