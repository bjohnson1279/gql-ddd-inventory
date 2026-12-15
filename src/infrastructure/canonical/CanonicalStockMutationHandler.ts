import {
  CanonicalCatalogStockRepository,
  CanonicalStockMutationResult,
  IdempotencyKeyReuseError,
  InsufficientStockError,
  InvalidIdempotencyKeyError,
  OptimisticConcurrencyError,
} from './CanonicalCatalogStockRepository';

/**
 * Scans and direct stock mutations move to the shared schema only when STORAGE_MODE=canonical is
 * set explicitly, as with cycle counts and approvals.
 */
export function stockMutationsUseCanonicalStorage(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.STORAGE_MODE || '').trim().toLowerCase() === 'canonical';
}

export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';
export const IDEMPOTENT_REPLAYED_HEADER = 'Idempotent-Replayed';

export interface StockMutationHandlerResult {
  status: number;
  body: any;
  headers?: Record<string, string>;
}

/** Scan contexts that move stock, and the direction each one moves it. */
const SCAN_DIRECTIONS: Record<string, 'receive' | 'dispatch'> = {
  receiving: 'receive',
  receive: 'receive',
  pos: 'dispatch',
  dispatch: 'dispatch',
};

/**
 * Transport-neutral, idempotent stock mutations for STORAGE_MODE=canonical.
 *
 * Every call needs an idempotency key: the `Idempotency-Key` header, or `mutationId` in the body.
 * When both are sent they must match. The first call with a key applies the change; a retry with
 * the same key and the same request answers 200 with the original outcome, `replayed: true` and
 * an `Idempotent-Replayed: true` header, and changes nothing. A key reused for a different
 * request answers 422. `authTenantId` comes from the verified token; a body tenantId naming
 * another tenant is refused with 403.
 */
export class CanonicalStockMutationHandler {
  constructor(private readonly repo: CanonicalCatalogStockRepository) {}

  static keyFrom(headerKey: unknown, body: any): { key?: string; error?: StockMutationHandlerResult } {
    const header = Array.isArray(headerKey) ? headerKey[0] : headerKey;
    const fromHeader = typeof header === 'string' && header.trim() !== '' ? header.trim() : undefined;
    const rawBody = body?.mutationId ?? body?.idempotencyKey;
    const fromBody = typeof rawBody === 'string' && rawBody.trim() !== '' ? rawBody.trim() : undefined;
    if (fromHeader && fromBody && fromHeader !== fromBody) {
      return { error: { status: 400, body: { error: 'Idempotency-Key header and mutationId disagree' } } };
    }
    return { key: fromHeader ?? fromBody };
  }

  private static guard(authTenantId: string | undefined | null, body: any): StockMutationHandlerResult | null {
    if (typeof authTenantId !== 'string' || authTenantId.trim() === '') {
      return { status: 401, body: { error: 'Invalid or missing authenticated tenant context' } };
    }
    const claimed = body?.tenantId ?? body?.tenant_id;
    if (claimed !== undefined && claimed !== null && claimed !== '' && claimed !== authTenantId) {
      return { status: 403, body: { error: 'Tenant ID mismatch' } };
    }
    return null;
  }

  private static ok(result: CanonicalStockMutationResult, extra: Record<string, unknown> = {}): StockMutationHandlerResult {
    return {
      status: 200,
      body: { ...result, ...extra },
      headers: result.replayed ? { [IDEMPOTENT_REPLAYED_HEADER]: 'true' } : undefined,
    };
  }

  private static fromError(err: unknown): StockMutationHandlerResult {
    if (err instanceof InvalidIdempotencyKeyError) return { status: 400, body: { error: err.message } };
    if (err instanceof IdempotencyKeyReuseError) return { status: 422, body: { error: err.message } };
    if (err instanceof OptimisticConcurrencyError || err instanceof InsufficientStockError) {
      return { status: 409, body: { error: err.message } };
    }
    if (err instanceof Error && /quantity must be positive/.test(err.message)) {
      return { status: 400, body: { error: err.message } };
    }
    throw err;
  }

  async mutate(
    direction: 'receive' | 'dispatch',
    authTenantId: string | undefined | null,
    headerKey: unknown,
    body: any
  ): Promise<StockMutationHandlerResult> {
    const denied = CanonicalStockMutationHandler.guard(authTenantId, body);
    if (denied) return denied;
    const { key, error } = CanonicalStockMutationHandler.keyFrom(headerKey, body);
    if (error) return error;
    if (typeof body?.variantId !== 'string' || typeof body?.locationId !== 'string') {
      return { status: 400, body: { error: 'variantId and locationId are required' } };
    }
    try {
      const params = {
        tenantId: authTenantId as string,
        variantId: body.variantId,
        locationId: body.locationId,
        quantity: body.quantity,
        mutationId: key as string,
        reason: body.reason || direction,
        expectedVersion: body.expectedVersion !== undefined && body.expectedVersion !== null ? Number(body.expectedVersion) : undefined,
      };
      const result = direction === 'receive' ? await this.repo.receiveStock(params) : await this.repo.dispatchStock(params);
      return CanonicalStockMutationHandler.ok(result);
    } catch (err) {
      return CanonicalStockMutationHandler.fromError(err);
    }
  }

  /**
   * Applies a barcode scan: `receiving` receives and `pos` dispatches `scannedAmount` of the
   * scanned variant at `locationId`. Accepts the client's scan body
   * ({ barcodeValue, context, scannedAmount, locationId, mutationId }).
   */
  async scan(authTenantId: string | undefined | null, headerKey: unknown, body: any): Promise<StockMutationHandlerResult> {
    const denied = CanonicalStockMutationHandler.guard(authTenantId, body);
    if (denied) return denied;
    const { key, error } = CanonicalStockMutationHandler.keyFrom(headerKey, body);
    if (error) return error;
    const barcode = body?.barcodeValue ?? body?.rawScan;
    const context = String(body?.context ?? '').toLowerCase();
    const direction = SCAN_DIRECTIONS[context];
    if (typeof barcode !== 'string' || barcode.trim() === '') {
      return { status: 400, body: { error: 'barcodeValue is required' } };
    }
    if (!direction) {
      return { status: 400, body: { error: `Scan context '${context}' does not move stock; use receiving or pos` } };
    }
    const amount = body?.scannedAmount ?? body?.quantity ?? body?.payload?.amount;
    const locationId = typeof body?.locationId === 'string' && body.locationId.trim() ? body.locationId : 'default';
    try {
      const variant = await this.repo.findVariantByBarcode(authTenantId as string, barcode.trim());
      if (!variant) return { status: 404, body: { error: 'Barcode not registered' } };
      const params = {
        tenantId: authTenantId as string,
        variantId: variant.variantId,
        locationId,
        quantity: amount,
        mutationId: key as string,
        reason: `scan:${context}`,
      };
      const result = direction === 'receive' ? await this.repo.receiveStock(params) : await this.repo.dispatchStock(params);
      const change = Number(amount);
      return CanonicalStockMutationHandler.ok(result, {
        status: result.replayed ? 'REPLAYED' : 'APPLIED',
        barcodeValue: barcode.trim(),
        context,
        matchedSku: variant.sku,
        quantityChange: direction === 'receive' ? change : -change,
        referenceId: key,
      });
    } catch (err) {
      return CanonicalStockMutationHandler.fromError(err);
    }
  }
}
