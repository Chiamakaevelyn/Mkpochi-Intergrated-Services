import * as ArchiverPkg from 'archiver';
import AdmZip from 'adm-zip';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { getModels } from '../models/index.js';

// Models to include in a backup — everything except User (login / sensitive data)
const MODEL_NAMES = ['Branch', 'Customer', 'Category', 'Supplier', 'Product', 'Sale', 'Purchase',
  'StockMovement', 'Refund', 'PaymentAttempt', 'SupplierPayment', 'ActivityLog'];
const FILE_NAMES = ['branches', 'customers', 'categories', 'suppliers', 'products', 'sales', 'purchases',
  'stockMovements', 'refunds', 'paymentAttempts', 'supplierPayments', 'activityLog'];

// Manifest stored alongside data so restore knows the backup version
const MANIFEST_VERSION = 1;

/**
 * Build a ZIP buffer containing one JSON file per model plus a manifest.json.
 * In multi-tenant mode, backs up only the current tenant's data.
 */
export async function createBackup(req) {
  const models = getModels(req);
  return new Promise(async (resolve, reject) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'salon-backup-'));
    const dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(dataDir);

    try {
      // Write each model to a JSON file
      const counts = {};
      for (let i = 0; i < MODEL_NAMES.length; i++) {
        const Model = models[MODEL_NAMES[i]];
        const fileName = FILE_NAMES[i];
        const rows = await Model.findAll({
          paranoid: false,
          order: [['createdAt', 'ASC']],
        });
        counts[fileName] = rows.length;
        fs.writeFileSync(path.join(dataDir, `${fileName}.json`), JSON.stringify(rows, null, 2));
      }

      // Write manifest
      const manifest = {
        version: MANIFEST_VERSION,
        createdAt: new Date().toISOString(),
        counts,
      };
      fs.writeFileSync(path.join(dataDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

      // Pack into ZIP
      const zipPath = path.join(tmpDir, 'backup.zip');
      const output = fs.createWriteStream(zipPath);
      const archive = new ArchiverPkg.ZipArchive({ zlib: { level: 9 } });

      archive.directory(dataDir, false);
      archive.pipe(output);

      await new Promise((res, rej) => {
        output.on('close', res);
        archive.on('error', rej);
        archive.finalize();
      });

      const zipBuffer = fs.readFileSync(zipPath);
      cleanup(tmpDir);
      resolve(zipBuffer);
    } catch (err) {
      cleanup(tmpDir);
      reject(err);
    }
  });
}

/**
 * Restore data from a ZIP buffer.
 * Truncates each backed-up table and re-inserts the rows.
 * In multi-tenant mode, restores only to the current tenant's database.
 * Returns a summary of what was restored.
 */
export async function restoreBackup(req, zipBuffer) {
  const models = getModels(req);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'salon-restore-'));

  try {
    const zip = new AdmZip(Buffer.isBuffer(zipBuffer) ? zipBuffer : zipBuffer.buffer);
    zip.extractAllTo(tmpDir);

    // The ZIP extracts into a root folder; find manifest.json
    const manifestPath = path.join(tmpDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      throw new Error('Invalid backup file: manifest.json not found');
    }

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    if (manifest.version !== MANIFEST_VERSION) {
      throw new Error(`Unsupported backup version: ${manifest.version}`);
    }

    const results = {};

    // Truncate and re-insert each model
    for (let i = 0; i < MODEL_NAMES.length; i++) {
      const Model = models[MODEL_NAMES[i]];
      const fileName = FILE_NAMES[i];
      const filePath = path.join(tmpDir, `${fileName}.json`);
      if (!fs.existsSync(filePath)) {
        results[fileName] = { restored: 0, skipped: true };
        continue;
      }

      const rows = JSON.parse(fs.readFileSync(filePath, 'utf-8'));

      // Clear existing data
      await Model.destroy({ where: { id: '%' }, truncate: true, force: true });

      // Re-insert
      if (rows.length > 0) {
        // Remove fields that Sequelize auto-generates
        const clean = rows.map((r) => {
          const copy = { ...r };
          delete copy.createdAt;
          delete copy.updatedAt;
          delete copy.deletedAt;
          return copy;
        });
        await Model.bulkCreate(clean, { validate: false });
      }

      results[fileName] = { restored: rows.length, skipped: false };
    }

    cleanup(tmpDir);
    return results;
  } catch (err) {
    cleanup(tmpDir);
    throw err;
  }
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
}
