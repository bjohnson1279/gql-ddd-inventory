import { parse } from 'graphql';

export const autonomousTypeDefs = parse(`
  type AutonomousExecutionLog {
    id: ID!
    tenantId: String!
    sku: String!
    action: String!
    quantity: Int!
    mode: String!
    status: String!
    triggerSource: String!
    createdAt: String!
    decidedAt: String
  }

  input AutonomousStockItemInput {
    sku: String!
    name: String!
    currentStock: Int!
    safetyStock: Int!
    avgDailySales: Float!
    supplierLeadTimeDays: Int!
    unitCost: Float!
    supplierId: String!
  }

  type AutonomousRunResult {
    runCount: Int!
    logs: [AutonomousExecutionLog!]!
  }

  extend type Query {
    autonomousLogs(status: String): [AutonomousExecutionLog!]!
  }

  extend type Mutation {
    runAutonomousCycle(items: [AutonomousStockItemInput!]!, mode: String): AutonomousRunResult!
    approveAutonomousLog(id: ID!): AutonomousExecutionLog!
    rejectAutonomousLog(id: ID!): AutonomousExecutionLog!
  }
`);
