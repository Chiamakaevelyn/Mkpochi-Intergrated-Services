import { Router } from 'express';
import Joi from 'joi';
import { Op, where, fn, col } from 'sequelize';
import { getModels, PAYMENTS, MOVEMENTS } from '../models/index.js';
import { validate } from '../middleware/validate.js';
import { requireRole, requirePermission } from '../middleware/auth.js';
import { hasPermission } from '../utils/permissions.js';
import { moveStock } from '../services/stock.js';
import { notifyStock } from '../services/notifications.js';
import { HttpError, atLeast } from '../utils/http.js';
import { logActivity } from '../utils/activity.js';
import { branchFilter, assertBranch, resolveBranchForWrite } from '../utils/scope.js';

const r = Router();
const status = (p) => (p.qty === 0 ? 'out' : p.qty <= p.minQty ? 'low' : 'ok');
// API shape matches the frontend: qty, min, cost, price, category (name). Staff never see cost prices.
export const out = (p, user) => ({ id: p.id, branchId: p.branchId, sku: p.sku, barcode: p.barcode, name: p.name, category: p.Category?.name || null, categoryId: p.categoryId,
  supplierId: p.supplierId, supplier: p.Supplier?.name || null,
  qty: p.qty, min: p.minQty, price: p.sellingPrice, ...(hasPermission(user, 'costs.view') && { cost: p.costPrice }), status: status(p), isForSale: p.isForSale, trackingMode: p.trackingMode, updatedAt: p.updatedAt });

const fields = {
  name: Joi.string().trim().min(2).max(200), category: Joi.string().trim().max(80), categoryId: Joi.string().uuid(), supplierId: Joi.string().uuid().allow(null, ''),
  qty: Joi.number().integer().min(0), min: Joi.number().integer().min(0), cost: Joi.number().min(0), price: Joi.number().greater(0),
  isForSale: Joi.boolean(), trackingMode: Joi.string().valid('QUANTITY', 'UNIQUE'), sku: Joi.string().trim().max(40),
  barcode: Joi.string().trim().max(50).allow(null, ''),
};
const createSchema = Joi.object({ id: Joi.string().uuid(), branchId: Joi.string().uuid(), ...fields, name: fields.name.required(), price: fields.price.required() }).or('category', 'categoryId');
const updateSchema = Joi.object(fields);
const listSchema = Joi.object({ q: Joi.string().allow(''), category: Joi.string(), status: Joi.string().valid('ok', 'low', 'out'), supplierId: Joi.string().uuid(), branchId: Joi.string().uuid(),
  sort: Joi.string().valid('name', '-name', 'qty', '-qty', 'price', '-price', 'updatedAt', '-updatedAt').default('name'), page: Joi.number().integer().min(1).default(1), limit: Joi.number().integer().min(1).max(500).default(200) });

async function resolveCategory(req, { category, categoryId }) {
  const { Category: Cat } = getModels(req);
  if (categoryId) { const c = await Cat.findByPk(categoryId); if (!c) throw new HttpError(422, 'Unknown category'); return c.id; }
  if (category) return (await Cat.findOrCreate({ where: { name: category } }))[0].id;
}
const map = (b) => ({ name: b.name, sku: b.sku, barcode: b.barcode || null, supplierId: b.supplierId === '' ? null : b.supplierId, minQty: b.min, costPrice: b.cost, sellingPrice: b.price, isForSale: b.isForSale, trackingMode: b.trackingMode });
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/**
 * @swagger
 * tags:
 *   name: Products
 *   description: Product inventory management
 */
/**
 * @swagger
 * /products:
 *   get:
 *     summary: List products with filtering and pagination
 *     tags: [Products]
 *     parameters:
 *       - in: query
 *         name: q
 *         schema: { type: string }
 *         description: Search by product name
 *       - in: query
 *         name: category
 *         schema: { type: string }
 *         description: Filter by category name
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [ok, low, out] }
 *         description: Filter by stock status
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 200, maximum: 500 }
 *     responses:
 *       200:
 *         description: Paginated list of products
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data: { type: array, items: { $ref: '#/components/schemas/Product' } }
 *                 total: { type: integer }
 *                 page: { type: integer }
 *                 limit: { type: integer }
 */
r.get('/', validate(listSchema, 'query'), async (req, res) => {
  const { Product: P, Category: Cat, Supplier: Sup } = getModels(req);
  const include = [{ model: Cat, attributes: ['name'] }, { model: Sup, attributes: ['name'] }];
  const { q, category, status: st, supplierId, sort, page, limit, branchId } = req.valid.query;
  const and = [branchFilter(req.user, branchId)];
  if (q) and.push(where(fn('lower', col('Product.name')), { [Op.like]: `%${q.toLowerCase()}%` }));
  if (supplierId) and.push({ supplierId });
  if (st === 'out') and.push({ qty: 0 });
  if (st === 'low') and.push({ qty: { [Op.gt]: 0 } }, where(col('Product.qty'), Op.lte, col('Product.min_qty')));
  if (st === 'ok') and.push(where(col('Product.qty'), Op.gt, col('Product.min_qty')));
  const inc = category ? [{ ...include[0], where: { name: category }, required: true }, include[1]] : include;
  const field = { price: 'sellingPrice' }[sort.replace('-', '')] || sort.replace('-', '');
  const { rows, count } = await P.findAndCountAll({ where: { [Op.and]: and }, include: inc, order: [[field, sort.startsWith('-') ? 'DESC' : 'ASC']], limit, offset: (page - 1) * limit, distinct: true });
  res.json({ data: rows.map((p) => out(p, req.user)), total: count, page, limit });
});

r.get('/:id', async (req, res) => {
  const { Product: P, Category: Cat, Supplier: Sup } = getModels(req);
  const include = [{ model: Cat, attributes: ['name'] }, { model: Sup, attributes: ['name'] }];
  const p = await P.findByPk(req.params.id, { include }); if (!p) throw new HttpError(404, 'Product not found'); assertBranch(req.user, p.branchId); res.json({ product: out(p, req.user) });
});

r.post('/', requirePermission('inventory.create'), validate(createSchema), async (req, res) => {
  const { Product: P, Category: Cat, Supplier: Sup, sequelize: seq } = getModels(req);
  const include = [{ model: Cat, attributes: ['name'] }, { model: Sup, attributes: ['name'] }];
  const b = req.valid.body;
  if (b.id) { const ex = await P.findByPk(b.id, { include, paranoid: false }); if (ex) { assertBranch(req.user, ex.branchId); return res.status(200).json({ product: out(ex, req.user), duplicate: true }); } } // an offline retry of a request that already succeeded
  const categoryId = await resolveCategory(req, b), branchId = await resolveBranchForWrite(req, req.user, b.branchId);
  const id = await seq.transaction(async (t) => {
    const p = await P.create({ ...clean({ ...map(b), id: b.id }), categoryId, branchId, qty: 0 }, { transaction: t });
    if (b.qty > 0) await moveStock(req, { productId: p.id, type: 'PURCHASE', quantity: b.qty, reason: 'Opening stock', userId: req.user.id }, t);
    return p.id;
  });
  const p = await P.findByPk(id, { include }); await logActivity(req, 'PRODUCT_CREATE', 'product', id, { name: p.name }); notifyStock(p);
  res.status(201).json({ product: out(p, req.user) });
});

r.patch('/:id', requirePermission('inventory.edit'), validate(updateSchema), async (req, res) => {
  const { Product: P, Category: Cat, Supplier: Sup, sequelize: seq } = getModels(req);
  const include = [{ model: Cat, attributes: ['name'] }, { model: Sup, attributes: ['name'] }];
  const b = req.valid.body;
  await seq.transaction(async (t) => {
    const p = await P.findByPk(req.params.id, { transaction: t }); if (!p) throw new HttpError(404, 'Product not found'); assertBranch(req.user, p.branchId);
    const changes = clean(map(b)); if (b.category || b.categoryId) changes.categoryId = await resolveCategory(req, b);
    await p.update(changes, { transaction: t });
    if (b.qty !== undefined && b.qty !== p.qty) await moveStock(req, { productId: p.id, type: 'ADJUSTMENT', quantity: b.qty - p.qty, reason: 'Edited from product form', userId: req.user.id }, t);
  });
  const p = await P.findByPk(req.params.id, { include }); await logActivity(req, 'PRODUCT_UPDATE', 'product', p.id, { name: p.name, fields: Object.keys(b) }); notifyStock(p);
  res.json({ product: out(p, req.user) });
});

r.delete('/:id', requirePermission('inventory.delete'), async (req, res) => {
  const { Product: P } = getModels(req);
  const p = await P.findByPk(req.params.id); if (!p) throw new HttpError(404, 'Product not found'); assertBranch(req.user, p.branchId);
  await p.destroy(); await logActivity(req, 'PRODUCT_DELETE', 'product', p.id, { name: p.name }); res.json({ ok: true });
});

r.post('/:id/generate-barcode', requirePermission('inventory.edit'), async (req, res) => {
  const { Product: P } = getModels(req);
  const p = await P.findByPk(req.params.id); if (!p) throw new HttpError(404, 'Product not found'); assertBranch(req.user, p.branchId);
  if (p.barcode) throw new HttpError(422, 'This product already has a barcode');
  const barcode = (p.sku || '').replace(/[^A-Z0-9]/gi, '') + p.id.slice(0, 8).toUpperCase();
  await p.update({ barcode });
  await logActivity(req, 'BARCODE_GENERATE', 'product', p.id, { barcode });
  const { Category: Cat, Supplier: Sup } = getModels(req);
  const include = [{ model: Cat, attributes: ['name'] }, { model: Sup, attributes: ['name'] }];
  const p2 = await P.findByPk(p.id, { include });
  res.json({ barcode, product: out(p2, req.user) });
});

r.get('/barcode/:barcode', async (req, res) => {
  const { Product: P, Category: Cat, Supplier: Sup } = getModels(req);
  const include = [{ model: Cat, attributes: ['name'] }, { model: Sup, attributes: ['name'] }];
  const p = await P.findOne({ where: { barcode: req.params.barcode }, include });
  if (!p) throw new HttpError(404, 'No product found with this barcode');
  assertBranch(req.user, p.branchId);
  res.json({ product: out(p, req.user) });
});

// Bulk import products from CSV. Expected columns: name, price, qty, category, sku, barcode, min, cost
r.post('/import', requirePermission('inventory.create'), async (req, res) => {
  const { Product: P } = getModels(req);
  const body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
  if (body.length > 500000) throw new HttpError(413, 'CSV file too large (max 500KB)');
  const lines = body.trim().split('\n');
  if (lines.length < 2) throw new HttpError(422, 'CSV must have a header row and at least one data row');
  if (lines.length > 5000) throw new HttpError(413, 'Too many rows (max 5000)');
  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const required = ['name', 'price'];
  for (const r of required) { if (!headers.includes(r)) throw new HttpError(422, `Missing required column: ${r}`); }
  const idx = (h) => headers.indexOf(h);
  const results = { imported: 0, skipped: 0, errors: [] };
  const branchId = await resolveBranchForWrite(req.user);
  const sanitize = (s) => (s || '').replace(/[<>"'&]/g, '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim();

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim());
    if (cols.length < headers.length) continue;
    try {
      let name = sanitize(cols[idx('name')]);
      const price = parseFloat(cols[idx('price')]);
      if (!name || name.length < 2 || name.length > 200) { results.skipped++; continue; }
      if (isNaN(price) || price <= 0 || price > 999999999) { results.skipped++; continue; }
      const sku = sanitize(cols[idx('sku')]);
      const barcode = sanitize(cols[idx('barcode')]);
      const qty = Math.max(0, parseInt(cols[idx('qty')]) || 0);
      const min = Math.max(0, parseInt(cols[idx('min')]) || 2);
      const cost = Math.max(0, parseFloat(cols[idx('cost')]) || 0);
      const categoryId = await resolveCategory(req, { category: sanitize(cols[idx('category')]) });
      const p = await P.create({
        name, sku: sku || null, barcode: barcode || null,
        categoryId, branchId, qty, minQty: min,
        costPrice: cost,
        sellingPrice: price,
      });
      if (qty > 0) await moveStock(req, { productId: p.id, type: 'PURCHASE', quantity: qty, reason: 'CSV import', userId: req.user.id });
      results.imported++;
    } catch (e) {
      results.errors.push({ row: i + 1, error: e.message });
    }
  }
  await logActivity(req, 'PRODUCT_IMPORT', 'bulk', null, { imported: results.imported, skipped: results.skipped });
  res.json(results);
});

r.post('/:id/adjust', requireRole('admin'), validate(Joi.object({ type: Joi.string().valid('PURCHASE', 'RETURN', 'DAMAGED', 'LOST', 'ADJUSTMENT').required(), quantity: Joi.number().integer().invalid(0).required(), reason: Joi.string().max(255).allow('') })), async (req, res) => {
  const { Product: P, Category: Cat, Supplier: Sup, sequelize: seq } = getModels(req);
  const include = [{ model: Cat, attributes: ['name'] }, { model: Sup, attributes: ['name'] }];
  const { type, reason } = req.valid.body; let { quantity } = req.valid.body;
  if (type !== 'ADJUSTMENT') quantity = Math.abs(quantity) * (type === 'DAMAGED' || type === 'LOST' ? -1 : 1);
  const p = await seq.transaction((t) => moveStock(req, { productId: req.params.id, type, quantity, reason, userId: req.user.id }, t));
  await logActivity(req, 'STOCK_' + type, 'product', p.id, { product: p.name, quantity, balance: p.qty }); notifyStock(p);
  res.json({ product: out(await P.findByPk(p.id, { include }), req.user) });
});
export default r;
