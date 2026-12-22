// Loads the same demo data as the frontend: admin + 3 staff, 3 suppliers, categories, 6 products.
// Add --history to also generate 180 days of sales so the analytics dashboard has data.
import bcrypt from 'bcryptjs';
import { sequelize, User, Category, Supplier, Product, Sale, StockMovement } from '../models/index.js';

await sequelize.sync();
import { migrate, ensureMainBranch } from '../config/migrate.js';
await migrate(); await ensureMainBranch();
if (await User.count()) { console.log('Database already has data. Skipping seed.'); await sequelize.close(); process.exit(0); }
import { generatePassword } from '../utils/password.js';
// Every demo account gets its own random password (printed once below) and must change it at first sign-in.
const make = async (name, email, role) => { const password = generatePassword(); const user = await User.create({ name, email, role, passwordHash: await bcrypt.hash(password, 12), mustChangePassword: true }); return { user, password }; };
const admin = await make('Admin', process.env.SEED_ADMIN_EMAIL || 'admin@salon.test', 'admin'), owner = admin.user;
const staffAcc = await Promise.all(['Sarah', 'Ada', 'Chi'].map((n) => make(n, `${n.toLowerCase()}@salon.test`, 'staff'))), staff = staffAcc.map((a) => a.user);
const cats = Object.fromEntries(await Promise.all(['Bundles', 'Closures', 'Frontals', 'Wigs', 'Braiding hair', 'Hair care', 'Accessories'].map(async (n) => [n, await Category.create({ name: n })])));
const sup = await Promise.all([['Lagos Hair Hub', '0803 111 2222', 'Lagos', 120000], ['Vietnam Raw Imports', '0809 333 4444', 'Abuja', 0], ['Braid Masters Ltd', '0701 555 6666', 'Port Harcourt', 45000]].map(([name, phone, city, owing]) => Supplier.create({ name, phone, city, owing })));
const rows = [
  ['Brazilian Bone Straight Bundle 20"', 'Bundles', 8, 3, 38000, 52000, 0], ['Vietnamese Body Wave Frontal 13x4 16"', 'Frontals', 2, 3, 55000, 78000, 1],
  ['Peruvian Deep Wave Lace Front Wig 24"', 'Wigs', 3, 1, 180000, 260000, 1], ['X-pression Braiding Hair (pack)', 'Braiding hair', 40, 15, 1800, 2800, 2],
  ['Wig Glue 38ml', 'Accessories', 0, 5, 3500, 5500, 0], ['Moisture Shampoo 500ml', 'Hair care', 12, 4, 4200, 6500, 0],
];
const products = [];
for (const [name, c, qty, minQty, costPrice, sellingPrice, s] of rows) {
  const p = await Product.create({ name, categoryId: cats[c].id, supplierId: sup[s].id, qty, minQty, costPrice, sellingPrice });
  if (qty) await StockMovement.create({ productId: p.id, type: 'PURCHASE', quantity: qty, balanceAfter: qty, reason: 'Opening stock', userId: owner.id });
  products.push(p);
}
if (process.argv.includes('--history')) {
  let x = 7; const rnd = () => (x = (x * 16807) % 2147483647) / 2147483647;
  const W = [0.9, 0.3, 0.16, 1.3, 0.45, 0.8], DOW = [0.7, 0.8, 0.8, 0.9, 1.2, 1.6, 1.4], sales = [];
  for (let d = 180; d >= 1; d--) products.forEach((p, i) => {
    const at = new Date(Date.now() - d * 864e5);
    if (rnd() > W[i] * DOW[at.getDay()] * (0.75 + (180 - d) / 360)) return;
    const qty = 1 + Math.floor(rnd() * (i === 3 ? 8 : 3)), who = staff[Math.floor(rnd() * 3)]; at.setHours(9 + Math.floor(rnd() * 9));
    sales.push({ productId: p.id, productName: p.name, categoryName: rows[i][1], qty, unitPrice: p.sellingPrice, unitCost: p.costPrice, total: p.sellingPrice * qty, profit: (p.sellingPrice - p.costPrice) * qty,
      paymentMethod: ['Transfer', 'Transfer', 'Cash', 'Card'][Math.floor(rnd() * 4)], staffId: who.id, staffName: who.name, soldAt: at });
  });
  await Sale.bulkCreate(sales, { individualHooks: true }); console.log(`Created ${sales.length} historical sales`);
}
await ensureMainBranch(); // puts everything just created into the main branch
console.log('\n✅ Seeded. Demo logins (shown once, each must be changed at first sign-in):');
for (const a of [admin, ...staffAcc]) console.log(`   ${a.user.role.padEnd(8)} ${a.user.email.padEnd(20)} ${a.password}`);
await sequelize.close();
