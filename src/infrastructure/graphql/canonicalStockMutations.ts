import {
  CanonicalStockMutationHandler,
  StockMutationHandlerResult,
  stockMutationsUseCanonicalStorage,
} from '../canonical/CanonicalStockMutationHandler';
import { CanonicalStorageRuntime } from '../canonical/CanonicalStorageRuntime';
import { approvalError } from './canonicalApprovals';

const CODES: Record<number, string> = { 422: 'UNPROCESSABLE_ENTITY', 501: 'NOT_IMPLEMENTED' };

/**
 * Returns the idempotent canonical stock handler when STORAGE_MODE=canonical is set explicitly
 * and the request context carries the canonical runtime; otherwise null.
 */
export function canonicalStockMutations(context: {
  canonicalStorage?: CanonicalStorageRuntime | null;
} | undefined): CanonicalStockMutationHandler | null {
  if (!stockMutationsUseCanonicalStorage()) return null;
  const runtime = context?.canonicalStorage ?? null;
  return runtime ? new CanonicalStockMutationHandler(runtime.catalogStock) : null;
}

export function stockMutationError(status: number, message: string) {
  const err = approvalError(status, message);
  if (CODES[status]) (err.extensions as any).code = CODES[status];
  return err;
}

/** Turns a handler result into its body, or a GraphQLError whose code and http status match the REST backends. */
export function unwrapStockMutationResult(result: StockMutationHandlerResult): any {
  if (result.status >= 400) {
    throw stockMutationError(result.status, String(result.body?.error ?? 'Stock mutation failed'));
  }
  return result.body;
}

/** Scan contexts that receive stock; the others the handler accepts dispatch it. */
export function scanReceivesStock(context: unknown): boolean {
  return ['receiving', 'receive'].includes(String(context ?? '').toLowerCase());
}
