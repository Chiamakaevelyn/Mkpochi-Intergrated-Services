import { DataTypes as T } from 'sequelize';
import { sequelize, Branch, Product, Sale, Purchase, Customer, PaymentAttempt, User } from '../models/index.js';

// sync() creates new tables but never adds columns to old ones. This adds what older databases are missing, so upgrading needs no commands.
const ADD = [['products', 'branch_id', T.UUID], ['sales', 'branch_id', T.UUID], ['sales', 'customer_id', T.UUID], ['sales', 'customer_name', T.STRING(160)],
  ['purchases', 'branch_id', T.UUID], ['users', 'branch_id', T.UUID], ['users', 'grants', T.JSON]];
export async function migrate() {
  const qi = sequelize.getQueryInterface();
  for (const [table, column, type] of ADD) { let d; try { d = await qi.describeTable(table); } catch { continue; } if (!d[column]) await qi.addColumn(table, column, { type, allowNull: true }); }
}
export async function ensureMainBranch() {
  let main = await Branch.findOne({ where: { isMain: true } });
  if (!main) main = await Branch.create({ name: 'Main branch', region: '', isMain: true });
  for (const M of [Product, Sale, Purchase, Customer, PaymentAttempt]) await M.update({ branchId: main.id }, { where: { branchId: null }, paranoid: false });
  await User.update({ branchId: main.id }, { where: { branchId: null, role: 'staff' } });
  return main;
}
