import crypto from 'node:crypto';
import { env } from '../config/env.js';

const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH = 32; // 256 bits
const IV_LENGTH = 12; // 96 bits for GCM
const AUTH_TAG_LENGTH = 16; // 128 bits

// Cache for tenant keys (decrypted from registry)
const tenantKeyCache = new Map();

/**
 * Derive the master encryption key from the environment variable.
 * Uses SHA-256 to ensure the key is exactly 32 bytes.
 * @returns {Buffer} The master encryption key
 */
function getMasterKey() {
  const key = env.masterEncryptionKey;
  if (!key) {
    throw new Error('MASTER_ENCRYPTION_KEY environment variable is not set');
  }
  return crypto.createHash('sha256').update(key).digest();
}

/**
 * Encrypt a plaintext value using AES-256-GCM with a tenant-specific key.
 * @param {string} plaintext - The plaintext to encrypt
 * @param {Buffer|string} tenantKey - The tenant-specific encryption key
 * @returns {string} The encrypted ciphertext as hex (iv:tag:ciphertext format)
 */
export function encrypt(plaintext, tenantKey) {
  if (!plaintext) return plaintext;
  
  const keyBuffer = Buffer.isBuffer(tenantKey) ? tenantKey : Buffer.from(tenantKey, 'hex');
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, keyBuffer, iv);
  
  let encrypted = cipher.update(plaintext, 'utf8', 'binary');
  encrypted += cipher.final('binary');
  
  const tag = cipher.getAuthTag();
  // Format: iv:tag:ciphertext (all hex encoded)
  return iv.toString('hex') + ':' + tag.toString('hex') + ':' + Buffer.from(encrypted, 'binary').toString('hex');
}

/**
 * Decrypt a ciphertext value using AES-256-GCM with a tenant-specific key.
 * @param {string} ciphertext - The encrypted ciphertext (iv:tag:ciphertext format)
 * @param {Buffer|string} tenantKey - The tenant-specific encryption key
 * @returns {string} The decrypted plaintext
 */
export function decrypt(ciphertext, tenantKey) {
  if (!ciphertext) return ciphertext;
  
  // Check if the value looks encrypted (contains colons and hex characters)
  if (!ciphertext.includes(':')) {
    return ciphertext; // Not encrypted, return as-is
  }
  
  const parts = ciphertext.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted data format');
  }
  
  const [ivHex, tagHex, encryptedHex] = parts;
  const keyBuffer = Buffer.isBuffer(tenantKey) ? tenantKey : Buffer.from(tenantKey, 'hex');
  const iv = Buffer.from(ivHex, 'hex');
  const tag = Buffer.from(tagHex, 'hex');
  const encrypted = Buffer.from(encryptedHex, 'hex');
  
  const decipher = crypto.createDecipheriv(ALGORITHM, keyBuffer, iv);
  decipher.setAuthTag(tag);
  
  let decrypted = decipher.update(encrypted, 'binary', 'utf8');
  decrypted += decipher.final('utf8');
  
  return decrypted;
}

/**
 * Generate a new random encryption key for a tenant.
 * @returns {string} The new encryption key as hex string
 */
export function generateTenantKey() {
  return crypto.randomBytes(KEY_LENGTH).toString('hex');
}

/**
 * Encrypt a tenant key using the master key for storage in the registry.
 * @param {string} tenantKey - The tenant-specific encryption key
 * @returns {string} The encrypted tenant key
 */
export function encryptTenantKey(tenantKey) {
  const masterKey = getMasterKey();
  return encrypt(tenantKey, masterKey);
}

/**
 * Decrypt a tenant key using the master key from the registry.
 * @param {string} encryptedTenantKey - The encrypted tenant key from the registry
 * @returns {string} The decrypted tenant key
 */
export function decryptTenantKey(encryptedTenantKey) {
  const masterKey = getMasterKey();
  return decrypt(encryptedTenantKey, masterKey);
}

/**
 * Get or load a tenant's encryption key from the cache.
 * @param {string} tenantId - The tenant ID
 * @param {string} encryptedKey - The encrypted key from the registry
 * @returns {string} The decrypted tenant key
 */
export function getTenantKey(tenantId, encryptedKey) {
  if (tenantKeyCache.has(tenantId)) {
    return tenantKeyCache.get(tenantId);
  }
  
  const decryptedKey = decryptTenantKey(encryptedKey);
  tenantKeyCache.set(tenantId, decryptedKey);
  return decryptedKey;
}

/**
 * Clear the tenant key cache (useful for key rotation).
 * @param {string} [tenantId] - Optional tenant ID to clear. If not provided, clears all keys.
 */
export function clearTenantKeyCache(tenantId) {
  if (tenantId) {
    tenantKeyCache.delete(tenantId);
  } else {
    tenantKeyCache.clear();
  }
}

/**
 * Encrypt a field value using the tenant's key.
 * @param {any} value - The value to encrypt
 * @param {string} tenantKey - The tenant's encryption key
 * @returns {any} The encrypted value
 */
export function encryptField(value, tenantKey) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'number') {
    return encrypt(String(value), tenantKey);
  }
  return encrypt(String(value), tenantKey);
}

/**
 * Decrypt a field value using the tenant's key.
 * @param {any} value - The encrypted value
 * @param {string} tenantKey - The tenant's encryption key
 * @param {string} [fieldName] - Optional field name for type conversion
 * @returns {any} The decrypted value
 */
export function decryptField(value, tenantKey, fieldName) {
  if (value === null || value === undefined) return value;
  const decrypted = decrypt(String(value), tenantKey);
  // Convert numeric fields back to numbers
  if (fieldName && ['total', 'profit', 'unitPrice', 'unitCost', 'amount', 'amountPaid', 'costPrice', 'sellingPrice', 'owing'].includes(fieldName)) {
    return Number(decrypted) || 0;
  }
  return decrypted;
}
