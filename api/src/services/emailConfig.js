// Where emails go and how they are sent. Set by the admin in the app (stored in the database, password encrypted),
// or from the .env file as a fallback. The app setting wins when both exist.
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { Op } from 'sequelize';
import { getModels } from '../models/index.js';
import { env } from '../config/env.js';

const key = () => crypto.createHash('sha256').update('email-settings:' + env.jwtSecret).digest();
export const encrypt = (text) => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key(), iv); const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64'); };
export const decrypt = (b64) => { try { const b = Buffer.from(b64, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); } catch { return null; } };

let saved = {};
export async function loadEmailConfig(req) {
  const { Setting: S } = getModels(req);
  const rows = await S.findAll({ where: { key: { [Op.like]: 'email.%' } } });
  saved = Object.fromEntries(rows.map((r) => [r.key.slice(6), r.value]));
}
export async function saveEmailSettings(req, values) {
  const { Setting: S } = getModels(req);
  for (const [k, v] of Object.entries(values)) if (v !== undefined) await S.upsert({ key: 'email.' + k, value: String(v) });
  await loadEmailConfig(req);
}
export async function clearEmailSettings(req) {
  const { Setting: S } = getModels(req);
  await S.destroy({ where: { key: { [Op.like]: 'email.%' } } });
  saved = {};
}
export const savedSettings = () => ({ ...saved });

// The settings in use right now, or null when email is off.
export function getEmailConfig() {
  const test = process.env.EMAIL_TRANSPORT === 'json';
  if (saved.to && saved.user && saved.pass) {
    const pass = decrypt(saved.pass);
    if (pass || test) return { via: 'app', to: saved.to, from: saved.from || saved.user, host: saved.host || 'smtp.gmail.com', port: Number(saved.port) || 465, secure: saved.secure !== 'false', user: saved.user, pass: pass || '', dailyHour: saved.dailyHour !== undefined ? Number(saved.dailyHour) : env.dailyHour };
  }
  if (test && env.emailTo) return { via: 'test', to: env.emailTo, from: env.emailFrom || 'test@example.com', dailyHour: env.dailyHour };
  if (env.smtp.host && env.smtp.user && env.smtp.pass && env.emailTo) return { via: 'env', to: env.emailTo, from: env.emailFrom, host: env.smtp.host, port: env.smtp.port, secure: env.smtp.secure, user: env.smtp.user, pass: env.smtp.pass, dailyHour: env.dailyHour };
  return null;
}
// Checks the login really works before anything is saved.
export async function verifySmtp(c) {
  if (process.env.EMAIL_TRANSPORT === 'json') return;
  await nodemailer.createTransport({ host: c.host, port: c.port, secure: c.secure, auth: { user: c.user, pass: c.pass }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000 }).verify();
}
export function friendlySmtpError(e) {
  if (e.responseCode === 535 || /invalid login|not accepted|authentication/i.test(e.message)) return 'The email server did not accept that login. For Gmail, use an App Password (Google Account, Security, App passwords), not your normal Gmail password.';
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNECTION|timeout/i.test(`${e.code} ${e.message}`)) return 'Could not reach the email server. Check the server name and port, and your internet connection.';
  return `Email server said: ${e.message}`;
}
