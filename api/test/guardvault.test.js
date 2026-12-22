import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

test('GuardVault document API supports login, password reset, and persistent encrypted documents', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const temp = fs.mkdtempSync(path.join(root, 'test', '.guardvault-'));
  const handlerUrl = pathToFileURL(path.join(root, 'src', 'guardvault', 'server.js')).href;
  const script = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import { createServer } from 'node:http';
    const { handler } = await import(${JSON.stringify(handlerUrl)});
    const server = createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port + '/api';
    const recoveryKey = 'test-recovery-key-that-is-at-least-thirty-two-characters';
    const oldPassword = 'initial-test-password-long-enough';
    const newPassword = 'reset-test-password-long-enough';
    const changedPassword = 'changed-test-password-long-enough';
    let cookie = '';
    let syncReader, secondSyncReader;
    const json = async (url, method = 'GET', body, headers = {}) => {
      const response = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers }, body: body && JSON.stringify(body) });
      return { response, status: response.status, data: await response.json() };
    };
    const login = async password => {
      const result = await json('/auth/login', 'POST', { password });
      if (result.status === 200) cookie = result.response.headers.get('set-cookie').split(';')[0];
      return result;
    };
    try {
      const session = await json('/auth/session');
      assert.equal(session.status, 200);
      assert.equal(session.data.canResetPassword, true);
      assert.equal((await json('/state')).status, 401);
      assert.equal((await fetch(base + '/sync/events')).status, 401);
      assert.equal((await login(oldPassword)).status, 200);
      const previousSession = cookie;
      cookie = '';
      assert.equal((await json('/auth/reset-password', 'POST', { recoveryKey: 'wrong', newPassword })).status, 401);
      assert.equal((await json('/auth/reset-password', 'POST', { recoveryKey, newPassword: 'weak' })).status, 400);
      const reset = await json('/auth/reset-password', 'POST', { recoveryKey, newPassword });
      assert.equal(reset.status, 200);
      cookie = '';
      assert.equal((await json('/state', 'GET', undefined, { cookie: previousSession })).status, 401);
      assert.equal((await login(oldPassword)).status, 401);
      assert.equal((await login(newPassword)).status, 200);
      assert.match((await json('/state')).response.headers.get('cache-control'), /no-store/);
      const secondSyncLogin = await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: newPassword }) });
      assert.equal(secondSyncLogin.status, 200);
      const secondSyncCookie = secondSyncLogin.headers.get('set-cookie').split(';')[0];

      const folder = await json('/folders', 'POST', { name: 'Private records', parent: 'root', type: 'other' });
      assert.equal(folder.status, 201);
      const syncResponse = await fetch(base + '/sync/events', { headers: { cookie } });
      assert.equal(syncResponse.status, 200);
      syncReader = syncResponse.body.getReader();
      const secondSyncResponse = await fetch(base + '/sync/events', { headers: { cookie: secondSyncCookie } });
      assert.equal(secondSyncResponse.status, 200);
      secondSyncReader = secondSyncResponse.body.getReader();
      const decoder = new TextDecoder();
      const readSyncEvent = async (reader, eventName) => {
        let text = '';
        while (!text.includes(eventName)) {
          let timer;
          const chunk = await Promise.race([
            reader.read(),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Timed out waiting for ' + eventName)), 5000); })
          ]).finally(() => clearTimeout(timer));
          if (chunk.done) throw new Error('Sync event stream closed unexpectedly');
          text += decoder.decode(chunk.value, { stream: true });
        }
        return text;
      };
      assert.match(await readSyncEvent(syncReader, 'event: ready'), /event: ready/);
      assert.match(await readSyncEvent(secondSyncReader, 'event: ready'), /event: ready/);
      const upload = await fetch(base + '/upload?name=security-policy.pdf&type=other&folder=' + folder.data.id, { method: 'POST', headers: { cookie }, body: 'private document contents' });
      assert.equal(upload.status, 201);
      const file = await upload.json();
      const [syncEvent, secondSyncEvent] = await Promise.all([
        readSyncEvent(syncReader, 'event: state-changed'), readSyncEvent(secondSyncReader, 'event: state-changed')
      ]);
      assert.doesNotMatch(syncEvent + secondSyncEvent, /security-policy\.pdf|private document contents/);
      const syncedState = await json('/state');
      assert.equal(syncedState.data.files.some(item => item.id === file.id), true);
      assert.equal(fs.readFileSync(path.join(process.env.GUARDVAULT_DATA_DIR, 'uploads', file.id)).subarray(0, 6).toString(), 'GVENC1');
      const downloaded = await fetch(base + '/files/' + file.id, { headers: { cookie } });
      assert.equal(await downloaded.text(), 'private document contents');
      assert.equal(fs.readFileSync(path.join(process.env.GUARDVAULT_DATA_DIR, 'data.json')).subarray(0, 6).toString(), 'GVENC1');

      const secondLogin = await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: newPassword }) });
      const secondCookie = secondLogin.headers.get('set-cookie').split(';')[0];
      assert.equal(secondLogin.status, 200);
      assert.equal((await json('/auth/change-password', 'POST', { currentPassword: 'incorrect', newPassword: changedPassword })).status, 401);
      assert.equal((await json('/auth/change-password', 'POST', { currentPassword: newPassword, newPassword: changedPassword })).status, 200);
      assert.equal((await json('/state')).status, 200);
      const oldSession = await fetch(base + '/state', { headers: { cookie: secondCookie } });
      assert.equal(oldSession.status, 401);
      cookie = '';
      assert.equal((await login(newPassword)).status, 401);
      assert.equal((await login(changedPassword)).status, 200);
    } finally {
      if (syncReader) await syncReader.cancel();
      if (secondSyncReader) await secondSyncReader.cancel();
      await new Promise(resolve => server.close(resolve));
    }
  `;

  try {
    const env = {
      ...process.env,
      GUARDVAULT_PASSWORD: 'initial-test-password-long-enough',
      GUARDVAULT_RECOVERY_KEY: 'test-recovery-key-that-is-at-least-thirty-two-characters',
      GUARDVAULT_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
      GUARDVAULT_DATA_DIR: path.join(temp, 'store'),
      GUARDVAULT_LEGACY_DATA_DIR: path.join(temp, 'no-legacy-source'),
      NODE_ENV: 'test'
    };
    delete env.REDIS_URL;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], { cwd: root, encoding: 'utf8', env, timeout: 30_000 });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const restartScript = `
      import assert from 'node:assert/strict';
      import { createServer } from 'node:http';
      const { handler } = await import(${JSON.stringify(handlerUrl)});
      const server = createServer(handler);
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      try {
        const base = 'http://127.0.0.1:' + server.address().port + '/api';
        const response = await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'changed-test-password-long-enough' }) });
        assert.equal(response.status, 200);
        const cookie = response.headers.get('set-cookie').split(';')[0];
        assert.equal((await fetch(base + '/state', { headers: { cookie } })).status, 200);
      } finally { await new Promise(resolve => server.close(resolve)); }
    `;
    const restarted = spawnSync(process.execPath, ['--input-type=module', '--eval', restartScript], { cwd: root, encoding: 'utf8', env, timeout: 30_000 });
    assert.equal(restarted.status, 0, restarted.stderr || restarted.stdout);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('Gmail App Password normalization removes display spaces only for Gmail', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const temp = fs.mkdtempSync(path.join(root, 'test', '.guardvault-smtp-normalization-'));
  const serverUrl = pathToFileURL(path.join(root, 'src', 'guardvault', 'server.js')).href;
  const script = `
    import assert from 'node:assert/strict';
    const { normalizeSmtpPassword } = await import(${JSON.stringify(serverUrl)});
    assert.equal(normalizeSmtpPassword('smtp.gmail.com', 'abcd efgh ijkl mnop'), 'abcdefghijklmnop');
    assert.equal(normalizeSmtpPassword('SMTP.GMAIL.COM', 'abcd efgh ijkl mnop'), 'abcdefghijklmnop');
    assert.equal(normalizeSmtpPassword('smtp.example.test', 'provider password'), 'provider password');
  `;
  try {
    const env = { ...process.env, NODE_ENV: 'test', GUARDVAULT_DATA_DIR: path.join(temp, 'store'), GUARDVAULT_LEGACY_DATA_DIR: path.join(temp, 'no-legacy-source') };
    delete env.GUARDVAULT_EMAIL_TRANSPORT;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], { cwd: root, encoding: 'utf8', env, timeout: 30_000 });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('GuardVault API requires encryption and recovery secrets in production but not a legacy password', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const temp = fs.mkdtempSync(path.join(root, 'test', '.guardvault-production-'));
  const handlerUrl = pathToFileURL(path.join(root, 'src', 'guardvault', 'server.js')).href;
  const script = `
    import assert from 'node:assert/strict';
    import { createServer } from 'node:http';
    const { handler } = await import(${JSON.stringify(handlerUrl)});
    const server = createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/health/ready');
      assert.equal(response.status, 503);
      assert.match(response.headers.get('strict-transport-security'), /max-age=31536000/);
    } finally { await new Promise(resolve => server.close(resolve)); }
  `;
  const accountScript = `
    import assert from 'node:assert/strict';
    import { createServer } from 'node:http';
    const { handler } = await import(${JSON.stringify(handlerUrl)});
    const server = createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const base = 'http://127.0.0.1:' + server.address().port + '/api';
      assert.equal((await fetch('http://127.0.0.1:' + server.address().port + '/health/ready')).status, 200);
      const request = (url, body) => fetch(base + url, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
      });
      const otherSignup = await request('/auth/signup', { name: 'Other User', email: 'other@example.test', password: 'production-account-password-long-enough' });
      assert.equal(otherSignup.status, 403);
      const signup = await fetch(base + '/auth/signup', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Production User', email: 'production@example.test', password: 'production-account-password-long-enough' })
      });
      assert.equal(signup.status, 201);
      const result = await signup.json();
      assert.equal(result.user.role, 'admin');
      assert.equal(result.user.emailVerified, false);
      assert.equal(result.verificationSent, false);
      assert.equal(result.emailSetupRequired, true);
      assert.equal(result.emailConfigured, false);
      const cookie = signup.headers.get('set-cookie').split(';')[0];
      const emailSettings = await fetch(base + '/admin/email/settings', { headers: { cookie } });
      assert.equal(emailSettings.status, 200);
      assert.equal((await emailSettings.json()).source, 'none');
      const verifyEmail = await fetch(base + '/admin/email/verify', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}' });
      assert.equal(verifyEmail.status, 503);
      const session = await fetch(base + '/auth/session', { headers: { cookie } });
      assert.equal((await session.json()).registrationEnabled, false);
      const publicStaffSignup = await request('/auth/signup', { name: 'Staff User', email: 'staff@example.test', password: 'production-account-password-long-enough' });
      assert.equal(publicStaffSignup.status, 403);
    } finally { await new Promise(resolve => server.close(resolve)); }
  `;
  try {
    const env = { ...process.env, NODE_ENV: 'production', GUARDVAULT_DATA_DIR: path.join(temp, 'store'), GUARDVAULT_LEGACY_DATA_DIR: path.join(temp, 'no-legacy-source') };
    delete env.GUARDVAULT_PASSWORD;
    delete env.GUARDVAULT_RECOVERY_KEY;
    delete env.GUARDVAULT_ENCRYPTION_KEY;
    delete env.GUARDVAULT_ADMIN_EMAIL;
    delete env.GUARDVAULT_APP_URL;
    delete env.GUARDVAULT_EMAIL_FROM;
    delete env.GUARDVAULT_EMAIL_TRANSPORT;
    delete env.GUARDVAULT_SMTP_HOST;
    delete env.GUARDVAULT_SMTP_PORT;
    delete env.GUARDVAULT_SMTP_SECURE;
    delete env.GUARDVAULT_SMTP_USER;
    delete env.GUARDVAULT_SMTP_PASS;
    delete env.REDIS_URL;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], { cwd: root, encoding: 'utf8', env, timeout: 30_000 });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const configuredEnv = {
      ...env,
      GUARDVAULT_RECOVERY_KEY: 'test-recovery-key-that-is-at-least-thirty-two-characters',
      GUARDVAULT_ENCRYPTION_KEY: Buffer.alloc(32, 13).toString('base64'),
      GUARDVAULT_ADMIN_EMAIL: 'production@example.test',
      GUARDVAULT_DATA_DIR: path.join(temp, 'configured-store')
    };
    const configured = spawnSync(process.execPath, ['--input-type=module', '--eval', accountScript], { cwd: root, encoding: 'utf8', env: configuredEnv, timeout: 30_000 });
    assert.equal(configured.status, 0, configured.stderr || configured.stdout);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('local development generates an encryption key for email setup without SMTP', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const temp = fs.mkdtempSync(path.join(root, 'test', '.guardvault-local-'));
  const handlerUrl = pathToFileURL(path.join(root, 'src', 'guardvault', 'server.js')).href;
  const script = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import { createServer } from 'node:http';
    const { handler } = await import(${JSON.stringify(handlerUrl)});
    const server = createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const base = 'http://127.0.0.1:' + server.address().port + '/api';
      const session = await fetch(base + '/auth/session');
      assert.equal(session.status, 200);
      assert.deepEqual(await session.json(), {
        authenticated: false, authEnabled: true, canResetPassword: false, legacyLoginEnabled: false, registrationEnabled: true, emailConfigured: false, user: null
      });
      assert.equal((await fetch(base + '/state')).status, 401);
      const signup = await fetch(base + '/auth/signup', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Local User', email: 'local@example.test', password: 'local-test-password-long-enough' })
      });
      assert.equal(signup.status, 201);
      const signupResult = await signup.json();
      assert.equal(signupResult.emailSetupRequired, true);
      const cookie = signup.headers.get('set-cookie').split(';')[0];
      const state = await fetch(base + '/state', { headers: { cookie } });
      assert.equal(state.status, 200);
      const stateData = await state.json();
      assert.deepEqual(stateData.folders, []);
      assert.deepEqual(stateData.files, []);
      const emailSettings = await fetch(base + '/admin/email/settings', { headers: { cookie } });
      assert.equal(emailSettings.status, 200);
      const emailSettingsResult = await emailSettings.json();
      assert.equal(emailSettingsResult.source, 'none');
      assert.equal(emailSettingsResult.hasPassword, false);
      const key = fs.readFileSync(path.join(process.env.GUARDVAULT_DATA_DIR, 'development-encryption-key'), 'utf8').trim();
      assert.equal(Buffer.from(key, 'base64').length, 32);
    } finally { await new Promise(resolve => server.close(resolve)); }
  `;
  try {
    const env = {
      ...process.env,
      NODE_ENV: 'development',
      GUARDVAULT_PASSWORD: '',
      GUARDVAULT_RECOVERY_KEY: '',
      GUARDVAULT_ENCRYPTION_KEY: '',
      GUARDVAULT_ADMIN_EMAIL: '',
      GUARDVAULT_EMAIL_FROM: '',
      GUARDVAULT_APP_URL: 'http://localhost:5173',
      GUARDVAULT_DATA_DIR: path.join(temp, 'store'),
      GUARDVAULT_LEGACY_DATA_DIR: path.join(temp, 'no-legacy-source')
    };
    delete env.REDIS_URL;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], { cwd: root, encoding: 'utf8', env, timeout: 30_000 });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('admin-only employee provisioning keeps company vaults isolated and persists credentials and data', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const temp = fs.mkdtempSync(path.join(root, 'test', '.guardvault-accounts-'));
  const handlerUrl = pathToFileURL(path.join(root, 'src', 'guardvault', 'server.js')).href;
  const script = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import { createServer } from 'node:http';
    const { handler } = await import(${JSON.stringify(handlerUrl)});
    const server = createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port + '/api';
    const recoveryKey = process.env.GUARDVAULT_RECOVERY_KEY;
    const request = (url, method = 'GET', body, cookie = '') => fetch(base + url, {
      method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
      body: body && JSON.stringify(body)
    });
    const cookieOf = response => response.headers.get('set-cookie').split(';')[0];
    try {
      assert.equal((await request('/state')).status, 401);
      const legacyLogin = await request('/auth/login', 'POST', { password: 'legacy-master-password-long-enough' });
      assert.equal(legacyLogin.status, 200);
      const legacyCookie = cookieOf(legacyLogin);
      assert.equal((await request('/auth/signup', 'POST', { name: 'A', email: 'a@example.test', password: 'short' })).status, 400);
      assert.equal((await request('/auth/signup', 'POST', { name: 'Alice', email: 'bad-email', password: 'account-password-long-enough' })).status, 400);
      const signupA = await request('/auth/signup', 'POST', { name: 'Alice', email: 'alice@example.test', password: 'alice-account-password-long-enough' });
      assert.equal(signupA.status, 201);
      const cookieA = cookieOf(signupA), userA = (await signupA.json()).user;
      assert.equal(userA.companyName, 'Mkpochi Resources');
      assert.ok(userA.companyId);
      assert.equal((await request('/state', 'GET', undefined, legacyCookie)).status, 401);
      assert.equal((await request('/auth/signup', 'POST', { name: 'Alice Again', email: 'ALICE@example.test', password: 'another-account-password-long-enough' })).status, 409);
      const sessionA = await (await request('/auth/session', 'GET', undefined, cookieA)).json();
      assert.equal(sessionA.registrationEnabled, false);
      assert.equal(sessionA.legacyLoginEnabled, false);
      assert.equal((await request('/auth/login', 'POST', { password: 'legacy-master-password-long-enough' })).status, 401);
      assert.equal((await request('/state', 'GET', undefined, legacyCookie)).status, 401);
      const stateA = await (await request('/state', 'GET', undefined, cookieA)).json();
      assert.deepEqual(stateA.folders, []);
      assert.deepEqual(stateA.files, []);
      const privateFolder = await request('/folders', 'POST', { name: 'Alice private folder', parent: 'root', type: 'other' }, cookieA);
      assert.equal(privateFolder.status, 201);
      const uploadA = await request('/upload?name=alice-private.txt&type=other&folder=' + (await privateFolder.json()).id, 'POST', undefined, cookieA);
      assert.equal(uploadA.status, 201);
      const fileA = await uploadA.json();
      const signupB = await request('/auth/signup', 'POST', { name: 'Bob', email: 'bob@example.test', password: 'bob-account-password-long-enough' });
      assert.equal(signupB.status, 403);
      assert.match((await signupB.json()).error, /ask your Mkpochi Resources administrator/i);
      assert.equal((await request('/admin/users', 'GET', undefined, cookieA)).status, 403);
      assert.equal((await request('/auth/reset-password', 'POST', {
        email: '', recoveryKey, newPassword: 'alice-reset-password-long-enough'
      })).status, 400);
      assert.equal((await request('/auth/login', 'POST', { email: 'alice@example.test', password: 'wrong-password-long-enough' })).status, 401);
      const reset = await request('/auth/reset-password', 'POST', { email: 'alice@example.test', recoveryKey, newPassword: 'alice-reset-password-long-enough' });
      assert.equal(reset.status, 200);
      assert.equal((await request('/state', 'GET', undefined, cookieA)).status, 401);
      const loginA = await request('/auth/login', 'POST', { email: 'alice@example.test', password: 'alice-reset-password-long-enough' });
      assert.equal(loginA.status, 200);
      const cookieA2 = cookieOf(loginA);
      assert.equal((await request('/files/' + fileA.id, 'GET', undefined, cookieA2)).status, 200);
      assert.equal((await request('/auth/change-password', 'POST', {
        currentPassword: 'alice-reset-password-long-enough', newPassword: 'alice-changed-password-long-enough'
      }, cookieA2)).status, 200);
      assert.equal((await request('/state', 'GET', undefined, cookieA2)).status, 200);
      assert.equal((await request('/auth/login', 'POST', { email: 'alice@example.test', password: 'alice-reset-password-long-enough' })).status, 401);
      assert.equal((await request('/auth/login', 'POST', { email: 'alice@example.test', password: 'alice-account-password-long-enough' })).status, 401);
      assert.match(fs.readFileSync(path.join(process.env.GUARDVAULT_DATA_DIR, 'users.json')).subarray(0, 6).toString(), /^GVENC1$/);
      assert.match(fs.readFileSync(path.join(process.env.GUARDVAULT_DATA_DIR, 'companies.json')).subarray(0, 6).toString(), /^GVENC1$/);
      assert.match(fs.readFileSync(path.join(process.env.GUARDVAULT_DATA_DIR, 'accounts', userA.id, 'data.json')).subarray(0, 6).toString(), /^GVENC1$/);
    } finally { await new Promise(resolve => server.close(resolve)); }
  `;
  const restartScript = `
    import assert from 'node:assert/strict';
    import { createServer } from 'node:http';
    const { handler } = await import(${JSON.stringify(handlerUrl)});
    const server = createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port + '/api';
    try {
      const login = await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'alice@example.test', password: 'alice-changed-password-long-enough' }) });
      assert.equal(login.status, 200);
      const cookie = login.headers.get('set-cookie').split(';')[0];
      const state = await fetch(base + '/state', { headers: { cookie } });
      assert.equal(state.status, 200);
      const data = await state.json();
      assert.equal(data.folders.some(folder => folder.name === 'Alice private folder'), true);
      assert.equal(data.files.some(file => file.name === 'alice-private.txt'), true);
      const session = await (await fetch(base + '/auth/session', { headers: { cookie } })).json();
      assert.equal(session.user.companyName, 'Mkpochi Resources');
      assert.equal(session.registrationEnabled, false);
    } finally { await new Promise(resolve => server.close(resolve)); }
  `;
  try {
    const env = {
      ...process.env,
      NODE_ENV: 'test',
      GUARDVAULT_RECOVERY_KEY: 'test-recovery-key-that-is-at-least-thirty-two-characters',
      GUARDVAULT_ENCRYPTION_KEY: Buffer.alloc(32, 11).toString('base64'),
      GUARDVAULT_EMAIL_TRANSPORT: 'json',
      GUARDVAULT_APP_URL: 'http://localhost:5173',
      GUARDVAULT_DATA_DIR: path.join(temp, 'store'),
      GUARDVAULT_LEGACY_DATA_DIR: path.join(temp, 'no-legacy-source')
    };
    env.GUARDVAULT_PASSWORD = 'legacy-master-password-long-enough';
    delete env.REDIS_URL;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], { cwd: root, encoding: 'utf8', env, timeout: 30_000 });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const restarted = spawnSync(process.execPath, ['--input-type=module', '--eval', restartScript], { cwd: root, encoding: 'utf8', env, timeout: 30_000 });
    assert.equal(restarted.status, 0, restarted.stderr || restarted.stdout);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('GuardVault startup imports legacy documents into the API store and encrypts the copies', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const temp = fs.mkdtempSync(path.join(root, 'test', '.guardvault-migration-'));
  const handlerUrl = pathToFileURL(path.join(root, 'src', 'guardvault', 'server.js')).href;
  const script = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import { createServer } from 'node:http';
    const source = process.env.GUARDVAULT_LEGACY_DATA_DIR;
    const id = '12345678-1234-4234-8234-123456789abc';
    fs.mkdirSync(path.join(source, 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(source, 'data.json'), JSON.stringify({
      categories: [{ id: 'other', name: 'Unsorted', color: '#999999' }],
      folders: [{ id: 'f-other', name: 'Unsorted', parent: 'root', type: 'other', created: '2026-01-01T00:00:00.000Z' }],
      files: [{ id, name: 'legacy-policy.pdf', size: 20, type: 'other', folder: 'f-other', created: '2026-01-01T00:00:00.000Z' }]
    }));
    fs.writeFileSync(path.join(source, 'uploads', id), 'legacy document body');
    const { handler } = await import(${JSON.stringify(handlerUrl)});
    const destination = process.env.GUARDVAULT_DATA_DIR;
    assert.equal(fs.readFileSync(path.join(destination, 'data.json')).subarray(0, 6).toString(), 'GVENC1');
    assert.equal(fs.readFileSync(path.join(destination, 'uploads', id)).subarray(0, 6).toString(), 'GVENC1');
    assert.equal(fs.readFileSync(path.join(source, 'uploads', id), 'utf8'), 'legacy document body');
    const server = createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const base = 'http://127.0.0.1:' + server.address().port + '/api';
      const login = await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'legacy-import-password-long-enough' }) });
      assert.equal(login.status, 200);
      const cookie = login.headers.get('set-cookie').split(';')[0];
      const download = await fetch(base + '/files/' + id, { headers: { cookie } });
      assert.equal(await download.text(), 'legacy document body');
    } finally { await new Promise(resolve => server.close(resolve)); }
  `;
  try {
    const env = {
      ...process.env,
      GUARDVAULT_PASSWORD: 'legacy-import-password-long-enough',
      GUARDVAULT_RECOVERY_KEY: 'legacy-import-recovery-key-is-long-enough-123456',
      GUARDVAULT_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
      GUARDVAULT_DATA_DIR: path.join(temp, 'destination'),
      GUARDVAULT_LEGACY_DATA_DIR: path.join(temp, 'legacy'),
      NODE_ENV: 'test'
    };
    delete env.REDIS_URL;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], { cwd: root, encoding: 'utf8', env, timeout: 30_000 });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('GuardVault verifies email and enforces admin-managed folder access', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const temp = fs.mkdtempSync(path.join(root, 'test', '.guardvault-sharing-'));
  const handlerUrl = pathToFileURL(path.join(root, 'src', 'guardvault', 'server.js')).href;
  const script = `
    import assert from 'node:assert/strict';
    import net from 'node:net';
    import { createServer } from 'node:http';
    const messages = [];
    const smtp = net.createServer(socket => {
      let buffer = '', message = '', inData = false;
      socket.write('220 GuardVault test SMTP\\r\\n');
      socket.on('data', chunk => {
        buffer += chunk.toString('utf8');
        let end;
        while ((end = buffer.indexOf('\\r\\n')) >= 0) {
          const line = buffer.slice(0, end); buffer = buffer.slice(end + 2);
          if (inData) {
            if (line === '.') { inData = false; messages.push(message); message = ''; socket.write('250 Message accepted\\r\\n'); }
            else message += (line.startsWith('..') ? line.slice(1) : line) + '\\r\\n';
          } else if (/^(EHLO|HELO) /i.test(line)) socket.write('250-GuardVault test SMTP\\r\\n250-AUTH PLAIN LOGIN\\r\\n250 SIZE 10485760\\r\\n');
          else if (/^AUTH /i.test(line)) socket.write('235 Authenticated\\r\\n');
          else if (/^(MAIL FROM|RCPT TO):?/i.test(line)) socket.write('250 Accepted\\r\\n');
          else if (line.toUpperCase() === 'DATA') { inData = true; socket.write('354 End with dot\\r\\n'); }
          else if (line.toUpperCase() === 'QUIT') socket.write('221 Bye\\r\\n');
          else socket.write('250 Accepted\\r\\n');
        }
      });
    });
    await new Promise(resolve => smtp.listen(0, '127.0.0.1', resolve));
    process.env.GUARDVAULT_SMTP_HOST = '127.0.0.1';
    process.env.GUARDVAULT_SMTP_PORT = String(smtp.address().port);
    process.env.GUARDVAULT_SMTP_SECURE = 'false';
    process.env.GUARDVAULT_SMTP_USER = 'test-user';
    process.env.GUARDVAULT_SMTP_PASS = 'test-password';
    process.env.GUARDVAULT_EMAIL_FROM = 'GuardVault <verify@example.test>';
    process.env.GUARDVAULT_EMAIL_TRANSPORT = 'smtp';
    process.env.GUARDVAULT_ADMIN_EMAIL = 'admin@example.test';
    process.env.GUARDVAULT_APP_URL = 'https://guardvault.example.test';
    process.env.NODE_ENV = 'production';
    const { handler } = await import(${JSON.stringify(handlerUrl)});
    const server = createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port + '/api';
    const request = async (url, method = 'GET', body, cookie = '') => {
      return fetch(base + url, {
        method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
        body: body && JSON.stringify(body)
      });
    };
    const cookieOf = response => response.headers.get('set-cookie').split(';')[0];
    const verificationToken = () => {
      const email = messages.at(-1) || '';
      const decoded = email.replace(/=(?:\\r\\n|\\n)/g, '').replace(/=3D/gi, '=');
      const token = decoded.match(/^([a-f0-9]{64})\\s*$/im)?.[1] || decoded.match(/verify=([a-f0-9]{64})/i)?.[1];
      assert.ok(token, 'verification email should contain its token');
      return token;
    };
    try {
      assert.equal((await request('/auth/signup', 'POST', { name: 'Not Admin', email: 'other@example.test', password: 'other-account-password-long-enough' })).status, 403);
      const signupAdmin = await request('/auth/signup', 'POST', { name: 'Admin User', email: 'admin@example.test', password: 'admin-account-password-long-enough' });
      assert.equal(signupAdmin.status, 201);
      const adminCookie = cookieOf(signupAdmin);
      const adminSignup = await signupAdmin.json();
      assert.equal(adminSignup.user.role, 'admin');
      assert.equal(adminSignup.user.emailVerified, false);
      assert.equal(adminSignup.verificationSent, true, JSON.stringify(adminSignup));
      assert.equal((await request('/admin/users', 'GET', undefined, adminCookie)).status, 403);
      const emailSettings = await request('/admin/email/settings', 'GET', undefined, adminCookie);
      assert.equal(emailSettings.status, 200);
      const emailSettingsResult = await emailSettings.json();
      assert.equal(emailSettingsResult.pass, undefined);
      assert.equal(emailSettingsResult.user, undefined);
      assert.equal(emailSettingsResult.source, 'server');
      assert.equal((await request('/admin/email/settings', 'PUT', {
        host: '127.0.0.1', port: Number(process.env.GUARDVAULT_SMTP_PORT), secure: false, user: 'test-user',
        pass: 'test-password', from: 'verify@example.test', appUrl: 'https://guardvault.example.test',
        currentPassword: 'admin-account-password-long-enough'
      }, adminCookie)).status, 405);
      const verifyEmailConnection = await request('/admin/email/verify', 'POST', {}, adminCookie);
      assert.equal(verifyEmailConnection.status, 200);
      assert.equal((await verifyEmailConnection.json()).verified, true);
      const adminToken = verificationToken();
      assert.equal((await request('/auth/verify-email', 'POST', { token: 'bad-token' })).status, 400);
      assert.equal((await request('/auth/verify-email', 'POST', { token: adminToken })).status, 200);
      const adminSession = await (await request('/auth/session', 'GET', undefined, adminCookie)).json();
      assert.equal(adminSession.user.emailVerified, true);
      assert.equal(adminSession.registrationEnabled, false);
      assert.equal((await request('/admin/email/test', 'POST', { currentPassword: 'admin-account-password-long-enough' }, adminCookie)).status, 200);
      assert.equal((await request('/email/status', 'GET', undefined, adminCookie)).status, 200);
      const mainCompanyId = adminSession.user.companyId;
      const companyList = await request('/admin/companies', 'GET', undefined, adminCookie);
      assert.equal(companyList.status, 200);
      const mainCompany = (await companyList.json()).companies[0];
      assert.equal(mainCompany.id, mainCompanyId);
      assert.equal(mainCompany.name, 'Mkpochi Resources');
      const subcompanyResponse = await request('/admin/companies', 'POST', { name: 'Mkpochi Logistics', parentId: mainCompanyId }, adminCookie);
      assert.equal(subcompanyResponse.status, 201);
      const subcompany = await subcompanyResponse.json();
      assert.equal(subcompany.parentId, mainCompanyId);
      assert.equal((await request('/admin/companies', 'POST', { name: 'Mkpochi Logistics', parentId: mainCompanyId }, adminCookie)).status, 409);
      const nestedCompanyResponse = await request('/admin/companies', 'POST', { name: 'Regional Office', parentId: subcompany.id }, adminCookie);
      assert.equal(nestedCompanyResponse.status, 201);
      const nestedCompany = await nestedCompanyResponse.json();
      assert.equal(nestedCompany.parentId, subcompany.id);
      assert.equal((await request('/admin/companies/' + mainCompanyId, 'DELETE', undefined, adminCookie)).status, 409);

      const folderResponse = await request('/folders', 'POST', { name: 'Shared policies', parent: 'root', type: 'other' }, adminCookie);
      const folder = await folderResponse.json();
      assert.equal(folderResponse.status, 201);
      const uploadShared = await fetch(base + '/upload?name=policy.txt&type=other&folder=' + folder.id, { method: 'POST', headers: { cookie: adminCookie }, body: 'approved policy' });
      const sharedFile = await uploadShared.json();
      const uploadPrivate = await fetch(base + '/upload?name=private.txt&type=other&folder=' + folder.id, { method: 'POST', headers: { cookie: adminCookie }, body: 'private policy' });
      const privateFile = await uploadPrivate.json();
      const companyCategoryResponse = await request('/categories', 'POST', { name: 'Company policies', color: '#663399' }, adminCookie);
      assert.equal(companyCategoryResponse.status, 201);
      const companyCategory = await companyCategoryResponse.json();

      const publicStaffSignup = await request('/auth/signup', 'POST', { name: 'Public Staff', email: 'public-staff@example.test', password: 'staff-account-password-long-enough' });
      assert.equal(publicStaffSignup.status, 403);
      const signupStaff = await request('/admin/users', 'POST', { name: 'Staff User', email: 'staff@example.test', password: 'employee-account-password-long-enough', companyId: mainCompanyId }, adminCookie);
      assert.equal(signupStaff.status, 201);
      const provisionedStaff = await signupStaff.json();
      assert.equal(provisionedStaff.user.role, 'staff');
      assert.equal(provisionedStaff.user.companyId, mainCompanyId);
      assert.equal(provisionedStaff.user.companyName, 'Mkpochi Resources');
      assert.equal(provisionedStaff.temporaryPassword, undefined);
      assert.equal(provisionedStaff.verificationSent, true);
      const staffLogin = await request('/auth/login', 'POST', { email: 'staff@example.test', password: 'employee-account-password-long-enough' });
      assert.equal(staffLogin.status, 200, JSON.stringify(await staffLogin.clone().json()));
      const staffCookie = cookieOf(staffLogin);
      const staffSignup = { user: provisionedStaff.user };
      assert.equal(staffSignup.user.role, 'staff');
      assert.equal(staffSignup.user.emailVerified, false);
      assert.equal((await request('/admin/users/' + staffSignup.user.id + '/manager', 'PUT', { enabled: true }, adminCookie)).status, 409);
      assert.equal((await request('/email/send', 'POST', { recipients: ['outside@example.test'], subject: 'Policy', message: 'Please see attached.', documents: [] }, staffCookie)).status, 403);
      const originalStaffToken = verificationToken();
      assert.equal((await request('/auth/resend-verification', 'POST', {}, staffCookie)).status, 200);
      const staffToken = verificationToken();
      assert.notEqual(staffToken, originalStaffToken);
      assert.equal((await request('/auth/resend-verification', 'POST', {}, staffCookie)).status, 429);
      assert.equal((await request('/auth/verify-email', 'POST', { token: originalStaffToken })).status, 400);
      assert.equal((await request('/auth/verify-email', 'POST', { token: staffToken })).status, 200);
      assert.equal((await request('/admin/users', 'POST', {
        name: 'Short Password User', email: 'sixchar@example.test', password: 'abcde', companyId: mainCompanyId
      }, adminCookie)).status, 400);
      const shortPasswordEmployee = await request('/admin/users', 'POST', {
        name: 'Six Character User', email: 'sixchar@example.test', password: 'tR7!mQ', companyId: mainCompanyId
      }, adminCookie);
      assert.equal(shortPasswordEmployee.status, 201);
      assert.equal((await request('/auth/login', 'POST', { email: 'sixchar@example.test', password: 'tR7!mQ' })).status, 200);
      const staffUpload = await fetch(base + '/upload?name=employee-record.txt&type=other&folder=root', { method: 'POST', headers: { cookie: staffCookie }, body: 'employee document' });
      assert.equal(staffUpload.status, 201);
      const staffFile = await staffUpload.json();
      assert.equal(staffFile.companyId, mainCompanyId);
      assert.equal((await request('/files/' + staffFile.id, 'DELETE', undefined, staffCookie)).status, 403);
      const staffFolderResponse = await request('/folders', 'POST', { name: 'Employee workspace', parent: 'root', type: 'other' }, staffCookie);
      assert.equal(staffFolderResponse.status, 201);
      const staffFolder = await staffFolderResponse.json();
      assert.equal((await request('/folders/' + staffFolder.id, 'DELETE', undefined, staffCookie)).status, 403);
      const staffAccess = await request('/admin/access?userId=' + staffSignup.user.id, 'GET', undefined, adminCookie);
      assert.equal(staffAccess.status, 200);
      assert.equal((await staffAccess.json()).resources.some(resource => resource.ownerId === staffSignup.user.id && resource.resourceId === staffFile.id), true);
      assert.equal((await request('/admin/access', 'PUT', {
        userId: staffSignup.user.id,
        grants: [{ ownerId: staffSignup.user.id, resourceType: 'file', resourceId: staffFile.id, canView: false, canDownload: false, canDelete: true }]
      }, adminCookie)).status, 200);
      assert.equal((await request('/files/' + staffFile.id, 'DELETE', undefined, staffCookie)).status, 200);
      const adminManagedUpload = await fetch(base + '/upload?name=admin-managed-record.txt&type=other&folder=root', { method: 'POST', headers: { cookie: staffCookie }, body: 'company employee document' });
      assert.equal(adminManagedUpload.status, 201);
      const adminManagedFile = await adminManagedUpload.json();
      assert.equal((await request('/files/' + adminManagedFile.id + '?owner=' + staffSignup.user.id, 'DELETE', undefined, adminCookie)).status, 200);
      const personalCategoryResponse = await request('/categories', 'POST', { name: 'Staff notes', color: '#237f72' }, staffCookie);
      assert.equal(personalCategoryResponse.status, 201);
      const personalCategory = await personalCategoryResponse.json();
      assert.equal((await request('/categories/' + personalCategory.id, 'PATCH', { name: 'Personal notes' }, staffCookie)).status, 200);
      assert.equal((await request('/categories/' + personalCategory.id, 'DELETE', undefined, staffCookie)).status, 200);
      const retainedCategoryResponse = await request('/categories', 'POST', { name: 'My records', color: '#237f72' }, staffCookie);
      assert.equal(retainedCategoryResponse.status, 201);
      const retainedCategory = await retainedCategoryResponse.json();
      const shortUsernameEmployee = await request('/admin/users', 'POST', { name: 'Short Username', email: 'a@example.test', companyId: mainCompanyId }, adminCookie);
      assert.equal(shortUsernameEmployee.status, 201);
      assert.ok((await shortUsernameEmployee.json()).temporaryPassword.length >= 14);

      const subStaffResponse = await request('/admin/users', 'POST', { name: 'Logistics User', email: 'logistics@example.test', companyId: nestedCompany.id }, adminCookie);
      assert.equal(subStaffResponse.status, 201);
      const subStaffResult = await subStaffResponse.json();
      assert.equal(subStaffResult.user.companyId, nestedCompany.id);
      assert.equal(subStaffResult.user.companyName, 'Regional Office');
      assert.ok(subStaffResult.temporaryPassword.length >= 14);
      const subStaffLogin = await request('/auth/login', 'POST', { email: 'logistics@example.test', password: subStaffResult.temporaryPassword });
      assert.equal(subStaffLogin.status, 200, JSON.stringify(await subStaffLogin.clone().json()));
      const subStaffCookie = cookieOf(subStaffLogin);
      const subStaffToken = verificationToken();
      assert.equal((await request('/auth/verify-email', 'POST', { token: subStaffToken })).status, 200);
      const companyFolderResponse = await request('/folders', 'POST', { name: 'Regional shared files', parent: 'root', type: 'other', companyId: nestedCompany.id }, adminCookie);
      assert.equal(companyFolderResponse.status, 201);
      const companyFolder = await companyFolderResponse.json();
      assert.equal(companyFolder.companyId, nestedCompany.id);
      assert.equal((await request('/admin/companies/' + nestedCompany.id, 'DELETE', undefined, adminCookie)).status, 409);
      assert.equal((await request('/folders', 'POST', { name: 'Forged company folder', parent: 'root', type: 'other', companyId: nestedCompany.id }, staffCookie)).status, 403);
      const companyUploadResponse = await fetch(base + '/upload?name=regional-handbook.txt&type=other&folder=' + companyFolder.id, { method: 'POST', headers: { cookie: adminCookie }, body: 'regional handbook' });
      assert.equal(companyUploadResponse.status, 201);
      const companyFile = await companyUploadResponse.json();
      assert.equal(companyFile.companyId, nestedCompany.id);
      assert.equal((await request('/files/' + companyFile.id, 'PATCH', { folder: folder.id }, adminCookie)).status, 403);
      const companySubfolderResponse = await request('/folders', 'POST', { name: 'Regional private records', parent: companyFolder.id, type: 'other' }, adminCookie);
      assert.equal(companySubfolderResponse.status, 201);
      const companySubfolder = await companySubfolderResponse.json();
      const nestedCompanyUpload = await fetch(base + '/upload?name=regional-private.txt&type=other&folder=' + companySubfolder.id, { method: 'POST', headers: { cookie: adminCookie }, body: 'regional private record' });
      assert.equal(nestedCompanyUpload.status, 201);
      const nestedCompanyFile = await nestedCompanyUpload.json();
      const setFolderPassword = await request('/admin/folders/' + companyFolder.id + '/password', 'PUT', { password: 'regional-folder-password' }, adminCookie);
      assert.equal(setFolderPassword.status, 200);
      assert.equal((await request('/auto-sort', 'POST', {}, adminCookie)).status, 200);
      const sortedAdminState = await (await request('/state', 'GET', undefined, adminCookie)).json();
      assert.equal(sortedAdminState.files.find(file => file.id === companyFile.id).folder, companyFolder.id);
      assert.equal((await request('/files/' + sharedFile.id, 'PATCH', { folder: folder.id }, adminCookie)).status, 200);
      assert.equal((await request('/files/' + privateFile.id, 'PATCH', { folder: folder.id }, adminCookie)).status, 200);
      const companyGrantResponse = await request('/admin/access', 'PUT', {
        userId: subStaffResult.user.id,
        grants: [{ resourceType: 'folder', resourceId: companyFolder.id, canView: true, canDownload: true }]
      }, adminCookie);
      assert.equal(companyGrantResponse.status, 200);
      const subCompanySharedState = await (await request('/state', 'GET', undefined, subStaffCookie)).json();
      const sharedCompanyFolder = subCompanySharedState.folders.find(folder => folder.shared && folder.sharedOwnerId === adminSignup.user.id && folder.name === companyFolder.name);
      assert.ok(sharedCompanyFolder);
      assert.equal(sharedCompanyFolder.passwordProtected, true);
      assert.equal(sharedCompanyFolder.unlocked, false);
      assert.equal(subCompanySharedState.folders.some(folder => folder.shared && folder.name === companySubfolder.name), false);
      assert.equal(subCompanySharedState.files.some(file => file.shared && file.sourceId === companyFile.id), false);
      const companyAccessReport = await (await request('/admin/access?userId=' + subStaffResult.user.id, 'GET', undefined, adminCookie)).json();
      assert.equal(companyAccessReport.resources.find(resource => resource.resourceType === 'file' && resource.resourceId === companyFile.id)?.inheritedDownload, true, JSON.stringify(companyAccessReport));
      const lockedCompanyDownload = await request('/files/' + companyFile.id + '?owner=' + adminSignup.user.id, 'GET', undefined, subStaffCookie);
      assert.equal(lockedCompanyDownload.status, 423, await lockedCompanyDownload.clone().text());
      assert.equal((await request('/files/' + nestedCompanyFile.id + '?owner=' + adminSignup.user.id, 'GET', undefined, subStaffCookie)).status, 423);
      assert.equal((await request('/folders/' + companyFolder.id + '/unlock?owner=' + adminSignup.user.id, 'POST', { password: 'incorrect-folder-password' }, subStaffCookie)).status, 401);
      const unlockCompanyFolder = await request('/folders/' + companyFolder.id + '/unlock?owner=' + adminSignup.user.id, 'POST', { password: 'regional-folder-password' }, subStaffCookie);
      assert.equal(unlockCompanyFolder.status, 200);
      const unlockedCompanyState = await (await request('/state', 'GET', undefined, subStaffCookie)).json();
      assert.equal(unlockedCompanyState.files.some(file => file.shared && file.sourceId === companyFile.id), true);
      assert.equal(unlockedCompanyState.files.some(file => file.shared && file.sourceId === nestedCompanyFile.id), true);
      assert.equal(unlockedCompanyState.folders.some(folder => folder.shared && folder.name === companySubfolder.name), true);
      const companyDownload = await request('/files/' + companyFile.id + '?owner=' + adminSignup.user.id, 'GET', undefined, subStaffCookie);
      assert.equal(companyDownload.status, 200);
      assert.equal(await companyDownload.text(), 'regional handbook');
      const otherSubStaffResponse = await request('/admin/users', 'POST', { name: 'Other Logistics User', email: 'other-logistics@example.test', companyId: nestedCompany.id }, adminCookie);
      assert.equal(otherSubStaffResponse.status, 201);
      const otherSubStaff = await otherSubStaffResponse.json();
      const otherSub = otherSubStaff.user;
      const otherSubLogin = await request('/auth/login', 'POST', { email: 'other-logistics@example.test', password: otherSubStaff.temporaryPassword });
      assert.equal(otherSubLogin.status, 200);
      const otherSubCookie = cookieOf(otherSubLogin);
      const otherSubState = await (await request('/state', 'GET', undefined, otherSubCookie)).json();
      assert.equal(otherSubState.folders.some(folder => folder.shared && folder.sharedOwnerId === adminSignup.user.id && folder.name === companyFolder.name), true);
      assert.equal(otherSubState.files.some(file => file.sourceId === companyFile.id), false);
      assert.equal((await request('/files/' + companyFile.id + '?owner=' + adminSignup.user.id, 'GET', undefined, otherSubCookie)).status, 404);
      const mainCompanyState = await (await request('/state', 'GET', undefined, staffCookie)).json();
      assert.equal(mainCompanyState.files.some(file => file.sourceId === companyFile.id), false);
      assert.equal((await request('/files/' + companyFile.id + '?owner=' + adminSignup.user.id, 'GET', undefined, staffCookie)).status, 404);
      const crossCompanyGrant = await request('/admin/access', 'PUT', {
        userId: subStaffResult.user.id,
        grants: [{ resourceType: 'folder', resourceId: folder.id, canView: true, canDownload: true }]
      }, adminCookie);
      assert.equal(crossCompanyGrant.status, 404);
      const subfolderResponse = await request('/folders', 'POST', { name: 'Regional records', parent: 'root', type: 'other' }, subStaffCookie);
      assert.equal(subfolderResponse.status, 201);
      const subfolder = await subfolderResponse.json();
      const subfileResponse = await fetch(base + '/upload?name=regional-policy.txt&type=other&folder=' + subfolder.id, { method: 'POST', headers: { cookie: subStaffCookie }, body: 'regional company policy' });
      assert.equal(subfileResponse.status, 201);
      const subfile = await subfileResponse.json();
      assert.equal(subfile.companyId, nestedCompany.id);
      const allCompanyAdminState = await (await request('/state', 'GET', undefined, adminCookie)).json();
      assert.equal(allCompanyAdminState.files.some(file => file.shared && file.sourceId === subfile.id && file.sharedOwnerId === subStaffResult.user.id), true);
      const subStaffSession = await (await request('/auth/session', 'GET', undefined, subStaffCookie)).json();
      assert.equal(subStaffSession.user.companyName, 'Regional Office');
      assert.equal((await request('/admin/companies', 'GET', undefined, subStaffCookie)).status, 403);
      assert.equal((await request('/admin/users/' + subStaffResult.user.id + '/manager', 'PUT', { enabled: true }, adminCookie)).status, 200);
      assert.equal((await request('/admin/access', 'PUT', { userId: subStaffResult.user.id, grants: [{ resourceType: 'file', resourceId: sharedFile.id, canView: true, canDownload: true }] }, adminCookie)).status, 404);
      const subAccess = await request('/admin/access?userId=' + subStaffResult.user.id, 'GET', undefined, adminCookie);
      assert.equal(subAccess.status, 200);
      const subAccessResources = (await subAccess.json()).resources;
      assert.equal(subAccessResources.some(resource => resource.resourceId === companyFolder.id), true);
      assert.equal(subAccessResources.some(resource => resource.resourceId === folder.id), false);
      assert.equal((await request('/files/' + sharedFile.id + '?owner=' + adminSignup.user.id, 'GET', undefined, subStaffCookie)).status, 404);
      assert.equal((await request('/email/send', 'POST', { recipients: ['outside@example.test'], subject: 'Policy', message: 'Please see attached.', documents: [{ id: sharedFile.id, ownerId: adminSignup.user.id }] }, subStaffCookie)).status, 404);
      assert.equal((await request('/files/' + subfile.id + '?owner=' + subStaffResult.user.id, 'GET', undefined, staffCookie)).status, 404);
      const isolatedSubState = await (await request('/state', 'GET', undefined, subStaffCookie)).json();
      assert.equal(isolatedSubState.files.some(file => file.id === subfile.id), true);
      assert.equal(isolatedSubState.files.some(file => file.sourceId === sharedFile.id), false);
      const hierarchy = (await (await request('/admin/companies', 'GET', undefined, adminCookie)).json()).companies;
      assert.deepEqual(hierarchy.map(company => company.name), ['Mkpochi Resources', 'Mkpochi Logistics', 'Regional Office']);

      const managerAssignment = await request('/admin/users/' + subStaffResult.user.id + '/company-role', 'PUT', { companyId: nestedCompany.id, role: 'manager' }, adminCookie);
      assert.equal(managerAssignment.status, 200);
      assert.equal((await request('/admin/access?userId=' + subStaffResult.user.id, 'GET', undefined, subStaffCookie)).status, 403);
      const managerUpload = await fetch(base + '/upload?name=manager-record.txt&type=other&folder=' + subfolder.id, { method: 'POST', headers: { cookie: subStaffCookie }, body: 'manager document' });
      assert.equal(managerUpload.status, 201);
      const managerFile = await managerUpload.json();
      assert.equal((await request('/files/' + managerFile.id, 'DELETE', undefined, subStaffCookie)).status, 200);
      const managerFolderResponse = await request('/folders', 'POST', { name: 'Manager cleanup', parent: 'root', type: 'other' }, subStaffCookie);
      assert.equal(managerFolderResponse.status, 201);
      const managerFolder = await managerFolderResponse.json();
      assert.equal((await request('/folders/' + managerFolder.id, 'DELETE', undefined, subStaffCookie)).status, 200);
      const secondaryManagerRole = await request('/admin/users/' + staffSignup.user.id + '/company-role', 'PUT', { companyId: nestedCompany.id, role: 'manager' }, adminCookie);
      assert.equal(secondaryManagerRole.status, 200);
      const secondaryCompanyFolder = await request('/folders', 'POST', { name: 'Secondary company uploads', parent: 'root', type: 'other', companyId: nestedCompany.id }, staffCookie);
      assert.equal(secondaryCompanyFolder.status, 201);
      const secondaryFolder = await secondaryCompanyFolder.json();
      const secondaryCompanyUpload = await fetch(base + '/upload?name=secondary-company-record.txt&type=other&folder=' + secondaryFolder.id, { method: 'POST', headers: { cookie: staffCookie }, body: 'secondary company document' });
      assert.equal(secondaryCompanyUpload.status, 201);
      assert.equal((await secondaryCompanyUpload.json()).companyId, nestedCompany.id);
      const managerState = await (await request('/state', 'GET', undefined, subStaffCookie)).json();
      assert.equal(managerState.files.some(file => file.id === subfile.id), true);
      assert.equal(managerState.files.some(file => file.sourceId === sharedFile.id), false);
      assert.equal(managerState.files.some(file => file.companyId && file.companyId !== nestedCompany.id), false);
      const managerAccessResources = (await (await request('/admin/access?userId=' + otherSub.id, 'GET', undefined, subStaffCookie)).json()).resources;
      assert.equal(managerAccessResources.some(resource => resource.ownerId === subStaffResult.user.id && resource.resourceId === subfile.id), true);
      const delegatedGrant = await request('/admin/access', 'PUT', {
        userId: otherSub.id,
        grants: [{ ownerId: subStaffResult.user.id, resourceType: 'file', resourceId: subfile.id, canView: true, canDownload: true }]
      }, subStaffCookie);
      assert.equal(delegatedGrant.status, 200);
      const delegatedState = await (await request('/state', 'GET', undefined, otherSubCookie)).json();
      assert.equal(delegatedState.files.some(file => file.shared && file.sourceId === subfile.id && file.sharedOwnerId === subStaffResult.user.id), true);
      assert.equal((await request('/files/' + subfile.id + '?owner=' + subStaffResult.user.id, 'GET', undefined, otherSubCookie)).status, 200);
      assert.equal((await request('/files/' + subfile.id + '?owner=' + subStaffResult.user.id, 'DELETE', undefined, otherSubCookie)).status, 403);
      const delegatedDelete = await request('/admin/access', 'PUT', {
        userId: otherSub.id,
        grants: [{ ownerId: subStaffResult.user.id, resourceType: 'file', resourceId: subfile.id, canView: true, canDownload: true, canDelete: true }]
      }, subStaffCookie);
      assert.equal(delegatedDelete.status, 200);
      assert.equal((await request('/files/' + subfile.id + '?owner=' + subStaffResult.user.id, 'DELETE', undefined, otherSubCookie)).status, 200);
      const otherSubVerification = verificationToken();
      assert.equal((await request('/auth/verify-email', 'POST', { token: otherSubVerification }, otherSubCookie)).status, 200);
      const companyAdminAssignment = await request('/admin/users/' + otherSub.id + '/company-role', 'PUT', { companyId: nestedCompany.id, role: 'admin' }, adminCookie);
      assert.equal(companyAdminAssignment.status, 200);
      assert.equal((await request('/admin/users/' + otherSub.id + '/company-role', 'PUT', { companyId: nestedCompany.id, role: 'staff' }, otherSubCookie)).status, 403);
      const scopedCompanies = (await (await request('/admin/companies', 'GET', undefined, otherSubCookie)).json()).companies;
      assert.deepEqual(scopedCompanies.map(company => company.id), [nestedCompany.id]);
      assert.equal((await request('/admin/users', 'GET', undefined, otherSubCookie)).status, 200);
      const crossCompanyAdmin = await request('/admin/users/' + staffSignup.user.id + '/company-role', 'PUT', { companyId: nestedCompany.id, role: 'admin' }, adminCookie);
      assert.equal(crossCompanyAdmin.status, 200);
      const scopedFolderResponse = await request('/folders', 'POST', { name: 'Delegated administrator folder', parent: 'root', type: 'other', companyId: nestedCompany.id }, staffCookie);
      assert.equal(scopedFolderResponse.status, 201);
      const scopedFolder = await scopedFolderResponse.json();
      const scopedUpload = await fetch(base + '/upload?name=delegated-guide.txt&type=other&folder=' + scopedFolder.id, { method: 'POST', headers: { cookie: staffCookie }, body: 'delegated company guide' });
      assert.equal(scopedUpload.status, 201);
      const scopedUploadFile = await scopedUpload.json();
      assert.equal(scopedUploadFile.companyId, nestedCompany.id);
      const scopedAdminState = await (await request('/state', 'GET', undefined, staffCookie)).json();
      assert.equal(scopedAdminState.files.some(file => file.id === scopedUploadFile.id), true);

      const moveUserResponse = await request('/admin/users', 'POST', { name: 'Moving User', email: 'moving@example.test', companyId: mainCompanyId }, adminCookie);
      assert.equal(moveUserResponse.status, 201);
      const moveUser = await moveUserResponse.json();
      const moveLogin = await request('/auth/login', 'POST', { email: 'moving@example.test', password: moveUser.temporaryPassword });
      assert.equal(moveLogin.status, 200);
      const moveCookie = cookieOf(moveLogin);
      const moveFolderResponse = await request('/folders', 'POST', { name: 'Transfer records', parent: 'root', type: 'other' }, moveCookie);
      assert.equal(moveFolderResponse.status, 201);
      const moveFolder = await moveFolderResponse.json();
      const moveFileResponse = await fetch(base + '/upload?name=transfer-policy.txt&type=other&folder=' + moveFolder.id, { method: 'POST', headers: { cookie: moveCookie }, body: 'company transfer' });
      assert.equal(moveFileResponse.status, 201);
      const moveFile = await moveFileResponse.json();
      assert.equal(moveFile.companyId, mainCompanyId);
      const reassignment = await request('/admin/users/' + moveUser.user.id + '/company', 'PUT', { companyId: nestedCompany.id }, adminCookie);
      assert.equal(reassignment.status, 200);
      assert.equal((await reassignment.json()).user.companyName, 'Regional Office');
      const movedState = await (await request('/state', 'GET', undefined, moveCookie)).json();
      assert.equal(movedState.files.find(file => file.id === moveFile.id).companyId, nestedCompany.id);

      const userList = await request('/admin/users', 'GET', undefined, adminCookie);
      assert.equal(userList.status, 200);
      assert.equal((await request('/admin/users', 'GET', undefined, staffCookie)).status, 200);
      assert.equal((await request('/admin/email/settings', 'GET', undefined, staffCookie)).status, 403);
      assert.equal((await request('/admin/users/' + staffSignup.user.id + '/manager', 'PUT', { enabled: true }, staffCookie)).status, 403);
      const assignManager = await request('/admin/users/' + staffSignup.user.id + '/manager', 'PUT', { enabled: true }, adminCookie);
      assert.equal(assignManager.status, 200);
      assert.ok((await assignManager.json()).user.managerOf.includes(adminSignup.user.id));
      assert.equal((await request('/admin/files/' + sharedFile.id + '/password?owner=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'PUT', { password: 'manager-document-password' }, staffCookie)).status, 404);
      const grantViewOnly = await request('/admin/access', 'PUT', {
        userId: staffSignup.user.id,
        grants: [{ resourceType: 'folder', resourceId: folder.id, canView: true, canDownload: false }]
      }, adminCookie);
      assert.equal(grantViewOnly.status, 200);
      assert.equal((await request('/email/send', 'POST', {
        recipients: ['outside@example.test'], subject: 'Policy', message: 'Please see attached.',
        documents: [{ id: sharedFile.id, ownerId: adminSignup.user.id }]
      }, staffCookie)).status, 403);
      const viewDetails = await (await request('/admin/access?userId=' + staffSignup.user.id, 'GET', undefined, adminCookie)).json();
      const inheritedPolicy = viewDetails.resources.find(resource => resource.resourceId === sharedFile.id);
      assert.equal(inheritedPolicy.inheritedView, true);
      assert.equal(inheritedPolicy.inheritedDownload, false);
      const sharedState = await (await request('/state', 'GET', undefined, staffCookie)).json();
      assert.equal(sharedState.files.some(file => file.sourceId === sharedFile.id && file.shared), true);
      assert.equal(sharedState.files.some(file => file.sourceId === privateFile.id && file.shared), true);
      assert.equal(sharedState.categories.find(category => category.id === companyCategory.id).shared, true);
      assert.ok(sharedState.categories.some(category => category.id === retainedCategory.id));
      assert.equal((await request('/files/' + sharedFile.id + '?owner=' + adminSignup.user.id, 'GET', undefined, staffCookie)).status, 403);

      const grantDownload = await request('/admin/access', 'PUT', {
        userId: staffSignup.user.id,
        grants: [
          { resourceType: 'folder', resourceId: folder.id, canView: true, canDownload: true },
          { resourceType: 'file', resourceId: privateFile.id, canView: false, canDownload: false, deny: true }
        ]
      }, adminCookie);
      assert.equal(grantDownload.status, 200);
      const downloadDetails = await (await request('/admin/access?userId=' + staffSignup.user.id, 'GET', undefined, adminCookie)).json();
      assert.equal(downloadDetails.resources.find(resource => resource.resourceId === sharedFile.id).inheritedDownload, true);
      assert.equal(downloadDetails.resources.find(resource => resource.resourceId === privateFile.id).denied, true);
      assert.equal((await request('/admin/files/' + sharedFile.id + '/password', 'PUT', { password: 'shared-document-password' }, staffCookie)).status, 404);
      assert.equal((await request('/admin/files/' + privateFile.id + '/password?owner=' + adminSignup.user.id, 'PUT', { password: 'manager-document-password' }, staffCookie)).status, 404);
      const managerPassword = await request('/admin/files/' + sharedFile.id + '/password?owner=' + adminSignup.user.id, 'PUT', { password: 'manager-document-password' }, staffCookie);
      assert.equal(managerPassword.status, 200);
      const revokeManager = await request('/admin/users/' + staffSignup.user.id + '/manager', 'PUT', { enabled: false }, adminCookie);
      assert.equal(revokeManager.status, 200);
      assert.equal((await request('/admin/files/' + sharedFile.id + '/password?owner=' + adminSignup.user.id, 'PUT', { password: 'manager-document-password' }, staffCookie)).status, 403);
      const reassignManager = await request('/admin/users/' + staffSignup.user.id + '/manager', 'PUT', { enabled: true }, adminCookie);
      assert.equal(reassignManager.status, 200);
      assert.equal((await request('/admin/files/' + sharedFile.id + '/password', 'PUT', { password: 'short' }, adminCookie)).status, 400);
      const setFilePassword = await request('/admin/files/' + sharedFile.id + '/password', 'PUT', { password: 'shared-document-password' }, adminCookie);
      assert.equal(setFilePassword.status, 200);
      const protectedState = await (await request('/state', 'GET', undefined, staffCookie)).json();
      const protectedFile = protectedState.files.find(file => file.sourceId === sharedFile.id);
      assert.equal(protectedFile.passwordProtected, true);
      assert.equal(Object.hasOwn(protectedFile, 'passwordDigest'), false);
      assert.equal(Object.hasOwn(protectedFile, 'passwordSalt'), false);
      assert.equal((await request('/files/' + sharedFile.id + '?owner=' + adminSignup.user.id, 'GET', undefined, staffCookie)).status, 401);
      const wrongPasswordDownload = await request('/files/' + sharedFile.id + '?owner=' + adminSignup.user.id, 'POST', { password: 'wrong-password' }, staffCookie);
      assert.equal(wrongPasswordDownload.status, 401);
      const missingEmailPassword = await request('/email/send', 'POST', {
        recipients: ['outside@example.test'], subject: 'Policy', message: 'Please see attached.',
        documents: [{ id: sharedFile.id, ownerId: adminSignup.user.id }]
      }, staffCookie);
      assert.equal(missingEmailPassword.status, 401);
      const stateWithException = await (await request('/state', 'GET', undefined, staffCookie)).json();
      assert.equal(stateWithException.files.some(file => file.sourceId === privateFile.id), false);
      assert.equal((await request('/files/' + privateFile.id + '?owner=' + adminSignup.user.id, 'GET', undefined, staffCookie)).status, 404);
      const downloaded = await request('/files/' + sharedFile.id + '?owner=' + adminSignup.user.id, 'POST', { password: 'shared-document-password' }, staffCookie);
      assert.equal(downloaded.status, 200);
      assert.equal(await downloaded.text(), 'approved policy');
      const wrongPasswordEmail = await request('/email/send', 'POST', {
        recipients: ['outside@example.test'], subject: 'Policy', message: 'Please see attached.',
        documents: [{ id: sharedFile.id, ownerId: adminSignup.user.id, password: 'wrong-password' }]
      }, staffCookie);
      assert.equal(wrongPasswordEmail.status, 401);
      const protectedBulkEmail = await request('/email/send', 'POST', {
        recipients: ['one@example.test', 'two@example.test'], subject: 'Shared policy', message: 'Please review this policy.',
        documents: [{ id: sharedFile.id, ownerId: adminSignup.user.id, password: 'shared-document-password' }]
      }, staffCookie);
      assert.equal(protectedBulkEmail.status, 200);
      assert.deepEqual((await protectedBulkEmail.json()).sent, 2);
      assert.match(messages.at(-1), /policy\.txt/);
      for (let attempt = 0; attempt < 8; attempt++) {
        assert.equal((await request('/files/' + sharedFile.id + '?owner=' + adminSignup.user.id, 'POST', { password: 'wrong-password' }, staffCookie)).status, 401);
      }
      assert.equal((await request('/files/' + sharedFile.id + '?owner=' + adminSignup.user.id, 'POST', { password: 'wrong-password' }, staffCookie)).status, 429);
      const revoke = await request('/admin/access', 'PUT', { userId: staffSignup.user.id, grants: [] }, adminCookie);
      assert.equal(revoke.status, 200);
      assert.equal((await request('/files/' + sharedFile.id + '?owner=' + adminSignup.user.id, 'GET', undefined, staffCookie)).status, 404);
      assert.equal((await request('/email/send', 'POST', {
        recipients: ['outside@example.test'], subject: 'Policy', message: 'Please see attached.',
        documents: [{ id: sharedFile.id, ownerId: adminSignup.user.id }]
      }, staffCookie)).status, 404);
      const grantDocument = await request('/admin/access', 'PUT', {
        userId: staffSignup.user.id,
        grants: [{ resourceType: 'file', resourceId: sharedFile.id, canView: true, canDownload: true }]
      }, adminCookie);
      assert.equal(grantDocument.status, 200);
      const documentState = await (await request('/state', 'GET', undefined, staffCookie)).json();
      assert.equal(documentState.files.some(file => file.sourceId === sharedFile.id && file.shared), true);
      assert.equal(documentState.files.some(file => file.sourceId === privateFile.id && file.shared), false);
      assert.equal((await request('/files/' + privateFile.id + '?owner=' + adminSignup.user.id, 'GET', undefined, staffCookie)).status, 404);
      assert.equal((await request('/admin/users', 'GET', undefined, staffCookie)).status, 200);
      assert.equal((await request('/admin/access', 'GET', undefined, staffCookie)).status, 404);
      const removeFilePassword = await request('/admin/files/' + sharedFile.id + '/password', 'PUT', { password: '' }, adminCookie);
      assert.equal(removeFilePassword.status, 200);
      assert.equal((await removeFilePassword.json()).passwordProtected, false);
      assert.equal((await request('/files/' + sharedFile.id, 'GET', undefined, adminCookie)).status, 200);
      assert.equal((await request('/admin/files/' + sharedFile.id + '/password', 'PUT', { password: 'shared-document-password' }, adminCookie)).status, 200);
      assert.equal((await request('/admin/folders/' + folder.id + '/password', 'PUT', { password: 'shared-folder-password' }, adminCookie)).status, 200);

      assert.equal((await request('/admin/users/' + moveUser.user.id, 'DELETE', undefined, subStaffCookie)).status, 403);
      assert.equal((await request('/admin/users/' + subStaffResult.user.id, 'DELETE', undefined, otherSubCookie)).status, 403);
      assert.equal((await request('/admin/users/' + moveUser.user.id, 'DELETE', undefined, otherSubCookie)).status, 200);
      const activeUsers = await (await request('/admin/users', 'GET', undefined, adminCookie)).json();
      assert.equal(activeUsers.users.some(user => user.id === moveUser.user.id), false);
      assert.equal((await request('/state', 'GET', undefined, moveCookie)).status, 401);
      assert.equal((await request('/auth/login', 'POST', { email: 'moving@example.test', password: moveUser.temporaryPassword })).status, 401);
      const retainedEmployeeFile = (await (await request('/state', 'GET', undefined, adminCookie)).json()).files
        .find(file => file.sourceId === moveFile.id && file.sharedOwnerId === moveUser.user.id);
      assert.ok(retainedEmployeeFile, 'removing an employee keeps their company documents available to administrators');
      assert.equal((await request('/admin/users/' + subStaffResult.user.id, 'DELETE', undefined, adminCookie)).status, 200);
      assert.equal((await request('/state', 'GET', undefined, subStaffCookie)).status, 401);
    } finally {
      await new Promise(resolve => server.close(resolve));
      await new Promise(resolve => smtp.close(resolve));
    }
  `;
  const restartScript = `
    import assert from 'node:assert/strict';
    import { createServer } from 'node:http';
    const { handler } = await import(${JSON.stringify(handlerUrl)});
    const server = createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port + '/api';
    try {
      const login = await fetch(base + '/auth/login', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'admin@example.test', password: 'admin-account-password-long-enough' })
      });
      assert.equal(login.status, 200);
      const cookie = login.headers.get('set-cookie').split(';')[0];
      const stateResponse = await fetch(base + '/state', { headers: { cookie } });
      assert.equal(stateResponse.status, 200);
      const state = await stateResponse.json();
      const protectedFolder = state.folders.find(folder => folder.name === 'Shared policies');
      assert.ok(protectedFolder);
      assert.equal(protectedFolder.passwordProtected, true);
      assert.equal(Object.hasOwn(protectedFolder, 'passwordDigest'), false);
      const managerLogin = await fetch(base + '/auth/login', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'staff@example.test', password: 'employee-account-password-long-enough' })
      });
      assert.equal(managerLogin.status, 200);
      const managerCookie = managerLogin.headers.get('set-cookie').split(';')[0];
      const managerSession = await (await fetch(base + '/auth/session', { headers: { cookie: managerCookie } })).json();
      const administratorSession = await (await fetch(base + '/auth/session', { headers: { cookie } })).json();
      assert.ok(managerSession.user.managerOf.includes(administratorSession.user.id));
      const protectedFile = state.files.find(file => file.name === 'policy.txt');
      assert.ok(protectedFile);
      assert.equal(protectedFile.passwordProtected, true);
      assert.equal(Object.hasOwn(protectedFile, 'passwordDigest'), false);
      assert.equal((await fetch(base + '/files/' + protectedFile.id, { headers: { cookie } })).status, 401);
      const downloaded = await fetch(base + '/files/' + protectedFile.id, {
        method: 'POST', headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'shared-document-password' })
      });
      assert.equal(downloaded.status, 200);
      assert.equal(await downloaded.text(), 'approved policy');
      const wrongFolderPassword = await fetch(base + '/folders/' + protectedFolder.id + '/unlock?owner=' + administratorSession.user.id, {
        method: 'POST', headers: { cookie: managerCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'incorrect-folder-password' })
      });
      assert.equal(wrongFolderPassword.status, 401);
      const unlockFolder = await fetch(base + '/folders/' + protectedFolder.id + '/unlock?owner=' + administratorSession.user.id, {
        method: 'POST', headers: { cookie: managerCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'shared-folder-password' })
      });
      assert.equal(unlockFolder.status, 200);
      const settings = await fetch(base + '/admin/email/settings', { headers: { cookie } });
      assert.equal(settings.status, 200);
      const config = await settings.json();
      assert.equal(config.configured, true);
      assert.equal(config.source, 'server');
      assert.equal(config.host, 'smtp.gmail.com');
      assert.equal(config.appUrl, 'http://localhost:5173');
      assert.equal(config.pass, undefined);
      assert.equal(config.user, undefined);
      assert.equal(config.hasPassword, true);
      const status = await fetch(base + '/email/status', { headers: { cookie } });
      assert.equal((await status.json()).configured, true);
    } finally { await new Promise(resolve => server.close(resolve)); }
  `;
  try {
    const env = {
      ...process.env,
      NODE_ENV: 'test',
      GUARDVAULT_RECOVERY_KEY: 'test-recovery-key-that-is-at-least-thirty-two-characters',
      GUARDVAULT_ENCRYPTION_KEY: Buffer.alloc(32, 13).toString('base64'),
      GUARDVAULT_APP_URL: 'http://localhost:5173',
      GUARDVAULT_SMTP_HOST: 'smtp.gmail.com',
      GUARDVAULT_SMTP_PORT: '465',
      GUARDVAULT_SMTP_SECURE: 'true',
      GUARDVAULT_SMTP_USER: 'api@example.test',
      GUARDVAULT_SMTP_PASS: 'server-owned-test-secret',
      GUARDVAULT_EMAIL_FROM: 'api@example.test',
      GUARDVAULT_DATA_DIR: path.join(temp, 'store'),
      GUARDVAULT_LEGACY_DATA_DIR: path.join(temp, 'no-legacy-source')
    };
    delete env.GUARDVAULT_PASSWORD;
    delete env.REDIS_URL;
    delete env.GUARDVAULT_EMAIL_TRANSPORT;
    const scriptPath = path.join(temp, 'integration.mjs'), restartPath = path.join(temp, 'restart.mjs');
    fs.writeFileSync(scriptPath, script);
    fs.writeFileSync(restartPath, restartScript);
    const result = spawnSync(process.execPath, [scriptPath], { cwd: root, encoding: 'utf8', env, timeout: 30_000 });
    assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout || `integration script exited with status ${result.status}`);
    const restarted = spawnSync(process.execPath, [restartPath], { cwd: root, encoding: 'utf8', env, timeout: 30_000 });
    assert.equal(restarted.status, 0, restarted.error?.message || restarted.stderr || restarted.stdout || `restart script exited with status ${restarted.status}`);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});