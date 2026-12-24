import { CanonicalReportRepository } from '../CanonicalReportRepository';
import { CanonicalReportHandler, reportsUseCanonicalStorage } from '../CanonicalReportHandler';
import { CanonicalPool } from '../CanonicalCatalogStockRepository';

/**
 * Statuses and how the schema's report functions are called. The functions themselves, forced RLS
 * and the exported bytes are proven against PostgreSQL 16 by the parent repository's
 * tests/harness/test_canonical_reports.py and test_canonical_report_backends.py.
 */
function setup(answers: Record<string, any> = {}) {
  const calls: Array<{ sql: string; params?: any[] }> = [];
  const release = jest.fn();
  const pool: CanonicalPool = {
    connect: async () => ({
      release,
      query: async (sql: string, params?: any[]) => {
        calls.push({ sql, params });
        const fn = /"inventory"\.(\w+)\(/.exec(sql)?.[1];
        const answer = fn ? answers[fn] : [];
        if (answer instanceof Error) throw answer;
        return { rows: (Array.isArray(answer) ? answer : [answer ?? null]).map((value) => ({ value })) };
      },
    }),
  };
  return { handler: new CanonicalReportHandler(new CanonicalReportRepository(pool)), calls, release };
}

const refused = (code: string, message: string) => Object.assign(new Error(message), { code });
const paramsOf = (calls: any[], fn: string) => calls.find((c) => c.sql.includes(`.${fn}(`))?.params;

describe('CanonicalReportHandler', () => {
  test('is used only when canonical storage is asked for explicitly', () => {
    expect(reportsUseCanonicalStorage({ STORAGE_MODE: ' Canonical ' } as any)).toBe(true);
    expect(reportsUseCanonicalStorage({ DATABASE_URL: 'postgres://x' } as any)).toBe(false);
  });

  test('scopes every call to the token tenant in one transaction', async () => {
    const { handler, calls, release } = setup({ list_reports: [{ id: 'r1' }] });
    expect(await handler.list('t1')).toEqual({ status: 200, body: { reports: [{ id: 'r1' }] } });
    expect(calls.map((c) => c.sql.split(' ')[0])).toEqual(['BEGIN', 'SELECT', 'SELECT', 'COMMIT']);
    expect(calls[1].params).toEqual(['t1']);
    expect(release).toHaveBeenCalledTimes(1);
  });

  test('takes the creator from the token and passes only text and an object to the schema', async () => {
    const { handler, calls } = setup({ create_report: { id: 'r1' } });
    const res = await handler.create('t1', 'u1', { name: 'Stock', type: 'STOCK', description: 7, createdBy: 'spoof' });
    expect(res).toEqual({ status: 201, body: { success: true, report: { id: 'r1' } } });
    expect(paramsOf(calls, 'create_report')?.slice(1)).toEqual(['Stock', null, 'STOCK', '{}', 'u1']);
  });

  test.each([
    [401, undefined, 'u1', {}],
    [401, 't1', ' ', {}],
    [403, 't1', 'u1', { tenantId: 't2' }],
    [403, 't1', 'u1', { tenant_id: 't2' }],
  ])('refuses with %i before touching the database', async (status, tenant, actor, input) => {
    const { handler, calls } = setup();
    expect((await handler.create(tenant, actor, input)).status).toBe(status);
    expect((await handler.execute(tenant, actor, 'r1', input)).status).toBe(status);
    expect((await handler.schedule(tenant, actor, 'r1', input)).status).toBe(status);
    expect(calls).toEqual([]);
  });

  test('shows a refusal from the schema but not an internal error', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const bad = setup({ run_report: refused('22023', 'Report format must be csv or json') });
    expect(await bad.handler.execute('t1', 'u1', 'r1', { format: 'pdf' })).toEqual({ status: 400, body: { error: 'Report format must be csv or json' } });
    expect(bad.calls.at(-1)?.sql).toBe('ROLLBACK');
    const broken = setup({ run_report: refused('08006', 'password=hunter2') });
    expect(await broken.handler.execute('t1', 'u1', 'r1', {})).toEqual({ status: 500, body: { error: 'Internal server error' } });
    expect(broken.release).toHaveBeenCalled();
    log.mockRestore();
  });

  test('answers 404 for anything the tenant does not have', async () => {
    const { handler } = setup();
    const statuses = await Promise.all([
      handler.execute('t1', 'u1', 'x', null), handler.execution('t1', 'x'), handler.content('t1', 'x'),
      handler.schedule('t1', 'u1', 'x', null), handler.setScheduleActive('t1', 'x', { active: true }),
    ]);
    expect(statuses.map((r) => r.status)).toEqual([404, 404, 404, 404, 404]);
  });

  test('runs a report now, as csv unless told otherwise', async () => {
    const { handler, calls } = setup({ run_report: { id: 'e1', status: 'COMPLETED' } });
    const res = await handler.execute('t1', 'u1', 'r1', undefined);
    expect(res).toEqual({ status: 202, body: { success: true, executionId: 'e1', execution: { id: 'e1', status: 'COMPLETED' } } });
    const [report, , format, actor] = paramsOf(calls, 'run_report')!;
    expect([report, format, actor]).toEqual(['r1', 'csv', 'u1']);
  });

  test.each([
    ['csv', 'text/csv; charset=utf-8', 'a\r\n'],
    ['json', 'application/json; charset=utf-8', '{}'],
    ['csv', 'text/csv; charset=utf-8', ''],
  ])('serves a finished %s export as a file', async (format, contentType, content) => {
    const { handler } = setup({ get_report_execution: { id: 'e1', format }, report_content: content });
    expect(await handler.content('t1', 'e1')).toEqual({ status: 200, body: { contentType, filename: `report-e1.${format}`, content } });
  });

  test('says why a failed export has no file', async () => {
    const { handler } = setup({ get_report_execution: { id: 'e1', format: 'csv', error: 'Too many rows' } });
    expect(await handler.content('t1', 'e1')).toEqual({ status: 409, body: { error: 'Too many rows' } });
  });

  test('schedules, lists, pauses and runs what is due', async () => {
    const { handler, calls } = setup({
      schedule_report: { id: 's1' }, list_report_schedules: [{ id: 's1' }], set_report_schedule_active: { id: 's1', active: false },
      run_due_reports: [{ id: 'e1' }], list_report_executions: [{ id: 'e1' }], get_report_execution: { id: 'e1' },
    });
    expect((await handler.schedule('t1', 'u1', 'r1', { cronExpression: '0 9 * * *' })).status).toBe(201);
    expect(paramsOf(calls, 'schedule_report')?.slice(2)).toEqual(['0 9 * * *', 'csv', 'INTERNAL', 'u1']);
    expect((await handler.schedules('t1')).body).toEqual({ schedules: [{ id: 's1' }] });
    expect((await handler.setScheduleActive('t1', 's1', { active: false })).body).toEqual({ schedule: { id: 's1', active: false } });
    await handler.setScheduleActive('t1', 's1', { active: 'yes' });
    expect(calls.filter((c) => c.sql.includes('set_report_schedule_active')).map((c) => c.params![1])).toEqual([false, null]);
    expect((await handler.runDue('t1')).body).toEqual({ executions: [{ id: 'e1' }] });
    expect((await handler.executions('t1')).body).toEqual({ executions: [{ id: 'e1' }] });
    expect((await handler.execution('t1', 'e1')).body).toEqual({ execution: { id: 'e1' } });
  });

  test('rejects unusable schemas', () => {
    for (const schema of ['public', 'bad-name']) expect(() => new CanonicalReportRepository({} as any, schema)).toThrow('Invalid canonical schema');
  });
});
