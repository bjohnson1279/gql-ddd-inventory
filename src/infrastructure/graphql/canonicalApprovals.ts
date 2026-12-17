import { GraphQLError } from 'graphql';
import {
  ApprovalHandlerResult,
  CanonicalApprovalHandler,
  approvalsUseCanonicalStorage,
} from '../canonical/CanonicalApprovalHandler';
import { CanonicalStorageRuntime } from '../canonical/CanonicalStorageRuntime';

const CODES: Record<number, string> = {
  400: 'BAD_USER_INPUT',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
};

/**
 * Returns the canonical approval handler when STORAGE_MODE=canonical is set explicitly and the
 * request context carries the canonical runtime (src/index.ts sets
 * `canonicalStorage: getCanonicalRuntime()`); otherwise null so the legacy Prisma path runs.
 */
export function canonicalApprovals(context: {
  canonicalStorage?: CanonicalStorageRuntime | null;
} | undefined): CanonicalApprovalHandler | null {
  if (!approvalsUseCanonicalStorage()) return null;
  const runtime = context?.canonicalStorage ?? null;
  return runtime ? new CanonicalApprovalHandler(runtime.approvals) : null;
}

export function approvalError(status: number, message: string): GraphQLError {
  return new GraphQLError(message, {
    extensions: { code: CODES[status] ?? 'INTERNAL_SERVER_ERROR', http: { status } },
  });
}

/** Turns a handler result into its body, or a GraphQLError whose code and http status match the REST backends. */
export function unwrapApprovalResult(result: ApprovalHandlerResult): any {
  if (result.status >= 400) {
    throw approvalError(result.status, String(result.body?.error ?? 'Approval request failed'));
  }
  return result.body;
}

/** Runs the resolvers' permission check, mapping its plain errors to coded GraphQL errors. */
export function withApprovalAuth<T>(check: () => T): T {
  try {
    return check();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.startsWith('Authentication') ? 401 : message.startsWith('Forbidden') ? 403 : 500;
    throw approvalError(status, message);
  }
}
