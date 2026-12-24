import { CanonicalStorageRuntime, getCanonicalRuntime } from '../canonical/CanonicalStorageRuntime';

let timer: NodeJS.Timeout | null = null;

/** Forced RLS hides the list of tenants from the runtime role, so the operator names them. */
const tenantsOf = (env: NodeJS.ProcessEnv) =>
  (env.REPORTING_WORKER_TENANT || '').split(',').map((t) => t.trim()).filter(Boolean);

/** One pass over the configured tenants; returns how many reports ran. */
export async function runDueCanonicalReports(
  runtime: CanonicalStorageRuntime | null = getCanonicalRuntime(),
  env: NodeJS.ProcessEnv = process.env
): Promise<number> {
  let ran = 0;
  for (const tenant of runtime ? tenantsOf(env) : []) {
    try {
      ran += (await runtime!.reports.runDue(tenant)).length;
    } catch (error) {
      console.error({ context: 'CanonicalReportWorker', message: 'Scheduled reports failed', error });
    }
  }
  return ran;
}

export function startCanonicalReportWorker(env: NodeJS.ProcessEnv = process.env, intervalMs = 60000): void {
  if (tenantsOf(env).length === 0) {
    console.warn('[CanonicalReportWorker] REPORTING_WORKER_TENANT is not set; scheduled reports will not run');
    return;
  }
  if (!timer) timer = setInterval(() => void runDueCanonicalReports(getCanonicalRuntime(env), env), intervalMs);
}

export function stopCanonicalReportWorker(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
