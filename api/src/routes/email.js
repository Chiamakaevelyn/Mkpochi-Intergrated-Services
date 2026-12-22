import { Router } from 'express';
import Joi from 'joi';
import bcrypt from 'bcryptjs';
import { requireRole } from '../middleware/auth.js';
import { getModels } from '../models/index.js';
import { validate } from '../middleware/validate.js';
import { emailEnabled, maskedRecipient, mask, sendFullReport, send, resetTransport } from '../services/email.js';
import { getEmailConfig, savedSettings, saveEmailSettings, clearEmailSettings, verifySmtp, friendlySmtpError, encrypt, decrypt } from '../services/emailConfig.js';
import { env } from '../config/env.js';
import { HttpError } from '../utils/http.js';
import { logActivity } from '../utils/activity.js';

const r = Router();
const SUGGESTED_TO = env.emailTo || 'michaelfinecountry@gmail.com'; // pre-filled in the setup form; the admin can change it
const status = () => { const c = getEmailConfig(); return { enabled: Boolean(c), via: c?.via || null, to: c ? maskedRecipient() : null, from: c?.from || null, batchSeconds: env.emailBatchSeconds, dailyReportHour: c?.dailyHour ?? env.dailyHour, timezone: env.emailTz }; };
const confirm = async (req, password) => {
  const { User: U } = getModels(req);
  const me = await U.unscoped().findByPk(req.user.id); if (!(await bcrypt.compare(password, me.passwordHash))) throw new HttpError(401, 'Your sign-in password is wrong');
};

r.use(requireRole('admin')); // everything about email is admin only

r.get('/status', (_req, res) => res.json(status()));

// What the setup form needs. The saved email password is never sent back, only whether one exists.
r.get('/settings', (_req, res) => { const s = savedSettings(), c = getEmailConfig();
  res.json({ ...status(), to: s.to || c?.to || '', user: s.user || '', host: s.host || 'smtp.gmail.com', port: Number(s.port) || 465, secure: s.secure !== 'false', dailyHour: s.dailyHour !== undefined ? Number(s.dailyHour) : env.dailyHour, hasPassword: Boolean(s.pass), suggestedTo: SUGGESTED_TO }); });

r.put('/settings', validate(Joi.object({ to: Joi.string().email({ tlds: { allow: false } }).required(), user: Joi.string().trim().min(3).max(255).required(), pass: Joi.string().min(4).max(255),
  host: Joi.string().hostname(), port: Joi.number().integer().min(1).max(65535), secure: Joi.boolean(), dailyHour: Joi.number().integer().min(-1).max(23), currentPassword: Joi.string().required() })), async (req, res) => {
  const b = req.valid.body; await confirm(req, b.currentPassword);
  const cur = savedSettings(), prev = getEmailConfig();
  const host = b.host || cur.host || 'smtp.gmail.com', port = b.port || Number(cur.port) || 465, secure = b.secure ?? (cur.secure !== undefined ? cur.secure !== 'false' : true);
  let pass = b.pass || (cur.pass ? decrypt(cur.pass) : null); if (!pass) throw new HttpError(422, 'Enter the app password');
  if (host === 'smtp.gmail.com') pass = pass.replace(/\s+/g, ''); // Google shows app passwords in groups with spaces
  try { await verifySmtp({ host, port, secure, user: b.user, pass }); } catch (e) { throw new HttpError(422, friendlySmtpError(e)); } // nothing is saved unless the login works
  await saveEmailSettings(req, { to: b.to, user: b.user, pass: encrypt(pass), host, port, secure, from: b.user, dailyHour: b.dailyHour }); resetTransport();
  let testSent = true;
  try { await send({ subject: 'BeautyOs email is working', text: 'This is a test. Your salon reports will arrive at this address.', html: '<p>This is a test. Your salon reports will arrive at this address.</p>' }); } catch { testSent = false; }
  if (prev && prev.to !== b.to) await send({ to: prev.to, subject: 'BeautyOs: report address changed', text: `${req.user.name} changed where BeautyOs reports are sent. From now on they go to ${mask(b.to)}. If this was not you, sign in and check Settings now.` }).catch(() => {}); // tell the old address
  await logActivity(req, 'EMAIL_SETTINGS', 'email', null, { to: mask(b.to), via: 'app' });
  res.json({ ...status(), testSent, to: b.to });
});

// Back to the .env settings (or off).
r.delete('/settings', validate(Joi.object({ currentPassword: Joi.string().required() })), async (req, res) => {
  await confirm(req, req.valid.body.currentPassword); await clearEmailSettings(req); resetTransport(); await logActivity(req, 'EMAIL_SETTINGS_REMOVED', 'email'); res.json(status());
});

r.post('/test', async (req, res) => {
  if (!emailEnabled()) throw new HttpError(503, 'Email is not set up yet');
  try { await send({ subject: 'BeautyOs test email', text: `Test requested by ${req.user.name}.`, html: `<p>Test requested by ${req.user.name.replace(/[<>&]/g, '')}.</p>` }); } catch (e) { throw new HttpError(502, 'Could not send the email: ' + friendlySmtpError(e)); }
  res.json({ ok: true, sentTo: maskedRecipient() });
});

// Emails every record (products, suppliers, sales, purchases, stock movements, payments, users) as CSV attachments.
r.post('/report', async (req, res) => {
  if (!emailEnabled()) throw new HttpError(503, 'Email is not set up yet. An admin can set it up in Settings.');
  let files; try { files = await sendFullReport(req, `Requested by ${req.user.name}`); } catch (e) { throw new HttpError(502, 'Could not send the email: ' + friendlySmtpError(e)); }
  await logActivity(req, 'EMAIL_REPORT', 'email', null, { to: maskedRecipient() }); res.json({ ok: true, sentTo: maskedRecipient(), attachments: files });
});
export default r;
