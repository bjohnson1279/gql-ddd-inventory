import { parse } from 'graphql';
export const reportTypeDefs = parse(`
  type ReportDefinition {
    id: ID!
    tenantId: String!
    name: String!
    description: String
    type: String!
    filters: String!
    grouping: String!
    createdBy: String!
    createdAt: String!
    updatedAt: String!
  }

  type ReportSchedule {
    id: ID!
    reportDefinitionId: String!
    cronExpression: String!
    deliveryMethod: String!
    nextRunAt: String!
    "Only on canonical storage."
    format: String
    active: Boolean
    lastRunAt: String
    createdAt: String!
    updatedAt: String!
  }

  type ReportExecution {
    id: ID!
    reportDefinitionId: String!
    status: String!
    format: String!
    fileUrl: String
    "Only on canonical storage; download the file with reportContent."
    scheduleId: String
    rowCount: Int
    "False when a value in the report could not be established."
    complete: Boolean
    error: String
    requestedBy: String
    completedAt: String
    createdAt: String!
    updatedAt: String!
  }

  type ReportContent {
    contentType: String!
    filename: String!
    content: String!
  }

  type SharedReportLink {
    fileUrl: String
  }

  type DashboardWidget {
    id: ID!
    tenantId: String!
    type: String!
    config: String!
    layoutX: Int!
    layoutY: Int!
    width: Int!
    height: Int!
  }

  extend type Query {
    reports: [ReportDefinition!]!
    reportExecutions: [ReportExecution!]!
    reportExecution(id: ID!): ReportExecution!
    reportContent(id: ID!): ReportContent!
    reportSchedules: [ReportSchedule!]!
    sharedReportLink(token: String!): SharedReportLink
    dashboardWidgets: [DashboardWidget!]!
  }

  extend type Mutation {
    createReport(name: String!, description: String, type: String!, filters: String, grouping: String, tenantId: ID): ReportDefinition!
    scheduleReport(id: ID!, cronExpression: String!, deliveryMethod: String, format: String): ReportSchedule!
    setReportScheduleActive(id: ID!, active: Boolean!): ReportSchedule!
    "Runs this tenant's schedules that are due."
    runDueReports: [ReportExecution!]!
    executeReport(id: ID!, format: String): ReportExecution!
    saveDashboardWidget(type: String!, config: String!, layoutX: Int!, layoutY: Int!, width: Int!, height: Int!): DashboardWidget!
    updateDashboardWidget(id: ID!, type: String, config: String, layoutX: Int, layoutY: Int, width: Int, height: Int): DashboardWidget!
    deleteDashboardWidget(id: ID!): Boolean!
  }
`);