import {
  CanonicalCatalogStockRepository,
  IdempotencyKeyReuseError,
  InsufficientStockError,
  InvalidIdempotencyKeyError,
  OptimisticConcurrencyError,
  normalizeIdempotencyKey,
} from '../CanonicalCatalogStockRepository';

function makeMockPool(queryResults: Array<{ rows: any[]; rowCount?: number }>) {
  const queue = [...queryResults];
  const client = {
    query: jest.fn(async (sql: string) => {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.startsWith("SELECT set_config") || sql.startsWith('SELECT pg_advisory_xact_lock')) {
        return { rows: [] };
      }
      return queue.shift() ?? { rows: [] };
    }),
    release: jest.fn(),
  };
  const pool = { connect: jest.fn(async () => client) };
  return { pool, client };
}

describe('CanonicalCatalogStockRepository (Express)', () => {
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

    // receive: insert, replay with recorded outcome, version conflicts, update
    const recorded = { variant_id: 'v1', location_id: 'loc-1', quantity_delta: '10.000000', quantity_after: '10.000000', version_after: 1 };
    const later = { ...baseRow, quantity: '25.000000', version: 3 };
    const { pool: pRec, client: cRec } = makeMockPool([
      { rows: [] }, { rows: [] }, { rows: [] }, { rows: [baseRow] }, { rows: [] }, // insert
      { rows: [recorded] }, { rows: [later] }, // replay after later movements
      { rows: [] }, { rows: [] }, // version conflict on missing
      { rows: [] }, { rows: [baseRow] }, // version conflict on existing
      { rows: [] }, { rows: [baseRow] }, { rows: [] }, { rows: [{ ...baseRow, quantity: '15.000000', version: 2 }] }, { rows: [] }, // update
    ]);
    const rRec = new CanonicalCatalogStockRepository(pRec);
    await expect(rRec.receiveStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 0, mutationId: 'm0' })).rejects.toThrow('positive');
    const first = await rRec.receiveStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 10, mutationId: 'm1' });
    expect(first).toMatchObject({ version: 1, mutationId: 'm1', replayed: false });
    expect(cRec.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['stock-mutation:t1:m1']);
    const movementInsert: any = (cRec.query.mock.calls as any[]).find(([q]: any[]) => String(q).includes('INSERT INTO "inventory"."stock_movements"'));
    expect(movementInsert[1]).toEqual(['t1', expect.any(String), 'm1', 'v1', 'loc-1', '10', 'receive', '10.000000', 1]);
    const replay = await rRec.receiveStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: '10.0', mutationId: ' m1 ' });
    expect(replay).toMatchObject({ quantity: '10.000000', version: 1, replayed: true, mutationId: 'm1' });
    await expect(rRec.receiveStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 5, mutationId: 'm2', expectedVersion: 2 })).rejects.toThrow(OptimisticConcurrencyError);
    await expect(rRec.receiveStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 5, mutationId: 'm3', expectedVersion: 99 })).rejects.toThrow(OptimisticConcurrencyError);
    expect((await rRec.receiveStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 5, mutationId: 'm4', expectedVersion: 1 })).version).toBe(2);

    // dispatch validation, missing, version conflict, insufficient, happy path, replay, key reuse
    const afterDispatch = { ...baseRow, quantity: '7.000000', version: 2 };
    const { pool: pDisp } = makeMockPool([
      { rows: [] }, { rows: [] }, // missing
      { rows: [] }, { rows: [baseRow] }, // version mismatch
      { rows: [] }, { rows: [baseRow] }, // insufficient (available = 8, req = 9)
      { rows: [] }, { rows: [baseRow] }, { rows: [] }, { rows: [afterDispatch] }, { rows: [] }, // ok
      { rows: [{ variant_id: 'v1', location_id: 'loc-1', quantity_delta: '-3.000000', quantity_after: null, version_after: null }] }, { rows: [afterDispatch] }, // pre-0007 replay
      { rows: [{ variant_id: 'v1', location_id: 'loc-1', quantity_delta: '-3.000000', quantity_after: '7.000000', version_after: 2 }] }, // receive under a dispatch key
      { rows: [{ variant_id: 'v1', location_id: 'loc-1', quantity_delta: '-3.000000', quantity_after: '7.000000', version_after: 2 }] }, // other location
    ]);
    const rDisp = new CanonicalCatalogStockRepository(pDisp);
    await expect(rDisp.dispatchStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: -1, mutationId: 'd0' })).rejects.toThrow('positive');
    await expect(rDisp.dispatchStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 1, mutationId: 'd1' })).rejects.toThrow(InsufficientStockError);
    await expect(rDisp.dispatchStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 1, mutationId: 'd2', expectedVersion: 9 })).rejects.toThrow(OptimisticConcurrencyError);
    await expect(rDisp.dispatchStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 9, mutationId: 'd3' })).rejects.toThrow(InsufficientStockError);
    expect((await rDisp.dispatchStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 3, mutationId: 'd4', expectedVersion: 1 })).quantity).toBe('7.000000');
    // A replay ignores expectedVersion: the version moved because of the original call.
    expect(await rDisp.dispatchStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 3, mutationId: 'd4', expectedVersion: 1 })).toMatchObject({ version: 2, replayed: true });
    await expect(rDisp.receiveStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 3, mutationId: 'd4' })).rejects.toThrow(IdempotencyKeyReuseError);
    await expect(rDisp.dispatchStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-2', quantity: 3, mutationId: 'd4' })).rejects.toThrow(IdempotencyKeyReuseError);

    // keys
    for (const bad of [undefined, '', '   ', 42, 'k'.repeat(101)]) {
      expect(() => normalizeIdempotencyKey(bad)).toThrow(InvalidIdempotencyKeyError);
    }
    expect(normalizeIdempotencyKey(' scan-1 ')).toBe('scan-1');
    await expect(rDisp.dispatchStock({ tenantId: 't1', variantId: 'v1', locationId: 'loc-1', quantity: 1, mutationId: '' })).rejects.toThrow(InvalidIdempotencyKeyError);

    // barcode lookup
    const { pool: pBc } = makeMockPool([{ rows: [{ variant_id: 'v1', sku: 'SKU-1' }] }, { rows: [] }]);
    const rBc = new CanonicalCatalogStockRepository(pBc);
    expect(await rBc.findVariantByBarcode('t1', 'BC-1')).toEqual({ variantId: 'v1', sku: 'SKU-1' });
    expect(await rBc.findVariantByBarcode('t1', 'BC-404')).toBeNull();

    // listMovements
    const { pool: pMv } = makeMockPool([
      { rows: [{ id: 'mv-1', mutation_id: 'm1', variant_id: 'v1', location_id: 'loc-1', quantity_delta: '10.000000', reason: 'receive', occurred_at: new Date('2026-12-03T00:00:00Z') }] },
    ]);
    const rMv = new CanonicalCatalogStockRepository(pMv);
    const mvs = await rMv.listMovements('t1', 'v1', 'loc-1');
    expect(mvs).toHaveLength(1);
    expect(mvs[0].quantityDelta).toBe('10.000000');
  });
});
