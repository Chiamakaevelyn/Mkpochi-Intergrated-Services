import React, { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { ChevronRight, Folder, Mail, Search, Send, ShieldCheck, LockKeyhole } from 'lucide-react';
import { subtree, useS } from './store.js';

const fileKey = file => file.shared ? `${file.sharedOwnerId}:${file.sourceId}` : `self:${file.id}`;

export function EmailPage({ user, onOpenSettings }) {
  const { files, folders, emailConfigured, loadEmailStatus, sendDocumentsEmail } = useS();
  const [recipients, setRecipients] = useState(''); const [subject, setSubject] = useState(''); const [message, setMessage] = useState('');
  const [selected, setSelected] = useState([]); const [passwords, setPasswords] = useState({}); const [browseFolder, setBrowseFolder] = useState('root'); const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const recipientField = useRef(null);
  useEffect(() => {
    let active = true;
    loadEmailStatus().catch(failure => { if (active) setError(failure.message || 'Could not check email configuration.'); });
    return () => { active = false; };
  }, [loadEmailStatus]);
  const recipientCount = useMemo(() => recipients.split(/[,;\s]+/).filter(Boolean).length, [recipients]);
  const selectedFiles = files.filter(file => selected.includes(fileKey(file)));
  const availableCount = files.filter(file => file.canDownload !== false).length;
  const folderPath = useMemo(() => {
    const path = []; let folder = folders.find(item => item.id === browseFolder);
    while (folder) { path.unshift(folder); folder = folders.find(item => item.id === folder.parent); }
    return path;
  }, [folders, browseFolder]);
  const childFolders = useMemo(() => folders.filter(folder => folder.parent === browseFolder).sort((a, b) => a.name.localeCompare(b.name)), [folders, browseFolder]);
  const visibleFiles = useMemo(() => {
    const matches = query.trim() ? files.filter(file => file.name.toLowerCase().includes(query.trim().toLowerCase())) : files.filter(file => file.folder === browseFolder);
    return [...matches].sort((a, b) => a.name.localeCompare(b.name));
  }, [files, browseFolder, query]);
  const folderLabel = folderId => {
    const path = []; let folder = folders.find(item => item.id === folderId);
    while (folder) { path.unshift(folder.name); folder = folders.find(item => item.id === folder.parent); }
    return path.join(' / ') || 'All documents';
  };
  const countFolderFiles = folderId => {
    const descendants = new Set(subtree(folders, folderId));
    return files.filter(file => descendants.has(file.folder)).length;
  };
  const toggleFile = file => {
    const key = fileKey(file);
    if (selected.includes(key)) {
      setSelected(current => current.filter(item => item !== key));
      setPasswords(current => { const { [key]: _, ...rest } = current; return rest; });
    }
    else if (selected.length >= 10) toast.info('Choose up to 10 files per email.');
    else setSelected(current => [...current, key]);
  };
  const emailFile = file => {
    if (file.canDownload === false) return;
    setSelected([fileKey(file)]);
    setPasswords({});
    setSubject(current => current.trim() ? current : file.name);
    requestAnimationFrame(() => recipientField.current?.focus());
  };
  const submit = async event => {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const result = await sendDocumentsEmail({
        recipients: recipients.split(/[,;\s]+/).filter(Boolean), subject, message,
        documents: selectedFiles.map(file => {
          const reference = file.shared ? { id: file.sourceId, ownerId: file.sharedOwnerId } : { id: file.id };
          return file.passwordProtected ? { ...reference, password: passwords[fileKey(file)] || '' } : reference;
        })
      });
      setPasswords({});
      if (result.failed?.length) toast.info(`Sent to ${result.sent}; delivery failed for ${result.failed.length} recipient(s).`);
      else toast.success(`Email sent to ${result.sent} recipient${result.sent === 1 ? '' : 's'}.`);
    } catch (failure) { setError(failure.message || 'Could not send this email.'); }
    finally { setBusy(false); }
  };
  const ready = !!user?.emailVerified && emailConfigured === true && selectedFiles.length > 0 && selectedFiles.every(file => !file.passwordProtected || !!passwords[fileKey(file)]) && !busy;
  return <main className="main admin-main email-main">
    <div className="top admin-top"><div><div className="crumb">Workspace <ChevronRight size={12} /> Email</div><h1>Email automation</h1></div></div>
    <p className="section-intro">Send selected Mkpochi Integrated documents to one recipient or a bulk list. Every recipient receives a separate email, and shared attachments require download permission.</p>
    {!user?.emailVerified && <div className="email-notice"><Mail size={17} /><span>Confirm your email before sending documents. Open the verification link in your inbox; if you can’t find it, use the reminder in the app.</span>{user?.role === 'admin' && <button className="btn" type="button" onClick={onOpenSettings}>Set up email</button>}</div>}
    {user?.emailVerified && emailConfigured === false && <div className="email-notice"><Mail size={17} /><span>Email sending hasn’t been set up yet. Ask your administrator to finish the one-time setup.</span>{user?.role === 'admin' && <button className="btn" type="button" onClick={onOpenSettings}>Set up email</button>}</div>}
    {error && <div className="auth-error email-error" role="alert">{error}</div>}
    {emailConfigured === null && !error && <p className="mute">Checking email service…</p>}
    <form className="email-compose" onSubmit={submit}>
      <section className="panel email-documents"><div className="settings-panel-head"><div><h2>Choose documents</h2><p>Browse folders or search. Click a file name to start an email with it.</p></div><span>{selectedFiles.length} selected</span></div>
        <div className="email-browser-tools">
          {!query.trim() && <nav className="email-breadcrumbs" aria-label="Document folders">
            <button type="button" className={browseFolder === 'root' ? 'current' : ''} onClick={() => setBrowseFolder('root')}>All documents</button>
            {folderPath.map(folder => <React.Fragment key={folder.id}><ChevronRight size={14} /><button type="button" className={browseFolder === folder.id ? 'current' : ''} onClick={() => setBrowseFolder(folder.id)}>{folder.name}</button></React.Fragment>)}
          </nav>}
          <label className="email-search"><Search size={15} /><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search all documents" aria-label="Search all documents" />{query && <button type="button" onClick={() => setQuery('')} aria-label="Clear search">×</button>}</label>
        </div>
        {!query.trim() && childFolders.length > 0 && <div className="email-folder-list">{childFolders.map(folder => <button type="button" className="email-folder-card" key={folder.id} onClick={() => setBrowseFolder(folder.id)}>
          <Folder size={18} /><span><b>{folder.name}</b><small>{countFolderFiles(folder.id)} document{countFolderFiles(folder.id) === 1 ? '' : 's'}</small></span><ChevronRight size={16} />
        </button>)}</div>}
        {visibleFiles.length ? <div className="email-file-list">{visibleFiles.map(file => {
          const key = fileKey(file), allowed = file.canDownload !== false, isSelected = selected.includes(key);
          return <article className={'email-file' + (!allowed ? ' disabled' : '') + (isSelected ? ' selected' : '')} key={key}>
            <input type="checkbox" checked={isSelected} disabled={!allowed} onChange={() => toggleFile(file)} aria-label={`Attach ${file.name}`} />
            <button type="button" className="email-file-open" disabled={!allowed} onClick={() => emailFile(file)} title={`Start an email with ${file.name}`}>
              <b>{file.passwordProtected && <LockKeyhole size={12} />} {file.name}</b><small>{file.shared ? `Shared by ${file.sharedBy}` : folderLabel(file.folder)} · {Math.max(1, Math.round(file.size / 1000))} KB</small>
            </button>
            {!allowed && <small className="email-denied">Download disabled</small>}
          </article>;
        })}</div> : files.length ? <p className="mute pad">{query.trim() ? 'No documents match this search.' : childFolders.length ? 'This folder has no documents yet. Open a subfolder to browse its files.' : 'This folder has no documents.'}</p> : <p className="mute pad">There are no documents available to email.</p>}
        {availableCount > 10 && <small className="email-limit">Choose up to 10 files per email. Attachments are limited to 20 MB total.</small>}
        {selectedFiles.some(file => file.passwordProtected) && <div className="email-password-fields"><h3>Unlock protected attachments</h3><p>Enter each file password. Email attachments are sent as normal files and are not password-encrypted by Mkpochi Integrated.</p>
          {selectedFiles.filter(file => file.passwordProtected).map(file => <label key={fileKey(file)}>{file.name}<input type="password" autoComplete="current-password" required value={passwords[fileKey(file)] || ''} onChange={event => setPasswords(current => ({ ...current, [fileKey(file)]: event.target.value }))} placeholder="File password" /></label>)}
        </div>}
      </section>
      <section className="panel settings-panel"><div className="settings-panel-head"><div><h2>Compose email</h2><p>Bulk recipients are sent individual copies so their addresses remain private.</p></div><span className="email-status"><ShieldCheck size={15} />{emailConfigured ? 'Ready to send' : 'Not configured'}</span></div>
        <div className="email-fields">
          <label>Recipients<textarea ref={recipientField} required rows={3} value={recipients} onChange={event => setRecipients(event.target.value)} placeholder="person@example.com, another@example.com" /><small>{recipientCount} recipient{recipientCount === 1 ? '' : 's'} · up to 25 per send</small></label>
          <label>Subject<input required maxLength={160} value={subject} onChange={event => setSubject(event.target.value)} placeholder="Document details" /></label>
          <label>Message<textarea required maxLength={5000} rows={5} value={message} onChange={event => setMessage(event.target.value)} placeholder="Write a message to include with the documents…" /><small>Up to 5,000 characters</small></label>
        </div>
      </section>
      <div className="email-submit"><span className="mute">{recipientCount} recipient{recipientCount === 1 ? '' : 's'} · {selectedFiles.length} attachment{selectedFiles.length === 1 ? '' : 's'}</span><button className="btn dark" type="submit" disabled={!ready || recipientCount < 1 || recipientCount > 25}><Send size={15} />{busy ? 'Sending…' : 'Send email'}</button></div>
    </form>
  </main>;
}

export function EmailSettingsPanel() {
  const { loadEmailSettings, verifyEmailConnection, sendEmailTest, loadEmailStatus } = useS();
  const [settings, setSettings] = useState(null); const [testPassword, setTestPassword] = useState('');
  const [loading, setLoading] = useState(true); const [checking, setChecking] = useState(false); const [testing, setTesting] = useState(false); const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    loadEmailSettings().then(result => { if (active) setSettings(result); })
      .catch(failure => { if (active) setError(failure.message || 'Could not load email settings.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [loadEmailSettings]);
  const refresh = async () => {
    const result = await loadEmailSettings(); setSettings(result);
    await loadEmailStatus();
  };
  const checkConnection = async () => {
    setChecking(true); setError('');
    try {
      const result = await verifyEmailConnection(); await refresh();
      if (!result.appUrlConfigured) toast.info('SMTP login works. The API still needs GUARDVAULT_APP_URL before it can send verification links.');
      else if (!result.configured) toast.info('SMTP login works, but email setup is incomplete. Check the API settings.');
      else toast.success('The API email connection is verified and ready.');
    } catch (failure) { setError(failure.message || 'Could not verify the API email connection.'); }
    finally { setChecking(false); }
  };
  const test = async event => {
    event.preventDefault(); setTesting(true); setError('');
    try { const result = await sendEmailTest(testPassword); toast.success(`Test email sent to ${result.sentTo}.`); setTestPassword(''); }
    catch (failure) { setError(failure.message || 'Could not send the test email.'); }
    finally { setTesting(false); setTestPassword(''); }
  };
  return <section className="panel settings-panel email-settings-panel"><div className="settings-panel-head"><div><h2>Email delivery and verification</h2><p>The API server owns the email login and sends messages. SMTP credentials are never entered in or sent from this page.</p></div><span className={'email-status' + (settings?.configured ? ' configured' : '')}><ShieldCheck size={15} />{settings?.configured ? 'Configured' : 'Not set up'}</span></div>
    {loading ? <p className="mute pad">Loading email settings…</p> : <>
      {error && <div className="auth-error email-settings-error" role="alert">{error}</div>}
      {!settings?.hasPassword && <div className="settings-note email-setup-note">Ask the API administrator to set <code>GUARDVAULT_SMTP_HOST</code>, <code>GUARDVAULT_SMTP_USER</code>, and <code>GUARDVAULT_SMTP_PASS</code> in the API server environment, then restart the API. For Gmail, use <code>smtp.gmail.com</code>, port <code>465</code> with SSL/TLS, your full Gmail address, and an App Password created after enabling 2-Step Verification—not your normal account password. Set <code>GUARDVAULT_APP_URL</code> to this app’s public URL as well.</div>}
      {settings?.source === 'stored' && <div className="settings-note email-setup-note">The API is using previously saved encrypted email credentials. Set the <code>GUARDVAULT_SMTP_*</code> variables on the API server to replace them.</div>}
      {settings?.source !== 'none' && <div className="email-server-summary"><span>SMTP server <b>{settings.host}:{settings.port}</b></span><span>Connection security <b>{settings.secure ? 'SSL/TLS' : 'STARTTLS'}</b></span><span>Sender address <b>{settings.from || 'Same as SMTP login'}</b></span><span>App URL <b>{settings.appUrl || 'Not configured'}</b></span></div>}
      <div className="email-settings-actions"><button className="btn dark" type="button" onClick={checkConnection} disabled={checking || !settings?.hasPassword}>{checking ? 'Checking API connection…' : 'Check API email connection'}</button><small>Connection checks run on the API server using its private SMTP settings.</small></div>
      {settings?.configured && <form className="email-test-form" onSubmit={test}><label>Administrator sign-in password<input type="password" autoComplete="current-password" required value={testPassword} onChange={event => setTestPassword(event.target.value)} /></label><button className="btn" type="submit" disabled={testing}>{testing ? 'Sending…' : 'Send test email to my account'}</button></form>}
    </>}
  </section>;
}