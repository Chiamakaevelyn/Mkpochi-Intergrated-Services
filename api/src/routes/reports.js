import { Router } from 'express';
import Joi from 'joi';
import { Op } from 'sequelize';
import { getModels, MOVEMENTS } from '../models/index.js';
import { validate } from '../middleware/validate.js';
import { requireRole, requirePermission } from '../middleware/auth.js';
import { summary } from '../services/analytics.js';
const r = Router();
const page = { page: Joi.number().integer().min(1).default(1), limit: Joi.number().integer().min(1).max(200).default(50) };

/**
 * @swagger
 * tags:
 *   name: Reports
 *   description: Analytics, stock movements, and activity logs
 */
/**
 * @swagger
 * /analytics/summary:
 *   get:
 *     summary: Get analytics dashboard summary
 *     tags: [Reports]
 *     parameters:
 *       - in: query
 *         name: range
 *         schema: { type: string, enum: [7D, 30D, 90D, 6M], default: 30D }
 *       - in: query
 *         name: category
 *         schema: { type: string }
 *       - in: query
 *         name: payment
 *         schema: { type: string, enum: [Transfer, Cash, Card] }
 *     responses:
 *       200:
 *         description: Analytics summary data
 */
// Powers the whole dashboard in one call. Same filters as the UI: range, category, staff, payment.
r.get('/analytics/summary', requirePermission('analytics.view'), validate(Joi.object({ range: Joi.string().valid('7D', '30D', '90D', '6M').default('30D'), category: Joi.string(), staffId: Joi.string().uuid(), payment: Joi.string().valid('Transfer', 'Cash', 'Card'), branchId: Joi.string().uuid() }), 'query'),
  async (req, res) => res.json(await summary(req, { ...req.valid.query, ...(req.user.role === 'admin' ? {} : { branchId: req.user.branchId }) })));

/**
 * @swagger
 * /stock-movements:
 *   get:
 *     summary: List stock movements with pagination
 *     tags: [Reports]
 *     parameters:
 *       - in: query
 *         name: productId
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: type
 *         schema: { type: string, enum: [PURCHASE, SALE, RETURN, DAMAGED, LOST, ADJUSTMENT] }
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 50 }
 *     responses:
 *       200:
 *         description: Paginated list of stock movements
 */
r.get('/stock-movements', requireRole('admin'), validate(Joi.object({ productId: Joi.string().uuid(), type: Joi.string().valid(...MOVEMENTS), ...page }), 'query'), async (req, res) => {
  const { StockMovement: SM, Product: P, User: U } = getModels(req);
  const { productId, type, page: pg, limit } = req.valid.query, where = {}; if (productId) where.productId = productId; if (type) where.type = type;
  const { rows, count } = await SM.findAndCountAll({ where, include: [{ model: P, paranoid: false, attributes: ['name'] }, { model: U, attributes: ['name'] }], order: [['createdAt', 'DESC']], limit, offset: (pg - 1) * limit });
  res.json({ data: rows.map((m) => ({ id: m.id, product: m.Product?.name, productId: m.productId, type: m.type, quantity: m.quantity, balanceAfter: m.balanceAfter, reason: m.reason, by: m.User?.name, at: m.createdAt })), total: count, page: pg, limit });
});

/**
 * @swagger
 * /activity:
 *   get:
 *     summary: List activity logs with filtering and pagination
 *     tags: [Reports]
 *     description: Audit trail of all tracked actions. Admins see all; staff see their own.
 *     parameters:
 *       - in: query
 *         name: action
 *         schema: { type: string }
 *         description: Filter by action type (e.g., SALE_CREATE, PRODUCT_DELETE)
 *       - in: query
 *         name: userId
 *         schema: { type: string, format: uuid }
 *         description: Filter by user
 *       - in: query
 *         name: q
 *         schema: { type: string }
 *         description: Search in action, entity, and details
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 50 }
 *     responses:
 *       200:
 *         description: Paginated list of activity logs
 */
r.get('/activity', validate(Joi.object({ action: Joi.string(), userId: Joi.string().uuid(), q: Joi.string().allow(''), ...page }), 'query'), async (req, res) => {
  const { ActivityLog: AL, User: U } = getModels(req);
  const { action, userId, q, page: pg, limit } = req.valid.query;
  const where = {};
  if (action) where.action = action;
  if (req.user.role !== 'admin') where.userId = req.user.id;
  else if (userId) where.userId = userId;
  if (q) {
    where[Op.or] = [
      { action: { [Op.iLike]: `%${q}%` } },
      { entity: { [Op.iLike]: `%${q}%` } },
    ];
  }
  const { rows, count } = await AL.findAndCountAll({ where, include: [{ model: U, attributes: ['name'] }], order: [['createdAt', 'DESC']], limit, offset: (pg - 1) * limit });
  res.json({ data: rows.map((a) => ({ id: a.id, action: a.action, entity: a.entity, entityId: a.entityId, details: a.details, by: a.User?.name, ip: a.ip, at: a.createdAt })), total: count, page: pg, limit });
});
export default r;
