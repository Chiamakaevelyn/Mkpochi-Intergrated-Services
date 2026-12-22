import { DataTypes as T } from 'sequelize';
import { sequelize } from '../config/db.js';
import { effectivePermissions } from '../utils/permissions.js';

const id = { type: T.UUID, defaultValue: T.UUIDV4, primaryKey: true };
// Postgres returns DECIMAL as a string; the getter makes the API return real numbers.
const money = (f) => ({ type: T.DECIMAL(14, 2), allowNull: false, defaultValue: 0, get() { return Number(this.getDataValue(f)); } });
const oneOf = (...v) => ({ isIn: [v] });
const code = (p) => p + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();

export const PAYMENTS = ['Transfer', 'Cash', 'Card'];
export const MOVEMENTS = ['PURCHASE', 'SALE', 'RETURN', 'DAMAGED', 'LOST', 'ADJUSTMENT'];

/**
 * Cache of initialized models per Sequelize instance.
 * Each tenant's Sequelize instance gets its own set of models, initialized once.
 */
const modelsCache = new Map();

/**
 * Initialize all models on a given Sequelize instance.
 * In multi-tenant mode, each tenant gets its own set of models bound to its database.
 * In single-tenant mode, the default sequelize is used.
 * @param {import('sequelize').Sequelize} seq - Sequelize instance to bind models to
 * @returns {object} All model definitions with associations configured
 */
export function initModels(seq) {
  // Cache models per Sequelize instance to avoid redefining them
  if (modelsCache.has(seq)) {
    return modelsCache.get(seq);
  }

  const User = seq.define('User', {
    id, name: { type: T.STRING(120), allowNull: false },
    email: { type: T.STRING(255), allowNull: false, unique: true, validate: { isEmail: true }, set(v) { this.setDataValue('email', String(v).trim().toLowerCase()); } },
    phone: T.STRING(40), passwordHash: { type: T.STRING, allowNull: false },
    role: { type: T.STRING(20), allowNull: false, defaultValue: 'staff', validate: oneOf('admin', 'staff') },
    isActive: { type: T.BOOLEAN, defaultValue: true }, tokenVersion: { type: T.INTEGER, defaultValue: 0 }, lastLoginAt: T.DATE,
    failedAttempts: { type: T.INTEGER, defaultValue: 0 }, lockedUntil: T.DATE, mustChangePassword: { type: T.BOOLEAN, defaultValue: false },
    twoFactorEnabled: { type: T.BOOLEAN, defaultValue: false }, twoFactorSecret: T.STRING, passwordChangedAt: T.DATE, grants: { type: T.JSON, defaultValue: {} },
  }, { tableName: 'users' });
  User.prototype.toJSON = function () { const v = { ...this.get() }; delete v.passwordHash; delete v.tokenVersion; delete v.twoFactorSecret; delete v.failedAttempts; v.permissions = effectivePermissions(this); return v; };

  const Setting = seq.define('Setting', { key: { type: T.STRING(60), primaryKey: true }, value: T.TEXT }, { tableName: 'settings' });
  const Branch = seq.define('Branch', { id, name: { type: T.STRING(120), allowNull: false, unique: true }, region: T.STRING(120), address: T.STRING(255), phone: T.STRING(40),
    isMain: { type: T.BOOLEAN, defaultValue: false }, isActive: { type: T.BOOLEAN, defaultValue: true } }, { tableName: 'branches' });
  const Customer = seq.define('Customer', { id, name: { type: T.STRING(160), allowNull: false }, phone: T.STRING(40), email: T.STRING(255), notes: T.STRING(500) }, { tableName: 'customers', paranoid: true });
  const PaymentAttempt = seq.define('PaymentAttempt', { id, amount: money('amount'), method: { type: T.STRING(20), allowNull: false, validate: oneOf(...PAYMENTS) }, status: { type: T.STRING(20), defaultValue: 'declined' },
    reason: T.STRING(255), customerName: T.STRING(160), staffName: T.STRING(120), occurredAt: { type: T.DATE, defaultValue: T.NOW } }, { tableName: 'payment_attempts' });
  const Category = seq.define('Category', { id, name: { type: T.STRING(80), allowNull: false, unique: true }, parentId: T.UUID }, { tableName: 'categories' });
  const Supplier = seq.define('Supplier', { id, name: { type: T.STRING(160), allowNull: false }, phone: T.STRING(40), city: T.STRING(80), owing: money('owing') }, { tableName: 'suppliers', paranoid: true });

  const Product = seq.define('Product', {
    id, sku: { type: T.STRING(40), unique: true }, barcode: { type: T.STRING(50), unique: true },
    name: { type: T.STRING(200), allowNull: false },
    qty: { type: T.INTEGER, allowNull: false, defaultValue: 0 }, minQty: { type: T.INTEGER, allowNull: false, defaultValue: 2 },
    costPrice: money('costPrice'), sellingPrice: money('sellingPrice'),
    trackingMode: { type: T.STRING(10), defaultValue: 'QUANTITY', validate: oneOf('QUANTITY', 'UNIQUE') },
    isForSale: { type: T.BOOLEAN, defaultValue: true },
  }, { tableName: 'products', paranoid: true, hooks: { beforeValidate: (p) => { p.sku ||= code('SKU-'); } } });

  const Sale = seq.define('Sale', {
    id, receiptNo: { type: T.STRING(30), unique: true }, productName: { type: T.STRING(200), allowNull: false }, categoryName: T.STRING(80),
    qty: { type: T.INTEGER, allowNull: false, validate: { min: 1 } }, unitPrice: money('unitPrice'), unitCost: money('unitCost'),
    total: money('total'), profit: money('profit'),
    paymentMethod: { type: T.STRING(20), allowNull: false, validate: oneOf(...PAYMENTS) }, staffName: T.STRING(120), customerName: T.STRING(160),
    soldAt: { type: T.DATE, defaultValue: T.NOW },
  }, { tableName: 'sales', paranoid: true, hooks: { beforeValidate: (s) => { s.receiptNo ||= code('SL-'); } }, indexes: [{ fields: ['sold_at'] }] });

  const Purchase = seq.define('Purchase', {
    id, productName: { type: T.STRING(200), allowNull: false }, qty: { type: T.INTEGER, allowNull: false, validate: { min: 1 } },
    unitCost: money('unitCost'), total: money('total'), amountPaid: money('amountPaid'), note: T.STRING(255), receivedAt: { type: T.DATE, defaultValue: T.NOW },
  }, { tableName: 'purchases' });
  const SupplierPayment = seq.define('SupplierPayment', { id, amount: money('amount'), note: T.STRING(255) }, { tableName: 'supplier_payments', updatedAt: false });

  const StockMovement = seq.define('StockMovement', {
    id, type: { type: T.STRING(20), allowNull: false, validate: oneOf(...MOVEMENTS) },
    quantity: { type: T.INTEGER, allowNull: false }, balanceAfter: { type: T.INTEGER, allowNull: false }, reason: T.STRING(255),
  }, { tableName: 'stock_movements', updatedAt: false });

  const ActivityLog = seq.define('ActivityLog', {
    id, action: { type: T.STRING(60), allowNull: false }, entity: T.STRING(40), entityId: T.STRING(60), details: T.JSON, ip: T.STRING(60),
  }, { tableName: 'activity_log', updatedAt: false });

  const Refund = seq.define('Refund', {
    id, receiptNo: { type: T.STRING(30), unique: true },
    saleId: { type: T.UUID, allowNull: false },
    productId: { type: T.UUID, allowNull: false },
    staffId: { type: T.UUID, allowNull: false },
    branchId: { type: T.UUID, allowNull: false },
    productName: { type: T.STRING(200), allowNull: false }, categoryName: T.STRING(80),
    originalQty: { type: T.INTEGER, allowNull: false },
    refundedQty: { type: T.INTEGER, allowNull: false, validate: { min: 1 } },
    unitPrice: money('unitPrice'), amount: money('amount'),
    reason: T.STRING(255), note: T.STRING(255),
    paymentMethod: { type: T.STRING(20), allowNull: false, validate: oneOf(...PAYMENTS) },
    staffName: T.STRING(120), customerName: T.STRING(160),
    refundedAt: { type: T.DATE, defaultValue: T.NOW },
  }, { tableName: 'refunds', hooks: { beforeValidate: (r) => { r.receiptNo ||= code('RF-'); } }, indexes: [{ fields: ['refunded_at'] }] });

  // Associations
  Category.hasMany(Product, { foreignKey: 'categoryId' }); Product.belongsTo(Category, { foreignKey: 'categoryId' });
  Supplier.hasMany(Product, { foreignKey: 'supplierId' }); Product.belongsTo(Supplier, { foreignKey: 'supplierId' });
  Product.hasMany(Sale, { foreignKey: 'productId' }); Sale.belongsTo(Product, { foreignKey: 'productId', paranoid: false });
  User.hasMany(Sale, { foreignKey: 'staffId' }); Sale.belongsTo(User, { foreignKey: 'staffId', as: 'staff' });
  Product.hasMany(StockMovement, { foreignKey: 'productId' }); StockMovement.belongsTo(Product, { foreignKey: 'productId', paranoid: false });
  User.hasMany(StockMovement, { foreignKey: 'userId' }); StockMovement.belongsTo(User, { foreignKey: 'userId' });
  Sale.hasMany(StockMovement, { foreignKey: 'saleId' });
  Sale.hasMany(Refund, { foreignKey: 'saleId' }); Refund.belongsTo(Sale, { foreignKey: 'saleId', paranoid: false });
  Product.hasMany(Refund, { foreignKey: 'productId' }); Refund.belongsTo(Product, { foreignKey: 'productId', paranoid: false });
  User.hasMany(Refund, { foreignKey: 'staffId' }); Refund.belongsTo(User, { foreignKey: 'staffId', as: 'staff' });
  Supplier.hasMany(Purchase, { foreignKey: 'supplierId' }); Purchase.belongsTo(Supplier, { foreignKey: 'supplierId' });
  Product.hasMany(Purchase, { foreignKey: 'productId' }); Purchase.belongsTo(Product, { foreignKey: 'productId', paranoid: false });
  User.hasMany(Purchase, { foreignKey: 'userId' }); Purchase.belongsTo(User, { foreignKey: 'userId' });
  Supplier.hasMany(SupplierPayment, { foreignKey: 'supplierId' }); SupplierPayment.belongsTo(Supplier, { foreignKey: 'supplierId' }); SupplierPayment.belongsTo(User, { foreignKey: 'userId' });
  User.hasMany(ActivityLog, { foreignKey: 'userId' }); ActivityLog.belongsTo(User, { foreignKey: 'userId' });

  for (const M of [Product, Sale, Purchase, Customer, User, PaymentAttempt, Refund]) { Branch.hasMany(M, { foreignKey: 'branchId' }); M.belongsTo(Branch, { foreignKey: 'branchId' }); }
  Customer.hasMany(Sale, { foreignKey: 'customerId' }); Sale.belongsTo(Customer, { foreignKey: 'customerId', paranoid: false });
  Customer.hasMany(PaymentAttempt, { foreignKey: 'customerId' }); PaymentAttempt.belongsTo(Customer, { foreignKey: 'customerId', paranoid: false }); PaymentAttempt.belongsTo(User, { foreignKey: 'staffId', as: 'staff' });

  const result = { User, Setting, Branch, Customer, PaymentAttempt, Category, Supplier, Product, Sale, Purchase, SupplierPayment, StockMovement, ActivityLog, Refund, sequelize: seq };
  modelsCache.set(seq, result);
  return result;
}

// Default models bound to the global sequelize instance (for scripts, migration, and single-tenant mode)
const defaultModels = initModels(sequelize);
export const User = defaultModels.User;
export const Setting = defaultModels.Setting;
export const Branch = defaultModels.Branch;
export const Customer = defaultModels.Customer;
export const PaymentAttempt = defaultModels.PaymentAttempt;
export const Category = defaultModels.Category;
export const Supplier = defaultModels.Supplier;
export const Product = defaultModels.Product;
export const Sale = defaultModels.Sale;
export const Purchase = defaultModels.Purchase;
export const SupplierPayment = defaultModels.SupplierPayment;
export const StockMovement = defaultModels.StockMovement;
export const ActivityLog = defaultModels.ActivityLog;
export const Refund = defaultModels.Refund;

/**
 * Get tenant-specific models from a request object.
 * If req.sequelize exists (multi-tenant mode), returns models bound to the tenant's database.
 * Otherwise returns the default global models.
 * @param {import('express').Request} req - Express request object
 * @returns {object} All model definitions for the current tenant
 */
export function getModels(req) {
  if (req?.sequelize) {
    return initModels(req.sequelize);
  }
  return defaultModels;
}

export { sequelize };
