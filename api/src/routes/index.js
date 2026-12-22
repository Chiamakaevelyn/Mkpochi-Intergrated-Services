import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireTenant, optionalTenant } from '../middleware/tenant.js';
import { verifyCsrf } from '../middleware/csrf.js';
import auth from './auth.js';
import users from './users.js';
import categories from './categories.js';
import suppliers from './suppliers.js';
import products from './products.js';
import sales from './sales.js';
import refunds from './refunds.js';
import purchases from './purchases.js';
import reports from './reports.js';
import sync from './sync.js';
import branches from './branches.js';
import customers from './customers.js';
import transactions from './transactions.js';
import exportsRoute from './exports.js';
import email from './email.js';
import backup from './backup.js';
import tenants from './tenants.js';

const api = Router();
api.use(optionalTenant);                   // resolve tenant context first (optional, doesn't fail if missing)
api.use('/auth', auth);                    // public (login etc.) — no CSRF, no auth required
api.use('/tenants', tenants);              // tenant management (signup is public)
api.use(verifyCsrf);                       // every POST/PATCH/DELETE needs a CSRF token
api.use(requireAuth);                      // everything below needs a signed-in user
api.use('/users', users);
api.use('/categories', categories);
api.use('/suppliers', suppliers);
api.use('/products', products);
api.use('/sales', sales);
api.use('/refunds', refunds);
api.use('/purchases', purchases);
api.use('/sync', sync);
api.use('/branches', branches);
api.use('/customers', customers);
api.use('/transactions', transactions);
api.use('/exports', exportsRoute);
api.use('/email', email);
api.use('/backup', backup);               // backup / restore — admin only
api.use('/', reports);                     // /analytics/summary, /stock-movements, /activity
export default api;
