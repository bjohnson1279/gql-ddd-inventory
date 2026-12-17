import jwt from 'jsonwebtoken';
import { GraphQLError } from 'graphql';
import {
  normalizeTenantId,
  resolveContextAuth,
  verifyBearer,
} from '../../../src/infrastructure/auth/tenantToken';
import { tenantAuthMiddleware, getRequestAuth } from '../../../src/infrastructure/http/middleware/tenantAuthMiddleware';
import { prismaContext, globalPrisma } from '../../../src/infrastructure/persistence/prismaClient';
import { isJestUnitTestRun } from '../../../src/infrastructure/graphql/resolvers';

const SECRET = 'tenant-token-test-secret';
const bearer = (claims: object, key = SECRET) => `Bearer ${jwt.sign(claims, key, { algorithm: 'HS256' })}`;

describe('verifyBearer', () => {
  it('classifies missing, invalid, tenantless and valid tokens', () => {
    expect(verifyBearer(undefined, SECRET)).toEqual({ kind: 'none' });
    expect(verifyBearer('Basic abc', SECRET)).toEqual({ kind: 'none' });
    expect(verifyBearer('Bearer not-a-jwt', SECRET)).toEqual({ kind: 'invalid' });
    expect(verifyBearer(bearer({ tenantId: 't1' }, 'other-key'), SECRET)).toEqual({ kind: 'invalid' });
    expect(verifyBearer(bearer({ actorId: 'u1', role: 'admin' }), SECRET)).toEqual({ kind: 'tenantless' });
    expect(verifyBearer(bearer({ tenantId: '   ' }), SECRET)).toEqual({ kind: 'tenantless' });
    expect(verifyBearer(bearer({ tenantId: { value: 't1' } }), SECRET)).toEqual({ kind: 'tenantless' });
    expect(verifyBearer(bearer({ tenantId: ' t1 ', actorId: 'u1' }), SECRET)).toMatchObject({
      kind: 'ok',
      auth: { tenantId: 't1', actorId: 'u1' },
    });
  });

  it('refuses tokens signed with a non-HS256 algorithm', () => {
    const none = jwt.sign({ tenantId: 't1' }, '', { algorithm: 'none' });
    expect(verifyBearer(`Bearer ${none}`, SECRET)).toEqual({ kind: 'invalid' });
  });

  it('normalizeTenantId rejects non-strings and blanks', () => {
    expect(normalizeTenantId('t1')).toBe('t1');
    expect(normalizeTenantId('')).toBeUndefined();
    expect(normalizeTenantId(7)).toBeUndefined();
  });
});

describe('resolveContextAuth (subgraph context)', () => {
  it('returns the payload for a tenant token and undefined without one', () => {
    expect(resolveContextAuth(bearer({ tenantId: 't1' }), SECRET)).toMatchObject({ tenantId: 't1' });
    expect(resolveContextAuth(undefined, SECRET)).toBeUndefined();
    expect(resolveContextAuth('Bearer junk', SECRET)).toBeUndefined();
  });

  it('throws 401 UNAUTHENTICATED for a tenantless token instead of defaulting a tenant', () => {
    let error: unknown;
    try {
      resolveContextAuth(bearer({ actorId: 'u1', role: 'admin' }), SECRET);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(GraphQLError);
    expect((error as GraphQLError).extensions).toMatchObject({ code: 'UNAUTHENTICATED', http: { status: 401 } });
  });
});

describe('tenantAuthMiddleware (/graphql)', () => {
  function run(authorization?: string) {
    const req: any = { headers: authorization ? { authorization } : {} };
    const res: any = { statusCode: 200, body: undefined };
    res.status = jest.fn((code: number) => { res.statusCode = code; return res; });
    res.json = jest.fn((body: any) => { res.body = body; return res; });
    let nextCalled = false;
    let boundPrisma: unknown;
    tenantAuthMiddleware(SECRET)(req, res, () => {
      nextCalled = true;
      boundPrisma = prismaContext.getStore();
    });
    return { req, res, nextCalled, boundPrisma };
  }

  it('rejects a validly signed token without a tenantId with 401 and never reaches GraphQL', () => {
    const { res, nextCalled } = run(bearer({ actorId: 'u1', role: 'admin' }));
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
    expect(res.body.errors[0].extensions.code).toBe('UNAUTHENTICATED');
  });

  it('binds a tenant-scoped client and exposes the auth payload for a tenant token', () => {
    const { req, nextCalled, boundPrisma } = run(bearer({ tenantId: 't1', actorId: 'u1', role: 'admin' }));
    expect(nextCalled).toBe(true);
    expect(getRequestAuth(req)).toMatchObject({ tenantId: 't1', actorId: 'u1' });
    expect(boundPrisma).toBeDefined();
  });

  it('lets unauthenticated requests through without auth (resolvers enforce it)', () => {
    for (const header of [undefined, 'Bearer junk']) {
      const { req, nextCalled, boundPrisma } = run(header);
      expect(nextCalled).toBe(true);
      expect(getRequestAuth(req)).toBeUndefined();
      expect(boundPrisma).toBe(globalPrisma);
    }
  });
});

describe('isJestUnitTestRun', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env.NODE_ENV = saved.NODE_ENV;
    process.env.JEST_WORKER_ID = saved.JEST_WORKER_ID;
  });

  it('is true only inside a Jest worker with NODE_ENV=test', () => {
    expect(isJestUnitTestRun()).toBe(true);
    delete process.env.JEST_WORKER_ID;
    expect(isJestUnitTestRun()).toBe(false);
    process.env.JEST_WORKER_ID = '1';
    process.env.NODE_ENV = 'production';
    expect(isJestUnitTestRun()).toBe(false);
  });
});
