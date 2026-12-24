import {
  canonicalReports, parseReportFilters, requireCanonicalReports, requireReportPermission,
  toReportDefinition, toReportExecution, toReportSchedule, unwrapReport,
} from './canonicalReports';


function enforceAuthTenant(auth: any): string {
  if (!auth || !auth.tenantId) {
    throw new Error("Authentication required: Access token is missing or invalid.");
  }
  return auth.tenantId;
}

export const reportResolvers = {
  Query: {
    reports: async (_: any, __: any, context: any) => {
      const { prisma, auth } = context;
      const canonical = canonicalReports(context);
      if (canonical) {
        const { tenantId } = requireReportPermission(auth, 'read');
        return unwrapReport(await canonical.list(tenantId)).reports.map(toReportDefinition);
      }
      const tenantId = enforceAuthTenant(auth);
      return await prisma.reportDefinitionModel.findMany({ where: { tenantId } });
    },
    reportExecutions: async (_: any, __: any, context: any) => {
      const canonical = requireCanonicalReports(context);
      const { tenantId } = requireReportPermission(context.auth, 'read');
      return unwrapReport(await canonical.executions(tenantId)).executions.map(toReportExecution);
    },
    reportExecution: async (_: any, { id }: any, context: any) => {
      const canonical = requireCanonicalReports(context);
      const { tenantId } = requireReportPermission(context.auth, 'read');
      return toReportExecution(unwrapReport(await canonical.execution(tenantId, id)).execution);
    },
    reportContent: async (_: any, { id }: any, context: any) => {
      const canonical = requireCanonicalReports(context);
      const { tenantId } = requireReportPermission(context.auth, 'read');
      return unwrapReport(await canonical.content(tenantId, id));
    },
    reportSchedules: async (_: any, __: any, context: any) => {
      const canonical = requireCanonicalReports(context);
      const { tenantId } = requireReportPermission(context.auth, 'read');
      return unwrapReport(await canonical.schedules(tenantId)).schedules.map(toReportSchedule);
    },
    sharedReportLink: async (_: any, { token }: any, { prisma }: any) => {
      const link = await prisma.sharedReportLinkModel.findUnique({
        where: { token },
        include: { reportExecution: true }
      });
      if (!link) throw new Error("Link not found");
      if (link.expiresAt < new Date()) throw new Error("Link expired");
      return { fileUrl: link.reportExecution.fileUrl };
    },
    dashboardWidgets: async (_: any, __: any, { prisma, auth }: any) => {
      const tenantId = enforceAuthTenant(auth);
      return await prisma.dashboardWidgetModel.findMany({ where: { tenantId } });
    }
  },
  Mutation: {
    createReport: async (_: any, args: any, context: any) => {
      const { prisma, auth } = context;
      const canonical = canonicalReports(context);
      if (canonical) {
        const { tenantId, actorId } = requireReportPermission(auth, 'write');
        const input = { ...args, filters: parseReportFilters(args.filters) };
        return toReportDefinition(unwrapReport(await canonical.create(tenantId, actorId, input)).report);
      }
      const tenantId = enforceAuthTenant(auth);
      return await prisma.reportDefinitionModel.create({
        data: {
          tenantId,
          name: args.name,
          description: args.description,
          type: args.type,
          filters: args.filters || "{}",
          grouping: args.grouping || "{}",
          createdBy: auth?.userId || auth?.actorId || "system"
        }
      });
    },
    scheduleReport: async (_: any, args: any, context: any) => {
      const { prisma, auth } = context;
      const canonical = canonicalReports(context);
      if (canonical) {
        const { tenantId, actorId } = requireReportPermission(auth, 'write');
        return toReportSchedule(unwrapReport(await canonical.schedule(tenantId, actorId, args.id, args)).schedule);
      }
      const tenantId = enforceAuthTenant(auth);
      // Security fix: Verify report definition exists and belongs to the authenticated tenant to prevent IDOR
      const reportDef = await prisma.reportDefinitionModel.findUnique({ where: { id: args.id } });
      if (!reportDef || reportDef.tenantId !== tenantId) {
        throw new Error("Report definition not found or access denied.");
      }
      const nextRunAt = new Date(Date.now() + 60 * 60 * 1000);
      return await prisma.reportScheduleModel.create({
        data: {
          reportDefinitionId: args.id,
          cronExpression: args.cronExpression,
          nextRunAt,
          deliveryMethod: args.deliveryMethod || "INTERNAL"
        }
      });
    },
    setReportScheduleActive: async (_: any, args: any, context: any) => {
      const canonical = requireCanonicalReports(context);
      const { tenantId } = requireReportPermission(context.auth, 'write');
      return toReportSchedule(unwrapReport(await canonical.setScheduleActive(tenantId, args.id, args)).schedule);
    },
    runDueReports: async (_: any, __: any, context: any) => {
      const canonical = requireCanonicalReports(context);
      const { tenantId } = requireReportPermission(context.auth, 'write');
      return unwrapReport(await canonical.runDue(tenantId)).executions.map(toReportExecution);
    },
    executeReport: async (_: any, args: any, context: any) => {
      const { prisma, auth } = context;
      const canonical = canonicalReports(context);
      if (canonical) {
        const { tenantId, actorId } = requireReportPermission(auth, 'read');
        return toReportExecution(unwrapReport(await canonical.execute(tenantId, actorId, args.id, args)).execution);
      }
      const tenantId = enforceAuthTenant(auth);
      // Security fix: Verify report definition exists and belongs to the authenticated tenant to prevent IDOR
      const reportDef = await prisma.reportDefinitionModel.findUnique({ where: { id: args.id } });
      if (!reportDef || reportDef.tenantId !== tenantId) {
        throw new Error("Report definition not found or access denied.");
      }
      const execution = await prisma.reportExecutionModel.create({
        data: {
          reportDefinitionId: args.id,
          format: args.format || "csv",
          status: "PENDING"
        }
      });
      // Outbox event omitted for brevity in demo scaffolding
      return execution;
    },
    saveDashboardWidget: async (_: any, args: any, { prisma, auth }: any) => {
      const tenantId = enforceAuthTenant(auth);
      return await prisma.dashboardWidgetModel.create({
        data: {
          tenantId,
          type: args.type,
          config: args.config,
          layoutX: args.layoutX,
          layoutY: args.layoutY,
          width: args.width,
          height: args.height
        }
      });
    },
    updateDashboardWidget: async (_: any, args: any, { prisma, auth }: any) => {
      const tenantId = enforceAuthTenant(auth);
      const widget = await prisma.dashboardWidgetModel.findUnique({ where: { id: args.id } });
      if (!widget || widget.tenantId !== tenantId) throw new Error("Not found");
      
      const updateData: any = {};
      if (args.type !== undefined) updateData.type = args.type;
      if (args.config !== undefined) updateData.config = args.config;
      if (args.layoutX !== undefined) updateData.layoutX = args.layoutX;
      if (args.layoutY !== undefined) updateData.layoutY = args.layoutY;
      if (args.width !== undefined) updateData.width = args.width;
      if (args.height !== undefined) updateData.height = args.height;
      
      return await prisma.dashboardWidgetModel.update({
        where: { id: args.id },
        data: updateData
      });
    },
    deleteDashboardWidget: async (_: any, { id }: any, { prisma, auth }: any) => {
      const tenantId = enforceAuthTenant(auth);
      const widget = await prisma.dashboardWidgetModel.findUnique({ where: { id } });
      if (!widget || widget.tenantId !== tenantId) return false;
      await prisma.dashboardWidgetModel.delete({ where: { id } });
      return true;
    }
  }
};
