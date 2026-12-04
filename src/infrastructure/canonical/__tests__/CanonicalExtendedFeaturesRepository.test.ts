import {
  CanonicalExtendedFeaturesRepository,
  ExtendedEntityNotFoundError,
  InsufficientCostLayersError,
} from '../CanonicalExtendedFeaturesRepository';
import { CanonicalPool, CanonicalQueryClient } from '../CanonicalCatalogStockRepository';

function makeMockPool(responses: Array<{ rows?: any[]; rowCount?: number }>) {
  let idx = 0;
  const client: CanonicalQueryClient = {
    query: jest.fn(async (sql: string) => {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rows: [], rowCount: 0 };
      }
      const next = responses[idx++] || { rows: [], rowCount: 0 };
      return { rows: next.rows ?? [], rowCount: next.rowCount ?? (next.rows?.length ?? 0) };
    }),
    release: jest.fn(),
  };
  const pool: CanonicalPool = { connect: jest.fn(async () => client) };
  return { pool, client };
}

describe('CanonicalExtendedFeaturesRepository', () => {
  test('validates schema name and tenantId', async () => {
    const { pool } = makeMockPool([]);
    for (const bad of ['public', 'pg_catalog', '1bad']) {
      expect(() => new CanonicalExtendedFeaturesRepository(pool, bad)).toThrow();
    }
    const repo = new CanonicalExtendedFeaturesRepository(pool, 'inventory');
    expect(repo.schema).toBe('inventory');
    await expect(repo.getAccountingPeriod('', 'p1')).rejects.toThrow(/tenantId/);
  });

  test('accounting periods create, close, and get', async () => {
    const row = {
      tenant_id: 't-1',
      id: 'p-1',
      name: '2026 Q4',
      start_date: '2026-10-01',
      end_date: '2026-12-31',
      status: 'OPEN',
      closed_at: null,
      closed_by: null,
    };
    const { pool } = makeMockPool([
      { rows: [] },
      { rows: [row] },
      { rows: [] },
      { rows: [{ ...row, status: 'CLOSED', closed_at: '2026-12-31T23:59:59Z', closed_by: 'u-1' }] },
      { rows: [] },
      { rows: [] },
      { rows: [] },
      { rows: [row] },
    ]);
    const repo = new CanonicalExtendedFeaturesRepository(pool, 'inventory');
    const created = await repo.createAccountingPeriod({
      tenantId: 't-1',
      id: 'p-1',
      name: '2026 Q4',
      startDate: '2026-10-01',
      endDate: '2026-12-31',
    });
    expect(created.status).toBe('OPEN');
    const closed = await repo.closeAccountingPeriod('t-1', 'p-1', 'u-1');
    expect(closed?.status).toBe('CLOSED');
    expect(await repo.closeAccountingPeriod('t-1', 'missing', 'u-1')).toBeNull();
    expect((await repo.getAccountingPeriod('t-1', 'p-1'))?.id).toBe('p-1');
  });

  test('cost layers add, FIFO consume, and insufficient error', async () => {
    const { pool } = makeMockPool([
      { rows: [] },
      {
        rows: [
          {
            tenant_id: 't-1',
            id: 'l-1',
            variant_id: 'v-1',
            location_id: 'loc-1',
            method: 'FIFO',
            initial_quantity: '4',
            remaining_quantity: '4',
            unit_cost_cents: 100,
            currency: 'USD',
            version: 0,
          },
        ],
      },
      { rows: [] },
      {
        rows: [
          { id: 'l-1', remaining_quantity: '4', unit_cost_cents: 100 },
          { id: 'l-2', remaining_quantity: '5', unit_cost_cents: 200 },
        ],
      },
      { rows: [] },
      { rows: [] },
      { rows: [] },
      { rows: [] },
    ]);
    const repo = new CanonicalExtendedFeaturesRepository(pool, 'inventory');
    const layer = await repo.addCostLayer({
      tenantId: 't-1',
      id: 'l-1',
      variantId: 'v-1',
      locationId: 'loc-1',
      quantity: 4,
      unitCostCents: 100,
    });
    expect(layer.unitCostCents).toBe(100);
    const consumed = await repo.consumeCostLayers({
      tenantId: 't-1',
      variantId: 'v-1',
      locationId: 'loc-1',
      quantity: 6,
      method: 'FIFO',
    });
    expect(consumed.totalCostCents).toBe(800);
    expect(consumed.allocations).toHaveLength(2);

    await expect(
      repo.consumeCostLayers({ tenantId: 't-1', variantId: 'v-1', locationId: 'loc-1', quantity: 5 })
    ).rejects.toThrow(InsufficientCostLayersError);
  });

  test('lots, serials, and kit components', async () => {
    const { pool } = makeMockPool([
      { rows: [] },
      { rows: [{ tenant_id: 't-1', id: 'lot-1', variant_id: 'v-1', location_id: 'loc-1', lot_number: 'L1', quantity: '5', status: 'ACTIVE' }] },
      { rows: [] },
      { rows: [{ tenant_id: 't-1', id: 'sn-1', variant_id: 'v-1', location_id: 'loc-1', lot_id: 'lot-1', serial_number: 'SN1', status: 'AVAILABLE', unit_cost_cents: 100, currency: 'USD' }] },
      { rows: [] },
      { rows: [{ tenant_id: 't-1', id: 'sn-1', variant_id: 'v-1', location_id: 'loc-1', lot_id: 'lot-1', serial_number: 'SN1', status: 'AVAILABLE', unit_cost_cents: 100, currency: 'USD' }] },
      { rows: [] },
      { rows: [] },
      { rows: [] },
      { rows: [{ tenant_id: 't-1', kit_variant_id: 'kit-1', component_variant_id: 'v-1', quantity: '2' }] },
      { rows: [] },
      { rows: [{ tenant_id: 't-1', kit_variant_id: 'kit-1', component_variant_id: 'v-1', quantity: '2' }] },
    ]);
    const repo = new CanonicalExtendedFeaturesRepository(pool, 'inventory');
    expect((await repo.upsertLot({ tenantId: 't-1', id: 'lot-1', variantId: 'v-1', locationId: 'loc-1', lotNumber: 'L1', quantity: 5 })).lotNumber).toBe('L1');
    expect((await repo.registerSerial({ tenantId: 't-1', id: 'sn-1', variantId: 'v-1', serialNumber: 'SN1', locationId: 'loc-1', lotId: 'lot-1', unitCostCents: 100, currency: 'USD' })).serialNumber).toBe('SN1');
    expect((await repo.getSerialByNumber('t-1', 'SN1'))?.id).toBe('sn-1');
    expect(await repo.getSerialByNumber('t-1', 'MISSING')).toBeNull();
    expect((await repo.setKitComponent('t-1', 'kit-1', 'v-1', 2)).quantity).toBe('2');
    expect(await repo.listKitComponents('t-1', 'kit-1')).toHaveLength(1);
  });

  test('suppliers, purchase orders, and transfers', async () => {
    const { pool } = makeMockPool([
      { rows: [] },
      { rows: [{ tenant_id: 't-1', id: 'sup-1', code: 'S1', name: 'Acme', email: 'a@b.test', currency: 'USD', active: true }] },
      { rows: [] },
      { rows: [] },
      { rows: [] },
      { rows: [] },
      { rows: [], rowCount: 1 },
      { rows: [{ id: 'pol-1', variant_id: 'v-1', ordered_quantity: '10', received_quantity: '10', unit_cost_cents: 500 }] },
      { rows: [{ tenant_id: 't-1', id: 'po-1', supplier_id: 'sup-1', location_id: 'loc-1', po_number: 'PO-1', status: 'RECEIVED', currency: 'USD' }] },
      { rows: [] },
      { rows: [{ tenant_id: 't-1', id: 'po-1', supplier_id: 'sup-1', location_id: 'loc-1', po_number: 'PO-1', status: 'RECEIVED', currency: 'USD' }] },
      { rows: [{ id: 'pol-1', variant_id: 'v-1', ordered_quantity: '10', received_quantity: '10', unit_cost_cents: 500 }] },
      { rows: [] },
      { rows: [], rowCount: 0 },
      { rows: [] },
      { rows: [] },
      { rows: [] },
      { rows: [] },
      { rows: [], rowCount: 1 },
      { rows: [{ id: 'tl-1', variant_id: 'v-1', quantity: '5', received_quantity: '5' }] },
      { rows: [{ tenant_id: 't-1', id: 'tr-1', from_location_id: 'loc-1', to_location_id: 'loc-2', status: 'RECEIVED' }] },
      { rows: [] },
      { rows: [{ tenant_id: 't-1', id: 'tr-1', from_location_id: 'loc-1', to_location_id: 'loc-2', status: 'RECEIVED' }] },
      { rows: [{ id: 'tl-1', variant_id: 'v-1', quantity: '5', received_quantity: '5' }] },
    ]);
    const repo = new CanonicalExtendedFeaturesRepository(pool, 'inventory');
    expect((await repo.upsertSupplier({ tenantId: 't-1', id: 'sup-1', code: 'S1', name: 'Acme', email: ' A@B.test ' })).email).toBe('a@b.test');
    const po = await repo.createPurchaseOrder({
      tenantId: 't-1',
      id: 'po-1',
      supplierId: 'sup-1',
      locationId: 'loc-1',
      poNumber: 'PO-1',
      currency: 'USD',
      lines: [{ id: 'pol-1', variantId: 'v-1', orderedQuantity: 10, unitCostCents: 500 }],
    });
    expect(po.lines).toHaveLength(1);
    expect((await repo.receivePurchaseOrderLine('t-1', 'po-1', 'v-1', 10)).status).toBe('RECEIVED');
    expect((await repo.getPurchaseOrder('t-1', 'po-1'))?.poNumber).toBe('PO-1');
    await expect(repo.receivePurchaseOrderLine('t-1', 'po-1', 'missing', 1)).rejects.toThrow(ExtendedEntityNotFoundError);

    const tr = await repo.createTransfer({
      tenantId: 't-1',
      id: 'tr-1',
      fromLocationId: 'loc-1',
      toLocationId: 'loc-2',
      lines: [{ id: 'tl-1', variantId: 'v-1', quantity: 5 }],
    });
    expect(tr.status).toBe('IN_TRANSIT');
    expect((await repo.receiveTransferLine('t-1', 'tr-1', 'v-1', 5)).status).toBe('RECEIVED');
    expect((await repo.getTransfer('t-1', 'tr-1'))?.id).toBe('tr-1');
  });
});
