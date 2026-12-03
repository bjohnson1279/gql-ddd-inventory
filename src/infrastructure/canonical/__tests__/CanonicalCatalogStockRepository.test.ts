import {
  CanonicalCatalogStockRepository,
  InsufficientStockError,
  OptimisticConcurrencyError,
} from '../CanonicalCatalogStockRepository';

function makeMockPool(queryResults: Array<{ rows: any[]; rowCount?: number }>) {
  const queue = [...queryResults];
  const client = {
    query: jest.fn(async (sql: string) => {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.startsWith("SELECT set_config")) {
        return { rows: [] };
      }
      return queue.shift() ?? { rows: [] };
    }),
    release: jest.fn(),
  };
  const pool = { connect: jest.fn(async () => client) };
  return { pool, client };
}

describe('CanonicalCatalogStockRepository (GraphQL)', () => {
  it('validates schema name and tenantId', async () => {
    const { pool } = makeMockPool([]);
    expect(new CanonicalCatalogStockRepository(pool, 'inventory').schema).toBe('inventory');
    for (const bad of ['public', 'pg_catalog', 'information_schema', 'bad-name', '1abc']) {
      expect(() => new CanonicalCatalogStockRepository(pool, bad)).toThrow('Invalid canonical schema name');
    }
    const repo = new CanonicalCatalogStockRepository(pool);
    await expect(repo.ensureTenantAndLocation(' ', 'T', 'l1', 'L')).rejects.toThrow('tenantId is required');
  });

  it('sets tenant RLS context and upserts tenant, location, catalog, and barcode', async () => {
    const { pool, client } = makeMockPool([
      { rows: [] }, { rows: [] },
      { rows: [] }, { rows: [] },
      { rows: [] }, { rows: [] },
    ]);
    const repo = new CanonicalCatalogStockRepository(pool, 'inventory');

    await repo.ensureTenantAndLocation('t1', 'Tenant 1', 'loc-1', 'Main WH');
    await repo.upsertProductAndVariant({
      tenantId: 't1',
      productId: 'p1',
      productName: 'Widget',
      variantId: 'v1',
      sku: 'SKU-1',
      variantName: 'Default',
      priceCents: 1250,
    });
    await repo.assignBarcode('t1', 'BC-1', 'v1', true);

    expect(client.query).toHaveBeenCalledWith("SELECT set_config('inventory.tenant_id', $1, true)", ['t1']);
    expect(client.release).toHaveBeenCalledTimes(3);
  });

  it('handles getStockBySku, receiveStock, dispatchStock, idempotency, concurrency, and listMovements', async () => {
    const baseRow = {
      tenant_id: 't1',
      variant_id: 'v1',
      sku: 'SKU-1',
      location_id: 'loc-1',
      quantity: '10.000000',
      allocated: '2.000000',
      in_transit: '0.000000',
      version: 1,
    };

    const { pool: pGet } = makeMockPool([{ rows: [baseRow] }, { rows: [] }]);
    const rGet = new CanonicalCatalogStockRepository(pGet);
    expect((await rGet.getStockBySku('t1', 'SKU-1', 'loc-1'))?.quantity).toBe('10.000000');
    expect(await rGet.getStockBySku('t1', 'MISSING', 'loc-1')).toBeNull();

    const { pool: pRec } = makeMockPool([
      { rows: [] }, { rows: [] }, { rows: [] }, { rows: [] }, { rows: [baseRow] },
      { rows: [{ id: 'mv-1' }] }, { rows: [baseRow] },
      { rows: [] }, { rows: [] },
      { rows: [] }, { rows: [baseRow] },
      { rows: [] }, { rows: [baseRow] }, { rows: [] }, { rows: [] }, { rows: [{ ...baseRow, quantity: '15.000000', version: 2 }] },
    ]);
    const rRec = new CanonicalCatalogStockRepository(pRec);
    await expect(rRec.receiveStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 0, mutationId: 'm0' })).rejects.toThrow('positive');
    expect((await rRec.receiveStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 10, mutationId: 'm1' })).version).toBe(1);
    expect((await rRec.receiveStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 10, mutationId: 'm1' })).quantity).toBe('10.000000');
    await expect(rRec.receiveStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 5, mutationId: 'm2', expectedVersion: 2 })).rejects.toThrow(OptimisticConcurrencyError);
    await expect(rRec.receiveStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 5, mutationId: 'm3', expectedVersion: 99 })).rejects.toThrow(OptimisticConcurrencyError);
    expect((await rRec.receiveStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 5, mutationId: 'm4', expectedVersion: 1 })).version).toBe(2);

    const { pool: pDisp } = makeMockPool([
      { rows: [] }, { rows: [] },
      { rows: [] }, { rows: [baseRow] },
      { rows: [] }, { rows: [baseRow] },
      { rows: [] }, { rows: [baseRow] }, { rows: [] }, { rows: [] }, { rows: [{ ...baseRow, quantity: '7.000000', version: 2 }] },
      { rows: [{ id: 'mv-d' }] }, { rows: [{ ...baseRow, quantity: '7.000000', version: 2 }] },
    ]);
    const rDisp = new CanonicalCatalogStockRepository(pDisp);
    await expect(rDisp.dispatchStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: -1, mutationId: 'd0' })).rejects.toThrow('positive');
    await expect(rDisp.dispatchStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 1, mutationId: 'd1' })).rejects.toThrow(InsufficientStockError);
    await expect(rDisp.dispatchStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 1, mutationId: 'd2', expectedVersion: 9 })).rejects.toThrow(OptimisticConcurrencyError);
    await expect(rDisp.dispatchStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 9, mutationId: 'd3' })).rejects.toThrow(InsufficientStockError);
    expect((await rDisp.dispatchStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 3, mutationId: 'd4', expectedVersion: 1 })).quantity).toBe('7.000000');
    expect((await rDisp.dispatchStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 3, mutationId: 'd4' })).version).toBe(2);

    const { pool: pMv } = makeMockPool([
      { rows: [{ id: 'mv-1', mutation_id: 'm1', variant_id: 'v1', location_id: 'loc-1', quantity_delta: '10.000000', reason: 'receive', occurred_at: new Date('2026-12-03T00:00:00Z') }] },
    ]);
    const rMv = new CanonicalCatalogStockRepository(pMv);
    const mvs = await rMv.listMovements('t1', 'v1', 'loc-1');
    expect(mvs).toHaveLength(1);
    expect(mvs[0].quantityDelta).toBe('10.000000');
  });
});
