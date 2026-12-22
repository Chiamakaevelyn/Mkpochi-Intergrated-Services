import { Router } from 'express';
import { body, validationResult } from 'express-validator';
import bcrypt from 'bcrypt';
import { getTenantModel } from '../config/registry.js';
import { getTenantPool } from '../config/tenantPool.js';
import { generateTenantKey, encryptTenantKey } from '../services/encryption.js';
import { env } from '../config/env.js';
import { HttpError } from '../utils/http.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { createTenantConnection } from '../config/db.js';

const router = Router();

/**
 * Create all application tables in a given Sequelize instance.
 * Used to provision a new tenant database with the full schema.
 */
async function provisionSchema(seq) {
  const { DataTypes: T } = await import('sequelize');
  const id = { type: T.UUID, defaultValue: T.UUIDV4, primaryKey: true };
  const money = (f) => ({ type: T.DECIMAL(14, 2), allowNull: false, defaultValue: 0, get() { return Number(this.getDataValue(f)); } });
  const oneOf = (...v) => ({ isIn: [v] });
  const code = (p) => p + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();

  const User = seq.define('User', {
    id, name: { type: T.STRING(120), allowNull: false },
    email: { type: T.STRING(255), allowNull: false, unique: true, validate: { isEmail: true }, set(v) { this.setDataValue('email', String(v).trim().toLowerCase()); } },
    phone: T.STRING(40), passwordHash: { type: T.STRING, allowNull: false },
    role: { type: T.STRING(20), allowNull: false, defaultValue: 'staff', validate: oneOf('admin', 'staff') },
    isActive: { type: T.BOOLEAN, defaultValue: true }, tokenVersion: { type: T.INTEGER, defaultValue: 0 }, lastLoginAt: T.DATE,
    failedAttempts: { type: T.INTEGER, defaultValue: 0 }, lockedUntil: T.DATE, mustChangePassword: { type: T.BOOLEAN, defaultValue: false },
    twoFactorEnabled: { type: T.BOOLEAN, defaultValue: false }, twoFactorSecret: T.STRING, passwordChangedAt: T.DATE, grants: { type: T.JSON, defaultValue: {} },
    branchId: T.UUID,
  }, { tableName: 'users' });
  User.prototype.toJSON = function () { const v = { ...this.get() }; delete v.passwordHash; delete v.tokenVersion; delete v.twoFactorSecret; delete v.failedAttempts; return v; };

  seq.define('Setting', { key: { type: T.STRING(60), primaryKey: true }, value: T.TEXT }, { tableName: 'settings' });
  seq.define('Branch', { id, name: { type: T.STRING(120), allowNull: false, unique: true }, region: T.STRING(120), address: T.STRING(255), phone: T.STRING(40),
    isMain: { type: T.BOOLEAN, defaultValue: false }, isActive: { type: T.BOOLEAN, defaultValue: true } }, { tableName: 'branches' });
  seq.define('Customer', { id, name: { type: T.STRING(160), allowNull: false }, phone: T.STRING(40), email: T.STRING(255), notes: T.STRING(500), branchId: T.UUID }, { tableName: 'customers', paranoid: true });
  seq.define('PaymentAttempt', { id, amount: money('amount'), method: { type: T.STRING(20), allowNull: false, validate: oneOf('Transfer', 'Cash', 'Card') }, status: { type: T.STRING(20), defaultValue: 'declined' },
    reason: T.STRING(255), customerName: T.STRING(160), staffName: T.STRING(120), occurredAt: { type: T.DATE, defaultValue: T.NOW }, branchId: T.UUID, customerId: T.UUID, staffId: T.UUID }, { tableName: 'payment_attempts' });
  seq.define('Category', { id, name: { type: T.STRING(80), allowNull: false, unique: true }, parentId: T.UUID }, { tableName: 'categories' });
  seq.define('Supplier', { id, name: { type: T.STRING(160), allowNull: false }, phone: T.STRING(40), city: T.STRING(80), owing: money('owing') }, { tableName: 'suppliers', paranoid: true });
  seq.define('Product', {
    id, sku: { type: T.STRING(40), unique: true }, barcode: { type: T.STRING(50), unique: true },
    name: { type: T.STRING(200), allowNull: false },
    qty: { type: T.INTEGER, allowNull: false, defaultValue: 0 }, minQty: { type: T.INTEGER, allowNull: false, defaultValue: 2 },
    costPrice: money('costPrice'), sellingPrice: money('sellingPrice'),
    trackingMode: { type: T.STRING(10), defaultValue: 'QUANTITY', validate: oneOf('QUANTITY', 'UNIQUE') },
    isForSale: { type: T.BOOLEAN, defaultValue: true },
    categoryId: T.UUID, supplierId: T.UUID, branchId: T.UUID,
  }, { tableName: 'products', paranoid: true, hooks: { beforeValidate: (p) => { p.sku ||= code('SKU-'); } } });
  seq.define('Sale', {
    id, receiptNo: { type: T.STRING(30), unique: true }, productName: { type: T.STRING(200), allowNull: false }, categoryName: T.STRING(80),
    qty: { type: T.INTEGER, allowNull: false, validate: { min: 1 } }, unitPrice: money('unitPrice'), unitCost: money('unitCost'),
    total: money('total'), profit: money('profit'),
    paymentMethod: { type: T.STRING(20), allowNull: false, validate: oneOf('Transfer', 'Cash', 'Card') }, staffName: T.STRING(120), customerName: T.STRING(160),
    soldAt: { type: T.DATE, defaultValue: T.NOW },
    branchId: T.UUID, productId: T.UUID, staffId: T.UUID, customerId: T.UUID,
  }, { tableName: 'sales', paranoid: true, hooks: { beforeValidate: (s) => { s.receiptNo ||= code('SL-'); } }, indexes: [{ fields: ['sold_at'] }] });
  seq.define('Purchase', {
    id, productName: { type: T.STRING(200), allowNull: false }, qty: { type: T.INTEGER, allowNull: false, validate: { min: 1 } },
    unitCost: money('unitCost'), total: money('total'), amountPaid: money('amountPaid'), note: T.STRING(255), receivedAt: { type: T.DATE, defaultValue: T.NOW },
    branchId: T.UUID, productId: T.UUID, supplierId: T.UUID, userId: T.UUID,
  }, { tableName: 'purchases' });
  seq.define('SupplierPayment', { id, amount: money('amount'), note: T.STRING(255), supplierId: T.UUID, userId: T.UUID }, { tableName: 'supplier_payments', updatedAt: false });
  seq.define('StockMovement', {
    id, type: { type: T.STRING(20), allowNull: false, validate: oneOf('PURCHASE', 'SALE', 'RETURN', 'DAMAGED', 'LOST', 'ADJUSTMENT') },
    quantity: { type: T.INTEGER, allowNull: false }, balanceAfter: { type: T.INTEGER, allowNull: false }, reason: T.STRING(255),
    productId: T.UUID, userId: T.UUID, saleId: T.UUID,
  }, { tableName: 'stock_movements', updatedAt: false });
  seq.define('ActivityLog', {
    id, action: { type: T.STRING(60), allowNull: false }, entity: T.STRING(40), entityId: T.STRING(60), details: T.JSON, ip: T.STRING(60),
    userId: T.UUID,
  }, { tableName: 'activity_log', updatedAt: false });
  seq.define('Refund', {
    id, receiptNo: { type: T.STRING(30), unique: true },
    saleId: { type: T.UUID, allowNull: false }, productId: { type: T.UUID, allowNull: false },
    staffId: { type: T.UUID, allowNull: false }, branchId: { type: T.UUID, allowNull: false },
    productName: { type: T.STRING(200), allowNull: false }, categoryName: T.STRING(80),
    originalQty: { type: T.INTEGER, allowNull: false }, refundedQty: { type: T.INTEGER, allowNull: false, validate: { min: 1 } },
    unitPrice: money('unitPrice'), amount: money('amount'),
    reason: T.STRING(255), note: T.STRING(255),
    paymentMethod: { type: T.STRING(20), allowNull: false, validate: oneOf('Transfer', 'Cash', 'Card') },
    staffName: T.STRING(120), customerName: T.STRING(160),
    refundedAt: { type: T.DATE, defaultValue: T.NOW },
  }, { tableName: 'refunds', hooks: { beforeValidate: (r) => { r.receiptNo ||= code('RF-'); } }, indexes: [{ fields: ['refunded_at'] }] });

  await seq.sync({ force: true });
  return { User };
}

/**
 * Create a new Postgres database for the tenant.
 * Connects to the default 'postgres' database to issue CREATE DATABASE.
 */
async function createDatabase(databaseName) {
  const { Sequelize: S } = await import('sequelize');
  const url = env.registryDatabaseUrl; // e.g. postgres://user:pass@host:5432/salon
  const parts = new URL(url);
  // Build admin URL pointing to 'postgres' db
  parts.pathname = '/postgres';
  const adminUrl = parts.toString();
  const adminSeq = new S(adminUrl, { dialect: 'postgres', logging: false });
  try {
    await adminSeq.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
    await adminSeq.query(`CREATE DATABASE "${databaseName}"`);
    console.log(`[Tenants] Created database ${databaseName}`);
  } finally {
    await adminSeq.close();
  }
  // Build tenant database URL
  parts.pathname = `/${databaseName}`;
  return parts.toString();
}

/**
 * POST /api/tenants/signup
 * Self-service tenant registration.
 * Creates a new Postgres database, provisions the schema, and registers the tenant.
 */
router.post('/signup', [
  body('name').trim().isLength({ min: 2, max: 120 }).withMessage('Business name is required'),
  body('subdomain').trim().isLength({ min: 3, max: 60 }).isAlphanumeric().withMessage('Subdomain must be alphanumeric, 3-60 characters'),
  body('adminName').trim().isLength({ min: 2, max: 120 }).withMessage('Admin name is required'),
  body('adminEmail').isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('adminPassword').isLength({ min: 8 }).withMessage('Password must be at least 8 characters'),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ errors: errors.array() });
  }

  const { name, subdomain, adminName, adminEmail, adminPassword } = req.body;

  if (!env.multiTenantEnabled) {
    throw new HttpError(503, 'Tenant registration is currently disabled');
  }

  const Tenant = getTenantModel();

  // Check if subdomain is already taken
  const existing = await Tenant.findOne({ where: { subdomain } });
  if (existing) {
    // If tenant exists but database is missing, recreate it
    if (existing.status === 'active') {
      const pool = getTenantPool();
      try {
        const existingSeq = pool.get(existing.id, existing.databaseUrl);
        await existingSeq.authenticate();
        await existingSeq.close();
        throw new HttpError(409, 'This subdomain is already taken');
      } catch (connErr) {
        console.log(`[Tenants] Recreating missing database for tenant ${existing.id}`);
        const databaseName = `${env.tenantDbPrefix}${subdomain}`;
        const databaseUrl = await createDatabase(databaseName);
        existing.databaseUrl = databaseUrl;
        existing.databaseName = databaseName;
        await existing.save();
        const tenantSeq = createTenantConnection(databaseUrl);
        try {
          await tenantSeq.authenticate();
          const { User } = await provisionSchema(tenantSeq);
          const passwordHash = await bcrypt.hash(adminPassword, 12);
          const user = await User.create({ name: adminName, email: adminEmail, passwordHash, role: 'admin', isActive: true });
          const Branch = tenantSeq.model('Branch');
          await Branch.create({ name: 'Main branch', isMain: true, isActive: true });
          await tenantSeq.close();
          const { setAuthCookies } = await import('../utils/cookies.js');
          setAuthCookies(res, user);
          res.status(201).json({
            tenant: { id: existing.id, name: existing.name, subdomain: existing.subdomain },
            user: { id: user.id, name: user.name, email: user.email, role: user.role },
          });
          return;
        } catch (provisionErr) {
          await tenantSeq.close();
          throw new HttpError(500, 'Failed to recreate tenant database: ' + provisionErr.message);
        }
      }
    }
    throw new HttpError(409, 'This subdomain is already taken');
  }

  // Generate tenant-specific encryption key
  const tenantKey = generateTenantKey();
  const encryptedKey = encryptTenantKey(tenantKey);

  // Create a separate Postgres database for this tenant
  const databaseName = `${env.tenantDbPrefix}${subdomain}`;
  const databaseUrl = await createDatabase(databaseName);

  // Create tenant entry in registry
  const tenant = await Tenant.create({
    name,
    subdomain,
    slug: subdomain,
    databaseName,
    databaseUrl,
    encryptedKey,
    status: 'active',
  });

  // Connect to the new database and provision the schema
  const tenantSeq = createTenantConnection(databaseUrl);
  try {
    await tenantSeq.authenticate();
    const { User } = await provisionSchema(tenantSeq);

    // Create the admin user
    const passwordHash = await bcrypt.hash(adminPassword, 12);
    const user = await User.create({
      name: adminName,
      email: adminEmail,
      passwordHash,
      role: 'admin',
      isActive: true,
    });

    // Create a default branch for this tenant
    const Branch = tenantSeq.model('Branch');
    await Branch.create({ name: 'Main branch', isMain: true, isActive: true });

    // Set auth cookies
    const { setAuthCookies } = await import('../utils/cookies.js');
    setAuthCookies(res, user);

    res.status(201).json({
      tenant: { id: tenant.id, name: tenant.name, subdomain: tenant.subdomain },
      user: { id: user.id, name: user.name, email: user.email, role: user.role },
    });
  } catch (err) {
    // If schema provisioning fails, clean up the database and tenant entry
    await tenantSeq.close();
    const { Sequelize: S } = await import('sequelize');
    const cleanupUrl = env.registryDatabaseUrl.replace(/\/[^/]+$/, '/postgres');
    const adminSeq = new S(cleanupUrl, { dialect: 'postgres', logging: false });
    try { await adminSeq.query(`DROP DATABASE IF EXISTS "${databaseName}"`); } finally { await adminSeq.close(); }
    await tenant.destroy();
    throw new HttpError(500, 'Failed to create tenant database: ' + err.message);
  } finally {
    await tenantSeq.close();
  }
});

/**
 * GET /api/tenants
 * List all tenants (platform admin only).
 */
router.get('/', requireAuth, requireRole('admin'), async (req, res) => {
  const Tenant = getTenantModel();
  const tenants = await Tenant.findAll({
    attributes: ['id', 'name', 'subdomain', 'slug', 'status', 'createdAt'],
    order: [['createdAt', 'DESC']],
  });
  res.json({ tenants });
});

/**
 * GET /api/tenants/:id
 * Get tenant details (platform admin only).
 */
router.get('/:id', requireAuth, requireRole('admin'), async (req, res) => {
  const Tenant = getTenantModel();
  const tenant = await Tenant.findByPk(req.params.id, {
    attributes: ['id', 'name', 'subdomain', 'slug', 'databaseName', 'status', 'createdAt', 'updatedAt'],
  });
  if (!tenant) {
    throw new HttpError(404, 'Tenant not found');
  }
  res.json({ tenant });
});

/**
 * PATCH /api/tenants/:id
 * Update tenant status (platform admin only).
 */
router.patch('/:id', requireAuth, requireRole('admin'), [
  body('status').isIn(['active', 'suspended']).optional(),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ errors: errors.array() });
  }

  const Tenant = getTenantModel();
  const tenant = await Tenant.findByPk(req.params.id);
  if (!tenant) {
    throw new HttpError(404, 'Tenant not found');
  }

  if (req.body.status) {
    await tenant.update({ status: req.body.status });
  }

  res.json({
    tenant: {
      id: tenant.id,
      name: tenant.name,
      subdomain: tenant.subdomain,
      status: tenant.status,
    },
  });
});

/**
 * DELETE /api/tenants/:id
 * Delete tenant (platform admin only).
 * Suspends the tenant and optionally drops the database.
 */
router.delete('/:id', requireAuth, requireRole('admin'), async (req, res) => {
  const Tenant = getTenantModel();
  const tenant = await Tenant.findByPk(req.params.id);
  if (!tenant) {
    throw new HttpError(404, 'Tenant not found');
  }

  // Suspend the tenant first
  await tenant.update({ status: 'suspended' });

  // In production, we would drop the database here
  // For now, we just suspend the tenant
  const pool = getTenantPool();
  await pool.close(tenant.id);

  res.json({
    message: 'Tenant suspended successfully',
    tenant: {
      id: tenant.id,
      name: tenant.name,
      status: tenant.status,
    },
  });
});

export default router;
