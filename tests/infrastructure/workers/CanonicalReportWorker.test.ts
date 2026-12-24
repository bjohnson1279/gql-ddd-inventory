import { runDueCanonicalReports, startCanonicalReportWorker } from '../../../src/infrastructure/workers/CanonicalReportWorker';

const runtime = (runDue: jest.Mock) => ({ reports: { runDue } }) as any;

describe('CanonicalReportWorker', () => {
  test('runs the due schedules of each configured tenant', async () => {
    const runDue = jest.fn().mockResolvedValue([{ id: 'e1' }]);
    expect(await runDueCanonicalReports(runtime(runDue), { REPORTING_WORKER_TENANT: 't1, t2,' } as any)).toBe(2);
    expect(runDue.mock.calls).toEqual([['t1'], ['t2']]);
  });

  test('one tenant failing does not stop the next', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const runDue = jest.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce([{ id: 'e1' }]);
    expect(await runDueCanonicalReports(runtime(runDue), { REPORTING_WORKER_TENANT: 't1,t2' } as any)).toBe(1);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  test('says so instead of silently never running schedules when no tenant is configured', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    startCanonicalReportWorker({} as any);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('REPORTING_WORKER_TENANT'));
    warn.mockRestore();
  });
});
