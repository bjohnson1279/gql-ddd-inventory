const keys = new Map<string, any>();
const k = (w: any) => `${w.tenantId_mutationId.tenantId}|${w.tenantId_mutationId.mutationId}`;
jest.mock('../../persistence/prismaClient', () => ({
  prisma: {
    stockMutationKeyModel: {
      create: jest.fn(async ({ data }: any) => {
        const id = `${data.tenantId}|${data.mutationId}`;
        if (keys.has(id)) throw Object.assign(new Error('dup'), { code: 'P2002' });
        keys.set(id, { ...data });
      }),
      findUnique: jest.fn(async ({ where }: any) => keys.get(k(where)) ?? null),
      update: jest.fn(async ({ where, data }: any) => Object.assign(keys.get(k(where)), data)),
      delete: jest.fn(async ({ where }: any) => keys.delete(k(where))),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const row = keys.get(`${where.tenantId}|${where.mutationId}`);
        const stale = row && row.fingerprint === where.fingerprint && row.status === where.status
          && row.createdAt.getTime() < where.createdAt.lt.getTime();
        if (!stale) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
    },
  },
  pool: {},
}));

import { legacyIdempotentStockResolver, legacyScanBarcode, LegacyScanDeps } from '../legacyStockIdempotency';


describe('legacyIdempotentStockResolver', () => {
  beforeEach(() => keys.clear());

  const setup = () => {
    let qty = 0;
    const inner = jest.fn(async (_p: any, args: any) => ({ sku: args.sku, quantity: (qty += args.amount), version: 1 }));
    const authorize = jest.fn(() => ({ tenantId: 't-1' }));
    return { inner, authorize, resolver: legacyIdempotentStockResolver('receive', authorize, inner) };
  };

  it('runs as before without a key', async () => {
    const { inner, authorize, resolver } = setup();
    await resolver(null, { sku: 'A', locationId: 'L', amount: 2 }, {});
    await resolver(null, { sku: 'A', locationId: 'L', amount: 2 }, {});
    expect(inner).toHaveBeenCalledTimes(2);
    expect(authorize).not.toHaveBeenCalled();
  });

  it('applies once per key, checks permission on replay, and refuses reuse with other args', async () => {
    const { inner, authorize, resolver } = setup();
    const args = { sku: 'A', locationId: 'L', amount: 2, idempotencyKey: 'r-1' };
    expect(await resolver(null, args, {})).toMatchObject({ quantity: 2 });
    expect(await resolver(null, args, {})).toMatchObject({ quantity: 2 });
    expect(inner).toHaveBeenCalledTimes(1);
    expect(authorize).toHaveBeenCalledTimes(2);

    await expect(resolver(null, { ...args, amount: 3 }, {})).rejects.toMatchObject({ extensions: { code: 'UNPROCESSABLE_ENTITY' } });
    await expect(resolver(null, { ...args, idempotencyKey: '  ' }, {})).rejects.toMatchObject({ extensions: { code: 'BAD_USER_INPUT' } });
  });

  it('releases the key when the mutation fails', async () => {
    const authorize = () => ({ tenantId: 't-1' });
    const failing = jest.fn().mockRejectedValueOnce(new Error('Insufficient stock')).mockResolvedValue({ quantity: 1 });
    const resolver = legacyIdempotentStockResolver('dispatch', authorize, failing);
    const args = { sku: 'A', locationId: 'L', amount: 1, idempotencyKey: 'd-1' };
    await expect(resolver(null, args, {})).rejects.toThrow('Insufficient stock');
    expect(await resolver(null, args, {})).toEqual({ quantity: 1 });
  });
});

describe('legacyScanBarcode', () => {
  beforeEach(() => keys.clear());

  const deps = (): LegacyScanDeps & { receive: jest.Mock; dispatch: jest.Mock } => {
    let qty = 10;
    return {
      authorize: jest.fn(() => ({ tenantId: 't-1' })),
      resolveSku: jest.fn(async (v: string) => (v === 'UNKNOWN' ? null : `SKU-${v}`)),
      receive: jest.fn(async ({ amount }) => ({ quantity: (qty += amount), version: 2 })),
      dispatch: jest.fn(async ({ amount }) => ({ quantity: (qty -= amount), version: 3 })),
    } as any;
  };

  it('receives a client-shaped scan once and replays a retry as REPLAYED', async () => {
    const d = deps();
    const input = { barcodeValue: '111', context: 'receiving', scannedAmount: 5, locationId: 'dock', mutationId: 's-1' };
    const first = await legacyScanBarcode(input, {}, d);
    const retry = await legacyScanBarcode(input, {}, d);
    expect(first).toMatchObject({ status: 'APPLIED', replayed: false, matchedSku: 'SKU-111', quantityChange: 5, quantity: '15', locationId: 'dock' });
    expect(retry).toMatchObject({ status: 'REPLAYED', replayed: true, quantity: '15' });
    expect(d.receive).toHaveBeenCalledTimes(1);
  });

  it('dispatches on pos, defaults the location, and works without a key', async () => {
    const d = deps();
    const res = await legacyScanBarcode({ barcodeValue: '222', context: 'POS', scannedAmount: 3 }, {}, d);
    expect(res).toMatchObject({ status: 'APPLIED', quantityChange: -3, locationId: 'default', referenceId: null });
    expect(d.dispatch).toHaveBeenCalledWith({ sku: 'SKU-222', locationId: 'default', amount: 3 });
  });

  it('rejects bad input and unknown barcodes with coded errors, releasing the key', async () => {
    const d = deps();
    await expect(legacyScanBarcode({ barcodeValue: '1', context: 'cycle_count', scannedAmount: 1 }, {}, d))
      .rejects.toMatchObject({ extensions: { code: 'BAD_USER_INPUT' } });
    await expect(legacyScanBarcode({ barcodeValue: ' ', context: 'pos', scannedAmount: 1 }, {}, d))
      .rejects.toMatchObject({ extensions: { code: 'BAD_USER_INPUT' } });
    await expect(legacyScanBarcode({ barcodeValue: '1', context: 'pos', scannedAmount: 1.5 }, {}, d))
      .rejects.toMatchObject({ extensions: { code: 'BAD_USER_INPUT' } });
    await expect(legacyScanBarcode({ barcodeValue: 'UNKNOWN', context: 'pos', scannedAmount: 1, mutationId: 'u-1' }, {}, d))
      .rejects.toMatchObject({ extensions: { code: 'NOT_FOUND' } });
    expect(keys.size).toBe(0);
  });

  it('answers 409 while the same key is still being applied', async () => {
    const d = deps();
    let release!: () => void;
    d.receive.mockImplementationOnce(() => new Promise((r) => { release = () => r({ quantity: 1, version: 1 }); }));
    const input = { barcodeValue: '9', context: 'receive', scannedAmount: 1, mutationId: 'p-1' };
    const first = legacyScanBarcode(input, {}, d);
    await new Promise((r) => setImmediate(r));
    await expect(legacyScanBarcode(input, {}, d)).rejects.toMatchObject({ extensions: { code: 'CONFLICT' } });
    release();
    await expect(first).resolves.toMatchObject({ status: 'APPLIED' });
  });
});
