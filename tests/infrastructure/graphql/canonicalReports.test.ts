import { reportResolvers } from '../../../src/infrastructure/graphql/reportResolvers';

const { Query, Mutation } = reportResolvers as any;
const definition = { id: 'r1', tenantId: 't1', filters: { sku: 'A' }, createdAt: 'then' };
const execution = { id: 'e1', format: 'csv', status: 'COMPLETED', createdAt: 'then', completedAt: 'now' };
const schedule = { id: 's1', createdAt: 'then', lastRunAt: null };

/** End-to-end behaviour on PostgreSQL is proven by the parent repository's test_canonical_report_backends.py. */
describe('report resolvers on canonical storage', () => {
  const previous = process.env.STORAGE_MODE;
  let reports: Record<string, jest.Mock>;
  const context = (auth: any = {}) => ({
    prisma: {}, canonicalStorage: { reports }, auth: { tenantId: 't1', userId: 'u1', permissions: ['reports:read', 'reports:write'], ...auth },
  });

  beforeEach(() => {
    process.env.STORAGE_MODE = 'canonical';
    reports = {
      create: jest.fn(async () => definition), list: jest.fn(async () => [definition]), run: jest.fn(async () => execution),
      listExecutions: jest.fn(async () => [execution]), getExecution: jest.fn(async () => execution),
      content: jest.fn(async () => ({ contentType: 'text/csv', filename: 'report-e1.csv', content: 'a' })),
      schedule: jest.fn(async () => schedule), listSchedules: jest.fn(async () => [schedule]),
      setScheduleActive: jest.fn(async () => schedule), runDue: jest.fn(async () => [execution]),
    };
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.STORAGE_MODE;
    else process.env.STORAGE_MODE = previous;
  });

  const status = (promise: Promise<any>) => promise.then(() => 200, (e) => e.extensions?.http?.status);

  test('fills the non-null fields that the shared contract does not have', async () => {
    expect(await Query.reports(null, {}, context())).toEqual([{ ...definition, filters: '{"sku":"A"}', grouping: '{}', updatedAt: 'then' }]);
    expect((await Query.reportExecution(null, { id: 'e1' }, context())).updatedAt).toBe('now');
    expect((await Query.reportSchedules(null, {}, context()))[0].updatedAt).toBe('then');
  });

  test('passes parsed filters and the token identity, and refuses filters that are not JSON', async () => {
    await Mutation.createReport(null, { name: 'n', type: 'STOCK', filters: '{"sku":"A"}' }, context());
    expect(reports.create).toHaveBeenCalledWith('t1', 'u1', { name: 'n', type: 'STOCK', filters: { sku: 'A' } });
    await Mutation.createReport(null, { name: 'n', type: 'STOCK' }, context());
    expect(reports.create.mock.calls[1][2].filters).toEqual({});
    expect(await status(Mutation.createReport(null, { filters: '{' }, context()))).toBe(400);
  });

  test('serves every read and command', async () => {
    expect((await Mutation.executeReport(null, { id: 'r1' }, context())).id).toBe('e1');
    expect((await Mutation.scheduleReport(null, { id: 'r1', cronExpression: '0 9 * * *' }, context())).id).toBe('s1');
    expect((await Mutation.setReportScheduleActive(null, { id: 's1', active: false }, context())).id).toBe('s1');
    expect(await Mutation.runDueReports(null, {}, context())).toHaveLength(1);
    expect(await Query.reportExecutions(null, {}, context())).toHaveLength(1);
    expect((await Query.reportContent(null, { id: 'e1' }, context())).content).toBe('a');
  });

  test('needs a tenant and the reports permission', async () => {
    const readOnly = context({ permissions: ['reports:read'] });
    expect(await status(Query.reports(null, {}, readOnly))).toBe(200);
    for (const command of [Mutation.createReport, Mutation.scheduleReport, Mutation.setReportScheduleActive, Mutation.runDueReports]) {
      expect(await status(command(null, { id: 'x' }, readOnly))).toBe(403);
    }
    const none = context({ permissions: undefined });
    for (const query of [Query.reports, Query.reportExecutions, Query.reportExecution, Query.reportContent, Query.reportSchedules, Mutation.executeReport]) {
      expect(await status(query(null, { id: 'x' }, none))).toBe(403);
      expect(await status(query(null, { id: 'x' }, { ...context(), auth: null }))).toBe(401);
    }
    expect(await status(Query.reports(null, {}, context({ permissions: [], role: 'admin' })))).toBe(200);
  });

  test('says that exports need canonical storage instead of pretending', async () => {
    delete process.env.STORAGE_MODE;
    expect(await status(Query.reportContent(null, { id: 'e1' }, context()))).toBe(501);
  });
});
