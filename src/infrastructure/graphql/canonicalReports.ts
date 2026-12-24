import { CanonicalReportHandler, ReportHandlerResult, reportsUseCanonicalStorage } from '../canonical/CanonicalReportHandler';
import { approvalError } from './canonicalApprovals';

/**
 * Returns the canonical report handler when STORAGE_MODE=canonical is set explicitly and the
 * request context carries the canonical runtime; otherwise null so the legacy Prisma path runs.
 */
export function canonicalReports(context: any): CanonicalReportHandler | null {
  if (!reportsUseCanonicalStorage()) return null;
  const runtime = context?.canonicalStorage ?? null;
  return runtime ? new CanonicalReportHandler(runtime.reports) : null;
}

/** The handler for an operation that exists only on canonical storage. */
export function requireCanonicalReports(context: any): CanonicalReportHandler {
  const handler = canonicalReports(context);
  if (!handler) throw approvalError(501, 'Report exports need STORAGE_MODE=canonical');
  return handler;
}

/** The same rule as Express's report routes: reports:<action>, a wildcard, or the admin role. */
export function requireReportPermission(auth: any, action: 'read' | 'write'): { tenantId: string; actorId: string | undefined } {
  if (!auth?.tenantId) throw approvalError(401, 'Authentication required: Access token is missing or invalid.');
  const held = (Array.isArray(auth.permissions) ? auth.permissions : []).map((p: unknown) => String(p).toLowerCase());
  const allowed = auth.role === 'admin' || [`reports:${action}`, 'reports:*', '*:*'].some((p) => held.includes(p));
  if (!allowed) throw approvalError(403, `Forbidden: Missing permission 'reports:${action}'`);
  return { tenantId: auth.tenantId, actorId: auth.userId ?? auth.actorId ?? auth.sub };
}

export function unwrapReport(result: ReportHandlerResult): any {
  if (result.status >= 400) throw approvalError(result.status, String(result.body?.error ?? 'Report request failed'));
  return result.body;
}

/** `filters` is a JSON string in the GraphQL schema; anything that is not JSON is the caller's mistake. */
export function parseReportFilters(filters: string | null | undefined): unknown {
  if (!filters) return {};
  try {
    return JSON.parse(filters);
  } catch {
    throw approvalError(400, 'Report filters must be a JSON object');
  }
}

// The legacy schema's non-null fields that the canonical contract does not have.
export const toReportDefinition = (r: any) => ({ ...r, filters: JSON.stringify(r.filters), grouping: '{}', updatedAt: r.createdAt });
export const toReportSchedule = (s: any) => ({ ...s, updatedAt: s.lastRunAt ?? s.createdAt });
export const toReportExecution = (e: any) => ({ ...e, updatedAt: e.completedAt ?? e.createdAt });
