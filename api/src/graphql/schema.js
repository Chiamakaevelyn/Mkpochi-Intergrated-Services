import { gql } from 'graphql-tag';

export const typeDefs = gql`
  scalar DateTime
  scalar JSON

  type Product {
    id: ID!
    name: String!
    sku: String
    barcode: String
    qty: Int
    sellingPrice: Float
    costPrice: Float
    minQty: Int
    category: String
    supplierId: ID
    supplier: String
    branch: String
    createdAt: DateTime
  }

  type ProductConnection {
    items: [Product!]!
    total: Int!
    page: Int!
    limit: Int!
  }

  type ActivityLog {
    id: ID!
    action: String!
    entity: String
    entityId: String
    details: JSON
    by: String
    ip: String
    at: DateTime
  }

  type ActivityLogConnection {
    items: [ActivityLog!]!
    total: Int!
    page: Int!
    limit: Int!
  }

  type Query {
    # Query products with filtering, sorting, and pagination
    products(
      q: String
      categoryId: ID
      branchId: ID
      lowStock: Boolean
      page: Int
      limit: Int
      sortBy: String
      sortOrder: String
    ): ProductConnection!

    # Get a single product by ID
    product(id: ID!): Product

    # Get a product by barcode
    productByBarcode(barcode: String!): Product

    # Query activity logs with filtering and pagination
    activityLogs(
      action: String
      q: String
      page: Int
      limit: Int
    ): ActivityLogConnection!
  }
`;
