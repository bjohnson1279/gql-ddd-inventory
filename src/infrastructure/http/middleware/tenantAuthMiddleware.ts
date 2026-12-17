import type { NextFunction, Request, Response } from 'express';
import { getTenantPrisma, globalPrisma, prismaContext } from '../../persistence/prismaClient';
import { TENANTLESS_TOKEN_MESSAGE, verifyBearer } from '../../auth/tenantToken';

const AUTH_KEY = Symbol.for('inventory.gql.auth');

/** The verified token payload attached by tenantAuthMiddleware, if any. */
export function getRequestAuth<T = any>(req: Request): T | undefined {
  return (req as any)[AUTH_KEY];
}

/**
 * Express middleware for /graphql. A request with no token or an invalid one
 * continues unauthenticated (resolvers require auth where they need it). A
 * validly signed token without a tenantId claim is refused with 401: it is
 * never treated as a default tenant or given the unscoped Prisma client.
 */
export function tenantAuthMiddleware(secret: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const verified = verifyBearer(req.headers.authorization, secret);
    if (verified.kind === 'tenantless') {
      res.status(401).json({
        errors: [{ message: TENANTLESS_TOKEN_MESSAGE, extensions: { code: 'UNAUTHENTICATED' } }],
      });
      return;
    }
    const auth = verified.kind === 'ok' ? verified.auth : undefined;
    (req as any)[AUTH_KEY] = auth;
    const activePrisma = auth ? getTenantPrisma(globalPrisma, auth.tenantId) : globalPrisma;
    prismaContext.run(activePrisma, () => next());
  };
}
