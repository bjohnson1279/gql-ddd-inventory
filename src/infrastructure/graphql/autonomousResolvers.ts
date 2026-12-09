import crypto from 'crypto';
import {
  AutonomousInventoryEngine,
  StockItemMetric,
} from '../../application/autonomous/AutonomousInventoryEngine';

export interface AutonomousExecutionLogRecord {
  id: string;
  tenantId: string;
  sku: string;
  action: string;
  quantity: number;
  mode: 'HUMAN_IN_THE_LOOP' | 'FULLY_AUTONOMOUS';
  status: 'PENDING_APPROVAL' | 'EXECUTED' | 'REJECTED';
  triggerSource: 'MANUAL' | 'SCHEDULED_WORKER';
  createdAt: string;
  decidedAt: string | null;
}

const VALID_MODES = new Set(['HUMAN_IN_THE_LOOP', 'FULLY_AUTONOMOUS']);
const VALID_STATUSES = new Set(['PENDING_APPROVAL', 'EXECUTED', 'REJECTED']);

const fallbackLogs = new Map<string, AutonomousExecutionLogRecord>();
const initializedClients = new WeakSet<object>();

function getTenantId(context: any): string {
  const tenantId = context?.auth?.tenantId || context?.user?.tenantId || context?.tenantId;
  if (!tenantId) {
    throw new Error('Authentication required for autonomous inventory operations');
  }
  return tenantId;
}

async function ensureTable(prisma: any): Promise<void> {
  if (initializedClients.has(prisma)) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS autonomous_execution_logs (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      sku TEXT NOT NULL,
      action TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      mode TEXT NOT NULL DEFAULT 'HUMAN_IN_THE_LOOP',
      status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
      trigger_source TEXT NOT NULL DEFAULT 'MANUAL',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      decided_at TIMESTAMPTZ NULL
    )
  `);
  initializedClients.add(prisma);
}

function mapRow(row: any): AutonomousExecutionLogRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    sku: row.sku,
    action: row.action,
    quantity: Number(row.quantity),
    mode: row.mode,
    status: row.status,
    triggerSource: row.trigger_source,
    createdAt: new Date(row.created_at).toISOString(),
    decidedAt: row.decided_at ? new Date(row.decided_at).toISOString() : null,
  };
}

async function saveLog(context: any, record: AutonomousExecutionLogRecord): Promise<AutonomousExecutionLogRecord> {
  const prisma = context?.prisma;
  if (prisma?.$executeRawUnsafe) {
    await ensureTable(prisma);
    await prisma.$executeRawUnsafe(
      `INSERT INTO autonomous_execution_logs (id, tenant_id, sku, action, quantity, mode, status, trigger_source, created_at, decided_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10::timestamptz)
       ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, decided_at = EXCLUDED.decided_at`,
      record.id,
      record.tenantId,
      record.sku,
      record.action,
      record.quantity,
      record.mode,
      record.status,
      record.triggerSource,
      record.createdAt,
      record.decidedAt
    );
    return record;
  }
  fallbackLogs.set(`${record.tenantId}::${record.id}`, record);
  return record;
}

async function getLog(context: any, tenantId: string, id: string): Promise<AutonomousExecutionLogRecord | null> {
  const prisma = context?.prisma;
  if (prisma?.$queryRawUnsafe) {
    await ensureTable(prisma);
    const rows = await prisma.$queryRawUnsafe(
      `SELECT * FROM autonomous_execution_logs WHERE tenant_id = $1 AND id = $2`,
      tenantId,
      id
    );
    return rows.length > 0 ? mapRow(rows[0]) : null;
  }
  return fallbackLogs.get(`${tenantId}::${id}`) ?? null;
}

export class AutonomousSchedulerWorker {
  private timer: NodeJS.Timeout | null = null;

  get isRunning(): boolean {
    return this.timer !== null;
  }

  start(intervalMs: number, tickFn: () => Promise<void>): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void tickFn().catch(() => {});
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export function resetAutonomousFallbackLogs(): void {
  fallbackLogs.clear();
}

export const autonomousResolvers = {
  Query: {
    autonomousLogs: async (_: any, { status }: { status?: string }, context: any) => {
      const tenantId = getTenantId(context);
      const normalized = status ? status.trim().toUpperCase() : undefined;
      if (normalized && !VALID_STATUSES.has(normalized)) {
        throw new Error(`Unsupported status: ${status}`);
      }
      const prisma = context?.prisma;
      if (prisma?.$queryRawUnsafe) {
        await ensureTable(prisma);
        const rows = normalized
          ? await prisma.$queryRawUnsafe(
              `SELECT * FROM autonomous_execution_logs WHERE tenant_id = $1 AND status = $2 ORDER BY created_at DESC`,
              tenantId,
              normalized
            )
          : await prisma.$queryRawUnsafe(
              `SELECT * FROM autonomous_execution_logs WHERE tenant_id = $1 ORDER BY created_at DESC`,
              tenantId
            );
        return rows.map((r: any) => mapRow(r));
      }
      return Array.from(fallbackLogs.values()).filter(
        (r) => r.tenantId === tenantId && (!normalized || r.status === normalized)
      );
    },
  },
  Mutation: {
    runAutonomousCycle: async (
      _: any,
      { items, mode = 'HUMAN_IN_THE_LOOP' }: { items: StockItemMetric[]; mode?: string },
      context: any
    ) => {
      const tenantId = getTenantId(context);
      const normalizedMode = mode.trim().toUpperCase();
      if (!VALID_MODES.has(normalizedMode)) {
        throw new Error(`Unsupported autonomous mode: ${mode}`);
      }
      const engine = new AutonomousInventoryEngine(normalizedMode as 'HUMAN_IN_THE_LOOP' | 'FULLY_AUTONOMOUS');
      const recommendations = engine.evaluateStockHealth(items);
      const logs: AutonomousExecutionLogRecord[] = [];
      for (const rec of recommendations) {
        const status = normalizedMode === 'FULLY_AUTONOMOUS' ? 'EXECUTED' : 'PENDING_APPROVAL';
        const now = new Date().toISOString();
        const saved = await saveLog(context, {
          id: `auto-${crypto.randomBytes(6).toString('hex')}`,
          tenantId,
          sku: rec.sku,
          action: 'AUTO_REORDER',
          quantity: rec.recommendedOrderQuantity,
          mode: normalizedMode as 'HUMAN_IN_THE_LOOP' | 'FULLY_AUTONOMOUS',
          status,
          triggerSource: 'MANUAL',
          createdAt: now,
          decidedAt: status === 'EXECUTED' ? now : null,
        });
        logs.push(saved);
      }
      return { runCount: logs.length, logs };
    },
    approveAutonomousLog: async (_: any, { id }: { id: string }, context: any) => {
      const tenantId = getTenantId(context);
      const existing = await getLog(context, tenantId, id);
      if (!existing) throw new Error('Autonomous execution log not found');
      if (existing.status !== 'PENDING_APPROVAL') {
        throw new Error(`Log is already ${existing.status}`);
      }
      return saveLog(context, {
        ...existing,
        status: 'EXECUTED',
        decidedAt: new Date().toISOString(),
      });
    },
    rejectAutonomousLog: async (_: any, { id }: { id: string }, context: any) => {
      const tenantId = getTenantId(context);
      const existing = await getLog(context, tenantId, id);
      if (!existing) throw new Error('Autonomous execution log not found');
      if (existing.status !== 'PENDING_APPROVAL') {
        throw new Error(`Log is already ${existing.status}`);
      }
      return saveLog(context, {
        ...existing,
        status: 'REJECTED',
        decidedAt: new Date().toISOString(),
      });
    },
  },
};
