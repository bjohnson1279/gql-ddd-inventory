import jwt from 'jsonwebtoken';
import { GraphQLError } from 'graphql';

/** Returns the value as a trimmed tenant id, or undefined when it is not a usable string. */
export function normalizeTenantId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export type BearerAuthResult<T> =
  | { kind: 'none' }
  | { kind: 'invalid' }
  | { kind: 'tenantless' }
  | { kind: 'ok'; auth: T & { tenantId: string } };

/**
 * Verifies an `Authorization: Bearer <jwt>` value (HS256 only). A validly signed
 * token without a tenantId claim is reported as `tenantless`, never mapped to a
 * default tenant: callers must refuse it.
 */
export function verifyBearer<T extends object = Record<string, unknown>>(
  authHeader: unknown,
  secret: string
): BearerAuthResult<T> {
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return { kind: 'none' };
  }
  let decoded: any;
  try {
    decoded = jwt.verify(authHeader.substring(7), secret, { algorithms: ['HS256'] });
  } catch {
    return { kind: 'invalid' };
  }
  const tenantId = normalizeTenantId(decoded?.tenantId);
  if (!tenantId) return { kind: 'tenantless' };
  return { kind: 'ok', auth: { ...decoded, tenantId } };
}

export const TENANTLESS_TOKEN_MESSAGE = 'Unauthorized: access token has no tenantId claim';

/**
 * Context helper for Apollo servers: returns the verified auth payload, or
 * undefined for no/invalid token (resolvers then require auth themselves).
 * A tenantless token is refused outright with 401 UNAUTHENTICATED.
 */
export function resolveContextAuth<T extends object = any>(
  authHeader: unknown,
  secret: string
): (T & { tenantId: string }) | undefined {
  const result = verifyBearer<T>(authHeader, secret);
  if (result.kind === 'tenantless') {
    throw new GraphQLError(TENANTLESS_TOKEN_MESSAGE, {
      extensions: { code: 'UNAUTHENTICATED', http: { status: 401 } },
    });
  }
  return result.kind === 'ok' ? result.auth : undefined;
}
