import { CanonicalIdentityRepository } from '../CanonicalIdentityRepository';
import { CanonicalPool, CanonicalQueryClient } from '../CanonicalCatalogStockRepository';

function makeMockPool(responses: Array<{ rows?: any[]; rowCount?: number }>) {
  const queries: Array<{ sql: string; params?: any[] }> = [];
  let idx = 0;
  const client: CanonicalQueryClient = {
    query: jest.fn(async (sql: string, params?: any[]) => {
      queries.push({ sql, params });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rows: [], rowCount: 0 };
      }
      const next = responses[idx++] || { rows: [], rowCount: 0 };
      return { rows: next.rows ?? [], rowCount: next.rowCount ?? (next.rows?.length ?? 0) };
    }),
    release: jest.fn(),
  };
  const pool: CanonicalPool = {
    connect: jest.fn(async () => client),
  };
  return { pool, client, queries };
}

describe('CanonicalIdentityRepository', () => {
  test('rejects reserved or invalid schema names', () => {
    const { pool } = makeMockPool([]);
    for (const bad of ['public', 'pg_catalog', 'information_schema', '1bad', 'inv;DROP']) {
      expect(() => new CanonicalIdentityRepository(pool, bad)).toThrow();
    }
    const repo = new CanonicalIdentityRepository(pool, 'inventory');
    expect(repo.schema).toBe('inventory');
  });

  test('createUser normalizes email and sets transaction-local RLS context', async () => {
    const { pool, queries } = makeMockPool([
      { rows: [] }, // set_config
      {
        rows: [
          {
            tenant_id: 't-1',
            id: 'u-1',
            email: 'alice@example.com',
            password_hash: '$2b$12$hash',
            role: 'NONE',
            active: true,
            display_name: 'Alice',
            source_metadata: { legacy: true },
            created_at: '2026-12-03T00:00:00Z',
          },
        ],
      },
    ]);
    const repo = new CanonicalIdentityRepository(pool, 'inventory');
    const user = await repo.createUser('t-1', {
      id: 'u-1',
      email: '  ALICE@Example.COM ',
      passwordHash: '$2b$12$hash',
      displayName: 'Alice',
      sourceMetadata: { legacy: true },
    });

    expect(user.email).toBe('alice@example.com');
    expect(user.role).toBe('NONE');
    expect(user.sourceMetadata).toEqual({ legacy: true });
    expect(queries[1].sql).toContain("set_config('inventory.tenant_id'");
    expect(queries[2].params?.[2]).toBe('alice@example.com');
  });

  test('assignRoleToUser and revokeRoleFromUser sync users.role compatibility projection', async () => {
    const { pool, queries } = makeMockPool([
      { rows: [] }, // set_config
      { rows: [] }, // insert user_roles
      { rows: [{ role_id: 'admin' }, { role_id: 'auditor' }] }, // select user_roles
      { rows: [] }, // update users.role
    ]);
    const repo = new CanonicalIdentityRepository(pool, 'inventory');
    const projected = await repo.assignRoleToUser('t-1', 'u-1', 'auditor');

    expect(projected).toBe('MULTIPLE');
    expect(queries[4].params?.[0]).toBe('MULTIPLE');

    const { pool: pool2 } = makeMockPool([
      { rows: [] }, // set_config
      { rows: [], rowCount: 1 }, // delete user_roles
      { rows: [] }, // select user_roles
      { rows: [] }, // update users.role
    ]);
    const repo2 = new CanonicalIdentityRepository(pool2, 'inventory');
    const revoked = await repo2.revokeRoleFromUser('t-1', 'u-1', 'auditor');
    expect(revoked).toEqual({ removed: true, projectedRole: 'NONE' });
  });

  test('hasPermission checks active flag and explicit role_permissions join', async () => {
    const { pool, queries } = makeMockPool([
      { rows: [] }, // set_config
      { rows: [{ '?column?': 1 }] },
    ]);
    const repo = new CanonicalIdentityRepository(pool, 'inventory');
    const allowed = await repo.hasPermission('t-1', 'u-1', 'inventory:write');

    expect(allowed).toBe(true);
    expect(queries[2].sql).toContain('"inventory"."user_roles"');
    expect(queries[2].sql).toContain('"inventory"."role_permissions"');
    expect(queries[2].sql).toContain('u.active = true');
  });
});
