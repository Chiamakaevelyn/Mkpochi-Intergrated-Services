import { Router } from 'express';
import Joi from 'joi';
import { Op } from 'sequelize';
import { getModels } from '../models/index.js';
import { validate } from '../middleware/validate.js';
import { hasPermission } from '../utils/permissions.js';
import { isAdminUser } from '../utils/scope.js';
import { out as productOut } from './products.js';
import { out as saleOut } from './sales.js';
import { out as refundOut } from './refunds.js';
import { out as customerOut } from './customers.js';

const r = Router();
// One cheap call the app repeats every few seconds. First call (no `since`) returns everything the user may see;
// later calls return only what changed, plus the ids of anything deleted. Staff only ever receive their own branch.
r.get('/changes', validate(Joi.object({ since: Joi.date() }), 'query'), async (req, res) => {
  const { Product: P, Category: Cat, Supplier: Sup, Sale: S, Refund: R, Customer: C, Branch: B, User: U } = getModels(req);
  const include = [{ model: Cat, attributes: ['name'] }, { model: Sup, attributes: ['name'], paranoid: false }];
  const user = req.user, admin = isAdminUser(user), serverTime = new Date(), seeAll = hasPermission(user, 'sales.viewAll'), suppliersOk = hasPermission(user, 'suppliers.manage');
  const refundsOk = hasPermission(user, 'refunds.viewAll');
  const since = req.valid.query.since ? new Date(+req.valid.query.since - 5000) : null;
  const w = since ? { updatedAt: { [Op.gte]: since } } : {}, paranoid = !since, bw = admin ? {} : { branchId: user.branchId };
  const saleWhere = { ...w, ...bw, ...(seeAll ? {} : { staffId: user.id }), ...(since ? {} : { soldAt: { [Op.gte]: new Date(Date.now() - 180 * 864e5) } }) };
  const refundWhere = { ...w, ...bw, ...(refundsOk ? {} : { staffId: user.id }), ...(since ? {} : { refundedAt: { [Op.gte]: new Date(Date.now() - 180 * 864e5) } }) };
  const [products, suppliers, categories, sales, refunds, customers, branches, staff] = await Promise.all([
    P.findAll({ where: { ...w, ...bw }, include, paranoid }), suppliersOk ? Sup.findAll({ where: w, paranoid }) : [], Cat.findAll({ where: w }),
    S.findAll({ where: saleWhere, paranoid, order: [['soldAt', 'DESC']], limit: 5000 }),
    refundsOk ? R.findAll({ where: refundWhere, order: [['refundedAt', 'DESC']], limit: 5000 }) : [],
    C.findAll({ where: { ...w, ...bw }, paranoid }),
    B.findAll({ where: admin ? {} : { id: user.branchId }, order: [['isMain', 'DESC'], ['name', 'ASC']] }),
    U.findAll({ where: { isActive: true, ...(admin ? {} : { [Op.or]: [{ branchId: user.branchId }, { role: 'admin' }] }) }, attributes: ['id', 'name', 'role', 'branchId'], order: [['name', 'ASC']] }),
  ]);
  const gone = (rows) => rows.filter((x) => x.deletedAt).map((x) => x.id), live = (rows) => rows.filter((x) => !x.deletedAt);
  res.json({ serverTime: serverTime.toISOString(), full: !since, me: user,
    products: live(products).map((p) => productOut(p, user)), suppliers: live(suppliers), categories, sales: live(sales).map((s) => saleOut(s, user)),
    refunds: live(refunds).map((rf) => refundOut(rf)), customers: live(customers).map(customerOut), branches, staff,
    deleted: { products: gone(products), suppliers: gone(suppliers), sales: gone(sales), customers: gone(customers) } });
});
export default r;
