import { CRDTStockResolver, PNCounterState } from '../../domain/crdt/CRDTStockResolver';

export interface CrdtRegionEntry {
  regionId: string;
  count: number;
}

export interface CrdtReplicaRecord {
  tenantId: string;
  sku: string;
  locationId: string;
  increments: Record<string, number>;
  decrements: Record<string, number>;
  version: number;
  updatedAt: string;
}

const fallbackStore = new Map<string, CrdtReplicaRecord>();
const initializedClients = new WeakSet<object>();

function getTenantId(context: any): string {
  const tenantId = context?.auth?.tenantId || context?.user?.tenantId || context?.tenantId;
  if (!tenantId) {
    throw new Error('Authentication required for CRDT replication operations');
  }
  return tenantId;
}

async function ensureTable(prisma: any): Promise<void> {
  if (initializedClients.has(prisma)) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS crdt_replica_states (
      tenant_id TEXT NOT NULL,
      sku TEXT NOT NULL,
      location_id TEXT NOT NULL,
      increments JSONB NOT NULL DEFAULT '{}'::jsonb,
      decrements JSONB NOT NULL DEFAULT '{}'::jsonb,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (tenant_id, sku, location_id)
    )
  `);
  initializedClients.add(prisma);
}

function mapRow(row: any): CrdtReplicaRecord {
  const increments = typeof row.increments === 'string' ? JSON.parse(row.increments) : (row.increments || {});
  const decrements = typeof row.decrements === 'string' ? JSON.parse(row.decrements) : (row.decrements || {});
  return {
    tenantId: row.tenant_id,
    sku: row.sku,
    locationId: row.location_id,
    increments,
    decrements,
    version: Number(row.version),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function toGraphQL(record: CrdtReplicaRecord) {
  const toList = (rec: Record<string, number>): CrdtRegionEntry[] =>
    Object.entries(rec)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([regionId, count]) => ({ regionId, count }));
  return {
    tenantId: record.tenantId,
    sku: record.sku,
    locationId: record.locationId,
    increments: toList(record.increments),
    decrements: toList(record.decrements),
    value: CRDTStockResolver.getValue({
      sku: record.sku,
      increments: record.increments,
      decrements: record.decrements,
    }),
    version: record.version,
    updatedAt: record.updatedAt,
  };
}

async function loadRecord(context: any, tenantId: string, sku: string, locationId: string): Promise<CrdtReplicaRecord | null> {
  const prisma = context?.prisma;
  if (prisma?.$queryRawUnsafe) {
    await ensureTable(prisma);
    const rows = await prisma.$queryRawUnsafe(
      `SELECT tenant_id, sku, location_id, increments, decrements, version, updated_at
       FROM crdt_replica_states WHERE tenant_id = $1 AND sku = $2 AND location_id = $3`,
      tenantId,
      sku,
      locationId
    );
    return rows.length > 0 ? mapRow(rows[0]) : null;
  }
  return fallbackStore.get(`${tenantId}::${sku}::${locationId}`) ?? null;
}

async function saveRecord(context: any, record: CrdtReplicaRecord): Promise<CrdtReplicaRecord> {
  const prisma = context?.prisma;
  if (prisma?.$executeRawUnsafe) {
    await ensureTable(prisma);
    await prisma.$executeRawUnsafe(
      `INSERT INTO crdt_replica_states (tenant_id, sku, location_id, increments, decrements, version, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7::timestamptz)
       ON CONFLICT (tenant_id, sku, location_id) DO UPDATE SET
         increments = EXCLUDED.increments,
         decrements = EXCLUDED.decrements,
         version = EXCLUDED.version,
         updated_at = EXCLUDED.updated_at`,
      record.tenantId,
      record.sku,
      record.locationId,
      JSON.stringify(record.increments),
      JSON.stringify(record.decrements),
      record.version,
      record.updatedAt
    );
    return record;
  }
  fallbackStore.set(`${record.tenantId}::${record.sku}::${record.locationId}`, record);
  return record;
}

export function resetCrdtFallbackStore(): void {
  fallbackStore.clear();
}

export const crdtResolvers = {
  Query: {
    crdtState: async (_: any, { sku, locationId }: { sku: string; locationId: string }, context: any) => {
      const tenantId = getTenantId(context);
      const record = await loadRecord(context, tenantId, sku, locationId);
      return record ? toGraphQL(record) : null;
    },
    crdtStates: async (_: any, __: any, context: any) => {
      const tenantId = getTenantId(context);
      const prisma = context?.prisma;
      if (prisma?.$queryRawUnsafe) {
        await ensureTable(prisma);
        const rows = await prisma.$queryRawUnsafe(
          `SELECT tenant_id, sku, location_id, increments, decrements, version, updated_at
           FROM crdt_replica_states WHERE tenant_id = $1 ORDER BY sku ASC, location_id ASC`,
          tenantId
        );
        return rows.map((r: any) => toGraphQL(mapRow(r)));
      }
      return Array.from(fallbackStore.values())
        .filter((r) => r.tenantId === tenantId)
        .map(toGraphQL);
    },
  },
  Mutation: {
    crdtIncrement: async (
      _: any,
      { sku, locationId, regionId, amount }: { sku: string; locationId: string; regionId: string; amount: number },
      context: any
    ) => {
      const tenantId = getTenantId(context);
      if (amount <= 0) throw new Error('amount must be positive');
      const existing = await loadRecord(context, tenantId, sku, locationId);
      const base: PNCounterState = existing
        ? { sku, increments: existing.increments, decrements: existing.decrements }
        : CRDTStockResolver.createStockCounter(sku);
      const next = CRDTStockResolver.increment(base, regionId, amount);
      const saved = await saveRecord(context, {
        tenantId,
        sku,
        locationId,
        increments: next.increments,
        decrements: next.decrements,
        version: (existing?.version || 0) + 1,
        updatedAt: new Date().toISOString(),
      });
      return toGraphQL(saved);
    },
    crdtDecrement: async (
      _: any,
      { sku, locationId, regionId, amount }: { sku: string; locationId: string; regionId: string; amount: number },
      context: any
    ) => {
      const tenantId = getTenantId(context);
      if (amount <= 0) throw new Error('amount must be positive');
      const existing = await loadRecord(context, tenantId, sku, locationId);
      const base: PNCounterState = existing
        ? { sku, increments: existing.increments, decrements: existing.decrements }
        : CRDTStockResolver.createStockCounter(sku);
      const next = CRDTStockResolver.decrement(base, regionId, amount);
      const saved = await saveRecord(context, {
        tenantId,
        sku,
        locationId,
        increments: next.increments,
        decrements: next.decrements,
        version: (existing?.version || 0) + 1,
        updatedAt: new Date().toISOString(),
      });
      return toGraphQL(saved);
    },
    crdtMerge: async (
      _: any,
      {
        sku,
        locationId,
        increments,
        decrements,
      }: { sku: string; locationId: string; increments: CrdtRegionEntry[]; decrements: CrdtRegionEntry[] },
      context: any
    ) => {
      const tenantId = getTenantId(context);
      const incMap: Record<string, number> = {};
      const decMap: Record<string, number> = {};
      for (const entry of increments) {
        if (entry.count < 0) throw new Error(`Negative counter value for region ${entry.regionId}`);
        incMap[entry.regionId] = entry.count;
      }
      for (const entry of decrements) {
        if (entry.count < 0) throw new Error(`Negative counter value for region ${entry.regionId}`);
        decMap[entry.regionId] = entry.count;
      }
      const existing = await loadRecord(context, tenantId, sku, locationId);
      const base: PNCounterState = existing
        ? { sku, increments: existing.increments, decrements: existing.decrements }
        : CRDTStockResolver.createStockCounter(sku);
      const merged = CRDTStockResolver.merge(base, { sku, increments: incMap, decrements: decMap });
      const saved = await saveRecord(context, {
        tenantId,
        sku,
        locationId,
        increments: merged.increments,
        decrements: merged.decrements,
        version: (existing?.version || 0) + 1,
        updatedAt: new Date().toISOString(),
      });
      return toGraphQL(saved);
    },
  },
};
