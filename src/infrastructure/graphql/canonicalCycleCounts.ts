import { GraphQLError } from 'graphql';
import {
  CanonicalCycleCountHandler,
  CycleCountHandlerResult,
  cycleCountsUseCanonicalStorage,
} from '../canonical/CanonicalCycleCountHandler';
import { CanonicalStorageRuntime } from '../canonical/CanonicalStorageRuntime';

const CODES: Record<number, string> = {
  400: 'BAD_USER_INPUT',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
};

/**
 * Returns the canonical cycle-count handler when STORAGE_MODE=canonical is set explicitly and the
 * request context carries the canonical runtime (src/index.ts sets
 * `canonicalStorage: getCanonicalRuntime()`); otherwise null so the legacy path runs.
 */
export function canonicalCycleCounts(context: {
  canonicalStorage?: CanonicalStorageRuntime | null;
} | undefined): CanonicalCycleCountHandler | null {
  if (!cycleCountsUseCanonicalStorage()) return null;
  const runtime = context?.canonicalStorage ?? null;
  return runtime ? new CanonicalCycleCountHandler(runtime.cycleCounts) : null;
}

/** Turns a handler result into its body, or a GraphQLError whose code and http status match the REST backends. */
export function unwrapCycleCountResult(result: CycleCountHandlerResult): any {
  if (result.status >= 400) {
    throw new GraphQLError(String(result.body?.error ?? 'Cycle count request failed'), {
      extensions: { code: CODES[result.status] ?? 'INTERNAL_SERVER_ERROR', http: { status: result.status } },
    });
  }
  return result.body;
}

/** Maps the resolvers' plain authorization errors to coded GraphQL errors. */
export function asCycleCountAuthError(err: unknown): never {
  const message = err instanceof Error ? err.message : String(err);
  const status = message.startsWith('Authentication') ? 401 : message.startsWith('Forbidden') ? 403 : 500;
  throw new GraphQLError(message, {
    extensions: { code: CODES[status] ?? 'INTERNAL_SERVER_ERROR', http: { status } },
  });
}
