// GuardVault API with encrypted local persistence, file uploads, and optional Redis state caching.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID as uid, scryptSync, timingSafeEqual } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import nodemailer from 'nodemailer';

const API_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DATA_DIR = process.env.GUARDVAULT_DATA_DIR ? path.resolve(process.env.GUARDVAULT_DATA_DIR) : path.join(API_DIR, 'data', 'guardvault');
const DB = path.join(DATA_DIR, 'data.json');
const AUTH_DB = path.join(DATA_DIR, 'auth.json');
const USERS_DB = path.join(DATA_DIR, 'users.json');
const COMPANIES_DB = path.join(DATA_DIR, 'companies.json');
const EMAIL_DB = path.join(DATA_DIR, 'email-settings.json');
const UP = path.join(DATA_DIR, 'uploads');
const LEGACY_DIR = process.env.GUARDVAULT_LEGACY_DATA_DIR
  ? path.resolve(process.env.GUARDVAULT_LEGACY_DATA_DIR) : null;
fs.mkdirSync(UP, { recursive: true });

export const TYPES = { invoice: 'Invoices', spreadsheet: 'Spreadsheets', incident: 'Incident Reports', contract: 'Contracts', survey: 'Site Surveys', compliance: 'Compliance & Licenses', schedule: 'Guard Schedules', other: 'Unsorted' };
const detect = n => { n = n.toLowerCase(); return /invoice|inv-|receipt/.test(n) ? 'invoice' : /incident|breach|alarm/.test(n) ? 'incident' : /contract|agreement|sla|nda/.test(n) ? 'contract' : /survey|floorplan|site|cctv/.test(n) ? 'survey' : /licen[sc]e|psira|compliance|audit|insurance/.test(n) ? 'compliance' : /roster|schedule|shift|patrol/.test(n) ? 'schedule' : /\.(xlsx?|csv)$/.test(n) ? 'spreadsheet' : 'other'; };
const seed = () => {
  return { folders: [], files: [], categories: defaultCategories() };
};

const MAX_JSON_BYTES = 64 * 1024, MAX_UPLOAD_BYTES = 20 * 1024 * 1024, MAX_ACTIVE_UPLOADS = 4;
const SESSION_TTL_MS = 8 * 60 * 60 * 1000, LOGIN_WINDOW_MS = 15 * 60 * 1000, MAX_LOGIN_FAILURES = 8;
const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
let activeUploads = 0;
const COOKIE = 'guardvault_session', production = process.env.NODE_ENV === 'production';
const configuredPassword = process.env.GUARDVAULT_PASSWORD || undefined;
const configuredPasswordReady = typeof configuredPassword === 'string' && configuredPassword.length >= 14 && configuredPassword.length <= 1024;
const passwordInvalid = configuredPassword !== undefined && !configuredPasswordReady;
const configuredRecoveryKey = process.env.GUARDVAULT_RECOVERY_KEY || undefined;
const recoveryKeyReady = typeof configuredRecoveryKey === 'string' && configuredRecoveryKey.length >= 32 && configuredRecoveryKey.length <= 1024 && configuredRecoveryKey !== configuredPassword;
const recoveryKeyInvalid = configuredRecoveryKey !== undefined && !recoveryKeyReady;
const recoverySalt = randomBytes(16);
const recoveryDigest = recoveryKeyReady ? scryptSync(configuredRecoveryKey, recoverySalt, 32) : null;
let passwordSalt = null, passwordDigest = null, passwordReady = false;
const configuredEncryptionKey = process.env.GUARDVAULT_ENCRYPTION_KEY || undefined;
const localDevelopmentEncryptionKey = () => {
  const keyFile = path.join(DATA_DIR, 'development-encryption-key');
  const readKey = () => {
    const encoded = fs.readFileSync(keyFile, 'utf8').trim(), key = Buffer.from(encoded, 'base64');
    if (!encoded || key.length !== 32 || key.toString('base64') !== encoded) throw new Error('Stored local development encryption key is invalid');
    return key;
  };
  try { return readKey(); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const key = randomBytes(32);
  try { fs.writeFileSync(keyFile, key.toString('base64') + '\n', { flag: 'wx', mode: 0o600 }); return key; }
  catch (error) { if (error.code !== 'EEXIST') throw error; return readKey(); }
};
const encryptionKey = !configuredEncryptionKey && process.env.NODE_ENV === 'development'
  ? localDevelopmentEncryptionKey()
  : typeof configuredEncryptionKey === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(configuredEncryptionKey)
    ? Buffer.from(configuredEncryptionKey, 'base64') : null;
const encryptionKeyInvalid = configuredEncryptionKey !== undefined && (!encryptionKey || encryptionKey.length !== 32 || encryptionKey.toString('base64') !== configuredEncryptionKey);
const sessions = new Map(), loginFailures = new Map(), filePasswordFailures = new Map(), folderPasswordFailures = new Map();
const syncClients = new Set();
const publishSyncEvent = () => {
  for (const client of syncClients) {
    if (client.destroyed || client.writableEnded) { syncClients.delete(client); continue; }
    try { client.write('event: state-changed\ndata: {}\n\n'); }
    catch { syncClients.delete(client); }
  }
};
const syncHeartbeat = setInterval(() => {
  for (const client of syncClients) {
    if (client.destroyed || client.writableEnded) { syncClients.delete(client); continue; }
    try { client.write(': keep-alive\n\n'); }
    catch { syncClients.delete(client); }
  }
}, 25_000);
syncHeartbeat.unref();
let mailTransport, mailTransportKey;
const users = [];
const companies = [];
const vaults = new Map();
const ENCRYPTED_PREFIX = Buffer.from('GVENC1');
const send = (res, data, status = 200) => { if (res.writableEnded) return; res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); };
const sendSerialized = (res, data) => { if (res.writableEnded) return; res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }); res.end(data); };
const typeFolder = t => 'f-' + t;
const storedPath = (id, uploadsDir = UP) => typeof id === 'string' && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id) ? path.join(uploadsDir, id) : null;
const validColor = value => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
const validName = value => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 120 && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value);
const sanitizeFilename = value => {
  const safe = (typeof value === 'string' ? value : 'file').normalize('NFKC').replace(/[\\/]/g, '_').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\.{2,}/g, '.').trim().replace(/^\.+/, '').replace(/[. ]+$/, '').slice(0, 180);
  return safe || 'file';
};
const localRequest = req => ['127.0.0.1', '::1'].includes((req.socket.remoteAddress || '').replace(/^::ffff:/, ''));
const sessionToken = req => {
  const item = (req.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith(COOKIE + '='));
  return item ? item.slice(COOKIE.length + 1) : '';
};
const sessionFor = req => {
  const token = sessionToken(req), session = sessions.get(token);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) { sessions.delete(token); return null; }
  if (!(session.unlockedFolders instanceof Set)) session.unlockedFolders = new Set();
  return { token, session };
};
const authCookie = (token, req) => `${COOKIE}=${token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_MS / 1000}${production || req.socket.encrypted ? '; Secure' : ''}`;
const clearAuthCookie = req => `${COOKIE}=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0${production || req.socket.encrypted ? '; Secure' : ''}`;
const securityHeaders = res => {
  res.setHeader('cache-control', 'no-store'); res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY'); res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  if (production) res.setHeader('strict-transport-security', 'max-age=31536000; includeSubDomains');
  res.setHeader('content-security-policy', "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
};
const sameOrigin = req => {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  if (!req.headers.origin) return true;
  try { return new URL(req.headers.origin).host.toLowerCase() === String(req.headers.host || '').toLowerCase(); }
  catch { return false; }
};
const readBody = (req, limit) => new Promise(resolve => {
  const contentLength = Number(req.headers['content-length']);
  if (Number.isFinite(contentLength) && contentLength > limit) { req.resume(); resolve(null); return; }
  const chunks = []; let size = 0, tooLarge = false, settled = false;
  const finish = value => { if (!settled) { settled = true; resolve(value); } };
  req.on('data', chunk => {
    if (tooLarge) return;
    size += chunk.length;
    if (size > limit) { tooLarge = true; chunks.length = 0; }
    else chunks.push(chunk);
  });
  req.on('end', () => finish(tooLarge ? null : Buffer.concat(chunks)));
  req.on('aborted', () => finish(null)); req.on('error', () => finish(null));
});
const jsonBody = async (req, res) => {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) { send(res, { error: 'Content-Type must be application/json' }, 415); return undefined; }
  const raw = await readBody(req, MAX_JSON_BYTES);
  if (!raw) { send(res, { error: 'Request body is missing or too large' }, 413); return undefined; }
  try {
    const value = JSON.parse(raw.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch { send(res, { error: 'Invalid JSON object' }, 400); return undefined; }
};
const configError = req => passwordInvalid
  ? 'GUARDVAULT_PASSWORD must be between 14 and 1024 characters.'
  : recoveryKeyInvalid ? 'GUARDVAULT_RECOVERY_KEY must be between 32 and 1024 characters.'
    : encryptionKeyInvalid ? 'GUARDVAULT_ENCRYPTION_KEY must be a base64-encoded 32-byte key.'
      : (production || !localRequest(req)) && !encryptionKey
          ? 'Server encryption is not configured. Set GUARDVAULT_ENCRYPTION_KEY to a base64-encoded 32-byte key.'
          : production && !recoveryKeyReady
            ? 'Server password recovery is not configured. Set GUARDVAULT_RECOVERY_KEY to a private key of at least 32 characters.'
            : null;
const failCount = req => {
  const key = req.socket.remoteAddress || 'unknown', current = loginFailures.get(key);
  if (!current || current.resetAt <= Date.now()) return { key, count: 0, resetAt: Date.now() + LOGIN_WINDOW_MS };
  return { key, ...current };
};
const downloadName = name => {
  const filename = sanitizeFilename(name), fallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;]/g, '_');
  const encoded = encodeURIComponent(filename).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
};
const fileHasPassword = file => typeof file.passwordSalt === 'string' && /^[\da-f]{32}$/i.test(file.passwordSalt)
  && typeof file.passwordDigest === 'string' && /^[\da-f]{64}$/i.test(file.passwordDigest);
const publicFile = (file, canDelete) => {
  const { passwordSalt, passwordDigest, ...visible } = file;
  return { ...visible, passwordProtected: fileHasPassword(file), ...(canDelete === undefined ? {} : { canDelete }) };
};
const filePasswordMatches = (file, candidate) => {
  if (!fileHasPassword(file) || typeof candidate !== 'string' || candidate.length > 1024) return false;
  const digest = scryptSync(candidate, Buffer.from(file.passwordSalt, 'hex'), 32);
  return timingSafeEqual(digest, Buffer.from(file.passwordDigest, 'hex'));
};
const filePasswordAttempt = (req, file) => {
  const key = `${req.socket.remoteAddress || 'unknown'}:${file.id}`, current = filePasswordFailures.get(key);
  return !current || current.resetAt <= Date.now() ? { key, count: 0, resetAt: Date.now() + LOGIN_WINDOW_MS } : { key, ...current };
};
const checkFilePassword = (req, file, candidate) => {
  if (!fileHasPassword(file)) return 'ok';
  const attempts = filePasswordAttempt(req, file);
  if (attempts.count >= MAX_LOGIN_FAILURES) return 'limited';
  if (filePasswordMatches(file, candidate)) { filePasswordFailures.delete(attempts.key); return 'ok'; }
  attempts.count++;
  if (filePasswordFailures.size >= 10000) {
    const now = Date.now();
    for (const [key, value] of filePasswordFailures) if (value.resetAt <= now) filePasswordFailures.delete(key);
    if (filePasswordFailures.size >= 10000) filePasswordFailures.delete(filePasswordFailures.keys().next().value);
  }
  filePasswordFailures.set(attempts.key, attempts);
  return 'invalid';
};
const clearFilePasswordAttempts = file => {
  for (const key of filePasswordFailures.keys()) if (key.endsWith(':' + file.id)) filePasswordFailures.delete(key);
};
const folderHasPassword = folder => typeof folder.passwordSalt === 'string' && /^[\da-f]{32}$/i.test(folder.passwordSalt)
  && typeof folder.passwordDigest === 'string' && /^[\da-f]{64}$/i.test(folder.passwordDigest);
const folderPasswordMatches = (folder, candidate) => {
  if (!folderHasPassword(folder) || typeof candidate !== 'string' || candidate.length > 1024) return false;
  const digest = scryptSync(candidate, Buffer.from(folder.passwordSalt, 'hex'), 32);
  return timingSafeEqual(digest, Buffer.from(folder.passwordDigest, 'hex'));
};
const folderPasswordAttempt = (req, ownerId, folder) => {
  const key = `${req.socket.remoteAddress || 'unknown'}:${ownerId}:${folder.id}`, current = folderPasswordFailures.get(key);
  return !current || current.resetAt <= Date.now() ? { key, count: 0, resetAt: Date.now() + LOGIN_WINDOW_MS } : { key, ...current };
};
const checkFolderPassword = (req, ownerId, folder, candidate) => {
  if (!folderHasPassword(folder)) return 'ok';
  const attempts = folderPasswordAttempt(req, ownerId, folder);
  if (attempts.count >= MAX_LOGIN_FAILURES) return 'limited';
  if (folderPasswordMatches(folder, candidate)) { folderPasswordFailures.delete(attempts.key); return 'ok'; }
  attempts.count++;
  if (folderPasswordFailures.size >= 10000) {
    const now = Date.now();
    for (const [key, value] of folderPasswordFailures) if (value.resetAt <= now) folderPasswordFailures.delete(key);
    if (folderPasswordFailures.size >= 10000) folderPasswordFailures.delete(folderPasswordFailures.keys().next().value);
  }
  folderPasswordFailures.set(attempts.key, attempts);
  return 'invalid';
};
const clearFolderPasswordAttempts = (ownerId, folder) => {
  for (const key of folderPasswordFailures.keys()) if (key.includes(`:${ownerId}:${folder.id}`)) folderPasswordFailures.delete(key);
};
const clearFolderUnlocks = (ownerId, folderIds) => {
  const keys = new Set([...folderIds].map(id => `${ownerId}:${id}`));
  for (const session of sessions.values()) for (const key of keys) session.unlockedFolders?.delete(key);
};
const validFilePassword = password => typeof password === 'string' && password.length >= 8 && password.length <= 1024;
const onlyKeys = (body, allowed) => Object.keys(body).every(key => allowed.includes(key));
const encryptContent = content => {
  if (!encryptionKey) return content;
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(content), cipher.final()]);
  return Buffer.concat([ENCRYPTED_PREFIX, iv, cipher.getAuthTag(), ciphertext]);
};
const writeStoredContent = (filePath, content) => {
  const tempPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${uid()}.tmp`);
  try { fs.writeFileSync(tempPath, content, { flag: 'wx', mode: 0o600 }); fs.renameSync(tempPath, filePath); }
  catch (error) { fs.rmSync(tempPath, { force: true }); throw error; }
};
const decryptContent = (stored, filePath) => {
  if (!encryptionKey) {
    if (stored.subarray(0, ENCRYPTED_PREFIX.length).equals(ENCRYPTED_PREFIX)) throw new Error('GUARDVAULT_ENCRYPTION_KEY is required to read encrypted data');
    return stored;
  }
  if (!stored.subarray(0, ENCRYPTED_PREFIX.length).equals(ENCRYPTED_PREFIX)) {
    const encrypted = encryptContent(stored);
    writeStoredContent(filePath, encrypted);
    return stored;
  }
  const ivStart = ENCRYPTED_PREFIX.length, tagStart = ivStart + 12, contentStart = tagStart + 16;
  if (stored.length < contentStart) throw new Error('Stored document is invalid');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey, stored.subarray(ivStart, tagStart));
  decipher.setAuthTag(stored.subarray(tagStart, contentStart));
  return Buffer.concat([decipher.update(stored.subarray(contentStart)), decipher.final()]);
};
const migrateLegacyFiles = () => {
  if (!LEGACY_DIR || fs.existsSync(DB)) return;
  const oldDatabase = path.join(LEGACY_DIR, 'data.json');
  if (!fs.existsSync(oldDatabase)) return;
  fs.copyFileSync(oldDatabase, DB);
  const oldUploads = path.join(LEGACY_DIR, 'uploads');
  if (!fs.existsSync(oldUploads)) return;
  for (const name of fs.readdirSync(oldUploads)) {
    if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(name)) continue;
    const target = path.join(UP, name);
    if (!fs.existsSync(target)) fs.copyFileSync(path.join(oldUploads, name), target);
  }
};
const persistPassword = (salt = passwordSalt, digest = passwordDigest) => {
  const content = Buffer.from(JSON.stringify({ salt: salt.toString('hex'), digest: digest.toString('hex') }));
  writeStoredContent(AUTH_DB, encryptContent(content));
};
const loadPassword = () => {
  if (fs.existsSync(AUTH_DB)) {
    const credentials = JSON.parse(decryptContent(fs.readFileSync(AUTH_DB), AUTH_DB).toString('utf8'));
    if (!credentials || !/^[\da-f]{32}$/i.test(credentials.salt) || !/^[\da-f]{64}$/i.test(credentials.digest)) throw new Error('Stored GuardVault password is invalid');
    passwordSalt = Buffer.from(credentials.salt, 'hex');
    passwordDigest = Buffer.from(credentials.digest, 'hex');
    passwordReady = true;
  } else if (configuredPasswordReady) {
    passwordSalt = randomBytes(16);
    passwordDigest = scryptSync(configuredPassword, passwordSalt, 32);
    passwordReady = true;
    persistPassword();
  }
};
const updatePassword = password => {
  const nextSalt = randomBytes(16), nextDigest = scryptSync(password, nextSalt, 32);
  persistPassword(nextSalt, nextDigest);
  passwordSalt = nextSalt;
  passwordDigest = nextDigest;
  passwordReady = true;
};
const companyFor = id => companies.find(company => company.id === id);
const rootCompany = () => companies.find(company => !company.parentId);
const safeCompany = company => ({ ...company, employeeCount: users.filter(user => user.isActive !== false && user.companyId === company.id && user.role === 'staff').length });
const companyRoleFor = (user, companyId) => {
  if (!user || !companyId) return null;
  if (user.role === 'admin') return 'admin';
  return user.companyRoles?.find(assignment => assignment.companyId === companyId)?.role
    || (user.companyId === companyId ? 'staff' : null);
};
const managesCompany = (user, companyId) => ['admin', 'manager'].includes(companyRoleFor(user, companyId));
const administersCompany = (user, companyId) => companyRoleFor(user, companyId) === 'admin';
const canWriteCompany = (user, companyId) => !!companyId && (user?.role === 'admin' || user?.companyId === companyId || managesCompany(user, companyId));
const safeUser = user => ({ id: user.id, name: user.name, email: user.email, role: user.role, emailVerified: !!user.emailVerified, managerOf: [...(user.managerOf || [])], companyRoles: [...(user.companyRoles || [])], companyId: user.companyId || null, companyName: companyFor(user.companyId)?.name || null, createdAt: user.createdAt });
const persistUsers = () => writeStoredContent(USERS_DB, encryptContent(Buffer.from(JSON.stringify(users))));
const persistCompanies = () => writeStoredContent(COMPANIES_DB, encryptContent(Buffer.from(JSON.stringify(companies))));
let savedEmailConfig = null;
const loadEmailSettings = () => {
  if (!fs.existsSync(EMAIL_DB)) return;
  const saved = JSON.parse(decryptContent(fs.readFileSync(EMAIL_DB), EMAIL_DB).toString('utf8'));
  if (!saved || typeof saved.host !== 'string' || typeof saved.user !== 'string' || typeof saved.pass !== 'string'
    || typeof saved.from !== 'string' || typeof saved.appUrl !== 'string') throw new Error('Stored GuardVault email settings are invalid');
  savedEmailConfig = saved;
};
const appUrl = () => {
  const configured = process.env.GUARDVAULT_APP_URL || savedEmailConfig?.appUrl || (production ? '' : 'http://localhost:5173');
  try {
    const url = new URL(configured);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    if (production && url.protocol !== 'https:') return null;
    return url.origin;
  } catch { return null; }
};
export const normalizeSmtpPassword = (host, pass) => host.trim().toLowerCase() === 'smtp.gmail.com' ? pass.replace(/\s+/g, '') : pass;
const emailConfiguration = () => {
  if (process.env.GUARDVAULT_EMAIL_TRANSPORT === 'json' && process.env.NODE_ENV === 'test') return { json: true, from: 'Mkpochi Resources <no-reply@localhost>', via: 'server' };
  const host = process.env.GUARDVAULT_SMTP_HOST, user = process.env.GUARDVAULT_SMTP_USER, pass = process.env.GUARDVAULT_SMTP_PASS;
  if (host && user && pass) return { host, user, pass: normalizeSmtpPassword(host, pass), from: process.env.GUARDVAULT_EMAIL_FROM || user, port: Number(process.env.GUARDVAULT_SMTP_PORT) || 465, secure: process.env.GUARDVAULT_SMTP_SECURE !== 'false', via: 'server' };
  if (savedEmailConfig) return { ...savedEmailConfig, pass: normalizeSmtpPassword(savedEmailConfig.host, savedEmailConfig.pass), via: 'stored' };
  return null;
};
const emailReady = () => !!emailConfiguration() && !!appUrl();
const getMailTransport = config => {
  const key = JSON.stringify(config);
  if (!mailTransport || mailTransportKey !== key) {
    mailTransportKey = key;
    mailTransport = config.json ? nodemailer.createTransport({ jsonTransport: true }) : nodemailer.createTransport({
      host: config.host, port: config.port, secure: config.secure, auth: { user: config.user, pass: config.pass },
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000
    });
  }
  return mailTransport;
};
const sendEmail = async message => {
  const config = emailConfiguration();
  if (!config) throw new Error('Email is not configured');
  return getMailTransport(config).sendMail({ from: config.from, ...message });
};
const sendVerificationEmail = async (user, token) => {
  const config = emailConfiguration();
  if (!config || !appUrl()) throw new Error('Verification email is not configured');
  const link = new URL('/', appUrl());
  link.searchParams.set('verify', token);
  const escapedName = user.name.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  await sendEmail({
    to: user.email, subject: 'Verify your Mkpochi Resources email address',
    text: `Hello ${user.name},\n\nVerify your email address by opening this link:\n${link.href}\n\nThis link expires in 24 hours. If you did not create this account, you can ignore this email.`,
    html: `<p>Hello ${escapedName},</p><p>Verify your email address to confirm your Mkpochi Resources account.</p><p><a href="${link.href}">Verify email address</a></p><p>This link expires in 24 hours. If you did not create this account, you can ignore this email.</p>`
  });
};
const validEmail = value => typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const emailSettingsView = () => {
  const config = emailConfiguration();
  return {
    configured: emailReady(), source: config?.via || 'none',
    host: config?.host || process.env.GUARDVAULT_SMTP_HOST || 'smtp.gmail.com',
    port: config?.port || Number(process.env.GUARDVAULT_SMTP_PORT) || 465,
    secure: config?.secure ?? process.env.GUARDVAULT_SMTP_SECURE !== 'false',
    from: config?.from || process.env.GUARDVAULT_EMAIL_FROM || '',
    appUrl: appUrl() || '',
    hasPassword: Boolean(config?.pass)
  };
};
const smtpSetupError = error => {
  if (error.responseCode === 535 || /invalid login|not accepted|authentication/i.test(error.message || ''))
    return 'The email server rejected the SMTP credentials. For Gmail, use the full Gmail address and an App Password generated for that account (with 2-Step Verification enabled), not the normal account password.';
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNECTION|timeout/i.test(`${error.code} ${error.message}`))
    return 'Could not reach the email server. Check the server name, port, and connection.';
  return 'Could not verify these email settings. Check the SMTP host, port, security, and login.';
};
const newVerification = () => {
  const token = randomBytes(32).toString('hex');
  return { token, verificationTokenHash: createHash('sha256').update(token).digest('hex'), verificationExpiresAt: new Date(Date.now() + VERIFICATION_TTL_MS).toISOString() };
};
const loadUsers = () => {
  if (!fs.existsSync(USERS_DB)) return;
  const saved = JSON.parse(decryptContent(fs.readFileSync(USERS_DB), USERS_DB).toString('utf8'));
  if (!Array.isArray(saved)) throw new Error('Stored GuardVault accounts are invalid');
  let migrated = false;
  for (const user of saved) {
    if (!user || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(user.id)
      || typeof user.name !== 'string' || typeof user.email !== 'string' || !/^[\da-f]{32}$/i.test(user.salt)
      || !/^[\da-f]{64}$/i.test(user.digest) || users.some(existing => existing.email === user.email)) {
      throw new Error('Stored GuardVault account is invalid');
    }
    const account = { ...user };
    if (!['admin', 'staff'].includes(account.role)) { account.role = users.some(existing => existing.role === 'admin') ? 'staff' : 'admin'; migrated = true; }
    if (typeof account.isActive !== 'boolean') { account.isActive = true; migrated = true; }
    if (typeof account.emailVerified !== 'boolean') { account.emailVerified = false; migrated = true; }
    if (!Array.isArray(account.grants)) { account.grants = []; migrated = true; }
    if (!Array.isArray(account.managerOf) || account.managerOf.some(ownerId => typeof ownerId !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(ownerId))) {
      account.managerOf = []; migrated = true;
    } else {
      const uniqueManagers = [...new Set(account.managerOf)];
      if (uniqueManagers.length !== account.managerOf.length) migrated = true;
      account.managerOf = uniqueManagers;
    }
    if (!Array.isArray(account.companyRoles) || account.companyRoles.some(assignment => !assignment
      || typeof assignment.companyId !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(assignment.companyId)
      || !['admin', 'manager'].includes(assignment.role))) {
      account.companyRoles = []; migrated = true;
    } else {
      const uniqueRoles = [...new Map(account.companyRoles.map(assignment => [assignment.companyId, { companyId: assignment.companyId, role: assignment.role }])).values()];
      if (uniqueRoles.length !== account.companyRoles.length) migrated = true;
      account.companyRoles = uniqueRoles;
    }
    if (account.emailVerified && (account.verificationTokenHash || account.verificationExpiresAt)) {
      delete account.verificationTokenHash; delete account.verificationExpiresAt; migrated = true;
    }
    if (account.verificationTokenHash && (!/^[\da-f]{64}$/i.test(account.verificationTokenHash)
      || !Number.isFinite(Date.parse(account.verificationExpiresAt)))) throw new Error('Stored GuardVault verification data is invalid');
    users.push(account);
  }
  if (migrated) persistUsers();
};
const loadCompanies = () => {
  if (fs.existsSync(COMPANIES_DB)) {
    const saved = JSON.parse(decryptContent(fs.readFileSync(COMPANIES_DB), COMPANIES_DB).toString('utf8'));
    if (!Array.isArray(saved)) throw new Error('Stored Mkpochi Resources companies are invalid');
    const ids = new Set();
    for (const company of saved) {
      if (!company || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(company.id)
        || !validName(company.name) || company.parentId !== null && typeof company.parentId !== 'string' || ids.has(company.id))
        throw new Error('Stored Mkpochi Resources company is invalid');
      ids.add(company.id);
      companies.push({ id: company.id, name: company.name.trim(), parentId: company.parentId || null, createdAt: company.createdAt || new Date().toISOString() });
    }
    if (companies.length && companies.filter(company => !company.parentId).length !== 1) throw new Error('Stored company hierarchy must have exactly one main company');
    for (const company of companies) {
      if (company.parentId && !ids.has(company.parentId)) throw new Error('Stored company parent was not found');
      const visited = new Set([company.id]);
      for (let parent = company.parentId && companyFor(company.parentId); parent; parent = parent.parentId && companyFor(parent.parentId)) {
        if (visited.has(parent.id)) throw new Error('Stored company hierarchy contains a cycle');
        visited.add(parent.id);
      }
    }
  }
  let migrated = false;
  if (!companies.length && users.length) {
    const firstAdmin = users.find(user => user.role === 'admin') || users[0];
    companies.push({ id: firstAdmin.id, name: 'Mkpochi Resources', parentId: null, createdAt: new Date().toISOString() });
    migrated = true;
  }
  const root = rootCompany();
  for (const user of users) if (!companyFor(user.companyId)) { user.companyId = root?.id || null; migrated = true; }
  for (const user of users) {
    const companyRoles = (user.companyRoles || []).filter(assignment => companyFor(assignment.companyId));
    if (companyRoles.length !== (user.companyRoles || []).length) migrated = true;
    user.companyRoles = companyRoles;
  }
  if (migrated) { persistCompanies(); persistUsers(); }
};
const createUser = (name, email, password, verification, options = {}) => {
  const hasAdministrator = users.some(existing => existing.role === 'admin');
  const configuredAdministrator = (process.env.GUARDVAULT_ADMIN_EMAIL || '').trim().toLowerCase();
  const id = uid();
  let company = options.companyId ? companyFor(options.companyId) : rootCompany();
  if (!company && !hasAdministrator) {
    company = { id, name: 'Mkpochi Resources', parentId: null, createdAt: new Date().toISOString() };
    companies.push(company);
    persistCompanies();
  }
  if (!company) throw new Error('Select a valid company for this account');
  const salt = randomBytes(16), user = {
    id, name, email, role: options.role || (hasAdministrator ? 'staff' : production ? (email === configuredAdministrator ? 'admin' : 'staff') : 'admin'), companyId: company.id, isActive: true, emailVerified: false, grants: [], managerOf: [], companyRoles: [],
    ...verification, salt: salt.toString('hex'), digest: scryptSync(password, salt, 32).toString('hex'), createdAt: new Date().toISOString()
  };
  users.push(user);
  try { persistUsers(); } catch (error) { users.pop(); throw error; }
  return user;
};
const accountPasswordMatches = (user, candidate) => timingSafeEqual(scryptSync(candidate, Buffer.from(user.salt, 'hex'), 32), Buffer.from(user.digest, 'hex'));
const updateUserPassword = (user, password) => {
  const salt = randomBytes(16);
  const index = users.indexOf(user), updated = {
    ...user, salt: salt.toString('hex'), digest: scryptSync(password, salt, 32).toString('hex')
  };
  users[index] = updated;
  try { persistUsers(); } catch (error) { users[index] = user; throw error; }
  return updated;
};
const passwordMatches = candidate => {
  const candidateDigest = scryptSync(candidate, passwordSalt, 32);
  return timingSafeEqual(candidateDigest, passwordDigest);
};
const passwordError = password => typeof password !== 'string' || password.length < 14 || password.length > 1024
  ? 'New password must be between 14 and 1024 characters.' : null;
const migrateExistingUploads = (db, uploadsDir) => {
  if (!encryptionKey) return;
  for (const file of db.files) {
    const filePath = storedPath(file.id, uploadsDir);
    if (!filePath || !fs.existsSync(filePath)) continue;
    const stored = fs.readFileSync(filePath);
    if (!stored.subarray(0, ENCRYPTED_PREFIX.length).equals(ENCRYPTED_PREFIX)) writeStoredContent(filePath, encryptContent(stored));
  }
};
const categoryColors = { invoice: '#e2a93b', spreadsheet: '#43a56f', incident: '#dd5a33', contract: '#3d8bdc', survey: '#2fa1a8', compliance: '#8a5cc7', schedule: '#d9568f', other: '#9a9a9a' };
const defaultCategories = () => Object.entries(TYPES).map(([id, name]) => ({ id, name, color: categoryColors[id] }));
const emptyDatabase = () => ({
  folders: [],
  files: [], categories: defaultCategories()
});
const readDatabase = (filePath = DB, fallback = seed()) => {
  if (!fs.existsSync(filePath)) return fallback;
  return JSON.parse(decryptContent(fs.readFileSync(filePath), filePath).toString('utf8'));
};
const normalizeDatabase = (db, uploadsDir, companyId = null) => {
  if (!Array.isArray(db.folders) || !Array.isArray(db.files)) throw new Error('Stored GuardVault documents are invalid');
  if (!Array.isArray(db.categories)) db.categories = defaultCategories();
  db.folders.forEach(folder => { if (!folder.created) folder.created = new Date().toISOString(); if (companyId && !folder.companyId) folder.companyId = companyId; });
  db.files.forEach(file => { if (companyId && !file.companyId) file.companyId = companyId; });
  migrateExistingUploads(db, uploadsDir);
};
const legacyVault = { id: 'legacy', dbPath: DB, uploadsDir: UP, db: null };
const getVault = ownerId => {
  if (!ownerId || ownerId === 'legacy') return legacyVault;
  if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(ownerId)) throw new Error('Invalid account vault');
  if (vaults.has(ownerId)) return vaults.get(ownerId);
  const directory = path.join(DATA_DIR, 'accounts', ownerId), uploadsDir = path.join(directory, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const vault = { id: ownerId, dbPath: path.join(directory, 'data.json'), uploadsDir, db: readDatabase(path.join(directory, 'data.json'), emptyDatabase()) };
  normalizeDatabase(vault.db, uploadsDir, users.find(user => user.id === ownerId)?.companyId || null);
  vaults.set(ownerId, vault);
  return vault;
};
const folderBelongsToCompany = (db, folderId, companyId) => {
  if (folderId === 'root') return true;
  const visited = new Set();
  let folder = db.folders.find(item => item.id === folderId);
  if (!folder) return false;
  while (folder) {
    if (folder.companyId !== companyId || visited.has(folder.id)) return false;
    visited.add(folder.id);
    if (folder.parent === 'root') return true;
    folder = db.folders.find(item => item.id === folder.parent);
    if (!folder) return false;
  }
  return false;
};
const resourceBelongsToCompany = (db, resourceType, resourceId, companyId) => {
  if (resourceType === 'folder') return folderBelongsToCompany(db, resourceId, companyId);
  if (resourceType !== 'file') return false;
  const file = db.files.find(item => item.id === resourceId);
  return !!file && file.companyId === companyId && folderBelongsToCompany(db, file.folder, companyId);
};
const permissionFor = (user, ownerId, resourceType, resourceId, db) => {
  const requestedResourceType = resourceType;
  const owner = users.find(account => account.id === ownerId);
  if (!owner) return { canView: false, canDownload: false, canDelete: false };
  const resourceCompanyId = resourceType === 'file'
    ? db.files.find(file => file.id === resourceId)?.companyId
    : db.folders.find(folder => folder.id === resourceId)?.companyId;
  if (!resourceCompanyId || !companyRoleFor(user, resourceCompanyId)) return { canView: false, canDownload: false, canDelete: false };
  if (!resourceBelongsToCompany(db, resourceType, resourceId, resourceCompanyId)) return { canView: false, canDownload: false, canDelete: false };
  if (administersCompany(user, resourceCompanyId)) return { canView: true, canDownload: true, canDelete: requestedResourceType === 'file' && !!user.emailVerified };
  const refs = [];
  if (resourceType === 'file') {
    const file = db.files.find(item => item.id === resourceId);
    if (!file || !resourceBelongsToCompany(db, 'file', file.id, resourceCompanyId)) return { canView: false, canDownload: false, canDelete: false };
    refs.push({ resourceType: 'file', resourceId: file.id });
    resourceId = file.folder;
    resourceType = 'folder';
  }
  if (resourceType === 'folder') {
    let folder = db.folders.find(item => item.id === resourceId);
    if (!folder || !folderBelongsToCompany(db, folder.id, resourceCompanyId)) return { canView: false, canDownload: false, canDelete: false };
    while (folder) {
      refs.push({ resourceType: 'folder', resourceId: folder.id });
      folder = db.folders.find(item => item.id === folder.parent);
    }
  }
  let selected;
  for (const ref of refs) {
    selected = (user?.grants || []).find(grant => grant.ownerId === ownerId
      && ref.resourceType === grant.resourceType && ref.resourceId === grant.resourceId);
    if (selected) break;
  }
  if (requestedResourceType === 'folder' && owner.id !== user?.id && (owner.role === 'admin' || administersCompany(owner, resourceCompanyId))
    && ['staff', 'manager'].includes(companyRoleFor(user, resourceCompanyId)) && !selected?.deny) {
    return { canView: true, canDownload: false };
  }
  return {
    canView: !!selected?.canView && !selected.deny,
    canDownload: !!selected?.canView && !!selected.canDownload && !selected.deny,
    canDelete: requestedResourceType === 'file' && !!selected?.canView && !selected.deny
      && (!!selected.canDelete || user.emailVerified && (managesCompany(user, resourceCompanyId) || user.managerOf?.includes(ownerId)))
  };
};
const canDeleteFile = (user, ownerId, file, db) => {
  if (!file) return false;
  if (!user) return ownerId === 'legacy';
  if (!companyRoleFor(user, file.companyId)) return false;
  const permissions = ownerId === user.id ? null : permissionFor(user, ownerId, 'file', file.id, db);
  if (permissions && !permissions.canView) return false;
  if (user.emailVerified && (managesCompany(user, file.companyId) || user.managerOf?.includes(ownerId))) return true;
  const direct = (user.grants || []).find(grant => grant.ownerId === ownerId
    && grant.resourceType === 'file' && grant.resourceId === file.id);
  return !!direct?.canDelete && !direct.deny && (ownerId === user.id || !!permissions?.canView);
};
const folderPasswordBypass = (user, ownerId, folder) => !!user && (user.id === ownerId || user.role === 'admin'
  || managesCompany(user, folder.companyId) || user.managerOf?.includes(ownerId));
const folderPathUnlocked = (session, user, ownerId, db, folderId) => {
  if (folderId === 'root') return true;
  const unlocked = session?.unlockedFolders instanceof Set ? session.unlockedFolders : new Set(), visited = new Set();
  let folder = db.folders.find(item => item.id === folderId);
  if (!folder) return false;
  while (folder) {
    if (visited.has(folder.id)) return false;
    visited.add(folder.id);
    if (folderHasPassword(folder) && !folderPasswordBypass(user, ownerId, folder) && !unlocked.has(`${ownerId}:${folder.id}`)) return false;
    if (folder.parent === 'root') return true;
    folder = db.folders.find(item => item.id === folder.parent);
  }
  return false;
};
const publicFolder = (folder, session, user, ownerId, db) => {
  const { passwordSalt, passwordDigest, ...visible } = folder;
  return { ...visible, passwordProtected: folderHasPassword(folder), unlocked: folderPathUnlocked(session, user, ownerId, db, folder.id) };
};
const sharedStateFor = (user, session) => {
  const folders = [], files = [], categories = new Map();
  for (const owner of users.filter(account => account.id !== user.id)) {
    const vault = getVault(owner.id), db = vault.db;
    const visibleFiles = db.files.filter(file => permissionFor(user, owner.id, 'file', file.id, db).canView
      && folderPathUnlocked(session, user, owner.id, db, file.folder));
    const visibleFolderIds = new Set(db.folders.filter(folder => permissionFor(user, owner.id, 'folder', folder.id, db).canView
      && folderPathUnlocked(session, user, owner.id, db, folder.parent)).map(folder => folder.id));
    for (const file of visibleFiles) {
      let folder = db.folders.find(item => item.id === file.folder);
      while (folder) { visibleFolderIds.add(folder.id); folder = db.folders.find(item => item.id === folder.parent); }
    }
    const folderId = id => `shared-${owner.id}-${id}`;
    for (const folder of db.folders) if (visibleFolderIds.has(folder.id)) {
      folders.push({ ...publicFolder(folder, session, user, owner.id, db), id: folderId(folder.id), sourceId: folder.id,
        parent: folder.parent === 'root' ? 'root' : folderId(folder.parent), shared: true, sharedOwnerId: owner.id });
    }
    for (const file of visibleFiles) {
      const permissions = permissionFor(user, owner.id, 'file', file.id, db);
      files.push({ ...publicFile(file, permissions.canDelete), id: `shared-${owner.id}-${file.id}`, sourceId: file.id, folder: file.folder === 'root' ? 'root' : folderId(file.folder),
        shared: true, sharedOwnerId: owner.id, sharedBy: owner.name, canDownload: permissions.canDownload });
    }
    if (visibleFiles.length || visibleFolderIds.size) {
      for (const category of db.categories) categories.set(category.id, { ...category, shared: true, sharedOwnerId: owner.id });
    }
  }
  return { folders, files, categories: [...categories.values()] };
};
const folderPath = (db, folder) => {
  const names = [folder.name];
  for (let parent = db.folders.find(item => item.id === folder.parent); parent; parent = db.folders.find(item => item.id === parent.parent)) names.unshift(parent.name);
  return names.join(' / ');
};

migrateLegacyFiles();
legacyVault.db = readDatabase(DB);
loadPassword();
loadUsers();
loadCompanies();
loadEmailSettings();
normalizeDatabase(legacyVault.db, UP);
vaults.set('legacy', legacyVault);

const encryptCacheValue = value => {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
};
const decryptCacheValue = value => {
  try {
    const stored = Buffer.from(value, 'base64');
    if (stored.length < 28) return null;
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey, stored.subarray(0, 12));
    decipher.setAuthTag(stored.subarray(12, 28));
    return Buffer.concat([decipher.update(stored.subarray(28)), decipher.final()]).toString('utf8');
  } catch { return null; }
};
const createRedisStateCache = async () => {
  const unavailable = { get: async () => null, set: async () => {}, invalidate: async () => {} };
  if (!process.env.REDIS_URL || !encryptionKey) return unavailable;
  let createClient;
  try { ({ createClient } = await import('redis')); } catch { return unavailable; }
  const client = createClient({ url: process.env.REDIS_URL, socket: { connectTimeout: 500, reconnectStrategy: retries => retries < 1 ? 100 : false } });
  client.on('error', () => {});
  let connectionPromise = null, operationQueue = Promise.resolve(), revision = 0, retryAt = 0;
  const withTimeout = promise => new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), 250);
    Promise.resolve(promise).then(value => { clearTimeout(timer); resolve(value); }, () => { clearTimeout(timer); resolve(null); });
  });
  const connected = async () => {
    if (client.isReady) return true;
    if (Date.now() < retryAt) return false;
    if (!connectionPromise) connectionPromise = Promise.resolve().then(() => client.connect()).then(() => true, () => false).finally(() => { connectionPromise = null; });
    const ready = (await withTimeout(connectionPromise)) === true;
    if (!ready) retryAt = Date.now() + 1000;
    return ready;
  };
  const run = async operation => {
    try { if (!await connected()) return null; return await withTimeout(operation()); } catch { return null; }
  };
  const enqueue = operation => {
    const next = operationQueue.then(operation, operation);
    operationQueue = next.catch(() => {});
    return next.catch(() => null);
  };
  return {
    async get(ownerId) {
      const cached = await run(() => client.get(`guardvault:state:${ownerId}`));
      return typeof cached === 'string' ? decryptCacheValue(cached) : null;
    },
    set(ownerId, value) {
      const expectedRevision = revision, encrypted = encryptCacheValue(value);
      return enqueue(() => expectedRevision === revision ? run(() => client.set(`guardvault:state:${ownerId}`, encrypted, { EX: 30 })) : null);
    },
    invalidate(ownerId) { revision++; return enqueue(() => run(() => client.del(`guardvault:state:${ownerId}`))); }
  };
};
const stateCache = await createRedisStateCache();
const persistenceLocked = passwordInvalid || recoveryKeyInvalid || encryptionKeyInvalid || (production && (!encryptionKey || !recoveryKeyReady));
const save = async vault => {
  const content = Buffer.from(JSON.stringify(vault.db, null, 1));
  fs.mkdirSync(path.dirname(vault.dbPath), { recursive: true });
  if (encryptionKey) writeStoredContent(vault.dbPath, encryptContent(content));
  else fs.writeFileSync(vault.dbPath, content, { mode: 0o600 });
  await stateCache.invalidate(vault.id);
  publishSyncEvent();
};
if (!persistenceLocked) await save(legacyVault);

export const handler = async (req, res) => {
  securityHeaders(res);
  let u;
  try { u = new URL(req.url, 'http://localhost'); }
  catch { return send(res, { error: 'Invalid request URL' }, 400); }
  const p = u.pathname.replace(/^\/api(?=\/|$)/, '') || '/', m = req.method;
  const config = configError(req);
  const currentSession = sessionFor(req);
  const currentUser = currentSession && currentSession.session.userId !== 'legacy'
    ? users.find(item => item.id === currentSession.session.userId && item.isActive !== false) : null;
  const administratorExists = users.some(user => user.role === 'admin');
  const bypass = process.env.GUARDVAULT_DEV_BYPASS === 'true' && !passwordReady && !users.length && !production && localRequest(req);
  const legacySession = currentSession?.session.userId === 'legacy' && !administratorExists;
  const authorized = bypass || !!currentUser || !!legacySession;
  const parseJson = async () => {
    const value = await jsonBody(req, res);
    return value === undefined ? null : value;
  };
  try {
    if (p === '/health' && m === 'GET') return send(res, { ok: true, service: 'guardvault-api' });
    if (p === '/health/ready' && m === 'GET') return config ? send(res, { ok: false }, 503) : send(res, { ok: true });
    if (p === '/sync/events' && m === 'GET') {
      if (config) return send(res, { error: config }, 503);
      if (!sameOrigin(req)) return send(res, { error: 'Cross-origin request rejected' }, 403);
      if (!authorized) return send(res, { error: 'Authentication required' }, 401);
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no'
      });
      res.flushHeaders();
      res.write('event: ready\ndata: {}\n\n');
      syncClients.add(res);
      res.on('close', () => syncClients.delete(res));
      return;
    }
    if (p === '/auth/session' && m === 'GET') {
      if (config) return send(res, { error: config }, 503);
      return send(res, {
        authenticated: authorized, authEnabled: passwordReady || users.length > 0 || !bypass,
        canResetPassword: recoveryKeyReady && !!encryptionKey, legacyLoginEnabled: passwordReady && !administratorExists, registrationEnabled: !administratorExists,
        emailConfigured: emailReady(),
        user: currentUser ? safeUser(currentUser) : null
      });
    }
    if (p === '/auth/verify-email' && m === 'POST') {
      if (!sameOrigin(req)) return send(res, { error: 'Cross-origin request rejected' }, 403);
      if (config) return send(res, { error: config }, 503);
      const failures = failCount(req);
      if (failures.count >= MAX_LOGIN_FAILURES) return send(res, { error: 'Too many verification attempts. Try again later.' }, 429);
      const body = await parseJson(); if (!body) return;
      if (!onlyKeys(body, ['token']) || typeof body.token !== 'string' || !/^[\da-f]{64}$/i.test(body.token)) {
        failures.count++; loginFailures.set(failures.key, failures);
        return send(res, { error: 'This verification link is invalid or has expired.' }, 400);
      }
      const tokenHash = createHash('sha256').update(body.token).digest();
      const user = users.find(account => account.verificationTokenHash
        && timingSafeEqual(Buffer.from(account.verificationTokenHash, 'hex'), tokenHash));
      if (!user || Date.parse(user.verificationExpiresAt) <= Date.now()) {
        failures.count++; loginFailures.set(failures.key, failures);
        return send(res, { error: 'This verification link is invalid or has expired.' }, 400);
      }
      user.emailVerified = true;
      delete user.verificationTokenHash; delete user.verificationExpiresAt;
      persistUsers(); loginFailures.delete(failures.key);
      return send(res, { verified: true, user: safeUser(user) });
    }
    if (p === '/auth/signup' && m === 'POST') {
      if (!sameOrigin(req)) return send(res, { error: 'Cross-origin request rejected' }, 403);
      if (config) return send(res, { error: config }, 503);
      const failures = failCount(req);
      if (failures.count >= MAX_LOGIN_FAILURES) return send(res, { error: 'Too many attempts. Try again later.' }, 429);
      const rejectSignup = (message, status = 400) => {
        failures.count++; loginFailures.set(failures.key, failures);
        return send(res, { error: message }, status);
      };
      const body = await parseJson(); if (!body) return;
      if (!onlyKeys(body, ['name', 'email', 'password'])) return send(res, { error: 'Unsupported account fields' }, 400);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const issue = passwordError(body.password);
      if (!validName(name)) return rejectSignup('Name must be 1–120 safe characters');
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return rejectSignup('Enter a valid email address');
      if (issue) return rejectSignup(issue);
      if (users.some(user => user.email === email)) return rejectSignup('An account with that email already exists', 409);
      const needsAdministrator = !users.some(user => user.role === 'admin');
      if (!needsAdministrator) return rejectSignup('Public sign-up is disabled. Ask your Mkpochi Resources administrator to create your account.', 403);
      if (production && needsAdministrator) {
        const administratorEmail = (process.env.GUARDVAULT_ADMIN_EMAIL || '').trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(administratorEmail)) return send(res, { error: 'Set GUARDVAULT_ADMIN_EMAIL before creating the first production account.' }, 503);
        if (email !== administratorEmail) return rejectSignup('Only the configured administrator can complete initial setup.', 403);
      }
      const emailConfigured = emailReady();
      const now = Date.now(); for (const [token, session] of sessions) if (session.expiresAt <= now) sessions.delete(token);
      if (sessions.size >= 10000) return send(res, { error: 'Too many active sessions' }, 503);
      const verification = newVerification();
      const user = createUser(name, email, body.password, {
        verificationTokenHash: verification.verificationTokenHash, verificationExpiresAt: verification.verificationExpiresAt
      });
      let verificationSent = true;
      try { await sendVerificationEmail(user, verification.token); } catch { verificationSent = false; }
      const token = randomBytes(32).toString('hex');
      sessions.set(token, { userId: user.id, createdAt: now, expiresAt: now + SESSION_TTL_MS, unlockedFolders: new Set() });
      loginFailures.delete(failures.key);
      res.setHeader('set-cookie', authCookie(token, req));
      return send(res, { authenticated: true, user: safeUser(user), verificationSent, emailConfigured, emailSetupRequired: !emailConfigured }, 201);
    }
    if (p === '/auth/resend-verification' && m === 'POST') {
      if (!sameOrigin(req)) return send(res, { error: 'Cross-origin request rejected' }, 403);
      if (config) return send(res, { error: config }, 503);
      if (!currentUser) return send(res, { error: 'Authentication required' }, 401);
      if (currentUser.emailVerified) return send(res, { sent: false, emailVerified: true });
      if (!emailReady()) return send(res, { error: 'Email verification is not configured. Ask the administrator to configure company email delivery.' }, 503);
      const lastSent = Number(currentUser.verificationLastSentAt || 0);
      if (Date.now() - lastSent < 60_000) return send(res, { error: 'Please wait a minute before requesting another verification email.' }, 429);
      const verification = newVerification();
      const previous = { verificationTokenHash: currentUser.verificationTokenHash, verificationExpiresAt: currentUser.verificationExpiresAt, verificationLastSentAt: currentUser.verificationLastSentAt };
      Object.assign(currentUser, { verificationTokenHash: verification.verificationTokenHash, verificationExpiresAt: verification.verificationExpiresAt, verificationLastSentAt: Date.now() });
      try { persistUsers(); await sendVerificationEmail(currentUser, verification.token); }
      catch {
        Object.assign(currentUser, previous);
        try { persistUsers(); } catch { /* The original account data remains encrypted on disk. */ }
        return send(res, { error: 'Could not send the verification email. Try again later.' }, 503);
      }
      return send(res, { sent: true, emailVerified: false });
    }
    if (p === '/auth/login' && m === 'POST') {
      if (!sameOrigin(req)) return send(res, { error: 'Cross-origin request rejected' }, 403);
      if (config) return send(res, { error: config }, 503);
      const failures = failCount(req);
      if (failures.count >= MAX_LOGIN_FAILURES) return send(res, { error: 'Too many login attempts. Try again later.' }, 429);
      const body = await parseJson(); if (!body) return;
      if (!onlyKeys(body, ['email', 'password'])) return send(res, { error: 'Unsupported authentication fields' }, 400);
      const candidate = typeof body.password === 'string' && body.password.length <= 1024 ? body.password : '';
      const hasEmail = Object.hasOwn(body, 'email');
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const user = hasEmail ? users.find(item => item.email === email && item.isActive !== false) : null;
      const matches = user ? accountPasswordMatches(user, candidate) : !hasEmail && !administratorExists && passwordReady && passwordMatches(candidate);
      if (!matches) {
        failures.count++; loginFailures.set(failures.key, failures);
        return send(res, { error: 'Invalid email or password' }, failures.count >= MAX_LOGIN_FAILURES ? 429 : 401);
      }
      loginFailures.delete(failures.key);
      const now = Date.now(); for (const [token, session] of sessions) if (session.expiresAt <= now) sessions.delete(token);
      if (sessions.size >= 10000) return send(res, { error: 'Too many active sessions' }, 503);
      const token = randomBytes(32).toString('hex');
      sessions.set(token, { userId: user?.id || 'legacy', createdAt: now, expiresAt: now + SESSION_TTL_MS, unlockedFolders: new Set() });
      res.setHeader('set-cookie', authCookie(token, req));
      return send(res, { authenticated: true, user: user ? safeUser(user) : null });
    }
    if (p === '/auth/logout' && m === 'POST') {
      if (!sameOrigin(req)) return send(res, { error: 'Cross-origin request rejected' }, 403);
      if (currentSession) sessions.delete(currentSession.token);
      res.setHeader('set-cookie', clearAuthCookie(req));
      return send(res, { authenticated: false });
    }
    if (p === '/auth/change-password' && m === 'POST') {
      if (!sameOrigin(req)) return send(res, { error: 'Cross-origin request rejected' }, 403);
      if (config) return send(res, { error: config }, 503);
      const current = sessionFor(req);
      if (!current) return send(res, { error: 'Authentication required' }, 401);
      const body = await parseJson(); if (!body) return;
      if (!onlyKeys(body, ['currentPassword', 'newPassword'])) return send(res, { error: 'Unsupported authentication fields' }, 400);
      const issue = passwordError(body.newPassword);
      if (issue) return send(res, { error: issue }, 400);
      const oldPassword = typeof body.currentPassword === 'string' && body.currentPassword.length <= 1024 ? body.currentPassword : '';
      const user = current.session.userId === 'legacy' ? null : users.find(item => item.id === current.session.userId);
      if (!user && administratorExists) return send(res, { error: 'Password-only vault access is disabled after company setup.' }, 401);
      if (user ? !accountPasswordMatches(user, oldPassword) : !passwordReady || !passwordMatches(oldPassword)) return send(res, { error: 'Current password is incorrect' }, 401);
      if (user) updateUserPassword(user, body.newPassword); else updatePassword(body.newPassword);
      for (const [token, session] of sessions) if (session.userId === current.session.userId && token !== current.token) sessions.delete(token);
      current.session.expiresAt = Date.now() + SESSION_TTL_MS;
      res.setHeader('set-cookie', authCookie(current.token, req));
      loginFailures.clear();
      return send(res, { changed: true });
    }
    if (p === '/auth/reset-password' && m === 'POST') {
      if (!sameOrigin(req)) return send(res, { error: 'Cross-origin request rejected' }, 403);
      if (config) return send(res, { error: config }, 503);
      if (!recoveryKeyReady) return send(res, { error: 'Password recovery is not configured on this server.' }, 503);
      if (!encryptionKey) return send(res, { error: 'Server encryption is not configured.' }, 503);
      const failures = failCount(req);
      if (failures.count >= MAX_LOGIN_FAILURES) return send(res, { error: 'Too many recovery attempts. Try again later.' }, 429);
      const body = await parseJson(); if (!body) return;
      if (!onlyKeys(body, ['email', 'recoveryKey', 'newPassword'])) return send(res, { error: 'Unsupported authentication fields' }, 400);
      const hasEmail = Object.hasOwn(body, 'email');
      if (!hasEmail && administratorExists) return send(res, { error: 'Enter the account email address to reset its password.' }, 400);
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      if (hasEmail && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return send(res, { error: 'Enter a valid email address' }, 400);
      const issue = passwordError(body.newPassword);
      if (issue) return send(res, { error: issue }, 400);
      const candidate = typeof body.recoveryKey === 'string' && body.recoveryKey.length <= 1024 ? body.recoveryKey : '';
      const candidateDigest = scryptSync(candidate, recoverySalt, 32);
      if (!timingSafeEqual(candidateDigest, recoveryDigest)) {
        failures.count++; loginFailures.set(failures.key, failures);
        return send(res, { error: 'Invalid recovery key' }, failures.count >= MAX_LOGIN_FAILURES ? 429 : 401);
      }
      const user = hasEmail ? users.find(item => item.email === email) : null;
      if (hasEmail && !user) return send(res, { error: 'Account not found' }, 404);
      if (user) updateUserPassword(user, body.newPassword); else updatePassword(body.newPassword);
      const resetUserId = user?.id || 'legacy';
      for (const [token, session] of sessions) if (session.userId === resetUserId) sessions.delete(token);
      loginFailures.clear();
      res.setHeader('set-cookie', clearAuthCookie(req));
      return send(res, { reset: true });
    }
    if (config) return send(res, { error: config }, 503);
    if (!authorized) return send(res, { error: 'Authentication required' }, 401);
    if (['POST', 'PATCH', 'DELETE', 'PUT'].includes(m) && !sameOrigin(req)) return send(res, { error: 'Cross-origin request rejected' }, 403);

    if (p === '/email/status' && m === 'GET') return send(res, { configured: emailReady() });
    if (p === '/admin/email/settings' && m === 'GET') {
      if (currentUser?.role !== 'admin') return send(res, { error: 'An administrator account is required' }, 403);
      return send(res, emailSettingsView());
    }
    if (p === '/admin/email/settings' && m === 'PUT') {
      if (currentUser?.role !== 'admin') return send(res, { error: 'An administrator account is required' }, 403);
      req.resume();
      return send(res, { error: 'SMTP credentials are managed by the API server. Configure GUARDVAULT_SMTP_* in the API environment, then restart the API.' }, 405);
    }
    if (p === '/admin/email/verify' && m === 'POST') {
      if (currentUser?.role !== 'admin') return send(res, { error: 'An administrator account is required' }, 403);
      req.resume();
      const config = emailConfiguration();
      if (!config) return send(res, { error: 'SMTP credentials are not configured on the API server. Set GUARDVAULT_SMTP_HOST, GUARDVAULT_SMTP_USER, and GUARDVAULT_SMTP_PASS, then restart the API.' }, 503);
      try {
        if (!config.json) await nodemailer.createTransport({ host: config.host, port: config.port, secure: config.secure, auth: { user: config.user, pass: config.pass }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000 }).verify();
      } catch (error) { return send(res, { error: smtpSetupError(error) }, 422); }
      return send(res, { verified: true, configured: emailReady(), appUrlConfigured: !!appUrl() });
    }
    if (p === '/admin/email/test' && m === 'POST') {
      if (currentUser?.role !== 'admin') return send(res, { error: 'An administrator account is required' }, 403);
      const body = await parseJson(); if (!body) return;
      if (!onlyKeys(body, ['currentPassword']) || typeof body.currentPassword !== 'string') return send(res, { error: 'Enter your sign-in password to send a test email.' }, 400);
      if (!accountPasswordMatches(currentUser, body.currentPassword)) return send(res, { error: 'Your sign-in password is wrong' }, 401);
      if (!emailReady()) return send(res, { error: 'Configure and verify SMTP and the public app URL first.' }, 503);
      try {
        await sendEmail({ to: currentUser.email, subject: 'Mkpochi Resources email setup test', text: 'Mkpochi Resources email is configured and ready to send verification links and documents.' });
      } catch { return send(res, { error: 'The test email could not be delivered. Check the SMTP settings.' }, 502); }
      return send(res, { sent: true, sentTo: currentUser.email });
    }
    if (p === '/email/send' && m === 'POST') {
      if (!currentUser || !currentUser.emailVerified) return send(res, { error: 'A verified account is required to send documents.' }, 403);
      if (!emailReady()) return send(res, { error: 'Email is not configured. An administrator can set it up in Settings.' }, 503);
      const body = await parseJson(); if (!body) return;
      if (!onlyKeys(body, ['recipients', 'subject', 'message', 'documents'])) return send(res, { error: 'Unsupported email fields' }, 400);
      if (!Array.isArray(body.recipients) || body.recipients.length < 1 || body.recipients.length > 25
        || body.recipients.some(recipient => !validEmail(recipient))) return send(res, { error: 'Enter between 1 and 25 valid recipient email addresses.' }, 400);
      const recipients = [...new Set(body.recipients.map(recipient => recipient.trim().toLowerCase()))];
      const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!subject || subject.length > 160 || /[\r\n\u0000-\u001f\u007f]/.test(subject)) return send(res, { error: 'Subject must be 1–160 characters without line breaks.' }, 400);
      if (!message || message.length > 5000) return send(res, { error: 'Message must be between 1 and 5000 characters.' }, 400);
      if (!Array.isArray(body.documents) || body.documents.length < 1 || body.documents.length > 10)
        return send(res, { error: 'Select between 1 and 10 documents to attach.' }, 400);
      const attachments = [], seenDocuments = new Set(); let totalBytes = 0;
      for (const item of body.documents) {
        if (!item || !onlyKeys(item, ['id', 'ownerId', 'password']) || typeof item.id !== 'string'
          || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(item.id)
          || item.ownerId !== undefined && (typeof item.ownerId !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(item.ownerId))
          || item.password !== undefined && (typeof item.password !== 'string' || item.password.length > 1024))
          return send(res, { error: 'A selected document reference is invalid.' }, 400);
        const documentKey = `${item.ownerId || currentUser.id}:${item.id}`;
        if (seenDocuments.has(documentKey)) return send(res, { error: 'A document can only be attached once.' }, 400);
        seenDocuments.add(documentKey);
        let fileVault, file;
        if (item.ownerId) {
          const owner = users.find(account => account.id === item.ownerId);
          if (!owner || owner.id === currentUser.id) return send(res, { error: 'A selected shared document was not found.' }, 404);
          fileVault = getVault(owner.id);
          file = fileVault.db.files.find(document => document.id === item.id);
          const permission = file && permissionFor(currentUser, owner.id, 'file', file.id, fileVault.db);
          if (!file || !permission.canView) return send(res, { error: 'A selected shared document was not found.' }, 404);
          if (!permission.canDownload) return send(res, { error: `Download permission is required for ${file.name}.` }, 403);
        } else {
          fileVault = getVault(currentUser.id);
          file = fileVault.db.files.find(document => document.id === item.id);
          if (!file || currentUser.role === 'staff' && !resourceBelongsToCompany(fileVault.db, 'file', file.id, currentUser.companyId)) return send(res, { error: 'A selected document was not found.' }, 404);
        }
        if (!folderPathUnlocked(currentSession.session, currentUser, fileVault.id, fileVault.db, file.folder)) return send(res, { error: 'Unlock the containing folder before sending this document.' }, 423);
        const passwordResult = checkFilePassword(req, file, item.password);
        if (passwordResult === 'limited') return send(res, { error: 'Too many file password attempts. Try again later.' }, 429);
        if (passwordResult === 'invalid') return send(res, { error: 'A correct password is required for the selected document.' }, 401);
        const filePath = storedPath(file.id, fileVault.uploadsDir);
        if (!filePath || !fs.existsSync(filePath)) return send(res, { error: `The document ${file.name} has no stored file content.` }, 404);
        const content = decryptContent(fs.readFileSync(filePath), filePath);
        totalBytes += content.length;
        if (totalBytes > MAX_UPLOAD_BYTES) return send(res, { error: 'Selected attachments must total 20 MB or less.' }, 413);
        attachments.push({ filename: sanitizeFilename(file.name), content, contentType: 'application/octet-stream' });
      }
      const fileNames = attachments.map(attachment => attachment.filename);
      const escapedMessage = escapeHtml(message).replace(/\r?\n/g, '<br>');
      const html = `<p>${escapedMessage}</p><p>Attached documents:</p><ul>${fileNames.map(name => `<li>${escapeHtml(name)}</li>`).join('')}</ul>`;
      const text = `${message}\n\nAttached documents:\n${fileNames.join('\n')}`;
      const failed = [];
      for (const recipient of recipients) {
        try { await sendEmail({ to: recipient, replyTo: currentUser.email, subject, text, html, attachments }); }
        catch { failed.push(recipient); }
      }
      const sent = recipients.length - failed.length;
      if (!sent) return send(res, { error: 'The email could not be delivered. Check SMTP configuration and try again.' }, 502);
      return send(res, { sent, total: recipients.length, failed, attachments: fileNames });
    }

    if (p === '/admin/companies' && m === 'GET') {
      if (!currentUser?.emailVerified || currentUser.role !== 'admin' && !companies.some(company => administersCompany(currentUser, company.id)))
        return send(res, { error: 'A verified company administrator account is required' }, 403);
      const visible = currentUser.role === 'admin' ? companies : companies.filter(company => administersCompany(currentUser, company.id));
      return send(res, { companies: visible.map(safeCompany) });
    }
    if (p === '/admin/companies' && m === 'POST') {
      if (currentUser?.role !== 'admin' || !currentUser.emailVerified) return send(res, { error: 'A verified administrator account is required' }, 403);
      const body = await parseJson(); if (!body) return;
      if (!onlyKeys(body, ['name', 'parentId'])) return send(res, { error: 'Unsupported company fields' }, 400);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const parentId = body.parentId || rootCompany()?.id;
      if (!validName(name)) return send(res, { error: 'Company name must be 1–120 safe characters' }, 400);
      if (!parentId || !companyFor(parentId)) return send(res, { error: 'Select an existing parent company' }, 400);
      if (companies.length >= 500) return send(res, { error: 'The company limit has been reached' }, 409);
      if (companies.some(company => company.parentId === parentId && company.name.toLowerCase() === name.toLowerCase())) return send(res, { error: 'A subcompany with that name already exists' }, 409);
      const company = { id: uid(), name, parentId, createdAt: new Date().toISOString() };
      companies.push(company);
      try { persistCompanies(); } catch (error) { companies.pop(); throw error; }
      return send(res, safeCompany(company), 201);
    }
    const companyMatch = p.match(/^\/admin\/companies\/([\da-f-]{36})$/i);
    if (companyMatch && (m === 'PATCH' || m === 'DELETE')) {
      if (currentUser?.role !== 'admin' || !currentUser.emailVerified) return send(res, { error: 'A verified administrator account is required' }, 403);
      const company = companyFor(companyMatch[1]);
      if (!company) return send(res, { error: 'Company not found' }, 404);
      if (m === 'PATCH') {
        const body = await parseJson(); if (!body) return;
        if (!onlyKeys(body, ['name'])) return send(res, { error: 'Only the company name can be changed' }, 400);
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!validName(name)) return send(res, { error: 'Company name must be 1–120 safe characters' }, 400);
        if (companies.some(other => other.id !== company.id && other.parentId === company.parentId && other.name.toLowerCase() === name.toLowerCase())) return send(res, { error: 'A company with that name already exists at this level' }, 409);
        const previous = company.name; company.name = name;
        try { persistCompanies(); } catch (error) { company.name = previous; throw error; }
        return send(res, safeCompany(company));
      }
      if (!company.parentId) return send(res, { error: 'The main company cannot be deleted' }, 409);
      const hasCompanyDocuments = users.filter(user => user.role === 'admin').some(owner => {
        const db = getVault(owner.id).db;
        return db.folders.some(folder => folder.companyId === company.id) || db.files.some(file => file.companyId === company.id);
      });
      if (users.some(user => user.companyId === company.id) || companies.some(child => child.parentId === company.id) || hasCompanyDocuments)
        return send(res, { error: 'Reassign its employees, remove its company documents, and remove its subcompanies before deleting this company' }, 409);
      const index = companies.indexOf(company); companies.splice(index, 1);
      try { persistCompanies(); } catch (error) { companies.splice(index, 0, company); throw error; }
      return send(res, { ok: true });
    }

    if (p === '/admin/users' && m === 'GET') {
      const managedCompanies = companies.filter(company => managesCompany(currentUser, company.id));
      if (!currentUser?.emailVerified || currentUser.role !== 'admin' && !managedCompanies.length)
        return send(res, { error: 'A verified company manager or administrator account is required' }, 403);
      const visibleUsers = users.filter(user => user.isActive !== false && user.id !== currentUser.id && (currentUser.role === 'admin'
        || managedCompanies.some(company => companyRoleFor(user, company.id))));
      return send(res, { users: visibleUsers.map(safeUser) });
    }
    if (p === '/admin/users' && m === 'POST') {
      if (currentUser?.role !== 'admin' || !currentUser.emailVerified) return send(res, { error: 'A verified administrator account is required' }, 403);
      const body = await parseJson(); if (!body) return;
      if (!onlyKeys(body, ['name', 'email', 'password', 'companyId'])) return send(res, { error: 'Unsupported employee account fields' }, 400);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const company = companyFor(body.companyId);
      if (!validName(name)) return send(res, { error: 'Employee name must be 1–120 safe characters' }, 400);
      if (email.length > 254 || !validEmail(email)) return send(res, { error: 'Enter a valid employee email address' }, 400);
      if (users.some(user => user.email === email)) return send(res, { error: 'An account with that email already exists' }, 409);
      if (!company) return send(res, { error: 'Select an existing company for this employee' }, 400);
      const generatedPassword = !Object.hasOwn(body, 'password');
      const emailName = email.split('@')[0];
      let password = body.password;
      if (generatedPassword) {
        do { password = randomBytes(32).toString('base64url'); }
        while (emailName.length >= 3 && password.toLowerCase().includes(emailName));
      }
      const issue = typeof password !== 'string' || password.length < 6 || password.length > 1024
        ? 'Employee password must be between 6 and 1024 characters.' : null;
      if (issue) return send(res, { error: issue }, 400);
      if (emailName.length >= 3 && password.toLowerCase().includes(emailName)) return send(res, { error: 'Password must not contain the employee email name' }, 400);
      const verification = newVerification();
      const employee = createUser(name, email, password, {
        verificationTokenHash: verification.verificationTokenHash, verificationExpiresAt: verification.verificationExpiresAt
      }, { role: 'staff', companyId: company.id });
      let verificationSent = true;
      try { await sendVerificationEmail(employee, verification.token); } catch { verificationSent = false; }
      return send(res, { user: safeUser(employee), ...(generatedPassword && { temporaryPassword: password }), verificationSent, emailConfigured: emailReady(), emailSetupRequired: !emailReady() }, 201);
    }
    const employeeRemovalMatch = p.match(/^\/admin\/users\/([\da-f-]{36})$/i);
    if (employeeRemovalMatch && m === 'DELETE') {
      if (!currentUser?.emailVerified) return send(res, { error: 'A verified company administrator account is required' }, 403);
      const target = users.find(user => user.id === employeeRemovalMatch[1] && user.role === 'staff' && user.isActive !== false);
      if (!target) return send(res, { error: 'Employee not found' }, 404);
      if (target.id === currentUser.id) return send(res, { error: 'You cannot remove your own account' }, 409);
      if (currentUser.role !== 'admin'
        && (!administersCompany(currentUser, target.companyId) || target.companyRoles?.length || target.managerOf?.length))
        return send(res, { error: 'Only the platform administrator can remove company managers or administrators; company administrators can remove employees in their assigned company.' }, 403);
      target.isActive = false;
      target.removedAt = new Date().toISOString();
      target.removedBy = currentUser.id;
      try { persistUsers(); }
      catch (error) { target.isActive = true; delete target.removedAt; delete target.removedBy; throw error; }
      for (const [token, session] of sessions) if (session.userId === target.id) sessions.delete(token);
      return send(res, { ok: true });
    }
    const companyAssignmentMatch = p.match(/^\/admin\/users\/([\da-f-]{36})\/company$/i);
    if (companyAssignmentMatch && m === 'PUT') {
      if (currentUser?.role !== 'admin' || !currentUser.emailVerified) return send(res, { error: 'A verified administrator account is required' }, 403);
      const body = await parseJson(); if (!body) return;
      if (!onlyKeys(body, ['companyId']) || typeof body.companyId !== 'string') return send(res, { error: 'Select a company for this employee' }, 400);
      const target = users.find(user => user.id === companyAssignmentMatch[1] && user.role === 'staff' && user.isActive !== false);
      if (!target) return send(res, { error: 'Employee not found' }, 404);
      const company = companyFor(body.companyId);
      if (!company) return send(res, { error: 'Select an existing company' }, 400);
      const vault = getVault(target.id), previousCompanyId = target.companyId;
      const previousGrants = target.grants, previousManagerOf = target.managerOf;
      const previousFolders = vault.db.folders.map(folder => folder.companyId), previousFiles = vault.db.files.map(file => file.companyId);
      target.companyId = company.id;
      target.grants = (target.grants || []).filter(grant => {
        const owner = users.find(account => account.id === grant.ownerId && account.role === 'admin');
        return owner && resourceBelongsToCompany(getVault(owner.id).db, grant.resourceType, grant.resourceId, company.id);
      });
      target.managerOf = (target.managerOf || []).filter(ownerId => users.find(owner => owner.id === ownerId)?.companyId === company.id);
      vault.db.folders.forEach(folder => { folder.companyId = company.id; });
      vault.db.files.forEach(file => { file.companyId = company.id; });
      try { await save(vault); persistUsers(); }
      catch (error) {
        target.companyId = previousCompanyId; target.grants = previousGrants; target.managerOf = previousManagerOf;
        vault.db.folders.forEach((folder, index) => { if (previousFolders[index] === undefined) delete folder.companyId; else folder.companyId = previousFolders[index]; });
        vault.db.files.forEach((file, index) => { if (previousFiles[index] === undefined) delete file.companyId; else file.companyId = previousFiles[index]; });
        try { await save(vault); persistUsers(); } catch { /* Preserve the original storage error. */ }
        throw error;
      }
      return send(res, { user: safeUser(target) });
    }
    const companyRoleMatch = p.match(/^\/admin\/users\/([\da-f-]{36})\/company-role$/i);
    if (companyRoleMatch && m === 'PUT') {
      if (!currentUser?.emailVerified) return send(res, { error: 'A verified administrator account is required' }, 403);
      const body = await parseJson(); if (!body) return;
      if (!onlyKeys(body, ['companyId', 'role']) || typeof body.companyId !== 'string'
        || !['staff', 'manager', 'admin'].includes(body.role)) return send(res, { error: 'Choose a company and a valid company role.' }, 400);
      const company = companyFor(body.companyId);
      if (!company) return send(res, { error: 'Select an existing company.' }, 400);
      if (currentUser.role !== 'admin' && (!administersCompany(currentUser, company.id) || body.role === 'admin'))
        return send(res, { error: 'Only the platform administrator can assign company administrators.' }, 403);
      const target = users.find(user => user.id === companyRoleMatch[1] && user.role === 'staff' && user.isActive !== false);
      if (!target) return send(res, { error: 'Employee not found' }, 404);
      if (currentUser.role !== 'admin' && administersCompany(target, company.id))
        return send(res, { error: 'Only the platform administrator can change a company administrator role.' }, 403);
      if (body.role !== 'staff' && !target.emailVerified) return send(res, { error: 'The employee must verify their email before receiving a company management role.' }, 409);
      const previous = target.companyRoles || [];
      target.companyRoles = previous.filter(assignment => assignment.companyId !== company.id);
      if (body.role !== 'staff') target.companyRoles.push({ companyId: company.id, role: body.role });
      try { persistUsers(); } catch (error) { target.companyRoles = previous; throw error; }
      return send(res, { user: safeUser(target), companyId: company.id, role: companyRoleFor(target, company.id) });
    }
    const managerMatch = p.match(/^\/admin\/users\/([\da-f-]{36})\/manager$/i);
    if (managerMatch && m === 'PUT') {
      if (currentUser?.role !== 'admin' || !currentUser.emailVerified) return send(res, { error: 'A verified administrator account is required' }, 403);
      const body = await parseJson(); if (!body) return;
      if (!onlyKeys(body, ['enabled', 'companyId']) || typeof body.enabled !== 'boolean' || body.companyId !== undefined && typeof body.companyId !== 'string') return send(res, { error: 'Choose whether this user should manage company documents.' }, 400);
      const target = users.find(user => user.id === managerMatch[1] && user.role === 'staff' && user.isActive !== false);
      if (!target) return send(res, { error: 'User not found' }, 404);
      const companyId = body.companyId || target.companyId;
      const company = companyFor(companyId);
      if (!company) return send(res, { error: 'Select an existing company.' }, 400);
      if (body.enabled && !target.emailVerified) return send(res, { error: 'The user must verify their email before becoming a company manager.' }, 409);
      const previous = target.managerOf || [], previousRoles = target.companyRoles || [];
      target.managerOf = body.enabled
        ? [...new Set([...previous, currentUser.id])]
        : previous.filter(ownerId => ownerId !== currentUser.id);
      target.companyRoles = previousRoles.filter(assignment => assignment.companyId !== company.id);
      if (body.enabled) target.companyRoles.push({ companyId: company.id, role: 'manager' });
      try { persistUsers(); } catch (error) { target.managerOf = previous; target.companyRoles = previousRoles; throw error; }
      return send(res, { user: safeUser(target), managed: body.enabled });
    }
    if (p === '/admin/access' && (m === 'GET' || m === 'PUT')) {
      if (!currentUser?.emailVerified) return send(res, { error: 'A verified company manager or administrator account is required' }, 403);
      const targetId = m === 'GET' ? u.searchParams.get('userId') : undefined;
      const body = m === 'PUT' ? await parseJson() : null; if (m === 'PUT' && !body) return;
      const userId = m === 'GET' ? targetId : body.userId;
      if (m === 'PUT' && !onlyKeys(body, ['userId', 'grants'])) return send(res, { error: 'Unsupported access fields' }, 400);
      const target = users.find(user => user.id === userId && user.role === 'staff' && user.isActive !== false);
      if (!target) return send(res, { error: 'User not found' }, 404);
      if (target.id === currentUser.id) return send(res, { error: 'Managers cannot assign document permissions to themselves.' }, 403);
      if (currentUser.role !== 'admin' && !managesCompany(currentUser, target.companyId))
        return send(res, { error: 'You can only manage employee permissions in a company you manage.' }, 403);
      const companyId = target.companyId;
      const ownerVaults = users.map(owner => ({ owner, vault: getVault(owner.id) }));
      if (m === 'GET') {
        const resources = [];
        for (const { owner, vault: ownerVault } of ownerVaults) {
          const db = ownerVault.db;
          const owned = [
            ...db.folders.filter(folder => resourceBelongsToCompany(db, 'folder', folder.id, companyId)).map(folder => ({ resourceType: 'folder', resourceId: folder.id, name: folder.name, path: folderPath(db, folder) })),
            ...db.files.filter(file => resourceBelongsToCompany(db, 'file', file.id, companyId)).map(file => ({ resourceType: 'file', resourceId: file.id, name: file.name, path: folderPath(db, db.folders.find(folder => folder.id === file.folder) || { name: 'All documents', parent: 'root' }) }))
          ];
          for (const resource of owned) {
            const direct = (target.grants || []).find(grant => grant.ownerId === owner.id
              && grant.resourceType === resource.resourceType && grant.resourceId === resource.resourceId);
            const effective = permissionFor(target, owner.id, resource.resourceType, resource.resourceId, db);
            resources.push({ ...resource, ownerId: owner.id, ownerName: owner.name, ownResource: owner.id === target.id,
              canDelete: !!direct?.canDelete, denied: !!direct?.deny,
              inheritedView: effective.canView && !direct?.canView, inheritedDownload: effective.canDownload && !direct?.canDownload });
          }
        }
        const scopedOwnerIds = new Set(resources.map(resource => resource.ownerId));
        return send(res, { user: safeUser(target), resources, grants: (target.grants || []).filter(grant => scopedOwnerIds.has(grant.ownerId)) });
      }
      if (!Array.isArray(body.grants) || body.grants.length > 500) return send(res, { error: 'Access grants must be a list of at most 500 entries' }, 400);
      const next = new Map();
      for (const grant of body.grants) {
        if (!grant || !onlyKeys(grant, ['ownerId', 'resourceType', 'resourceId', 'canView', 'canDownload', 'canDelete', 'deny'])
          || !['folder', 'file'].includes(grant.resourceType) || typeof grant.resourceId !== 'string'
          || grant.ownerId !== undefined && typeof grant.ownerId !== 'string'
          || typeof grant.canView !== 'boolean' || typeof grant.canDownload !== 'boolean'
          || grant.canDelete !== undefined && typeof grant.canDelete !== 'boolean'
          || 'deny' in grant && typeof grant.deny !== 'boolean'
          || (grant.deny ? grant.canView || grant.canDownload || grant.canDelete : grant.canDownload && !grant.canView)
          || grant.canDelete && grant.resourceType !== 'file') return send(res, { error: 'Each access grant needs a valid resource and view permission before download or deletion is allowed' }, 400);
        const ownerId = grant.ownerId || currentUser.id;
        const owner = users.find(account => account.id === ownerId);
        if (!owner) return send(res, { error: 'A document owner was not found.' }, 404);
        if (grant.canDelete && !grant.canView && ownerId !== target.id)
          return send(res, { error: 'A user must be able to view a document before they can be given permission to delete it.' }, 400);
        const db = getVault(owner.id).db;
        if (!resourceBelongsToCompany(db, grant.resourceType, grant.resourceId, companyId)) return send(res, { error: 'A shared folder or document was not found in the employee’s assigned company' }, 404);
        const key = `${ownerId}:${grant.resourceType}:${grant.resourceId}`;
        if (grant.canView || grant.canDelete || grant.deny) next.set(key, { ...grant, ownerId });
      }
      const previous = target.grants || [];
      const editableOwnerIds = new Set(ownerVaults.filter(({ vault: ownerVault }) =>
        ownerVault.db.folders.some(folder => resourceBelongsToCompany(ownerVault.db, 'folder', folder.id, companyId))
        || ownerVault.db.files.some(file => resourceBelongsToCompany(ownerVault.db, 'file', file.id, companyId))
      ).map(({ owner }) => owner.id));
      target.grants = [...previous.filter(grant => !editableOwnerIds.has(grant.ownerId)), ...next.values()];
      try { persistUsers(); } catch (error) { target.grants = previous; throw error; }
      return send(res, { user: safeUser(target), grants: [...next.values()] });
    }

    const vault = getVault(bypass ? 'legacy' : currentSession.session.userId);
    const db = vault.db;
    let id;
    if ((id = p.match(/^\/folders\/([\w-]+)\/unlock$/)) && m === 'POST') {
      const ownerId = u.searchParams.get('owner') || currentUser?.id;
      const owner = users.find(account => account.id === ownerId);
      if (!owner || !currentUser) return send(res, { error: 'Folder not found' }, 404);
      const folderVault = getVault(owner.id), folder = folderVault.db.folders.find(item => item.id === id[1]);
      if (!folder || owner.id !== currentUser.id && !permissionFor(currentUser, owner.id, 'folder', folder.id, folderVault.db).canView)
        return send(res, { error: 'Folder not found' }, 404);
      if (!folderPathUnlocked(currentSession.session, currentUser, owner.id, folderVault.db, folder.parent))
        return send(res, { error: 'Unlock the parent folder first.' }, 423);
      const body = await parseJson(); if (!body) return;
      if (!onlyKeys(body, ['password']) || typeof body.password !== 'string' || body.password.length > 1024)
        return send(res, { error: 'Enter the folder password.' }, 400);
      const passwordResult = checkFolderPassword(req, owner.id, folder, body.password);
      if (passwordResult === 'limited') return send(res, { error: 'Too many folder password attempts. Try again later.' }, 429);
      if (passwordResult === 'invalid') return send(res, { error: 'The folder password is incorrect.' }, 401);
      currentSession.session.unlockedFolders.add(`${owner.id}:${folder.id}`);
      return send(res, { id: folder.id, unlocked: true });
    }
    if ((id = p.match(/^\/admin\/folders\/([\da-f-]{36})\/password$/i)) && m === 'PUT') {
      const ownerId = u.searchParams.get('owner') || currentUser?.id;
      const owner = users.find(account => account.id === ownerId);
      if (!owner) return send(res, { error: 'Folder not found' }, 404);
      const folderVault = getVault(ownerId), folder = folderVault.db.folders.find(item => item.id === id[1]);
      if (!folder || !resourceBelongsToCompany(folderVault.db, 'folder', folder.id, folder.companyId)) return send(res, { error: 'Folder not found' }, 404);
      const role = companyRoleFor(currentUser, folder.companyId);
      const authorizedManager = role === 'manager' || currentUser?.managerOf?.includes(ownerId);
      if (!currentUser?.emailVerified || !['admin', 'manager'].includes(role) && !authorizedManager)
        return send(res, { error: 'A verified company administrator or assigned company manager is required.' }, 403);
      if (authorizedManager && role !== 'admin' && !permissionFor(currentUser, ownerId, 'folder', folder.id, folderVault.db).canView)
        return send(res, { error: 'Folder not found' }, 404);
      const body = await parseJson(); if (!body) return;
      if (!onlyKeys(body, ['password']) || typeof body.password !== 'string') return send(res, { error: 'Enter a folder password or an empty value to remove it.' }, 400);
      if (body.password !== '' && !validFilePassword(body.password)) return send(res, { error: 'Folder passwords must be between 8 and 1024 characters.' }, 400);
      const previous = { passwordSalt: folder.passwordSalt, passwordDigest: folder.passwordDigest };
      if (body.password) {
        const salt = randomBytes(16);
        folder.passwordSalt = salt.toString('hex');
        folder.passwordDigest = scryptSync(body.password, salt, 32).toString('hex');
      } else {
        delete folder.passwordSalt; delete folder.passwordDigest;
      }
      try {
        await save(folderVault);
        const descendants = new Set([folder.id]); let changed = true;
        while (changed) { changed = false; folderVault.db.folders.forEach(item => { if (descendants.has(item.parent) && !descendants.has(item.id)) { descendants.add(item.id); changed = true; } }); }
        clearFolderUnlocks(ownerId, descendants); clearFolderPasswordAttempts(ownerId, folder);
      } catch (error) {
        if (previous.passwordSalt === undefined) delete folder.passwordSalt; else folder.passwordSalt = previous.passwordSalt;
        if (previous.passwordDigest === undefined) delete folder.passwordDigest; else folder.passwordDigest = previous.passwordDigest;
        throw error;
      }
      return send(res, { id: folder.id, passwordProtected: folderHasPassword(folder) });
    }
    if ((id = p.match(/^\/admin\/files\/([\da-f-]{36})\/password$/i)) && m === 'PUT') {
      const ownerId = u.searchParams.get('owner') || currentUser?.id;
      const owner = users.find(account => account.id === ownerId);
      if (!owner) return send(res, { error: 'Document not found' }, 404);
      const fileVault = getVault(ownerId), file = fileVault.db.files.find(item => item.id === id[1]);
      if (!file) return send(res, { error: 'Document not found' }, 404);
      const role = companyRoleFor(currentUser, file.companyId);
      const authorizedManager = role === 'manager' || currentUser?.managerOf?.includes(ownerId);
      if (!currentUser?.emailVerified || !['admin', 'manager'].includes(role) && !authorizedManager)
        return send(res, { error: 'A verified company administrator or assigned company manager is required.' }, 403);
      if (authorizedManager && role !== 'admin' && !permissionFor(currentUser, ownerId, 'file', file.id, fileVault.db).canView)
        return send(res, { error: 'Document not found' }, 404);
      const body = await parseJson(); if (!body) return;
      if (!onlyKeys(body, ['password']) || typeof body.password !== 'string') return send(res, { error: 'Enter a file password or an empty value to remove it.' }, 400);
      if (body.password !== '' && !validFilePassword(body.password)) return send(res, { error: 'File passwords must be between 8 and 1024 characters.' }, 400);
      const previous = { passwordSalt: file.passwordSalt, passwordDigest: file.passwordDigest };
      if (body.password) {
        const salt = randomBytes(16);
        file.passwordSalt = salt.toString('hex');
        file.passwordDigest = scryptSync(body.password, salt, 32).toString('hex');
      } else {
        delete file.passwordSalt; delete file.passwordDigest;
      }
      try { await save(fileVault); clearFilePasswordAttempts(file); }
      catch (error) {
        if (previous.passwordSalt === undefined) delete file.passwordSalt; else file.passwordSalt = previous.passwordSalt;
        if (previous.passwordDigest === undefined) delete file.passwordDigest; else file.passwordDigest = previous.passwordDigest;
        throw error;
      }
      return send(res, { id: file.id, passwordProtected: fileHasPassword(file) });
    }
    if (p === '/state' && m === 'GET') {
      const shared = currentUser ? sharedStateFor(currentUser, currentSession.session) : { folders: [], files: [], categories: [] };
      if (currentUser?.role === 'staff') {
        return send(res, {
          ...db,
          folders: [...db.folders.filter(folder => companyRoleFor(currentUser, folder.companyId) && resourceBelongsToCompany(db, 'folder', folder.id, folder.companyId)
            && folderPathUnlocked(currentSession.session, currentUser, vault.id, db, folder.parent)).map(folder => publicFolder(folder, currentSession.session, currentUser, vault.id, db)), ...shared.folders],
          files: [...db.files.filter(file => companyRoleFor(currentUser, file.companyId) && resourceBelongsToCompany(db, 'file', file.id, file.companyId)
            && folderPathUnlocked(currentSession.session, currentUser, vault.id, db, file.folder)).map(file => publicFile(file, canDeleteFile(currentUser, vault.id, file, db))), ...shared.files],
          categories: [...new Map([...shared.categories, ...db.categories].map(category => [category.id, category])).values()]
        });
      }
      if (currentUser?.role === 'admin') return send(res, {
        ...db,
        folders: [...db.folders.map(folder => publicFolder(folder, currentSession.session, currentUser, vault.id, db)), ...shared.folders],
        files: [...db.files.map(file => publicFile(file, canDeleteFile(currentUser, vault.id, file, db))), ...shared.files],
        categories: [...new Map([...shared.categories, ...db.categories].map(category => [category.id, category])).values()]
      });
      const cached = await stateCache.get(vault.id);
      if (cached) return sendSerialized(res, cached);
      const serialized = JSON.stringify({ ...db,
        folders: db.folders.filter(folder => folderPathUnlocked(currentSession?.session, currentUser, vault.id, db, folder.parent))
          .map(folder => publicFolder(folder, currentSession?.session, currentUser, vault.id, db)),
        files: db.files.filter(file => folderPathUnlocked(currentSession?.session, currentUser, vault.id, db, file.folder))
          .map(file => publicFile(file, canDeleteFile(currentUser, vault.id, file, db))) });
      void stateCache.set(vault.id, serialized);
      return sendSerialized(res, serialized);
    }
    if (p === '/categories' && m === 'POST') {
      const b = await parseJson(); if (!b) return;
      const trimmed = typeof b.name === 'string' ? b.name.trim() : '';
      if (!validName(trimmed)) return send(res, { error: 'Category name must be 1–120 safe characters' }, 400);
      if (!onlyKeys(b, ['name', 'color'])) return send(res, { error: 'Unsupported category fields' }, 400);
      if ('color' in b && !validColor(b.color)) return send(res, { error: 'Invalid category color' }, 400);
      if (db.categories.some(x => x.name.toLowerCase() === trimmed.toLowerCase())) return send(res, { error: 'A category with that name already exists' }, 409);
      const category = { id: 'c-' + uid(), name: trimmed, color: b.color || categoryColors.other };
      db.categories.push(category); await save(vault); return send(res, category, 201);
    }
    if ((id = p.match(/^\/categories\/([\w-]+)$/))) {
      const category = db.categories.find(x => x.id === id[1]); if (!category) return send(res, { error: 'not found' }, 404);
      if (m === 'PATCH') {
        const b = await parseJson(); if (!b) return;
        if (!onlyKeys(b, ['name', 'color'])) return send(res, { error: 'Unsupported category fields' }, 400);
        let name;
        if ('name' in b) {
          name = typeof b.name === 'string' ? b.name.trim() : '';
          if (!validName(name)) return send(res, { error: 'Category name must be 1–120 safe characters' }, 400);
          if (db.categories.some(x => x.id !== category.id && x.name.toLowerCase() === name.toLowerCase())) return send(res, { error: 'A category with that name already exists' }, 409);
        }
        if ('name' in b) category.name = name;
        if ('color' in b) category.color = b.color;
        await save(vault); return send(res, category);
      }
      if (m === 'DELETE') {
        if (category.id === 'other') return send(res, { error: 'The Unsorted category cannot be deleted' }, 400);
        db.files.forEach(x => { if (x.type === category.id) x.type = 'other'; });
        db.folders.forEach(x => { if (x.type === category.id) x.type = 'other'; });
        db.categories = db.categories.filter(x => x !== category); await save(vault); return send(res, { ok: 1 });
      }
    }
    if (p === '/upload' && m === 'POST') {
      if (activeUploads >= MAX_ACTIVE_UPLOADS) return send(res, { error: 'Upload capacity reached; try again shortly' }, 429);
      activeUploads++;
      try {
        const raw = await readBody(req, MAX_UPLOAD_BYTES);
        if (!raw) return send(res, { error: 'Upload is too large; maximum size is 20 MB' }, 413);
        const requestedName = u.searchParams.get('name') || 'file', name = sanitizeFilename(requestedName);
        const requestedType = u.searchParams.get('type') || detect(name), requestedFolder = u.searchParams.get('folder');
        if (requestedType && !db.categories.some(x => x.id === requestedType)) return send(res, { error: 'Category not found' }, 400);
        const type = requestedType || 'other';
        if (requestedFolder && requestedFolder !== 'root' && !db.folders.some(x => x.id === requestedFolder && (currentUser?.role !== 'staff' || canWriteCompany(currentUser, x.companyId) && resourceBelongsToCompany(db, 'folder', x.id, x.companyId)))) return send(res, { error: 'Folder not found' }, 404);
        const folder = requestedFolder && requestedFolder !== 'root' ? requestedFolder : db.folders.some(x => x.id === typeFolder(type)) ? typeFolder(type) : 'root';
        const targetFolder = db.folders.find(item => item.id === folder);
        if (targetFolder && !folderPathUnlocked(currentSession?.session, currentUser, vault.id, db, targetFolder.id)) return send(res, { error: 'Unlock the destination folder first.' }, 423);
        const companyId = targetFolder?.companyId || currentUser?.companyId || null;
        if (currentUser?.role === 'staff' && !canWriteCompany(currentUser, companyId)) return send(res, { error: 'You can only upload documents to your assigned or managed company.' }, 403);
        const f = { id: uid(), name, size: raw.length, type, folder, companyId, created: new Date().toISOString(), by: 'You' };
        writeStoredContent(storedPath(f.id, vault.uploadsDir), encryptContent(raw));
        db.files.push(f); await save(vault); return send(res, f, 201);
      } finally { activeUploads--; }
    }
    if (p === '/auto-sort' && m === 'POST') {
      let n = 0;
      db.files.forEach(file => {
        const detected = detect(file.name), type = db.categories.some(category => category.id === detected) ? detected : 'other';
        const folder = db.folders.find(item => item.companyId === file.companyId && item.id === typeFolder(type))
          || db.folders.find(item => item.companyId === file.companyId && item.parent === 'root' && item.type === type);
        if (!folder) return;
        let parent = db.folders.find(item => item.id === file.folder);
        while (parent && parent.id !== folder.id) parent = db.folders.find(item => item.id === parent.parent);
        if (!parent) { file.folder = folder.id; n++; }
        file.type = type;
      });
      await save(vault); return send(res, { moved: n });
    }
    if (p === '/folders' && m === 'POST') {
      const b = await parseJson(); if (!b) return;
      if (!onlyKeys(b, ['name', 'parent', 'type', 'color', 'companyId'])) return send(res, { error: 'Unsupported folder fields' }, 400);
      const trimmed = typeof b.name === 'string' ? b.name.trim() : '', parent = b.parent || 'root', type = b.type || 'other';
      if (!validName(trimmed)) return send(res, { error: 'Folder name must be 1–120 safe characters' }, 400);
      const parentFolder = parent === 'root' ? null : db.folders.find(folder => folder.id === parent);
      if (parent !== 'root' && !parentFolder) return send(res, { error: 'Parent folder not found' }, 404);
      if (!db.categories.some(x => x.id === type)) return send(res, { error: 'Category not found' }, 400);
      if ('color' in b && !validColor(b.color)) return send(res, { error: 'Invalid folder color' }, 400);
      const companyId = b.companyId || parentFolder?.companyId || currentUser?.companyId || null;
      if (companyId && !companyFor(companyId)) return send(res, { error: 'Select an existing company for this folder.' }, 400);
      if ('companyId' in b && !canWriteCompany(currentUser, companyId)) return send(res, { error: 'You cannot assign folders to this company.' }, 403);
      if (parentFolder && parentFolder.companyId !== companyId) return send(res, { error: 'A folder must stay within its assigned company.' }, 403);
      if (currentUser?.role === 'staff' && !canWriteCompany(currentUser, companyId)) return send(res, { error: 'You can only create folders in your assigned company.' }, 403);
      const f = { id: uid(), name: trimmed, parent, type, companyId, created: new Date().toISOString(), ...(b.color ? { color: b.color } : {}) };
      db.folders.push(f); await save(vault); return send(res, f, 201);
    }
    if ((id = p.match(/^\/files\/([\w-]+)$/))) {
      let fileVault = vault, f;
      const ownerId = u.searchParams.get('owner');
      if (ownerId && ['GET', 'POST', 'DELETE'].includes(m)) {
        const owner = users.find(user => user.id === ownerId);
        if (!owner || !currentUser || owner.id === currentUser.id) return send(res, { error: 'not found' }, 404);
        fileVault = getVault(owner.id);
        f = fileVault.db.files.find(file => file.id === id[1]);
        const permissions = f && permissionFor(currentUser, owner.id, 'file', f.id, fileVault.db);
        if (!f || !permissions.canView) return send(res, { error: 'not found' }, 404);
        if (m !== 'DELETE' && !permissions.canDownload) return send(res, { error: 'Document download is not allowed' }, 403);
      } else {
        if (ownerId) return send(res, { error: 'Shared documents are read-only' }, 403);
        f = db.files.find(x => x.id === id[1]);
      }
      if (!f || !ownerId && currentUser?.role === 'staff' && !canWriteCompany(currentUser, f.companyId)) return send(res, { error: 'not found' }, 404);
      if (!folderPathUnlocked(currentSession?.session, currentUser, fileVault.id, fileVault.db, f.folder)) return send(res, { error: 'Unlock the containing folder before accessing this document.' }, 423);
      if (m === 'PATCH') {
        const b = await parseJson(); if (!b) return;
        if (!onlyKeys(b, ['folder', 'x', 'y'])) return send(res, { error: 'Unsupported file fields' }, 400);
        if ('folder' in b && b.folder !== 'root' && !db.folders.some(x => x.id === b.folder)) return send(res, { error: 'Folder not found' }, 404);
        if (('x' in b && (!Number.isFinite(b.x) || Math.abs(b.x) > 100000)) || ('y' in b && (!Number.isFinite(b.y) || Math.abs(b.y) > 100000))) return send(res, { error: 'Invalid file position' }, 400);
        if ('folder' in b) {
          const folder = db.folders.find(x => x.id === b.folder);
          if (currentUser?.role === 'staff' && b.folder !== 'root' && (!folder || !canWriteCompany(currentUser, folder.companyId))) return send(res, { error: 'You can only move documents within your assigned company.' }, 403);
          if (folder && folder.companyId !== f.companyId) return send(res, { error: 'A document must stay in a folder assigned to its company.' }, 403);
          if (folder && !folderPathUnlocked(currentSession.session, currentUser, vault.id, db, folder.id)) return send(res, { error: 'Unlock the destination folder first.' }, 423);
          f.folder = b.folder;
          if (folder?.type) f.type = folder.type;
        }
        if ('x' in b) f.x = b.x;
        if ('y' in b) f.y = b.y;
        await save(vault); return send(res, publicFile(f));
      }
      const filePath = storedPath(f.id, fileVault.uploadsDir);
      if (m === 'DELETE') {
        if (!canDeleteFile(currentUser, fileVault.id, f, fileVault.db)) return send(res, { error: 'Only a company manager or administrator, or an employee with delete permission, can delete this document.' }, 403);
        const index = fileVault.db.files.indexOf(f);
        fileVault.db.files.splice(index, 1);
        try { await save(fileVault); }
        catch (error) { fileVault.db.files.splice(index, 0, f); throw error; }
        if (filePath) fs.rmSync(filePath, { force: true });
        return send(res, { ok: 1 });
      }
      if (m === 'GET' && fileHasPassword(f)) return send(res, { error: 'This document requires its password.' }, 401);
      if (m === 'POST') {
        const body = await parseJson(); if (!body) return;
        if (!onlyKeys(body, ['password']) || typeof body.password !== 'string' || body.password.length > 1024)
          return send(res, { error: 'Enter the document password.' }, 400);
        const passwordResult = checkFilePassword(req, f, body.password);
        if (passwordResult === 'limited') return send(res, { error: 'Too many file password attempts. Try again later.' }, 429);
        if (passwordResult === 'invalid') return send(res, { error: 'The document password is incorrect.' }, 401);
      }
      if ((m === 'GET' || m === 'POST') && filePath && fs.existsSync(filePath)) {
        const content = decryptContent(fs.readFileSync(filePath), filePath);
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': downloadName(f.name), 'content-length': content.length });
        return res.end(content);
      }
      return send(res, { error: 'no stored content (demo file)' }, 404);
    }
    if ((id = p.match(/^\/folders\/([\w-]+)$/))) {
      const f = db.folders.find(x => x.id === id[1]);
      if (!f || currentUser?.role === 'staff' && !canWriteCompany(currentUser, f.companyId)) return send(res, { error: 'not found' }, 404);
      if (!folderPathUnlocked(currentSession?.session, currentUser, vault.id, db, f.id)) return send(res, { error: 'Unlock this folder before changing it.' }, 423);
      if (m === 'PATCH') {
        const b = await parseJson(); if (!b) return;
        if (!onlyKeys(b, ['name', 'parent', 'type', 'color'])) return send(res, { error: 'Unsupported folder fields' }, 400);
        let parent = f.parent;
        if ('name' in b && !validName(b.name)) return send(res, { error: 'Folder name must be 1–120 safe characters' }, 400);
        if ('parent' in b) {
          const nextParent = b.parent === 'root' ? null : db.folders.find(x => x.id === b.parent);
          if (b.parent !== 'root' && !nextParent) return send(res, { error: 'Parent folder not found' }, 404);
          if (nextParent && nextParent.companyId !== f.companyId) return send(res, { error: 'A folder must stay within its assigned company.' }, 403);
          const descendants = new Set([f.id]); let changed = true;
          while (changed) { changed = false; db.folders.forEach(x => { if (descendants.has(x.parent) && !descendants.has(x.id)) { descendants.add(x.id); changed = true; } }); }
          if (descendants.has(b.parent)) return send(res, { error: 'A folder cannot be moved inside itself' }, 400);
          parent = b.parent;
        }
        if ('type' in b && !db.categories.some(x => x.id === b.type)) return send(res, { error: 'Category not found' }, 400);
        if ('color' in b && b.color !== null && !validColor(b.color)) return send(res, { error: 'Invalid folder color' }, 400);
        if ('name' in b) f.name = b.name.trim();
        if ('parent' in b) f.parent = parent;
        if ('type' in b) { f.type = b.type; db.files.forEach(x => { if (x.folder === f.id) x.type = b.type; }); }
        if ('color' in b) { if (b.color === null) delete f.color; else f.color = b.color; }
        await save(vault); return send(res, publicFolder(f, currentSession.session, currentUser, vault.id, db));
      }
      if (m === 'DELETE') {
        if (!currentUser?.emailVerified || !managesCompany(currentUser, f.companyId))
          return send(res, { error: 'Only a verified company manager or administrator can delete folders.' }, 403);
        db.files.forEach(x => { if (x.folder === f.id) x.folder = f.parent }); db.folders.forEach(x => { if (x.parent === f.id) x.parent = f.parent });
        db.folders = db.folders.filter(x => x !== f); clearFolderUnlocks(vault.id, new Set([f.id])); await save(vault); return send(res, { ok: 1 });
      }
    }
    return send(res, { error: 'not found' }, 404);
  } catch {
    if (!res.writableEnded) send(res, { error: 'Internal server error' }, 500);
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = http.createServer({ maxHeaderSize: 16 * 1024 }, handler);
  server.headersTimeout = 15_000; server.requestTimeout = 60_000; server.keepAliveTimeout = 5_000;
  const port = Number(process.env.PORT) || 4000;
  server.listen(port, process.env.HOST || '127.0.0.1', () => console.log(`Mkpochi Resources API on http://${process.env.HOST || '127.0.0.1'}:${port}`));
}