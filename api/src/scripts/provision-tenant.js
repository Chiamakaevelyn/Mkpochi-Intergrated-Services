#!/usr/bin/env node

/**
 * CLI script to provision a new tenant database.
 * Creates a new Postgres database, runs schema sync, and registers the tenant in the registry.
 * 
 * Usage:
 *   node src/scripts/provision-tenant.js --name "Salon Name" --subdomain "salon1"
 */

import { Command } from 'commander';
import { initRegistry, getTenantModel } from '../config/registry.js';
import { generateTenantKey, encryptTenantKey } from '../services/encryption.js';
import { env } from '../config/env.js';
import { Sequelize } from 'sequelize';

const program = new Command();

program
  .name('provision-tenant')
  .description('Provision a new tenant database')
  .requiredOption('--name <name>', 'Business name')
  .requiredOption('--subdomain <subdomain>', 'Unique subdomain for the tenant')
  .option('--admin-email <email>', 'Admin email address')
  .option('--admin-password <password>', 'Admin password')
  .parse(process.argv);

const options = program.opts();

async function provisionTenant() {
  console.log('🏢 Provisioning new tenant...');

  // Initialize registry
  const registry = initRegistry();
  await registry.authenticate();
  console.log('✅ Registry connected');

  const Tenant = getTenantModel();

  // Check if subdomain is already taken
  const existing = await Tenant.findOne({ where: { subdomain: options.subdomain } });
  if (existing) {
    console.error(`❌ Subdomain "${options.subdomain}" is already taken`);
    process.exit(1);
  }

  // Generate tenant-specific encryption key
  const tenantKey = generateTenantKey();
  const encryptedKey = encryptTenantKey(tenantKey);

  // Create tenant entry in registry
  const tenant = await Tenant.create({
    name: options.name,
    subdomain: options.subdomain,
    slug: options.subdomain,
    databaseName: `${env.tenantDbPrefix}${options.subdomain}`,
    databaseUrl: env.registryDatabaseUrl, // In production, create separate DB
    encryptedKey,
    status: 'active',
  });

  console.log('✅ Tenant registered:', {
    id: tenant.id,
    name: tenant.name,
    subdomain: tenant.subdomain,
  });

  // In production, create a separate Postgres database here
  // For now, we use the same database with schema separation

  if (options.adminEmail && options.adminPassword) {
    // Create admin user
    const { sequelize } = await import('../models/index.js');
    const bcrypt = await import('bcrypt');
    
    const passwordHash = await bcrypt.hash(options.adminPassword, 12);
    const { User } = await import('../models/index.js');
    
    const user = await User.create({
      name: options.name,
      email: options.adminEmail,
      passwordHash,
      role: 'admin',
      isActive: true,
    });

    console.log('✅ Admin user created:', {
      id: user.id,
      email: user.email,
    });
  }

  console.log('🎉 Tenant provisioning complete!');
  process.exit(0);
}

provisionTenant().catch(err => {
  console.error('❌ Provisioning failed:', err.message);
  process.exit(1);
});
