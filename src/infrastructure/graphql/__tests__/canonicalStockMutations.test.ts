import {
  canonicalStockMutations,
  scanReceivesStock,
  stockMutationError,
  unwrapStockMutationResult,
} from '../canonicalStockMutations';
import { CanonicalStockMutationHandler } from '../../canonical/CanonicalStockMutationHandler';

describe('canonicalStockMutations', () => {
  const original = process.env.STORAGE_MODE;
  afterEach(() => {
    process.env.STORAGE_MODE = original;
  });

  it('returns a handler only with STORAGE_MODE=canonical and a runtime', () => {
    process.env.STORAGE_MODE = 'legacy';
    expect(canonicalStockMutations({ canonicalStorage: { catalogStock: {} } as any })).toBeNull();
    process.env.STORAGE_MODE = 'canonical';
    expect(canonicalStockMutations({ canonicalStorage: null })).toBeNull();
    expect(canonicalStockMutations({ canonicalStorage: { catalogStock: {} } as any })).toBeInstanceOf(CanonicalStockMutationHandler);
  });

  it('maps statuses to coded GraphQL errors', () => {
    expect(unwrapStockMutationResult({ status: 200, body: { ok: true } })).toEqual({ ok: true });
    for (const [status, code] of [[400, 'BAD_USER_INPUT'], [409, 'CONFLICT'], [422, 'UNPROCESSABLE_ENTITY']] as const) {
      try {
        unwrapStockMutationResult({ status, body: { error: 'nope' } });
        fail('expected an error');
      } catch (err: any) {
        expect(err.extensions).toMatchObject({ code, http: { status } });
      }
    }
    expect(stockMutationError(501, 'off').extensions).toMatchObject({ code: 'NOT_IMPLEMENTED', http: { status: 501 } });
  });

  it('tells receiving scans from dispatching ones', () => {
    expect(scanReceivesStock('Receiving')).toBe(true);
    expect(scanReceivesStock('pos')).toBe(false);
    expect(scanReceivesStock(undefined)).toBe(false);
  });
});
