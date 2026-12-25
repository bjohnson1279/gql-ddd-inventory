import { Pool } from 'pg';
import {
  CanonicalCatalogStockRepository,
  CanonicalPool,
} from './CanonicalCatalogStockRepository';
import { CanonicalJournalsOutboxRepository } from './CanonicalJournalsOutboxRepository';
import { CanonicalIdentityRepository } from './CanonicalIdentityRepository';
import { CanonicalExtendedFeaturesRepository } from './CanonicalExtendedFeaturesRepository';
import { CanonicalCycleCountRepository } from './CanonicalCycleCountRepository';
import { CanonicalApprovalRepository } from './CanonicalApprovalRepository';
import { CanonicalReportRepository } from './CanonicalReportRepository';

const SCHEMA_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_SCHEMAS = new Set(['public', 'pg_catalog', 'information_schema']);
const VALID_MODES = new Set(['legacy', 'canonical']);

export interface CanonicalStorageConfig {
  storageMode: 'legacy' | 'canonical';
  isCanonical: boolean;
  schema: string;
  databaseUrl: string | null;
}

const POSTGRES_DSN_RE = /^(postgres(?:ql)?(?:\+[a-z0-9_]+)?):\/\//i;

export function loadCanonicalStorageConfig(
  env: NodeJS.ProcessEnv = process.env
): CanonicalStorageConfig {
  const databaseUrl = (env.CANONICAL_DATABASE_URL || env.DATABASE_URL || '').trim() || null;
  const explicitMode = (env.STORAGE_MODE || '').trim().toLowerCase();
  const rawMode = explicitMode || (databaseUrl && POSTGRES_DSN_RE.test(databaseUrl) ? 'canonical' : 'legacy');
  if (!VALID_MODES.has(rawMode)) {
    throw new Error(`Unsupported STORAGE_MODE: ${rawMode} (expected 'legacy' or 'canonical')`);
  }
  const schema = (env.CANONICAL_SCHEMA || 'inventory').trim();
  if (!SCHEMA_RE.test(schema) || RESERVED_SCHEMAS.has(schema)) {
    throw new Error(`Invalid CANONICAL_SCHEMA: ${schema}`);
  }
  if (rawMode === 'canonical' && !databaseUrl) {
    throw new Error('CANONICAL_DATABASE_URL (or DATABASE_URL) is required when STORAGE_MODE=canonical');
  }
  return {
    storageMode: rawMode as 'legacy' | 'canonical',
    isCanonical: rawMode === 'canonical',
    schema,
    databaseUrl,
  };
}

export class CanonicalStorageRuntime {
  public readonly schema: string;
  public readonly catalogStock: CanonicalCatalogStockRepository;
  public readonly journalsOutbox: CanonicalJournalsOutboxRepository;
  public readonly identity: CanonicalIdentityRepository;
  public readonly extendedFeatures: CanonicalExtendedFeaturesRepository;
  public readonly cycleCounts: CanonicalCycleCountRepository;
  public readonly approvals: CanonicalApprovalRepository;
  public readonly reports: CanonicalReportRepository;
  private readonly closeFn?: () => Promise<void>;

  constructor(pool: CanonicalPool, schema: string = 'inventory', closeFn?: () => Promise<void>) {
    this.schema = schema;
    this.catalogStock = new CanonicalCatalogStockRepository(pool, schema);
    this.journalsOutbox = new CanonicalJournalsOutboxRepository(pool, schema);
    this.identity = new CanonicalIdentityRepository(pool, schema);
    this.extendedFeatures = new CanonicalExtendedFeaturesRepository(pool, schema);
    this.cycleCounts = new CanonicalCycleCountRepository(pool, schema);
    this.approvals = new CanonicalApprovalRepository(pool, schema);
    this.reports = new CanonicalReportRepository(pool, schema);
    this.closeFn = closeFn;
  }

  static fromConfig(config: CanonicalStorageConfig): CanonicalStorageRuntime {
    if (!config.isCanonical || !config.databaseUrl) {
      throw new Error('CanonicalStorageRuntime requires STORAGE_MODE=canonical and a database URL');
    }
    const isServerless = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME) || process.env.SERVERLESS === 'true';
    const poolMax = process.env.PG_POOL_MAX ? Number(process.env.PG_POOL_MAX) : (isServerless ? 2 : undefined);
    const pool = new Pool({
      connectionString: config.databaseUrl,
      ...(poolMax ? { max: poolMax } : {}),
    });
    return new CanonicalStorageRuntime(pool, config.schema, async () => {
      await pool.end();
    });
  }

  async close(): Promise<void> {
    if (this.closeFn) {
      await this.closeFn();
    }
  }
}

let activeRuntime: CanonicalStorageRuntime | null = null;

export function getCanonicalRuntime(
  env: NodeJS.ProcessEnv = process.env
): CanonicalStorageRuntime | null {
  const config = loadCanonicalStorageConfig(env);
  if (!config.isCanonical) {
    return null;
  }
  if (!activeRuntime || activeRuntime.schema !== config.schema) {
    activeRuntime = CanonicalStorageRuntime.fromConfig(config);
  }
  return activeRuntime;
}

export async function closeCanonicalRuntime(): Promise<void> {
  if (activeRuntime) {
    await activeRuntime.close();
    activeRuntime = null;
  }
}

export function setCanonicalRuntime(runtime: CanonicalStorageRuntime | null): void {
  activeRuntime = runtime;
}
