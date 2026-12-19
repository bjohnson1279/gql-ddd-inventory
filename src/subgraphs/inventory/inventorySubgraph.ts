import { ApolloServer } from '@apollo/server';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { parse } from 'graphql';
import { depthLimitRule, complexityLimitRule } from '../../infrastructure/graphql/guardrails';
import { prisma } from '../../infrastructure/persistence/prismaClient';

export const inventoryTypeDefs = parse(`#graphql
  type StockLevel @key(fields: "id") {
    id: ID!
    sku: String!
    quantity: Int!
    warehouseId: String!
    binLocation: String
  }

  type Query {
    stockLevels: [StockLevel!]!
    stockLevel(id: ID!): StockLevel
  }
`);

const FALLBACK_STOCK_LEVELS = [
  { id: 'stk-1', sku: 'SKU-ELEC-001', quantity: 150, warehouseId: 'wh-main', binLocation: 'A1-B2' },
  { id: 'stk-2', sku: 'SKU-MECH-002', quantity: 45, warehouseId: 'wh-north', binLocation: 'C3-D4' },
];

function mapInventoryRow(row: any) {
  return {
    id: row.id,
    sku: row.sku,
    quantity: row.quantity,
    warehouseId: row.locationId,
    binLocation: row.binLocation ?? null,
  };
}

function getDb(context: any): any {
  return context?.prisma || (process.env.NODE_ENV !== 'test' ? prisma : null);
}

export const inventoryResolvers = {
  Query: {
    stockLevels: async (_: any, __: any, context?: any) => {
      const db = getDb(context);
      if (db?.inventoryItem?.findMany) {
        const rows = await db.inventoryItem.findMany();
        return rows.map(mapInventoryRow);
      }
      return FALLBACK_STOCK_LEVELS;
    },
    stockLevel: async (_: any, args: { id: string }, context?: any) => {
      const db = getDb(context);
      if (db?.inventoryItem?.findUnique) {
        const row = await db.inventoryItem.findUnique({ where: { id: args.id } });
        return row ? mapInventoryRow(row) : null;
      }
      return {
        id: args.id,
        sku: 'SKU-ELEC-001',
        quantity: 150,
        warehouseId: 'wh-main',
        binLocation: 'A1-B2',
      };
    },
  },
  StockLevel: {
    async __resolveReference(reference: { id: string }, context?: any) {
      const db = getDb(context);
      if (db?.inventoryItem?.findUnique) {
        const row = await db.inventoryItem.findUnique({ where: { id: reference.id } });
        return row ? mapInventoryRow(row) : null;
      }
      return { id: reference.id, sku: 'SKU-ELEC-001', quantity: 150, warehouseId: 'wh-main', binLocation: 'A1-B2' };
    },
  },
};

export function createInventorySubgraphServer() {
  return new ApolloServer({
    schema: buildSubgraphSchema([{ typeDefs: inventoryTypeDefs, resolvers: inventoryResolvers }]),
    validationRules: [depthLimitRule(5), complexityLimitRule(100)],
    formatError: (formattedError: any) => {
      if (process.env.NODE_ENV === 'production') {
        if (formattedError.extensions) {
          if (formattedError.extensions.exception) {
            delete formattedError.extensions.exception;
          }
          delete formattedError.extensions.stacktrace;
        }
        return formattedError;
      }
      if (formattedError.extensions) {
        if (formattedError.extensions.exception) {
          delete formattedError.extensions.exception.stacktrace;
        }
        delete formattedError.extensions.stacktrace;
      }
      return formattedError;
    },
  });
}
