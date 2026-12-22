import { sequelize } from '../models/index.js';
import { migrate, ensureMainBranch } from '../config/migrate.js';
await sequelize.sync({ alter: process.argv.includes('--alter') }); await migrate(); await ensureMainBranch();
console.log('✅ Tables created/updated'); await sequelize.close();
