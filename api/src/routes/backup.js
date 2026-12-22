import { Router } from 'express';
import multer from 'multer';
import { requireRole } from '../middleware/auth.js';
import { createBackup, restoreBackup } from '../services/backup.js';
import { logActivity } from '../utils/activity.js';

const r = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } }); // 50 MB limit

// Download a full backup ZIP — admin only
r.get('/download', requireRole('admin'), async (req, res) => {
  try {
    const zipBuffer = await createBackup(req);
    const stamp = new Date().toISOString().slice(0, 10);
    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="salon-backup-${stamp}.zip"`,
      'Cache-Control': 'no-store',
    });
    res.send(zipBuffer);
    await logActivity(req, 'BACKUP', 'backup', null, { action: 'download' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to create backup', details: err.message });
  }
});

// Restore from a backup ZIP — admin only, requires password confirmation
r.post('/restore', requireRole('admin'), upload.single('backup'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No backup file uploaded' });
    }

    const results = await restoreBackup(req, req.file.buffer);
    await logActivity(req, 'BACKUP', 'backup', null, { action: 'restore', results });
    res.json({ message: 'Backup restored successfully', results });
  } catch (err) {
    res.status(400).json({ error: 'Failed to restore backup', details: err.message });
  }
});

export default r;
