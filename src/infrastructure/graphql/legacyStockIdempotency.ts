import { InvalidIdempotencyKeyError } from '../canonical/CanonicalCatalogStockRepository';
import {
  IdempotencyConflictError,
  StockMutationKeyStore,
  runLegacyIdempotent,
} from '../idempotency/LegacyStockMutationGuard';
import { prisma } from '../persistence/prismaClient';
import { scanReceivesStock, stockMutationError } from './canonicalStockMutations';

type Resolver = (parent: any, args: any, context: any) => Promise<any>;

const store = (): StockMutationKeyStore => (prisma as any).stockMutationKeyModel;

/** Maps idempotency failures onto coded GraphQL errors (400 / 409 / 422); rethrows the rest. */
function asGraphQLError(err: unknown): never {
  if (err instanceof IdempotencyConflictError) throw stockMutationError(err.status, err.message);
  if (err instanceof InvalidIdempotencyKeyError) throw stockMutationError(400, err.message);
  throw err;
}

/**
 * Wraps a legacy receiveStock / dispatchStock resolver: with an idempotencyKey argument the
 * mutation runs once per tenant and key, and a retry returns the first result. The caller's
 * permission is checked before a replay too.
 */
export function legacyIdempotentStockResolver(
  op: 'receive' | 'dispatch',
  authorize: (context: any) => { tenantId: string },
  resolver: Resolver,
): Resolver {
  return async (parent, args, context) => {
    if (args?.idempotencyKey === undefined || args?.idempotencyKey === null) {
      return resolver(parent, args, context);
    }
    const { tenantId } = authorize(context);
    try {
      const { value } = await runLegacyIdempotent(
        store(),
        tenantId,
        args.idempotencyKey,
        { op, sku: args.sku, locationId: args.locationId, amount: args.amount },
        () => resolver(parent, args, context),
      );
      return value;
    } catch (err) {
      return asGraphQLError(err);
    }
  };
}

export interface LegacyScanDeps {
  authorize: (receives: boolean) => { tenantId: string };
  resolveSku: (barcodeValue: string) => Promise<string | null>;
  receive: (args: { sku: string; locationId: string; amount: number }) => Promise<any>;
  dispatch: (args: { sku: string; locationId: string; amount: number }) => Promise<any>;
}

const SCAN_CONTEXTS = new Set(['receiving', 'receive', 'pos', 'dispatch']);

/**
 * scanBarcode without STORAGE_MODE=canonical: resolves the barcode to a SKU and receives or
 * dispatches through the legacy receiveStock / dispatchStock path. With input.mutationId the
 * scan is applied once and a retry comes back with status REPLAYED.
 */
export async function legacyScanBarcode(input: any, _context: any, deps: LegacyScanDeps) {
  const context = String(input?.context ?? '').toLowerCase();
  if (!SCAN_CONTEXTS.has(context)) {
    throw stockMutationError(400, `Unsupported scan context: ${input?.context}`);
  }
  const receives = scanReceivesStock(context);
  const { tenantId } = deps.authorize(receives);
  const barcodeValue = typeof input?.barcodeValue === 'string' ? input.barcodeValue.trim() : '';
  if (!barcodeValue) throw stockMutationError(400, 'barcodeValue is required');
  const amount = Number(input?.scannedAmount);
  if (!Number.isInteger(amount) || amount <= 0) {
    throw stockMutationError(400, 'scannedAmount must be a positive whole number');
  }
  const locationId = typeof input?.locationId === 'string' && input.locationId.trim() ? input.locationId.trim() : 'default';

  try {
    const { value, replayed } = await runLegacyIdempotent(
      store(),
      tenantId,
      input?.mutationId,
      { op: 'scan', barcodeValue, context: receives ? 'receive' : 'dispatch', locationId, amount },
      async () => {
        const sku = await deps.resolveSku(barcodeValue);
        if (!sku) throw stockMutationError(404, `Barcode ${barcodeValue} is not registered`);
        const item = receives
          ? await deps.receive({ sku, locationId, amount })
          : await deps.dispatch({ sku, locationId, amount });
        return {
          status: 'APPLIED',
          replayed: false,
          matchedSku: sku,
          variantId: null,
          locationId,
          quantityChange: receives ? amount : -amount,
          quantity: item?.quantity === undefined ? null : String(item.quantity),
          version: item?.version ?? null,
          details: `${context} scan of ${barcodeValue}`,
          occurredAt: new Date().toISOString(),
          referenceId: input?.mutationId ?? null,
        };
      },
    );
    return replayed ? { ...value, status: 'REPLAYED', replayed: true } : value;
  } catch (err) {
    return asGraphQLError(err);
  }
}
