import { CanonicalPool, CanonicalQueryClient } from './CanonicalCatalogStockRepository';

const SCHEMA_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_SCHEMAS = new Set(['public', 'pg_catalog', 'information_schema']);

function normalizeEmail(email: string): string {
  const normalized = (email || '').trim().toLowerCase();
  if (!normalized) {
    throw new Error('email must be a non-empty string');
  }
  return normalized;
}

function encodeMetadata(metadata?: Record<string, unknown> | null): string {
  if (metadata === undefined || metadata === null) {
    return '{}';
  }
  if (typeof metadata !== 'object' || Array.isArray(metadata)) {
    throw new Error('sourceMetadata must be a plain JSON object');
  }
  return JSON.stringify(metadata);
}

function decodeMetadata(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (typeof raw === 'string') {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return { ...(raw as Record<string, unknown>) };
  }
  return {};
}

export interface CanonicalTenantRecord {
  id: string;
  name: string;
  sourceMetadata: Record<string, unknown>;
  createdAt: string | null;
}

export interface CanonicalPermissionRecord {
  tenantId: string;
  id: string;
  sourceMetadata: Record<string, unknown>;
}

export interface CanonicalRoleRecord {
  tenantId: string;
  id: string;
  name: string;
  sourceMetadata: Record<string, unknown>;
}

export interface CanonicalUserRecord {
  tenantId: string;
  id: string;
  email: string;
  passwordHash: string;
  role: string;
  active: boolean;
  displayName: string | null;
  sourceMetadata: Record<string, unknown>;
  createdAt: string | null;
}

export interface CanonicalUserAuthorization {
  user: CanonicalUserRecord;
  roles: CanonicalRoleRecord[];
  permissions: string[];
}

export interface CreateCanonicalUserInput {
  id: string;
  email: string;
  passwordHash: string;
  role?: string;
  active?: boolean;
  displayName?: string | null;
  sourceMetadata?: Record<string, unknown>;
}

/**
 * Explicit `inventory.*` repository for Identity & RBAC (migrations 0001 + 0003).
 *
 * - Sets transaction-local RLS context via `set_config('inventory.tenant_id', $1, true)`
 * - Normalizes emails (`lower(btrim(email))`)
 * - Maintains `users.role` strictly as a compatibility projection (`NONE`, single `role_id`,
 *   or `MULTIPLE`) and NEVER trusts `users.role` for authorization checks.
 */
export class CanonicalIdentityRepository {
  public readonly schema: string;

  constructor(private readonly pool: CanonicalPool, schema: string = 'inventory') {
    if (!SCHEMA_RE.test(schema) || RESERVED_SCHEMAS.has(schema)) {
      throw new Error(`Invalid canonical schema name: ${schema}`);
    }
    this.schema = schema;
  }

  private tbl(name: string): string {
    return `"${this.schema}"."${name}"`;
  }

  private async withTenantTx<T>(
    tenantId: string,
    fn: (client: CanonicalQueryClient) => Promise<T>
  ): Promise<T> {
    if (!tenantId || !tenantId.trim()) {
      throw new Error('tenantId is required for canonical RLS context');
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('inventory.tenant_id', $1, true)", [tenantId]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback error
      }
      throw err;
    } finally {
      client.release();
    }
  }

  private mapTenant(row: any): CanonicalTenantRecord {
    return {
      id: String(row.id),
      name: String(row.name),
      sourceMetadata: decodeMetadata(row.source_metadata),
      createdAt: row.created_at != null ? String(row.created_at) : null,
    };
  }

  private mapUser(row: any): CanonicalUserRecord {
    return {
      tenantId: String(row.tenant_id),
      id: String(row.id),
      email: String(row.email),
      passwordHash: String(row.password_hash),
      role: String(row.role),
      active: Boolean(row.active),
      displayName: row.display_name != null ? String(row.display_name) : null,
      sourceMetadata: decodeMetadata(row.source_metadata),
      createdAt: row.created_at != null ? String(row.created_at) : null,
    };
  }

  private async syncUserRoleProjection(
    client: CanonicalQueryClient,
    tenantId: string,
    userId: string
  ): Promise<string> {
    const res = await client.query(
      `SELECT role_id FROM ${this.tbl('user_roles')}
       WHERE tenant_id = $1 AND user_id = $2
       ORDER BY role_id ASC`,
      [tenantId, userId]
    );
    const roleIds = res.rows.map((r: any) => String(r.role_id));
    const projected =
      roleIds.length === 1 ? roleIds[0] : roleIds.length > 1 ? 'MULTIPLE' : 'NONE';
    await client.query(
      `UPDATE ${this.tbl('users')} SET role = $1
       WHERE tenant_id = $2 AND id = $3`,
      [projected, tenantId, userId]
    );
    return projected;
  }

  // ------------------------------------------------------------------
  // Tenants
  // ------------------------------------------------------------------

  async upsertTenant(
    tenantId: string,
    name: string,
    sourceMetadata?: Record<string, unknown>
  ): Promise<CanonicalTenantRecord> {
    if (!name || !name.trim()) {
      throw new Error('tenant name must be non-empty');
    }
    const metaJson = encodeMetadata(sourceMetadata);
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO ${this.tbl('tenants')} (id, name, source_metadata)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (id) DO UPDATE
           SET name = EXCLUDED.name, source_metadata = EXCLUDED.source_metadata
         RETURNING id, name, source_metadata, created_at`,
        [tenantId, name, metaJson]
      );
      return this.mapTenant(res.rows[0]);
    });
  }

  async getTenant(tenantId: string): Promise<CanonicalTenantRecord | null> {
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, name, source_metadata, created_at
         FROM ${this.tbl('tenants')} WHERE id = $1`,
        [tenantId]
      );
      return res.rows.length > 0 ? this.mapTenant(res.rows[0]) : null;
    });
  }

  // ------------------------------------------------------------------
  // Permissions & Roles
  // ------------------------------------------------------------------

  async upsertPermission(
    tenantId: string,
    permissionId: string,
    sourceMetadata?: Record<string, unknown>
  ): Promise<CanonicalPermissionRecord> {
    if (!permissionId || !permissionId.trim()) {
      throw new Error('permissionId must be non-empty');
    }
    const metaJson = encodeMetadata(sourceMetadata);
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO ${this.tbl('permissions')} (tenant_id, id, source_metadata)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (tenant_id, id) DO UPDATE
           SET source_metadata = EXCLUDED.source_metadata
         RETURNING tenant_id, id, source_metadata`,
        [tenantId, permissionId, metaJson]
      );
      const row = res.rows[0];
      return {
        tenantId: String(row.tenant_id),
        id: String(row.id),
        sourceMetadata: decodeMetadata(row.source_metadata),
      };
    });
  }

  async upsertRole(
    tenantId: string,
    roleId: string,
    name: string,
    sourceMetadata?: Record<string, unknown>
  ): Promise<CanonicalRoleRecord> {
    if (!roleId || !roleId.trim()) {
      throw new Error('roleId must be non-empty');
    }
    if (!name || !name.trim()) {
      throw new Error('role name must be non-empty');
    }
    const metaJson = encodeMetadata(sourceMetadata);
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO ${this.tbl('roles')} (tenant_id, id, name, source_metadata)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (tenant_id, id) DO UPDATE
           SET name = EXCLUDED.name, source_metadata = EXCLUDED.source_metadata
         RETURNING tenant_id, id, name, source_metadata`,
        [tenantId, roleId, name, metaJson]
      );
      const row = res.rows[0];
      return {
        tenantId: String(row.tenant_id),
        id: String(row.id),
        name: String(row.name),
        sourceMetadata: decodeMetadata(row.source_metadata),
      };
    });
  }

  async grantPermissionToRole(
    tenantId: string,
    roleId: string,
    permissionId: string,
    sourceMetadata?: Record<string, unknown>
  ): Promise<void> {
    const metaJson = encodeMetadata(sourceMetadata);
    await this.withTenantTx(tenantId, async (client) => {
      await client.query(
        `INSERT INTO ${this.tbl('role_permissions')}
           (tenant_id, role_id, permission_id, source_metadata)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (tenant_id, role_id, permission_id) DO NOTHING`,
        [tenantId, roleId, permissionId, metaJson]
      );
    });
  }

  async revokePermissionFromRole(
    tenantId: string,
    roleId: string,
    permissionId: string
  ): Promise<boolean> {
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `DELETE FROM ${this.tbl('role_permissions')}
         WHERE tenant_id = $1 AND role_id = $2 AND permission_id = $3`,
        [tenantId, roleId, permissionId]
      );
      return (res.rowCount || 0) > 0;
    });
  }

  async listRolePermissions(tenantId: string, roleId: string): Promise<string[]> {
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT permission_id FROM ${this.tbl('role_permissions')}
         WHERE tenant_id = $1 AND role_id = $2
         ORDER BY permission_id ASC`,
        [tenantId, roleId]
      );
      return res.rows.map((r: any) => String(r.permission_id));
    });
  }

  // ------------------------------------------------------------------
  // Users & Role Memberships
  // ------------------------------------------------------------------

  async createUser(
    tenantId: string,
    input: CreateCanonicalUserInput
  ): Promise<CanonicalUserRecord> {
    const normEmail = normalizeEmail(input.email);
    const metaJson = encodeMetadata(input.sourceMetadata);
    const role = input.role ?? 'NONE';
    const active = input.active ?? true;
    const displayName = input.displayName ?? null;
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO ${this.tbl('users')}
           (tenant_id, id, email, password_hash, role, active, display_name, source_metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         RETURNING tenant_id, id, email, password_hash, role, active,
                   display_name, source_metadata, created_at`,
        [tenantId, input.id, normEmail, input.passwordHash, role, active, displayName, metaJson]
      );
      return this.mapUser(res.rows[0]);
    });
  }

  async getUserById(tenantId: string, userId: string): Promise<CanonicalUserRecord | null> {
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT tenant_id, id, email, password_hash, role, active,
                display_name, source_metadata, created_at
         FROM ${this.tbl('users')}
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, userId]
      );
      return res.rows.length > 0 ? this.mapUser(res.rows[0]) : null;
    });
  }

  async getUserByEmail(tenantId: string, email: string): Promise<CanonicalUserRecord | null> {
    const normEmail = normalizeEmail(email);
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT tenant_id, id, email, password_hash, role, active,
                display_name, source_metadata, created_at
         FROM ${this.tbl('users')}
         WHERE tenant_id = $1 AND email = $2`,
        [tenantId, normEmail]
      );
      return res.rows.length > 0 ? this.mapUser(res.rows[0]) : null;
    });
  }

  async setUserActive(
    tenantId: string,
    userId: string,
    active: boolean
  ): Promise<CanonicalUserRecord | null> {
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `UPDATE ${this.tbl('users')} SET active = $1
         WHERE tenant_id = $2 AND id = $3
         RETURNING tenant_id, id, email, password_hash, role, active,
                   display_name, source_metadata, created_at`,
        [active, tenantId, userId]
      );
      return res.rows.length > 0 ? this.mapUser(res.rows[0]) : null;
    });
  }

  async assignRoleToUser(
    tenantId: string,
    userId: string,
    roleId: string,
    sourceMetadata?: Record<string, unknown>
  ): Promise<string> {
    const metaJson = encodeMetadata(sourceMetadata);
    return this.withTenantTx(tenantId, async (client) => {
      await client.query(
        `INSERT INTO ${this.tbl('user_roles')}
           (tenant_id, user_id, role_id, source_metadata)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (tenant_id, user_id, role_id) DO NOTHING`,
        [tenantId, userId, roleId, metaJson]
      );
      return this.syncUserRoleProjection(client, tenantId, userId);
    });
  }

  async revokeRoleFromUser(
    tenantId: string,
    userId: string,
    roleId: string
  ): Promise<{ removed: boolean; projectedRole: string }> {
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `DELETE FROM ${this.tbl('user_roles')}
         WHERE tenant_id = $1 AND user_id = $2 AND role_id = $3`,
        [tenantId, userId, roleId]
      );
      const removed = (res.rowCount || 0) > 0;
      const projectedRole = await this.syncUserRoleProjection(client, tenantId, userId);
      return { removed, projectedRole };
    });
  }

  async getUserAuthorization(
    tenantId: string,
    userId: string
  ): Promise<CanonicalUserAuthorization | null> {
    return this.withTenantTx(tenantId, async (client) => {
      const userRes = await client.query(
        `SELECT tenant_id, id, email, password_hash, role, active,
                display_name, source_metadata, created_at
         FROM ${this.tbl('users')}
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, userId]
      );
      if (userRes.rows.length === 0) {
        return null;
      }
      const user = this.mapUser(userRes.rows[0]);

      const rolesRes = await client.query(
        `SELECT r.tenant_id, r.id, r.name, r.source_metadata
         FROM ${this.tbl('user_roles')} ur
         JOIN ${this.tbl('roles')} r
           ON r.tenant_id = ur.tenant_id AND r.id = ur.role_id
         WHERE ur.tenant_id = $1 AND ur.user_id = $2
         ORDER BY r.id ASC`,
        [tenantId, userId]
      );
      const roles: CanonicalRoleRecord[] = rolesRes.rows.map((r: any) => ({
        tenantId: String(r.tenant_id),
        id: String(r.id),
        name: String(r.name),
        sourceMetadata: decodeMetadata(r.source_metadata),
      }));

      const permsRes = await client.query(
        `SELECT DISTINCT rp.permission_id
         FROM ${this.tbl('user_roles')} ur
         JOIN ${this.tbl('role_permissions')} rp
           ON rp.tenant_id = ur.tenant_id AND rp.role_id = ur.role_id
         WHERE ur.tenant_id = $1 AND ur.user_id = $2
         ORDER BY rp.permission_id ASC`,
        [tenantId, userId]
      );
      const permissions = permsRes.rows.map((r: any) => String(r.permission_id));

      return { user, roles, permissions };
    });
  }

  async hasPermission(
    tenantId: string,
    userId: string,
    permissionId: string
  ): Promise<boolean> {
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT 1
         FROM ${this.tbl('users')} u
         JOIN ${this.tbl('user_roles')} ur
           ON ur.tenant_id = u.tenant_id AND ur.user_id = u.id
         JOIN ${this.tbl('role_permissions')} rp
           ON rp.tenant_id = ur.tenant_id AND rp.role_id = ur.role_id
         WHERE u.tenant_id = $1
           AND u.id = $2
           AND u.active = true
           AND rp.permission_id = $3
         LIMIT 1`,
        [tenantId, userId, permissionId]
      );
      return res.rows.length > 0;
    });
  }
}
