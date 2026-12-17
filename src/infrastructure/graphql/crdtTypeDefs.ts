import { parse } from 'graphql';

export const crdtTypeDefs = parse(`
  type CrdtRegionEntry {
    regionId: String!
    count: Int!
  }

  type CrdtReplicaState {
    tenantId: String!
    sku: String!
    locationId: String!
    increments: [CrdtRegionEntry!]!
    decrements: [CrdtRegionEntry!]!
    value: Int!
    version: Int!
    updatedAt: String!
  }

  input CrdtRegionEntryInput {
    regionId: String!
    count: Int!
  }

  extend type Query {
    crdtState(sku: String!, locationId: String!): CrdtReplicaState
    crdtStates: [CrdtReplicaState!]!
  }

  extend type Mutation {
    crdtIncrement(sku: String!, locationId: String!, regionId: String!, amount: Int!): CrdtReplicaState!
    crdtDecrement(sku: String!, locationId: String!, regionId: String!, amount: Int!): CrdtReplicaState!
    crdtMerge(
      sku: String!
      locationId: String!
      increments: [CrdtRegionEntryInput!]!
      decrements: [CrdtRegionEntryInput!]!
    ): CrdtReplicaState!
  }
`);
