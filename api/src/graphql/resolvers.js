import { GraphQLScalarType, Kind } from 'graphql';
import { Op } from 'sequelize';
import { Product, Category, Supplier, ActivityLog, User, sequelize } from '../models/index.js';
import { branchFilter } from '../utils/scope.js';
import { hasPermission } from '../utils/permissions.js';

// Sanitize user input for GraphQL queries to prevent injection
const sanitize = (s) => (typeof s === 'string' ? s.replace(/[<>"'&]/g, '') : s);
const safeLimit = (n) => Math.min(Math.max(1, Number(n) || 20), 100);

const JSONScalar = new GraphQLScalarType({
  name: 'JSON',
  serialize: (value) => value,
  parseValue: (value) => value,
  parseLiteral: (ast) => {
    switch (ast.kind) {
      case Kind.STRING: return ast.value;
      case Kind.OBJECT: return ast.fields.reduce((obj, field) => ({ ...obj, [field.name.value]: field.value.value }), {});
      case Kind.ARRAY: return ast.values.map((v) => v.value);
      case Kind.BOOLEAN: return ast.value;
      case Kind.INT: return parseInt(ast.value, 10);
      case Kind.FLOAT: return parseFloat(ast.value);
      case Kind.NULL: return null;
      default: return null;
    }
  },
});

const DateTimeScalar = new GraphQLScalarType({
  name: 'DateTime',
  serialize: (value) => value,
  parseValue: (value) => new Date(value),
});

const resolvers = {
  JSON: JSONScalar,
  DateTime: DateTimeScalar,
  Query: {
    products: async (_src, { q, categoryId, branchId, lowStock, page = 1, limit = 20, sortBy = 'name', sortOrder = 'ASC' }, { user }) => {
      const safeQ = sanitize(q);
      const safeLimit = Math.min(Math.max(1, Number(limit) || 20), 100);
      const safePage = Math.max(1, Number(page) || 1);
      const costs = hasPermission(user, 'costs.view');
      // Whitelist allowed sort fields to prevent injection
      const allowedSort = ['name', 'qty', 'sellingPrice', 'costPrice', 'minQty', 'createdAt'];
      const safeSort = allowedSort.includes(sortBy) ? sortBy : 'name';
      const safeOrder = ['ASC', 'DESC'].includes(sortOrder) ? sortOrder : 'ASC';
      const where = {};
      const branchWhere = branchFilter(user);
      Object.assign(where, branchWhere);

      if (safeQ) {
        where[Op.or] = [
          { name: { [Op.iLike]: `%${safeQ}%` } },
          { sku: { [Op.iLike]: `%${safeQ}%` } },
          { barcode: { [Op.iLike]: `%${safeQ}%` } },
        ];
      }
      if (categoryId) where.categoryId = categoryId;
      if (branchId) where.branchId = branchId;
      if (lowStock) where.qty = { [Op.lte]: sequelize.col('minQty') };

      const { rows, count } = await Product.findAndCountAll({
        where,
        order: [[safeSort, safeOrder]],
        limit: safeLimit,
        offset: (safePage - 1) * safeLimit,
        attributes: ['id', 'name', 'sku', 'barcode', 'qty', 'sellingPrice', 'costPrice', 'minQty', 'categoryId', 'supplierId', 'createdAt'],
        include: [{ model: Category, attributes: ['name'], required: false }, { model: Supplier, attributes: ['name'], required: false }],
      });

      return {
        items: rows.map((p) => ({
          id: p.id, name: p.name, sku: p.sku, barcode: p.barcode,
          qty: p.qty, sellingPrice: p.sellingPrice,
          ...(costs && { costPrice: p.costPrice }),
          supplierId: p.supplierId, supplier: p.Supplier?.name || null,
          minQty: p.minQty, category: p.Category?.name, createdAt: p.createdAt,
        })),
        total: count,
        page: safePage,
        limit: safeLimit,
      };
    },

    product: async (_src, { id }, { user }) => {
      const branchWhere = branchFilter(user);
      const costs = hasPermission(user, 'costs.view');
      const p = await Product.findOne({
        where: { id, ...branchWhere },
        include: [{ model: Category, attributes: ['name'], required: false }, { model: Supplier, attributes: ['name'], required: false }],
        attributes: ['id', 'name', 'sku', 'barcode', 'qty', 'sellingPrice', 'costPrice', 'minQty', 'categoryId', 'supplierId', 'createdAt'],
      });
      if (!p) return null;
      return {
        id: p.id, name: p.name, sku: p.sku, barcode: p.barcode,
        qty: p.qty, sellingPrice: p.sellingPrice,
        ...(costs && { costPrice: p.costPrice }),
        supplierId: p.supplierId, supplier: p.Supplier?.name || null,
        minQty: p.minQty, category: p.Category?.name, createdAt: p.createdAt,
      };
    },

    productByBarcode: async (_src, { barcode }, { user }) => {
      const costs = hasPermission(user, 'costs.view');
      const p = await Product.findOne({
        where: { barcode },
        include: [{ model: Category, attributes: ['name'], required: false }, { model: Supplier, attributes: ['name'], required: false }],
        attributes: ['id', 'name', 'sku', 'barcode', 'qty', 'sellingPrice', 'costPrice', 'minQty', 'categoryId', 'supplierId', 'createdAt'],
      });
      if (!p) return null;
      return {
        id: p.id, name: p.name, sku: p.sku, barcode: p.barcode,
        qty: p.qty, sellingPrice: p.sellingPrice,
        ...(costs && { costPrice: p.costPrice }),
        supplierId: p.supplierId, supplier: p.Supplier?.name || null,
        minQty: p.minQty, category: p.Category?.name, createdAt: p.createdAt,
      };
    },

    activityLogs: async (_src, { action, q, page = 1, limit = 50 }, { user }) => {
      const safeQ = sanitize(q);
      const safeLimit = Math.min(Math.max(1, Number(limit) || 50), 200);
      const safePage = Math.max(1, Number(page) || 1);
      const where = {};
      if (action) where.action = action;
      // Staff can only see their own activity logs; admins see all
      if (user.role !== 'admin') where.userId = user.id;
      if (safeQ) {
        where[Op.or] = [
          { action: { [Op.iLike]: `%${safeQ}%` } },
          { entity: { [Op.iLike]: `%${safeQ}%` } },
        ];
      }
      const { rows, count } = await ActivityLog.findAndCountAll({
        where,
        include: [{ model: User, attributes: ['name'] }],
        order: [['createdAt', 'DESC']],
        limit: safeLimit,
        offset: (safePage - 1) * safeLimit,
      });
      return {
        items: rows.map((a) => ({
          id: a.id, action: a.action, entity: a.entity, entityId: a.entityId,
          details: a.details || null,
          by: a.User?.name, ip: a.ip, at: a.createdAt,
        })),
        total: count,
        page,
        limit,
      };
    },
  },
};

export default resolvers;
