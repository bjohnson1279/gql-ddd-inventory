import { reportResolvers } from "../reportResolvers";

describe("reportResolvers full branch coverage", () => {
  const makePrisma = () => ({
    reportDefinitionModel: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
    },
    sharedReportLinkModel: {
      findUnique: jest.fn(),
    },
    dashboardWidgetModel: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    reportScheduleModel: {
      create: jest.fn(),
    },
    reportExecutionModel: {
      create: jest.fn(),
    },
  });

  const auth = { tenantId: "t1", userId: "u1" };

  it("enforces authentication and resolves Query.reports, sharedReportLink, dashboardWidgets", async () => {
    const prisma = makePrisma();
    await expect(reportResolvers.Query.reports(null, null, { prisma, auth: null })).rejects.toThrow("Authentication required");

    prisma.reportDefinitionModel.findMany.mockResolvedValueOnce([{ id: "r1" }]);
    expect(await reportResolvers.Query.reports(null, null, { prisma, auth })).toEqual([{ id: "r1" }]);

    prisma.sharedReportLinkModel.findUnique.mockResolvedValueOnce(null);
    await expect(reportResolvers.Query.sharedReportLink(null, { token: "x" }, { prisma })).rejects.toThrow("Link not found");

    prisma.sharedReportLinkModel.findUnique.mockResolvedValueOnce({
      expiresAt: new Date(Date.now() - 5000),
      reportExecution: { fileUrl: "/old" },
    });
    await expect(reportResolvers.Query.sharedReportLink(null, { token: "x" }, { prisma })).rejects.toThrow("Link expired");

    prisma.sharedReportLinkModel.findUnique.mockResolvedValueOnce({
      expiresAt: new Date(Date.now() + 60000),
      reportExecution: { fileUrl: "/ok.csv" },
    });
    expect(await reportResolvers.Query.sharedReportLink(null, { token: "ok" }, { prisma })).toEqual({ fileUrl: "/ok.csv" });

    prisma.dashboardWidgetModel.findMany.mockResolvedValueOnce([{ id: "w1" }]);
    expect(await reportResolvers.Query.dashboardWidgets(null, null, { prisma, auth })).toEqual([{ id: "w1" }]);
  });

  it("resolves report and dashboard widget mutations including IDOR checks", async () => {
    const prisma = makePrisma();

    prisma.reportDefinitionModel.create.mockResolvedValueOnce({ id: "r1" });
    await reportResolvers.Mutation.createReport(
      null,
      { name: "Stock", description: "D", type: "STOCK" },
      { prisma, auth: { tenantId: "t1" } }
    );
    expect(prisma.reportDefinitionModel.create).toHaveBeenCalled();

    // scheduleReport IDOR + success
    prisma.reportDefinitionModel.findUnique.mockResolvedValueOnce({ id: "r1", tenantId: "other" });
    await expect(
      reportResolvers.Mutation.scheduleReport(null, { id: "r1", cronExpression: "0 * * * *" }, { prisma, auth })
    ).rejects.toThrow("access denied");

    prisma.reportDefinitionModel.findUnique.mockResolvedValueOnce({ id: "r1", tenantId: "t1" });
    prisma.reportScheduleModel.create.mockResolvedValueOnce({ id: "s1" });
    expect(
      await reportResolvers.Mutation.scheduleReport(null, { id: "r1", cronExpression: "0 * * * *" }, { prisma, auth })
    ).toEqual({ id: "s1" });

    // executeReport IDOR + success
    prisma.reportDefinitionModel.findUnique.mockResolvedValueOnce(null);
    await expect(reportResolvers.Mutation.executeReport(null, { id: "r404" }, { prisma, auth })).rejects.toThrow("access denied");

    prisma.reportDefinitionModel.findUnique.mockResolvedValueOnce({ id: "r1", tenantId: "t1" });
    prisma.reportExecutionModel.create.mockResolvedValueOnce({ id: "e1" });
    expect(await reportResolvers.Mutation.executeReport(null, { id: "r1" }, { prisma, auth })).toEqual({ id: "e1" });

    // save, update (not found + full fields), delete (not found + success)
    prisma.dashboardWidgetModel.create.mockResolvedValueOnce({ id: "w1" });
    expect(
      await reportResolvers.Mutation.saveDashboardWidget(
        null,
        { type: "KPI", config: "{}", layoutX: 0, layoutY: 0, width: 4, height: 2 },
        { prisma, auth }
      )
    ).toEqual({ id: "w1" });

    prisma.dashboardWidgetModel.findUnique.mockResolvedValueOnce({ id: "w1", tenantId: "other" });
    await expect(reportResolvers.Mutation.updateDashboardWidget(null, { id: "w1" }, { prisma, auth })).rejects.toThrow("Not found");

    prisma.dashboardWidgetModel.findUnique.mockResolvedValueOnce({ id: "w1", tenantId: "t1" });
    prisma.dashboardWidgetModel.update.mockResolvedValueOnce({ id: "w1", width: 6 });
    expect(
      await reportResolvers.Mutation.updateDashboardWidget(
        null,
        { id: "w1", type: "CHART", config: "{}", layoutX: 1, layoutY: 2, width: 6, height: 3 },
        { prisma, auth }
      )
    ).toEqual({ id: "w1", width: 6 });

    prisma.dashboardWidgetModel.findUnique.mockResolvedValueOnce(null);
    expect(await reportResolvers.Mutation.deleteDashboardWidget(null, { id: "missing" }, { prisma, auth })).toBe(false);

    prisma.dashboardWidgetModel.findUnique.mockResolvedValueOnce({ id: "w1", tenantId: "t1" });
    prisma.dashboardWidgetModel.delete.mockResolvedValueOnce({});
    expect(await reportResolvers.Mutation.deleteDashboardWidget(null, { id: "w1" }, { prisma, auth })).toBe(true);
  });
});
