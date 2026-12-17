import {
  IdempotencyKeyReuseError,
  InsufficientStockError,
  InvalidIdempotencyKeyError,
  OptimisticConcurrencyError,
} from '../CanonicalCatalogStockRepository';
import {
  CanonicalStockMutationHandler,
  stockMutationsUseCanonicalStorage,
} from '../CanonicalStockMutationHandler';

const stock = { tenantId: 't1', variantId: 'v1', sku: 'SKU-1', locationId: 'loc-1', quantity: '5', allocated: '0', inTransit: '0', version: 1 };

function makeRepo(overrides: Partial<Record<'receiveStock' | 'dispatchStock' | 'findVariantByBarcode', jest.Mock>> = {}) {
  return {
    receiveStock: jest.fn(async (p: any) => ({ ...stock, mutationId: p.mutationId, replayed: false })),
    dispatchStock: jest.fn(async (p: any) => ({ ...stock, mutationId: p.mutationId, replayed: false })),
    findVariantByBarcode: jest.fn(async (_t: string, v: string) => (v === 'BC-1' ? { variantId: 'v1', sku: 'SKU-1' } : null)),
    ...overrides,
  } as any;
}

describe('CanonicalStockMutationHandler', () => {
  it('is enabled only by an explicit STORAGE_MODE=canonical', () => {
    expect(stockMutationsUseCanonicalStorage({ STORAGE_MODE: ' Canonical ' } as any)).toBe(true);
    expect(stockMutationsUseCanonicalStorage({ DATABASE_URL: 'postgres://x' } as any)).toBe(false);
  });

  it('takes the key from the header or mutationId and refuses a mismatch', async () => {
    const repo = makeRepo();
    const h = new CanonicalStockMutationHandler(repo);
    const body = { variantId: 'v1', locationId: 'loc-1', quantity: 5 };
    expect((await h.mutate('receive', 't1', 'k-1', body)).status).toBe(200);
    expect(repo.receiveStock).toHaveBeenLastCalledWith(expect.objectContaining({ tenantId: 't1', mutationId: 'k-1', reason: 'receive' }));
    expect((await h.mutate('dispatch', 't1', undefined, { ...body, mutationId: 'k-2' })).status).toBe(200);
    expect(repo.dispatchStock).toHaveBeenLastCalledWith(expect.objectContaining({ mutationId: 'k-2' }));
    expect((await h.mutate('receive', 't1', ['k-3'], { ...body, mutationId: 'k-3' })).status).toBe(200);
    const mismatch = await h.mutate('receive', 't1', 'k-4', { ...body, mutationId: 'k-5' });
    expect(mismatch).toEqual({ status: 400, body: { error: 'Idempotency-Key header and mutationId disagree' } });
  });

  it('guards tenant and body shape', async () => {
    const h = new CanonicalStockMutationHandler(makeRepo());
    expect((await h.mutate('receive', '', 'k', {})).status).toBe(401);
    expect((await h.mutate('receive', 't1', 'k', { tenantId: 't2', variantId: 'v1', locationId: 'l' })).status).toBe(403);
    expect((await h.mutate('receive', 't1', 'k', { variantId: 'v1' })).status).toBe(400);
  });

  it('maps repository errors to HTTP statuses and marks replays', async () => {
    const body = { variantId: 'v1', locationId: 'loc-1', quantity: 5 };
    const cases: Array<[Error, number]> = [
      [new InvalidIdempotencyKeyError('missing'), 400],
      [new IdempotencyKeyReuseError('reused'), 422],
      [new OptimisticConcurrencyError('stale'), 409],
      [new InsufficientStockError('short'), 409],
      [new Error('receive quantity must be positive'), 400],
    ];
    for (const [err, status] of cases) {
      const h = new CanonicalStockMutationHandler(makeRepo({ receiveStock: jest.fn().mockRejectedValue(err) }));
      expect((await h.mutate('receive', 't1', 'k', body)).status).toBe(status);
    }
    const boom = new CanonicalStockMutationHandler(makeRepo({ receiveStock: jest.fn().mockRejectedValue(new Error('db down')) }));
    await expect(boom.mutate('receive', 't1', 'k', body)).rejects.toThrow('db down');

    const replayed = new CanonicalStockMutationHandler(
      makeRepo({ receiveStock: jest.fn(async () => ({ ...stock, mutationId: 'k', replayed: true })) })
    );
    const res = await replayed.mutate('receive', 't1', 'k', body);
    expect(res.headers).toEqual({ 'Idempotent-Replayed': 'true' });
    expect(res.body.replayed).toBe(true);
  });

  it('applies receiving and pos scans by barcode', async () => {
    const repo = makeRepo();
    const h = new CanonicalStockMutationHandler(repo);
    const recv = await h.scan('t1', 'scan-1', { barcodeValue: ' BC-1 ', context: 'receiving', scannedAmount: 4, locationId: 'loc-1' });
    expect(recv.status).toBe(200);
    expect(recv.body).toMatchObject({ status: 'APPLIED', matchedSku: 'SKU-1', quantityChange: 4, referenceId: 'scan-1', context: 'receiving' });
    expect(repo.receiveStock).toHaveBeenLastCalledWith(expect.objectContaining({ variantId: 'v1', quantity: 4, reason: 'scan:receiving' }));

    const pos = await h.scan('t1', undefined, { barcodeValue: 'BC-1', context: 'POS', scannedAmount: 2, mutationId: 'scan-2' });
    expect(pos.body).toMatchObject({ quantityChange: -2, locationId: 'loc-1' });
    expect(repo.dispatchStock).toHaveBeenLastCalledWith(expect.objectContaining({ locationId: 'default', mutationId: 'scan-2' }));

    expect((await h.scan('t1', 'k', { barcodeValue: 'BC-404', context: 'pos', scannedAmount: 1 })).status).toBe(404);
    expect((await h.scan('t1', 'k', { context: 'pos', scannedAmount: 1 })).status).toBe(400);
    expect((await h.scan('t1', 'k', { barcodeValue: 'BC-1', context: 'cycle_count', scannedAmount: 1 })).status).toBe(400);
    expect((await h.scan('t1', 'k', { barcodeValue: 'BC-1', context: 'pos', tenantId: 't9' })).status).toBe(403);

    const replay = new CanonicalStockMutationHandler(
      makeRepo({ dispatchStock: jest.fn(async () => ({ ...stock, mutationId: 'k', replayed: true })) })
    );
    expect((await replay.scan('t1', 'k', { barcodeValue: 'BC-1', context: 'pos', scannedAmount: 1 })).body.status).toBe('REPLAYED');
  });
});
