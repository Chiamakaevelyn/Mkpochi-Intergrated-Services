import { Router } from 'express';
import Joi from 'joi';
import { requirePermission, requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { timelineQuery } from './transactions.js';
import { salesWorkbook, lowStockData, lowStockPdf, transactionsWorkbook, branchesWorkbook, METRICS } from '../services/exports.js';
import { logActivity } from '../utils/activity.js';

const r = Router(), XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const stamp = () => new Date().toISOString().slice(0, 10);
const send = (res, buf, name, type) => { res.set({ 'Content-Type': type, 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' }); res.send(Buffer.from(buf)); };
const range = Joi.string().valid('7D', '30D', '90D', '6M');
const salesQuery = Joi.object({ range: range.default('30D'), metric: Joi.string().valid(...Object.keys(METRICS)).default('revenue'), category: Joi.string(), staffId: Joi.string().uuid(), payment: Joi.string().valid('Transfer', 'Cash', 'Card'), branchId: Joi.string().uuid() });

// Detailed spreadsheet for a sales metric: summary, by day, breakdowns, every sale, inventory, suppliers and low stock.
r.get('/sales.xlsx', requirePermission('analytics.view'), validate(salesQuery, 'query'), async (req, res) => {
  const q = req.valid.query; send(res, await salesWorkbook(req, req.user, q), `${q.metric}-report-${q.range}-${stamp()}.xlsx`, XLSX); await logActivity(req, 'EXPORT', 'export', null, { kind: 'sales', metric: q.metric });
});
// Low-stock items with profit, margin and turnover, so you can tell whether restocking is worth it.
const lowQuery = Joi.object({ range: range.default('90D'), branchId: Joi.string().uuid(), targetDays: Joi.number().integer().min(7).max(120).default(30) });
r.get('/low-stock.pdf', requirePermission('analytics.view'), validate(lowQuery, 'query'), async (req, res) => {
  send(res, await lowStockPdf(await lowStockData(req, req.user, req.valid.query)), `low-stock-report-${stamp()}.pdf`, 'application/pdf'); await logActivity(req, 'EXPORT', 'export', null, { kind: 'low-stock' });
});
r.get('/low-stock.json', requirePermission('analytics.view'), validate(lowQuery, 'query'), async (req, res) => res.json(await lowStockData(req, req.user, req.valid.query)));
r.get('/transactions.xlsx', requirePermission('transactions.view'), validate(timelineQuery, 'query'), async (req, res) => {
  send(res, await transactionsWorkbook(req, req.user, req.valid.query), `money-timeline-${stamp()}.xlsx`, XLSX); await logActivity(req, 'EXPORT', 'export', null, { kind: 'transactions' });
});
// One spreadsheet with every branch (or just one): summary, all sales, a sheet per branch, inventory and customers.
r.get('/branches.xlsx', requireRole('admin'), validate(Joi.object({ range: range.default('30D'), branchId: Joi.string().uuid() }), 'query'), async (req, res) => {
  send(res, await branchesWorkbook(req, req.user, req.valid.query), `all-branches-${req.valid.query.range}-${stamp()}.xlsx`, XLSX); await logActivity(req, 'EXPORT', 'export', null, { kind: 'branches' });
});
export default r;
