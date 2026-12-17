import { crdtResolvers, resetCrdtFallbackStore } from '../crdtResolvers';

describe('GraphQL CRDT Multi-Region Replication Resolvers (6.5)', () => {
  beforeEach(() => {
    resetCrdtFallbackStore();
  });

  test('enforces authentication and validates amounts/counters', async () => {
    await expect(crdtResolvers.Query.crdtState(null, { sku: 'S1', locationId: 'L1' }, {})).rejects.toThrow(
      /Authentication required/
    );
    const ctx = { user: { tenantId: 'tenant-alpha' } };
    await expect(
      crdtResolvers.Mutation.crdtIncrement(null, { sku: 'S1', locationId: 'L1', regionId: 'us-east', amount: 0 }, ctx)
    ).rejects.toThrow(/positive/);
    await expect(
      crdtResolvers.Mutation.crdtDecrement(null, { sku: 'S1', locationId: 'L1', regionId: 'us-east', amount: -2 }, ctx)
    ).rejects.toThrow(/positive/);
    await expect(
      crdtResolvers.Mutation.crdtMerge(
        null,
        { sku: 'S1', locationId: 'L1', increments: [{ regionId: 'r1', count: -1 }], decrements: [] },
        ctx
      )
    ).rejects.toThrow(/Negative/);
    await expect(
      crdtResolvers.Mutation.crdtMerge(
        null,
        { sku: 'S1', locationId: 'L1', increments: [], decrements: [{ regionId: 'r1', count: -1 }] },
        ctx
      )
    ).rejects.toThrow(/Negative/);
  });

  test('converges increment, decrement, merge, and readback in fallback store', async () => {
    const ctx = { user: { tenantId: 'tenant-alpha' } };
    expect(await crdtResolvers.Query.crdtState(null, { sku: 'SKU-1', locationId: 'loc-1' }, ctx)).toBeNull();

    const inc = await crdtResolvers.Mutation.crdtIncrement(
      null,
      { sku: 'SKU-1', locationId: 'loc-1', regionId: 'us-east', amount: 20 },
      ctx
    );
    expect(inc.value).toBe(20);

    const dec = await crdtResolvers.Mutation.crdtDecrement(
      null,
      { sku: 'SKU-1', locationId: 'loc-1', regionId: 'us-east', amount: 5 },
      ctx
    );
    expect(dec.value).toBe(15);

    const merged = await crdtResolvers.Mutation.crdtMerge(
      null,
      {
        sku: 'SKU-1',
        locationId: 'loc-1',
        increments: [
          { regionId: 'us-east', count: 10 },
          { regionId: 'eu-west', count: 12 },
        ],
        decrements: [{ regionId: 'eu-west', count: 2 }],
      },
      ctx
    );
    expect(merged.value).toBe(25);
    expect(merged.increments).toEqual([
      { regionId: 'eu-west', count: 12 },
      { regionId: 'us-east', count: 20 },
    ]);

    const fetched = await crdtResolvers.Query.crdtState(null, { sku: 'SKU-1', locationId: 'loc-1' }, ctx);
    expect(fetched?.value).toBe(25);

    const list = await crdtResolvers.Query.crdtStates(null, {}, ctx);
    expect(list).toHaveLength(1);
  });

  test('persists and queries CRDT states via context.prisma', async () => {
    const prisma = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(1),
      $queryRawUnsafe: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            tenant_id: 'tenant-alpha',
            sku: 'SKU-DB',
            location_id: 'loc-1',
            increments: { 'us-east': 10 },
            decrements: { 'us-east': 4 },
            version: 1,
            updated_at: '2026-12-08T00:00:00.000Z',
          },
        ])
        .mockResolvedValueOnce([
          {
            tenant_id: 'tenant-alpha',
            sku: 'SKU-DB',
            location_id: 'loc-1',
            increments: JSON.stringify({ 'us-east': 10 }),
            decrements: JSON.stringify({ 'us-east': 4 }),
            version: 1,
            updated_at: '2026-12-08T00:00:00.000Z',
          },
        ]),
    };
    const ctx = { tenantId: 'tenant-alpha', prisma };

    const inc = await crdtResolvers.Mutation.crdtIncrement(
      null,
      { sku: 'SKU-DB', locationId: 'loc-1', regionId: 'us-east', amount: 10 },
      ctx
    );
    expect(inc.value).toBe(10);

    const state = await crdtResolvers.Query.crdtState(null, { sku: 'SKU-DB', locationId: 'loc-1' }, ctx);
    expect(state?.value).toBe(6);

    const states = await crdtResolvers.Query.crdtStates(null, {}, ctx);
    expect(states).toHaveLength(1);
    expect(states[0].value).toBe(6);
  });
});
