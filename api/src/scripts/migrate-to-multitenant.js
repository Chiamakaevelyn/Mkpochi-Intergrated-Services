#!/usr/bin/env node

/**
 * Migration script to convert existing single-tenant data to the first multi-tenant instance.
 * 
 * This script:
 * 1. Creates a registry entry for the existing database as the first tenant
 * 2. Registers the existing database connection in the registry
 * 3. Updates the server to use the registry for routing
 * 
 * Usage:
 *   node src/scripts/migrate-to-multitenant.js
 */

import { initRegistry, getTenantModel } from '../config/registry.js';
import { generateTenantKey, encryptTenantKey } from '../services/encryption.js';
import { env } from '../config/env.js';
import { sequelize } from '../models/index.js';

async function migrateToMultiTenant() {
  console.log('🔄 Migrating to multi-tenant architecture...');

  // Check if already migrated
  if (env.multiTenantEnabled) {
    console.log('⚠️  Multi-tenant mode is already enabled');
  }

  // Initialize registry
  const registry = initRegistry();
  await registry.authenticate();
  console.log('✅ Registry connected');

  const Tenant = getTenantModel();

  // Check if default tenant already exists
  const existing = await Tenant.findOne({ where: { slug: 'default' } });
  if (existing) {
    console.log('⚠️  Default tenant already exists');
    process.exit(0);
  }

  // Generate tenant-specific encryption key
  const tenantKey = generateTenantKey();
  const encryptedKey = encryptTenantKey(tenantKey);

  // Create default tenant entry
  const tenant = await Tenant.create({
    name: 'Default Salon',
    subdomain: 'default',
    slug: 'default',
    databaseName: env.tenantDbPrefix + 'default',
    databaseUrl: env.registryDatabaseUrl || process.env.DATABASE_URL || '',
    encryptedKey,
    status: 'active',
  });

  console.log('✅ Default tenant created:', {
    id: tenant.id,
    name: tenant.name,
    subdomain: tenant.subdomain,
  });

  // Verify existing database connection
  try {
    await sequelize.authenticate();
    console.log('✅ Existing database connection verified');
  } catch (err) {
    console.error('❌ Existing database connection failed:', err.message);
    process.exit(1);
  }

  console.log('🎉 Migration complete!');
  console.log('');
  console.log('Next steps:');
  console.log('1. Set MULTI_TENANT_ENABLED=true in your .env file');
  console.log('2. Set REGISTRY_DATABASE_URL to your Postgres connection string');
  console.log('3. Set MASTER_ENCRYPTION_KEY to a strong random key');
  console.log('4. Restart the server');
  process.exit(0);
}

migrateToMultiTenant().catch(err => {
  console.error('❌ Migration failed:', err.message);
  process.exit(1);
});
