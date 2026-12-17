jest.mock("../../persistence/prismaClient", () => ({
  prisma: {
    tenant: {
      findMany: jest.fn(),
    },
  },
}));

import { AuditWorker } from "../AuditWorker";
import { prisma } from "../../persistence/prismaClient";
import { AuditProcessorService } from "../../../application/services/AuditProcessorService";

describe("AuditWorker", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    AuditWorker.stop();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("starts, avoids double-start, triggers interval callback, and stops cleanly", () => {
    const spy = jest.spyOn(AuditWorker, "runScheduledAudits").mockResolvedValue(undefined);
    AuditWorker.start(1000);
    AuditWorker.start(1000); // second call is no-op
    jest.advanceTimersByTime(1000);
    expect(spy).toHaveBeenCalledTimes(1);
    AuditWorker.stop();
    AuditWorker.stop(); // safe when already stopped
  });

  it("runs audits across tenants, isolates per-tenant errors, and handles top-level failure", async () => {
    (prisma.tenant.findMany as jest.Mock).mockResolvedValueOnce([{ id: "t1" }, { id: "t2" }]);
    const runSpy = jest
      .spyOn(AuditProcessorService.prototype, "runAudit")
      .mockResolvedValueOnce({ shopifyDiscrepancies: 1, accountingDiscrepancies: 2 })
      .mockRejectedValueOnce(new Error("tenant audit failed"));

    await AuditWorker.runScheduledAudits();
    expect(runSpy).toHaveBeenCalledTimes(2);

    // Top-level prisma error
    (prisma.tenant.findMany as jest.Mock).mockRejectedValueOnce(new Error("db offline"));
    await AuditWorker.runScheduledAudits();
    expect(console.error).toHaveBeenCalled();
  });
});
