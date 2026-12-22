import React, { useEffect, useRef, useState, useMemo } from 'react';
import { toast } from 'react-toastify';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from 'recharts';
import { Search, FolderPlus, Upload, LayoutGrid, List, Move, Trash2, Wand2, Home, Receipt, FileSpreadsheet, Siren, FileSignature, MapPinned, ShieldCheck, CalendarClock, File, ChevronRight, Download, X, MoreVertical, Pencil, CornerDownRight, LogOut, Eye, EyeOff, Users, CircleHelp, Mail, Settings, LockKeyhole, Building2, SlidersHorizontal } from 'lucide-react';
import { useS, kids, subtree, fmt, categoryName, categoryColor, sortFolders } from './store.js';
import { EmailPage, EmailSettingsPanel } from './EmailPage.jsx';
import { FolderIcon, FolderModal, CategoryModal, UploadModal, ConfirmModal, AccessModal, FilePasswordModal, FolderPasswordModal } from './ui.jsx';

const ICON = { invoice: Receipt, spreadsheet: FileSpreadsheet, incident: Siren, contract: FileSignature, survey: MapPinned, compliance: ShieldCheck, schedule: CalendarClock, other: File };
const Ico = ({ t, s = 16 }) => { const I = ICON[t] || File; return <I size={s} />; };
let pendingInstallPrompt;
if (typeof window !== 'undefined') window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  pendingInstallPrompt = event;
  window.dispatchEvent(new Event('pwa-install-available'));
});
const dateKey = value => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
function groupByCompany(items, companies) {
  const groups = new Map();
  items.forEach(item => {
    const key = item.companyId || 'unassigned';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  });
  return [...groups].map(([id, resources]) => ({
    id,
    name: id === 'unassigned' ? 'Unassigned' : companies.find(company => company.id === id)?.name || 'Unknown company',
    resources
  })).sort((a, b) => a.id === 'unassigned' ? 1 : b.id === 'unassigned' ? -1 : a.name.localeCompare(b.name));
}
function CompanyDivider({ name, count, resourceLabel }) {
  return <div className="company-divider"><span className="company-divider-label"><Building2 size={14} />{name}<small>{count} {resourceLabel}</small></span><span className="company-divider-rule" /></div>;
}
function CompanyBadge({ companyId }) {
  const { companies, user } = useS();
  const company = companies.find(item => item.id === companyId);
  if (user?.role !== 'admin') return null;
  const label = company?.name || (!companyId ? 'Unassigned' : '');
  if (!label) return null;
  return <span className="resource-company" title={`Assigned to ${label}`}><Building2 size={11} /><span>{label}</span></span>;
}
const drag = (id, disabled = false) => ({ draggable: !disabled, onDragStart: e => { if (disabled) { e.preventDefault(); return; } e.dataTransfer.setData('text/file', id); e.dataTransfer.effectAllowed = 'move'; } });
function Drop({ id, children, className = '', ...r }) {
  const { moveFile, queue } = useS(); const [over, setOver] = useState(false);
  return <div {...r} className={className + (over ? ' over' : '')} onDragOver={e => { e.preventDefault(); if (!String(id).startsWith('shared-')) setOver(true); }} onDragLeave={() => setOver(false)}
    onDrop={e => { e.preventDefault(); e.stopPropagation(); setOver(false); const fid = e.dataTransfer.getData('text/file');
      if (String(id).startsWith('shared-')) return toast.info('Shared folders are read-only');
      if (fid) { moveFile(fid, id); toast.success('Moved'); } else queue([...e.dataTransfer.files], id); }}>{children}</div>;
}
function Tree({ id = 'root', depth = 0 }) {
  const { folders, cur, categories, folderSort } = useS();
  return sortFolders(kids(folders, id), folderSort).map(f => <FolderGate key={f.id} folder={f}>{openFolder => <div>
    <Drop id={f.id} className={'row folder-tree-row' + (cur === f.id ? ' on' : '')} style={{ paddingLeft: 10 + depth * 14 }} onClick={openFolder}>
      <span className="dot" style={{ background: f.color || categoryColor(f.type, categories) }} /><span className="folder-tree-info"><span className="folder-tree-heading"><span className="folder-tree-name" title={f.name}>{f.name}</span>{f.passwordProtected && <LockKeyhole size={13} className="folder-lock-icon" />}</span><CompanyBadge companyId={f.companyId} /></span><FolderActions f={f} compact /></Drop><Tree id={f.id} depth={depth + 1} /></div>}</FolderGate>);
}
function Sidebar({ section, onSectionChange }) {
  const { cur, go, files, folders, openFolder, logout, authEnabled, user } = useS();
  const currentFolder = folders.find(folder => folder.id === cur);
  return <aside className="side" data-tour="folders">
    <div className="org"><div className="logo">MR</div><div><b>Mkpochi Integrated</b><small>Company document workspace</small></div>{authEnabled && <button className="ib logout" title="Sign out" aria-label="Sign out" onClick={() => logout().catch(() => toast.error('Could not sign out'))}><LogOut size={15} /></button>}</div>
    <div className="lbl">Workspace</div>
    <button type="button" className={'row nav-row' + (section === 'documents' ? ' on' : '')} aria-current={section === 'documents' ? 'page' : undefined} onClick={() => onSectionChange('documents')}><Home size={16} />Docs</button>
    <button type="button" className={'row nav-row' + (section === 'users' ? ' on' : '')} aria-current={section === 'users' ? 'page' : undefined} onClick={() => onSectionChange('users')}><Users size={16} />Users</button>
    <button type="button" className={'row nav-row' + (section === 'company' ? ' on' : '')} aria-current={section === 'company' ? 'page' : undefined} onClick={() => onSectionChange('company')}><Building2 size={16} />Company</button>
    <button type="button" className={'row nav-row' + (section === 'email' ? ' on' : '')} aria-current={section === 'email' ? 'page' : undefined} onClick={() => onSectionChange('email')}><Mail size={16} />Email</button>
    <button type="button" className={'row nav-row' + (section === 'settings' ? ' on' : '')} aria-current={section === 'settings' ? 'page' : undefined} onClick={() => onSectionChange('settings')}><Settings size={16} />Settings</button>
    {section === 'documents' && <>
    <div className="lbl">Essentials</div>
    <Drop id="root" className={'row' + (cur === 'root' ? ' on' : '')} onClick={() => go('root')}><Home size={16} />All documents <em>{files.length}</em></Drop>
    <div className="lbl">Folders {!currentFolder?.shared && <button className="ib" title={cur === 'root' ? 'New folder' : 'New subfolder'} aria-label={cur === 'root' ? 'New folder' : 'New subfolder'} onClick={() => openFolder(cur)}><FolderPlus size={15} /></button>}</div>
    <Tree />
    </>}
  </aside>;
}
function FileActions({ f }) {
  const { folders, moveFile, delFile, setFilePassword, user } = useS(); const [open, setOpen] = useState(false); const [moving, setMoving] = useState(false); const [confirming, setConfirming] = useState(false); const [passwordFile, setPasswordFile] = useState(false); const ref = useRef();
  const companyRole = user?.role === 'admin' ? 'admin' : user?.companyRoles?.find(assignment => assignment.companyId === f.companyId)?.role;
  const canManagePassword = !!user?.emailVerified && (['admin', 'manager'].includes(companyRole)
    || f.shared && user.managerOf?.includes(f.sharedOwnerId));
  const canDelete = !!f.canDelete;
  useEffect(() => {
    if (!open) return;
    const close = e => { if (!ref.current?.contains(e.target)) { setOpen(false); setMoving(false); } };
    const escape = e => { if (e.key === 'Escape') { setOpen(false); setMoving(false); } };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', escape); };
  }, [open]);
  const label = folder => {
    const names = [folder.name]; let parent = folders.find(x => x.id === folder.parent);
    while (parent) { names.unshift(parent.name); parent = folders.find(x => x.id === parent.parent); }
    return names.join(' / ');
  };
  const move = async folder => {
    try { await moveFile(f.id, folder); toast.success('Document moved'); setOpen(false); setMoving(false); }
    catch { toast.error('Could not move document'); }
  };
  const remove = async close => {
    try { await delFile(f.shared ? f.sourceId : f.id, f.shared ? f.sharedOwnerId : undefined); toast.info('Document deleted'); setOpen(false); close(); }
    catch (error) { toast.error(error.message || 'Could not delete document'); }
  };
  if (f.shared && !canManagePassword && !canDelete) return null;
  return <><div className="file-actions" ref={ref} onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()} onDragStart={e => { e.preventDefault(); e.stopPropagation(); }}>
    <button className="file-actions-trigger" aria-label={`Actions for ${f.name}`} aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(value => !value); setMoving(false); }}><MoreVertical size={16} /></button>
    {open && <div className="file-menu" role="menu">
      {moving ? <>
        <div className="file-menu-title">Move to…</div>
        <button role="menuitem" onClick={() => move('root')}>All documents</button>
        {folders.map(folder => <button key={folder.id} role="menuitem" onClick={() => move(folder.id)}>{label(folder)}</button>)}
        <button className="file-menu-back" onClick={() => setMoving(false)}>Back</button>
      </> : <>
        {!f.shared && <button role="menuitem" onClick={() => setMoving(true)}><Move size={14} />Move</button>}
        {canManagePassword && <button role="menuitem" onClick={() => { setOpen(false); setPasswordFile(true); }}><LockKeyhole size={14} />{f.passwordProtected ? 'Change file password' : 'Set file password'}</button>}
        {canDelete && <button className="file-menu-delete" role="menuitem" onClick={() => { setOpen(false); setConfirming(true); }}><Trash2 size={14} />Delete</button>}
      </>}
    </div>}
  </div>{confirming && <ConfirmModal title={`Delete ${f.name}?`} message="This document will be permanently deleted." onClose={() => setConfirming(false)} onConfirm={remove} />}
  {passwordFile && <FilePasswordModal file={f} managing onClose={() => setPasswordFile(false)} onSubmit={async password => { const result = await setFilePassword(f.shared ? f.sourceId : f.id, password, f.shared ? f.sharedOwnerId : undefined); toast.success(result.passwordProtected ? 'File password saved' : 'File password removed'); }} />}</>;
}
function FolderActions({ f, compact = false }) {
  const { editFolder, delFolder, openFolder, setFolderPassword, user } = useS(); const [open, setOpen] = useState(false); const [confirming, setConfirming] = useState(false); const [passwordFolder, setPasswordFolder] = useState(false); const ref = useRef();
  const companyRole = user?.role === 'admin' ? 'admin' : user?.companyRoles?.find(assignment => assignment.companyId === f.companyId)?.role;
  const canManagePassword = !!user?.emailVerified && (['admin', 'manager'].includes(companyRole)
    || f.shared && user.managerOf?.includes(f.sharedOwnerId));
  const canDelete = !!user?.emailVerified && !f.shared && ['admin', 'manager'].includes(companyRole);
  useEffect(() => {
    if (!open) return;
    const close = e => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const escape = e => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', escape); };
  }, [open]);
  const remove = async close => {
    try { await delFolder(f.id); toast.info('Folder deleted'); setOpen(false); close(); }
    catch (error) { toast.error(error.message || 'Could not delete folder'); }
  };
  if (f.shared && !canManagePassword) return null;
  return <><div className={'folder-actions' + (compact ? ' compact' : '')} ref={ref} onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
    <button className="folder-actions-trigger" aria-label={`Actions for ${f.name}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(value => !value)}><MoreVertical size={15} /></button>
    {open && <div className="file-menu" role="menu">
      {!f.shared && <><button role="menuitem" onClick={() => { openFolder(f.id); setOpen(false); }}><FolderPlus size={14} />Add subfolder</button>
        <button role="menuitem" onClick={() => { editFolder(f.id); setOpen(false); }}><Pencil size={14} />Edit</button></>}
      {canManagePassword && <button role="menuitem" onClick={() => { setOpen(false); setPasswordFolder(true); }}><LockKeyhole size={14} />{f.passwordProtected ? 'Change folder password' : 'Set folder password'}</button>}
      {canDelete && <button className="file-menu-delete" role="menuitem" onClick={() => { setOpen(false); setConfirming(true); }}><Trash2 size={14} />Delete</button>}
    </div>}
  </div>{confirming && <ConfirmModal title={`Delete folder “${f.name}”?`} message="Its contents will move up one level." onClose={() => setConfirming(false)} onConfirm={remove} />}
  {passwordFolder && <FolderPasswordModal folder={f} managing onClose={() => setPasswordFolder(false)} onSubmit={async password => { const result = await setFolderPassword(f.sourceId || f.id, password, f.shared ? f.sharedOwnerId : undefined); toast.success(result.passwordProtected ? 'Folder password saved' : 'Folder password removed'); }} />}</>;
}
function Details() {
  const { files, sel, select, delFile, downloadFile, categories } = useS(); const f = files.find(x => x.id === sel); const [unlocking, setUnlocking] = useState(false); const [confirming, setConfirming] = useState(false);
  const download = async password => {
    try { await downloadFile(f, password); toast.success('Download started'); setUnlocking(false); }
    catch (error) { toast.error(error.message || 'Could not download document'); if (f.passwordProtected) throw error; }
  };
  useEffect(() => {
    if (!sel || !window.matchMedia('(max-width: 700px)').matches) return;
    const closeOnEscape = e => { if (e.key === 'Escape') select(null); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [sel, select]);
  const remove = async close => {
    if (!f) return;
    try { await delFile(f.shared ? f.sourceId : f.id, f.shared ? f.sharedOwnerId : undefined); toast.info('Document deleted'); close(); }
    catch (error) { toast.error(error.message || 'Could not delete document'); }
  };
  return <><aside className={'det' + (f ? ' has-selection' : '')} onClick={e => { if (e.target === e.currentTarget && window.matchMedia('(max-width: 700px)').matches) select(null); }}>
    <div className="det-content">
      {f ? <>
        <button className="x det-close" aria-label="Close document details" onClick={() => select(null)}><X size={16} /></button>
        <div className="big" style={{ color: categoryColor(f.type, categories) }}><Ico t={f.type} s={30} /></div><h3>{f.name}</h3><CompanyBadge companyId={f.companyId} />
        <dl><dt>Category</dt><dd>{categoryName(f.type, categories)}</dd><dt>Size</dt><dd>{fmt(f.size)}</dd><dt>{f.shared ? 'Shared by' : 'Added by'}</dt><dd>{f.shared ? f.sharedBy : f.by}</dd><dt>Created</dt><dd>{new Date(f.created).toLocaleDateString()}</dd></dl>
        {f.canDownload !== false ? <button className="btn" onClick={() => f.passwordProtected ? setUnlocking(true) : download()}><Download size={14} />{f.passwordProtected ? 'Unlock and download' : 'Download'}</button> : <button className="btn" disabled><Download size={14} />Download disabled by admin</button>}
        {f.canDelete && <button className="btn ghost" onClick={() => setConfirming(true)}><Trash2 size={14} />Delete</button>}
      </> : <p className="mute">Select a document to see its details.</p>}
    </div>
    {f && unlocking && <FilePasswordModal file={f} onClose={() => setUnlocking(false)} onSubmit={download} />}
  </aside>{f && confirming && <ConfirmModal title={`Delete ${f.name}?`} message="This document will be permanently deleted from the company vault." onClose={() => setConfirming(false)} onConfirm={remove} />}</>;
}
function Card({ f }) {
  const { sel, select, fresh, categories } = useS();
  return <div {...drag(f.id, !!f.shared)} className={'file' + (sel === f.id ? ' on' : '') + (fresh[f.id] ? ' fresh' : '')} onClick={() => select(f.id)}>
    <FileActions f={f} />
    <span className="chip" style={{ color: categoryColor(f.type, categories) }}><Ico t={f.type} /></span><b title={f.name}>{f.name}</b><small>{categoryName(f.type, categories)} · {fmt(f.size)}</small><CompanyBadge companyId={f.companyId} /></div>;
}
// Freeform canvas: pan (drag bg), zoom (wheel), drag nodes, auto-arrange into lanes by type.
function Freeform({ list }) {
  const { patchFile, select, sel, categories } = useS(); const [cam, setCam] = useState({ x: 20, y: 20, z: 1 }); const [d, setD] = useState(null); const [anim, setAnim] = useState(false); const pan = useRef(null);
  const pos = (f, i) => d && d.id === f.id ? d : { x: f.x ?? 40 + (i % 5) * 210, y: f.y ?? 60 + Math.floor(i / 5) * 90 };
  const arrange = () => { setAnim(true); categories.forEach((c, lane) => list.filter(f => !f.shared && f.type === c.id).forEach((f, i) => patchFile(f.id, { x: 40 + lane * 215, y: 70 + i * 84 }))); setTimeout(() => setAnim(false), 700); };
  const start = (e, f, p) => { e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); select(f.id); setD({ id: f.id, x: p.x, y: p.y, sx: e.clientX, sy: e.clientY, ox: p.x, oy: p.y }); };
  const move = e => { if (d) setD({ ...d, x: d.ox + (e.clientX - d.sx) / cam.z, y: d.oy + (e.clientY - d.sy) / cam.z }); };
  const end = () => { if (d) { patchFile(d.id, { x: Math.round(d.x), y: Math.round(d.y) }); setD(null); } };
  return <div className="free" onWheel={e => setCam(c => ({ ...c, z: Math.min(2, Math.max(.4, c.z - e.deltaY * .001)) }))}
    onPointerDown={e => { pan.current = { x: e.clientX - cam.x, y: e.clientY - cam.y }; }} onPointerUp={() => (pan.current = null)}
    onPointerMove={e => { if (pan.current && !d) setCam(c => ({ ...c, x: e.clientX - pan.current.x, y: e.clientY - pan.current.y })); }}>
    <button className="btn floatbtn" onPointerDown={e => e.stopPropagation()} onClick={arrange}><Wand2 size={14} />Arrange by type</button>
    <div className="world" style={{ transform: `translate(${cam.x}px,${cam.y}px) scale(${cam.z})` }}>
      {categories.map((category, i) => <div key={category.id} className="lane" style={{ left: 40 + i * 215 }}><span style={{ color: category.color }}>{category.name}</span></div>)}
      {list.map((f, i) => { const p = pos(f, i); return <div key={f.id} className={'node' + (sel === f.id ? ' on' : '') + (anim ? ' anim' : '')} style={{ left: p.x, top: p.y, borderLeftColor: categoryColor(f.type, categories) }}
        onPointerDown={e => { if (!f.shared) start(e, f, p); }} onPointerMove={move} onPointerUp={end}><FileActions f={f} /><Ico t={f.type} s={14} /><b>{f.name}</b><small>{fmt(f.size)}</small><CompanyBadge companyId={f.companyId} /></div>; })}
    </div></div>;
}
function FolderGate({ folder, children }) {
  const { go, unlockFolder } = useS(); const [prompt, setPrompt] = useState(false);
  const open = () => folder.passwordProtected && !folder.unlocked ? setPrompt(true) : go(folder.id);
  const unlock = async password => {
    await unlockFolder(folder.sourceId || folder.id, password, folder.shared ? folder.sharedOwnerId : undefined);
    go(folder.id); toast.success('Folder unlocked');
  };
  return <>{children(open)}{prompt && <FolderPasswordModal folder={folder} onClose={() => setPrompt(false)} onSubmit={unlock} />}</>;
}
function FolderCard({ f, count }) {
  const { categories, folders } = useS(); const prev = useRef(count); const [bump, setBump] = useState(0); const c = f.color || categoryColor(f.type, categories); const subfolders = kids(folders, f.id).length;
  useEffect(() => { let t; if (count > prev.current) { setBump(b => b + 1); t = setTimeout(() => setBump(0), 1100); } prev.current = count; return () => clearTimeout(t); }, [count]);
  return <FolderGate folder={f}>{open => <Drop id={f.id} className="fcard" onClick={open}><FolderActions f={f} /><FolderIcon key={bump} color={c} bump={bump > 0} />{f.parent !== 'root' && <span className="folder-kind"><CornerDownRight size={12} />Subfolder</span>}<span className="pill" style={{ color: c }}>{f.name}</span><CompanyBadge companyId={f.companyId} />{f.passwordProtected && <span className="folder-protected-label"><LockKeyhole size={12} />Password protected</span>}<small>{count} documents{subfolders ? ` · ${subfolders} subfolders` : ''}</small></Drop>}</FolderGate>;
}
function InstallApp() {
  const [installPrompt, setInstallPrompt] = useState(pendingInstallPrompt || null);
  useEffect(() => {
    const updatePrompt = () => setInstallPrompt(pendingInstallPrompt || null);
    window.addEventListener('pwa-install-available', updatePrompt);
    return () => window.removeEventListener('pwa-install-available', updatePrompt);
  }, []);
  if (!installPrompt) return null;
  return <button className="btn" type="button" onClick={async () => { await installPrompt.prompt(); pendingInstallPrompt = null; setInstallPrompt(null); }}><Download size={14} />Install app</button>;
}
function AuthScreen({ error }) {
  const { login, signup, resetPassword, load, canResetPassword, legacyLoginEnabled, registrationEnabled, networkOnline, apiUnavailable } = useS();
  const [mode, setMode] = useState('login'); const [legacy, setLegacy] = useState(false); const [name, setName] = useState(''); const [email, setEmail] = useState('');
  const [password, setPassword] = useState(''); const [confirmPassword, setConfirmPassword] = useState(''); const [recoveryKey, setRecoveryKey] = useState(''); const [localError, setLocalError] = useState(''); const [busy, setBusy] = useState(false); const [passwordVisible, setPasswordVisible] = useState(false); const [confirmPasswordVisible, setConfirmPasswordVisible] = useState(false);
  const submit = async event => {
    event.preventDefault(); setBusy(true); setLocalError('');
    try {
      if ((mode === 'signup' || mode === 'reset') && password !== confirmPassword) {
        setLocalError('The passwords do not match.'); return;
      }
      if (mode === 'signup') {
        const result = await signup(name, email, password);
        toast.info(result.verificationSent
          ? 'Account created. Check your email and click Verify email to confirm your address.'
          : result.emailSetupRequired
            ? 'Account created. You can use the app now; email verification will be available after email is set up.'
            : 'Account created. You can use the app now; try the verification reminder again later.');
        setPassword(''); setConfirmPassword('');
      } else if (mode === 'reset') {
        await resetPassword(legacy ? '' : email, recoveryKey, password);
        setRecoveryKey(''); setPassword(''); setConfirmPassword(''); setMode('login'); setLegacy(false);
        toast.success('Password reset. Sign in with your new password.');
      } else {
        await (legacy ? login(password) : login(email, password)); setPassword('');
      }
    }
    catch (failure) { setLocalError(failure.message || (mode === 'reset' ? 'Password reset failed' : mode === 'signup' ? 'Sign-up failed' : 'Sign-in failed')); setPassword(''); setConfirmPassword(''); }
    finally { setBusy(false); }
  };
  const title = mode === 'signup' ? 'Create administrator account' : mode === 'reset' ? 'Reset your password' : legacy ? 'Existing vault sign in' : 'Sign in to Mkpochi Integrated';
  const description = mode === 'signup' ? 'Create the main company administrator account to set up your workspace.'
    : mode === 'reset' ? canResetPassword ? 'Use the server recovery key to choose a new access password.' : 'Password recovery is not enabled on this server. Contact your Mkpochi Resources administrator.'
      : legacy ? 'Sign in to the existing legacy vault with its current password.' : 'Sign in to your company document workspace.';
  return <main className="auth-screen"><form className="auth-card" autoComplete="on" onSubmit={submit}>
    <div className="logo">MR</div><h1>{title}</h1><p>{description}</p>
    {mode === 'signup' && <><label htmlFor="account-name">Name</label><input id="account-name" autoComplete="name" autoFocus required maxLength={120} value={name} onChange={event => setName(event.target.value)} /></>}
    {(mode === 'signup' || mode === 'login' && !legacy || mode === 'reset' && canResetPassword) && <><label htmlFor="account-email">Email</label><input id="account-email" type="email" autoComplete="email" autoFocus={mode !== 'signup'} required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} /></>}
    {mode === 'reset' && canResetPassword && <><label htmlFor="recovery-key">Server recovery key</label><input id="recovery-key" type="password" autoComplete="one-time-code" required value={recoveryKey} onChange={event => setRecoveryKey(event.target.value)} /></>}
    {(mode !== 'reset' || canResetPassword) && <><label htmlFor="access-password">{mode === 'signup' || mode === 'reset' ? 'Access password' : 'Password'}</label>
    <div className="auth-password-field"><input id="access-password" type={passwordVisible ? 'text' : 'password'} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} autoFocus={mode === 'login' && legacy} minLength={mode === 'login' ? undefined : 14} maxLength={1024} required value={password} onChange={event => setPassword(event.target.value)} /><button className="auth-password-toggle" type="button" aria-label={passwordVisible ? 'Hide password' : 'Show password'} aria-pressed={passwordVisible} onClick={() => setPasswordVisible(visible => !visible)}>{passwordVisible ? <EyeOff size={18} /> : <Eye size={18} />}</button></div></>}
    {(mode === 'signup' || mode === 'reset' && canResetPassword) && <><label htmlFor="confirm-password">Confirm password</label><div className="auth-password-field"><input id="confirm-password" type={confirmPasswordVisible ? 'text' : 'password'} autoComplete="new-password" minLength={14} maxLength={1024} required value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} /><button className="auth-password-toggle" type="button" aria-label={confirmPasswordVisible ? 'Hide confirmation password' : 'Show confirmation password'} aria-pressed={confirmPasswordVisible} onClick={() => setConfirmPasswordVisible(visible => !visible)}>{confirmPasswordVisible ? <EyeOff size={18} /> : <Eye size={18} />}</button></div></>}
    {(localError || error) && <div className="auth-error" role="alert">{localError || error}</div>}
    {(!networkOnline || apiUnavailable) && <div className="offline-auth-note" role="status"><b>{networkOnline ? 'Workspace server unavailable' : 'You’re offline'}</b><span>{networkOnline ? 'Reconnect to the workspace server to sign in.' : 'The app shell is available offline, but sign-in and protected documents require a connection.'}</span><button className="btn" type="button" onClick={() => void load()}>Try again</button></div>}
    {(mode !== 'reset' || canResetPassword) && <button className="btn dark" type="submit" disabled={busy || !networkOnline || apiUnavailable}>{busy ? (mode === 'signup' ? 'Creating account…' : mode === 'reset' ? 'Resetting…' : 'Signing in…') : mode === 'signup' ? 'Create administrator account' : mode === 'reset' ? 'Reset password' : 'Sign in'}</button>}
    <InstallApp />
    {mode === 'login' && <button className="btn ghost" type="button" disabled={busy} onClick={() => { setMode('reset'); setLocalError(''); setPassword(''); setConfirmPassword(''); setRecoveryKey(''); }}>Forgot password?</button>}
    {mode === 'login' && legacyLoginEnabled && <button className="btn" type="button" disabled={busy} onClick={() => { setLegacy(value => !value); setLocalError(''); setPassword(''); }}>{legacy ? 'Sign in with an account' : 'Use existing vault password'}</button>}
    {mode === 'login' && registrationEnabled && <button className="btn" type="button" disabled={busy} onClick={() => { setMode('signup'); setLegacy(false); setLocalError(''); setPassword(''); }}>Set up administrator account</button>}
    {mode === 'signup' && <button className="btn" type="button" disabled={busy} onClick={() => { setMode('login'); setLocalError(''); setPassword(''); setConfirmPassword(''); }}>Already have an account? Sign in</button>}
    {mode === 'reset' && <>
      {legacyLoginEnabled && <button className="btn" type="button" disabled={busy} onClick={() => { setLegacy(value => !value); setLocalError(''); setPassword(''); setConfirmPassword(''); setRecoveryKey(''); }}>{legacy ? 'Reset an account password' : 'Reset existing vault password'}</button>}
      <button className="btn" type="button" disabled={busy} onClick={() => { setMode('login'); setLegacy(false); setLocalError(''); setPassword(''); setConfirmPassword(''); setRecoveryKey(''); }}>Back to sign in</button>
    </>}
    <small>{mode === 'signup' ? 'Use a unique password with at least 14 characters.' : mode === 'reset' ? canResetPassword ? 'The server recovery key is configured by the administrator.' : 'Ask your administrator to enable password recovery.' : 'Employee accounts are created by the company administrator.'}</small>
  </form></main>;
}
function VerificationPrompt({ onDismiss, onOpenSettings }) {
  const { user, emailConfigured, resendVerification } = useS(); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const needsEmailSetup = emailConfigured === false;
  const resend = async () => {
    setBusy(true); setError('');
    try {
      const result = await resendVerification();
      if (result.sent) toast.success('Link sent. Open your inbox and click Verify email.');
      else toast.success('This email address is already verified.');
    } catch (failure) { setError(failure.message || 'Could not send a verification email.'); }
    finally { setBusy(false); }
  };
  return <div className="verify-scrim"><section className="verify-card" role="dialog" aria-modal="true" aria-labelledby="verify-title">
    <div className="verify-icon"><Mail size={21} /></div><button className="x" aria-label="Dismiss verification reminder" onClick={onDismiss}><X size={16} /></button>
    <h2 id="verify-title">Confirm your email</h2>
    <p>{needsEmailSetup
      ? user?.role === 'admin' ? 'Email delivery needs to be set up once. After that, we can send a confirmation link to your inbox.' : 'Email confirmation is not ready yet. You can keep using the app; ask your administrator to finish the one-time email setup.'
      : <>We’ll send a link to <b>{user?.email}</b>. Open the message and click <b>Verify email</b>. You can keep using the app while you wait.</>}</p>
    {error && <div className="auth-error" role="alert">{error}</div>}
    {needsEmailSetup && user?.role === 'admin' && <button className="btn dark" onClick={() => { onDismiss(); onOpenSettings(); }}>Set up email delivery</button>}
    {!needsEmailSetup && <button className="btn dark" disabled={busy} onClick={resend}>{busy ? 'Sending…' : 'Send me a verification link'}</button>}
    <button className="btn" onClick={onDismiss}>Continue without verifying</button>
  </section></div>;
}
function OnboardingTour({ user, enabled, restartKey }) {
  const steps = useMemo(() => [
    { target: 'folders', title: 'Organize your workspace', text: 'Create folders and subfolders to keep important records easy to find.' },
    { target: 'search', title: 'Find documents quickly', text: 'Search matches document names across your workspace.' },
    { target: 'upload', title: 'Add your documents', text: 'Upload files directly or drop them into a folder. You can choose where each file is stored.' },
    { target: 'auto-file', title: 'Auto-file by type', text: 'Mkpochi Integrated can sort documents into category folders based on their names.' },
    { target: 'documents', title: 'Review and download', text: 'Select a document to see its details. Shared documents show only the actions your admin allows.' },
    ...(user?.role === 'admin' && user.emailVerified ? [{ target: 'sharing', title: 'Manage user access', text: 'Assign view and download access to specific folders or documents. Folder grants include their contents.' }] : [])
  ], [user?.role, user?.emailVerified]);
  const [active, setActive] = useState(false); const [step, setStep] = useState(0); const [rect, setRect] = useState(null);
  const storageKey = `guardvault-onboarding-v1-${user?.id || 'legacy'}`;
  useEffect(() => {
    if (!enabled) { setActive(false); return; }
    if (restartKey) { setStep(0); setActive(true); return; }
    try { if (!localStorage.getItem(storageKey)) { setStep(0); setActive(true); } }
    catch { setStep(0); setActive(true); }
  }, [enabled, restartKey, storageKey]);
  useEffect(() => {
    if (!active) return;
    const update = () => {
      const target = document.querySelector(`[data-tour="${steps[step]?.target}"]`);
      if (!target) { setRect(null); return; }
      const bounds = target.getBoundingClientRect();
      setRect({ top: bounds.top, left: bounds.left, width: bounds.width, height: bounds.height, bottom: bounds.bottom });
    };
    const frame = requestAnimationFrame(update);
    window.addEventListener('resize', update); window.addEventListener('scroll', update, true);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('resize', update); window.removeEventListener('scroll', update, true); };
  }, [active, step, steps]);
  if (!active || !enabled || !steps[step]) return null;
  const finish = () => {
    try { localStorage.setItem(storageKey, 'done'); } catch { /* Continue without persisted browser storage. */ }
    setActive(false);
  };
  const next = () => step === steps.length - 1 ? finish() : setStep(value => value + 1);
  const cardWidth = Math.min(360, window.innerWidth - 32), cardHeight = 210;
  const left = rect ? Math.max(16, Math.min(rect.left, window.innerWidth - cardWidth - 16)) : Math.max(16, (window.innerWidth - cardWidth) / 2);
  const top = rect ? (rect.bottom + cardHeight + 20 <= window.innerHeight ? rect.bottom + 14 : Math.max(16, rect.top - cardHeight - 14)) : Math.max(16, (window.innerHeight - cardHeight) / 2);
  return <>
    {rect && <div className="tour-outline" style={{ top: rect.top - 7, left: rect.left - 7, width: rect.width + 14, height: rect.height + 14 }} />}
    <svg className="tour-dimmer" aria-hidden="true"><defs><mask id="guardvault-tour-mask"><rect width="100%" height="100%" fill="white" />{rect && <rect x={rect.left - 8} y={rect.top - 8} width={rect.width + 16} height={rect.height + 16} rx="12" fill="black" />}</mask></defs><rect width="100%" height="100%" fill="rgba(17, 22, 32, .68)" mask="url(#guardvault-tour-mask)" /></svg>
    <section className="tour-card" style={{ top, left, width: cardWidth }} role="dialog" aria-modal="true" aria-labelledby="tour-title">
      <div className="tour-progress">GUIDE · {step + 1} OF {steps.length}</div><h2 id="tour-title">{steps[step].title}</h2><p>{steps[step].text}</p>
      <div className="tour-actions"><button className="btn" onClick={finish}>Skip tour</button><button className="btn dark" onClick={next}>{step === steps.length - 1 ? 'Finish' : 'Next'}</button></div>
    </section>
  </>;
}
function UsersPage({ user, onOpenSettings }) {
  const { adminUsers, loadAdminUsers, openAccess, companies, loadAdminCompanies, createAdminUser, removeAdminUser, setUserCompany, setUserCompanyRole } = useS();
  const [loading, setLoading] = useState(true); const [error, setError] = useState(''); const [saving, setSaving] = useState(false);
  const [name, setName] = useState(''); const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [passwordVisible, setPasswordVisible] = useState(false); const [companyId, setCompanyId] = useState(user?.companyId || ''); const [createdCredentials, setCreatedCredentials] = useState(null);
  const [roleDrafts, setRoleDrafts] = useState({}); const [userToRemove, setUserToRemove] = useState(null); const [removingUserId, setRemovingUserId] = useState('');
  const isAdmin = user?.role === 'admin';
  const isCompanyAdmin = isAdmin || user?.companyRoles?.some(assignment => assignment.role === 'admin');
  const canManageUsers = isAdmin || user?.companyRoles?.some(assignment => ['admin', 'manager'].includes(assignment.role));
  useEffect(() => {
    if (!canManageUsers || !user?.emailVerified) { setLoading(false); return; }
    let active = true;
    Promise.all([loadAdminUsers(), ...(isCompanyAdmin ? [loadAdminCompanies()] : [])]).catch(failure => { if (active) setError(failure.message || 'Could not load company accounts.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [canManageUsers, isCompanyAdmin, loadAdminCompanies, loadAdminUsers, user?.emailVerified]);
  useEffect(() => { if (!companyId && companies.length) setCompanyId(user?.companyId || companies[0].id); }, [companies, companyId, user?.companyId]);
  const openUserAccess = userId => openAccess(userId).catch(failure => toast.error(failure.message || 'Could not load user access'));
  const roleDraftFor = member => roleDrafts[member.id] || {
    companyId: companies.some(company => company.id === member.companyId) ? member.companyId : companies[0]?.id || '',
    role: member.companyRoles?.find(assignment => assignment.companyId === (companies.some(company => company.id === member.companyId) ? member.companyId : companies[0]?.id))?.role || 'staff'
  };
  const saveCompanyRole = async member => {
    const draft = roleDraftFor(member);
    try { await setUserCompanyRole(member.id, draft.companyId, draft.role); toast.success(`${member.name} company role updated`); }
    catch (failure) { toast.error(failure.message || 'Could not update company role'); }
  };
  const createEmployee = async event => {
    event.preventDefault(); setSaving(true); setError(''); setCreatedCredentials(null);
    try {
      const result = await createAdminUser({ name: name.trim(), email: email.trim(), companyId, ...(password ? { password } : {}) });
      setCreatedCredentials({ email: result.user.email, password: result.temporaryPassword || password });
      setName(''); setEmail(''); setPassword(''); setPasswordVisible(false);
      toast.success('Employee account created');
      if (!result.verificationSent) toast.info('The account is active, but its verification email could not be delivered.');
    } catch (failure) { setError(failure.message || 'Could not create employee account'); }
    finally { setSaving(false); }
  };
  const changeCompany = async (member, nextCompanyId) => {
    if (member.companyId === nextCompanyId) return;
    try { await setUserCompany(member.id, nextCompanyId); toast.success(`${member.name} reassigned to ${companies.find(company => company.id === nextCompanyId)?.name || 'company'}`); }
    catch (failure) { toast.error(failure.message || 'Could not reassign employee'); }
  };
  const canRemoveMember = member => isAdmin || isCompanyAdmin && !member.companyRoles?.length && !member.managerOf?.length;
  const removeEmployee = async close => {
    if (!userToRemove || removingUserId) return;
    const member = userToRemove;
    setRemovingUserId(member.id);
    try { await removeAdminUser(member.id); setUserToRemove(null); close(); toast.success(`${member.name} removed; their company documents were kept.`); }
    catch (failure) { toast.error(failure.message || 'Could not remove employee'); }
    finally { setRemovingUserId(''); }
  };
  const copyCredentials = async () => {
    if (!createdCredentials) return;
    try { await navigator.clipboard.writeText(`Email: ${createdCredentials.email}\nInitial password: ${createdCredentials.password}`); toast.success('Login details copied'); }
    catch { toast.error('Clipboard access is unavailable; copy the details manually'); }
  };
  if (!canManageUsers) return <main className="main admin-main">
    <div className="top admin-top"><div><div className="crumb">Workspace <ChevronRight size={12} /> Users</div><h1>Users</h1></div></div>
    <p className="section-intro">{user ? `You belong to ${user.companyName || 'your assigned company'}. Company documents are isolated from other companies.` : 'This password-only legacy vault is not associated with a personal user account.'}</p>
    <section className="panel member-panel"><div className="member-panel-head"><div><h2>{user ? 'Your account' : 'Legacy vault'}</h2><p>Your sign-in identity and workspace permissions.</p></div></div>
      <article className="member-row"><div className="member-avatar"><Users size={17} /></div><div className="member-meta"><b>{user?.name || 'Legacy vault'}</b><span>{user?.email || 'Password-only sign-in'}</span></div>
        {user && <span className={'member-status' + (user.emailVerified ? ' verified' : '')}>{user.emailVerified ? 'Email verified' : 'Needs verification'}</span>}
        <span className="member-role">{!user ? 'Vault account' : user.role === 'admin' ? 'Platform administrator' : user.companyRoles?.some(assignment => assignment.role === 'admin') ? 'Company administrator' : user.companyRoles?.some(assignment => assignment.role === 'manager') || user.managerOf?.length ? 'Company manager' : 'Staff'}</span>
        {user?.companyName && <span className="member-company">{user.companyName}</span>}
      </article>
    </section>
    {user?.companyRoles?.some(assignment => ['admin', 'manager'].includes(assignment.role)) && <p className="settings-note manager-note">As a company manager or administrator, you can review employees and manage permissions within your assigned company only.</p>}
  </main>;
  const verifiedCount = adminUsers.filter(member => member.emailVerified).length;
  const refreshUsers = () => { setLoading(true); setError(''); Promise.all([loadAdminUsers(), ...(isCompanyAdmin ? [loadAdminCompanies()] : [])]).catch(failure => setError(failure.message || 'Could not load company accounts.')).finally(() => setLoading(false)); };
  return <><main className="main admin-main">
    <div className="top admin-top"><div><div className="crumb">Workspace <ChevronRight size={12} /> Users</div><h1>Users</h1></div>{user?.emailVerified && <button className="btn" onClick={refreshUsers}>Refresh users</button>}</div>
    <p className="section-intro">{isAdmin ? 'Create employee sign-in details, assign company roles, and grant document access across the company structure.' : `Review employees in ${user.companyName || 'your company'} and set their folder and document permissions.`}</p>
    {!user?.emailVerified ? <section className="panel users-setup"><h2>Verify your email</h2><p>Verify your email address before viewing employees or changing company permissions.</p><button className="btn dark" onClick={onOpenSettings}>Open Settings</button></section> : <>
    <div className="member-stats"><div className="panel member-stat"><span>Employees</span><b>{adminUsers.length}</b><small>{isAdmin ? 'Accounts across managed companies' : 'Accounts in your company'}</small></div><div className="panel member-stat"><span>Verified emails</span><b>{verifiedCount}</b><small>Ready to use assigned access</small></div>{isAdmin && <div className="panel member-stat"><span>Companies</span><b>{companies.length}</b><small>Main company and subsidiaries</small></div>}</div>
    {error && <div className="auth-error" role="alert">{error}</div>}
    {isAdmin && <section className="panel member-panel employee-create-panel"><div className="member-panel-head"><div><h2>Create employee login</h2><p>Set a password with at least 6 characters or leave it blank to generate a one-time initial password.</p></div></div>
      <form className="employee-create-form" onSubmit={createEmployee}>
        <label>Employee name<input required maxLength={120} value={name} onChange={event => setName(event.target.value)} autoComplete="name" /></label>
        <label>Employee email<input required type="email" maxLength={254} value={email} onChange={event => setEmail(event.target.value)} autoComplete="email" /></label>
        <label>Company<select required value={companyId} onChange={event => setCompanyId(event.target.value)}>{companies.map(company => <option key={company.id} value={company.id}>{company.name}</option>)}</select></label>
        <label>Initial password <div className="employee-password-field"><input type={passwordVisible ? 'text' : 'password'} minLength={6} maxLength={1024} value={password} onChange={event => setPassword(event.target.value)} autoComplete="new-password" placeholder="Leave blank to generate securely" /><button className="employee-password-toggle" type="button" aria-label={passwordVisible ? 'Hide password' : 'Show password'} aria-pressed={passwordVisible} onClick={() => setPasswordVisible(visible => !visible)}>{passwordVisible ? <EyeOff size={17} /> : <Eye size={17} />}</button></div></label>
        <button className="btn dark" type="submit" disabled={saving || !companies.length}>{saving ? 'Creating account…' : 'Create employee account'}</button>
      </form>
      {createdCredentials && <div className="employee-credentials" role="status"><div><b>Share these login details securely</b><span>Email: {createdCredentials.email}</span><span>Initial password: <code>{createdCredentials.password}</code></span><small>This password is shown only in this confirmation. Email verification may still be required.</small></div><button className="btn" type="button" onClick={copyCredentials}>Copy details</button></div>}
    </section>}
    <section className="panel member-panel"><div className="member-panel-head"><div><h2>Company employees</h2><p>Employees and documents are confined to their assigned company.</p></div><span>{adminUsers.length} {adminUsers.length === 1 ? 'employee' : 'employees'}</span></div>
      {loading ? <p className="mute pad">Loading users…</p> : error ? <div className="auth-error" role="alert">{error}</div> : adminUsers.length ? <div className="member-list">{adminUsers.map(member => <article className="member-row" key={member.id}>
        <div className="member-avatar"><Users size={17} /></div><div className="member-meta"><b>{member.name}</b><span>{member.email}</span></div>
        <span className={'member-status' + (member.emailVerified ? ' verified' : '')}>{member.emailVerified ? 'Email verified' : 'Needs verification'}</span>
        <span className="member-role">{member.role === 'admin' ? 'Platform administrator' : ({ admin: 'Company administrator', manager: 'Company manager', staff: 'Employee' }[member.companyRoles?.find(assignment => assignment.companyId === member.companyId)?.role || 'staff'])}</span>
        {isAdmin ? <label className="member-company-select">Assigned company<select aria-label={`Company for ${member.name}`} value={member.companyId || ''} onChange={event => changeCompany(member, event.target.value)}>{companies.map(company => <option key={company.id} value={company.id}>{company.name}</option>)}</select></label> : <span className="member-company">{member.companyName}</span>}
        {member.role === 'staff' && <div className="member-actions">
          {isCompanyAdmin && <><label className="member-company-select">Role company<select aria-label={`Role company for ${member.name}`} value={roleDraftFor(member).companyId} onChange={event => setRoleDrafts(current => ({ ...current, [member.id]: { ...roleDraftFor(member), companyId: event.target.value, role: member.companyRoles?.find(assignment => assignment.companyId === event.target.value)?.role || 'staff' } }))}>{companies.map(company => <option key={company.id} value={company.id}>{company.name}</option>)}</select></label><label className="member-company-select">Role<select aria-label={`Role for ${member.name}`} value={roleDraftFor(member).role} onChange={event => setRoleDrafts(current => ({ ...current, [member.id]: { ...roleDraftFor(member), role: event.target.value } }))}><option value="staff">Employee</option><option value="manager">Manager</option><option value="admin" disabled={!isAdmin}>Company administrator</option></select></label><button className="btn" disabled={!member.emailVerified || !roleDraftFor(member).companyId || !isAdmin && roleDraftFor(member).role === 'admin'} title={!member.emailVerified ? 'The employee must verify their email first' : !isAdmin && roleDraftFor(member).role === 'admin' ? 'Only the platform administrator can appoint company administrators' : undefined} onClick={() => saveCompanyRole(member)}>Save role</button></>}
          <button className="btn" title="Choose which folders and documents this employee can view or download" onClick={() => openUserAccess(member.id)}>Permissions</button>
          {canRemoveMember(member) && <button className="btn danger member-remove-btn" aria-label={`Remove ${member.name}`} title="Remove employee" onClick={() => setUserToRemove(member)}><Trash2 size={14} />Remove</button>}
        </div>}
      </article>)}</div> : <p className="mute pad">No employees have been created yet. Create an employee login above to get started.</p>}
    </section>
    </>}
  </main>{userToRemove && <ConfirmModal title={`Remove ${userToRemove.name}?`} message="This employee will be signed out, blocked from signing in, and removed from the active employee list. Their company documents will be kept for company records. Company administrators can remove regular employees; only the platform administrator can remove company managers or administrators." confirmLabel={removingUserId === userToRemove.id ? 'Removing…' : 'Remove employee'} busy={removingUserId === userToRemove.id} onClose={() => setUserToRemove(null)} onConfirm={removeEmployee} />}</>;
}
function CompanyPage({ user, files, folders, onOpenUsers, onOpenSettings, onOpenDocs }) {
  const { adminUsers, loadAdminUsers, companies, loadAdminCompanies, addCompany, patchCompany, delCompany } = useS();
  const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const [companyName, setCompanyName] = useState(''); const [parentId, setParentId] = useState(user?.companyId || ''); const [savingCompany, setSavingCompany] = useState(false);
  const [editingCompanyId, setEditingCompanyId] = useState(''); const [editingCompanyName, setEditingCompanyName] = useState(''); const [companyToDelete, setCompanyToDelete] = useState(null);
  const isAdmin = user?.role === 'admin';
  const isCompanyAdmin = isAdmin || user?.companyRoles?.some(assignment => assignment.role === 'admin');
  useEffect(() => {
    if (!isCompanyAdmin || !user?.emailVerified) { setLoading(false); return; }
    let active = true;
    Promise.all([loadAdminUsers(), loadAdminCompanies()]).catch(failure => { if (active) setError(failure.message || 'Could not load company information.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [isCompanyAdmin, loadAdminCompanies, loadAdminUsers, user?.emailVerified]);
  useEffect(() => { if (!parentId && companies.length) setParentId(user?.companyId || companies[0].id); }, [companies, parentId, user?.companyId]);
  const refreshCompany = () => { setLoading(true); setError(''); Promise.all([loadAdminUsers(), loadAdminCompanies()]).catch(failure => setError(failure.message || 'Could not refresh company information.')).finally(() => setLoading(false)); };
  const createSubcompany = async event => {
    event.preventDefault(); setSavingCompany(true); setError('');
    try { await addCompany(companyName.trim(), parentId); setCompanyName(''); toast.success('Subcompany created'); }
    catch (failure) { setError(failure.message || 'Could not create subcompany'); }
    finally { setSavingCompany(false); }
  };
  const editCompany = company => { setEditingCompanyId(company.id); setEditingCompanyName(company.name); };
  const saveCompanyName = async event => {
    event.preventDefault();
    try { await patchCompany(editingCompanyId, { name: editingCompanyName.trim() }); setEditingCompanyId(''); toast.success('Company name updated'); }
    catch (failure) { toast.error(failure.message || 'Could not update company name'); }
  };
  const removeCompany = async close => {
    if (!companyToDelete) return;
    try { await delCompany(companyToDelete.id); setCompanyToDelete(null); close(); toast.success('Company deleted'); }
    catch (failure) { toast.error(failure.message || 'Could not delete company'); }
  };
  const renderCompanies = (parent, depth = 0) => companies.filter(company => (company.parentId || null) === parent).map(company => <div key={company.id}>
    <article className="company-tree-row" style={{ paddingLeft: 14 + depth * 22 }}><div className="member-avatar"><Building2 size={16} /></div>{isAdmin && editingCompanyId === company.id ? <form className="company-rename-form" onSubmit={saveCompanyName}><input autoFocus aria-label="Company name" required maxLength={120} value={editingCompanyName} onChange={event => setEditingCompanyName(event.target.value)} /><button className="btn dark" type="submit">Save</button><button className="btn" type="button" onClick={() => setEditingCompanyId('')}>Cancel</button></form> : <div className="member-meta"><b>{company.name}</b><span>{company.parentId ? 'Subsidiary company' : 'Main company'}</span></div>}<span className="member-role">{company.employeeCount} {company.employeeCount === 1 ? 'employee' : 'employees'}</span>{isAdmin && <div className="company-tree-actions"><button className="ib" type="button" aria-label={`Rename ${company.name}`} onClick={() => editCompany(company)}><Pencil size={14} /></button><button className="ib" type="button" aria-label={`Delete ${company.name}`} disabled={!company.parentId} title={!company.parentId ? 'The main company cannot be deleted' : undefined} onClick={() => setCompanyToDelete(company)}><Trash2 size={14} /></button></div>}</article>
    {isAdmin && renderCompanies(company.id, depth + 1)}
  </div>);
  const renderCompanyFolder = (folder, companyFolders, companyFiles) => {
    const directFiles = companyFiles.filter(file => file.folder === folder.id);
    const childFolders = companyFolders.filter(child => child.parent === folder.id);
    return <div className="company-resource-folder" key={folder.id}>
      <button className="company-resource-link" type="button" onClick={() => onOpenDocs(folder.id)}><FolderPlus size={15} /><span><b>{folder.name}</b><small>{directFiles.length} documents · {childFolders.length} subfolders</small></span>{folder.passwordProtected && <LockKeyhole size={14} />}</button>
      {directFiles.map(file => <button className="company-resource-file" type="button" key={file.id} onClick={() => onOpenDocs(file.folder || 'root', file.id)}><File size={14} /><span>{file.name}</span></button>)}
      {childFolders.map(child => renderCompanyFolder(child, companyFolders, companyFiles))}
    </div>;
  };
  const verifiedCount = adminUsers.filter(member => member.emailVerified).length + (user?.emailVerified ? 1 : 0);
  const managerCount = adminUsers.filter(member => member.companyRoles?.some(assignment => assignment.role === 'manager')).length;
  const sharedCount = files.filter(file => file.shared).length;
  return <main className="main admin-main company-main">
    <div className="top admin-top"><div><div className="crumb">Workspace <ChevronRight size={12} /> Company</div><h1>Company</h1></div>{isCompanyAdmin && user?.emailVerified && <button className="btn" onClick={refreshCompany}>Refresh overview</button>}</div>
    <p className="section-intro">Manage the Mkpochi Integrated company hierarchy. Employees and their documents are assigned to a single company and isolated from other subsidiaries.</p>
    {isCompanyAdmin ? <>
      <section className="panel member-panel company-workspace-panel"><div className="member-panel-head"><div><h2>{isAdmin ? 'Main company' : 'Company administrator'}</h2><p>{isAdmin ? 'Top-level company and owner of the subsidiary structure.' : `Administrator access for ${user.companyName || 'your assigned companies'}.`}</p></div><span>{isAdmin ? 'Platform administrator' : 'Company administrator'}</span></div>
        <article className="member-row"><div className="member-avatar"><Building2 size={17} /></div><div className="member-meta"><b>{user.name}</b><span>{user.email}</span></div><span className={'member-status' + (user.emailVerified ? ' verified' : '')}>{user.emailVerified ? 'Email verified' : 'Needs verification'}</span><span className="member-role">{isAdmin ? 'Platform administrator' : 'Company administrator'}</span></article>
        <div className="settings-actions"><button className="btn" onClick={onOpenUsers}><Users size={15} />Manage users and access</button><button className="btn" onClick={onOpenDocs}><Home size={15} />Open company documents</button></div>
      </section>
      {!user.emailVerified ? <section className="panel users-setup"><h2>Verify your administrator email</h2><p>Verify your email address before reviewing company members and access assignments.</p><button className="btn dark" onClick={onOpenSettings}>Open Settings</button></section> : <>
        <div className="member-stats company-stats"><div className="panel member-stat"><span>Employees</span><b>{adminUsers.length}</b><small>{isAdmin ? 'Created and assigned by the administrator' : 'Visible in your administered companies'}</small></div><div className="panel member-stat"><span>Verified emails</span><b>{verifiedCount}</b><small>Accounts with verified email addresses</small></div><div className="panel member-stat"><span>Companies</span><b>{companies.length}</b><small>{isAdmin ? 'Main company and subsidiaries' : 'Companies you administer'}</small></div></div>
        <section className="panel member-panel company-hierarchy"><div className="member-panel-head"><div><h2>{isAdmin ? 'Company hierarchy' : 'Companies you administer'}</h2><p>{isAdmin ? 'Subcompanies are isolated from one another unless access is explicitly assigned.' : 'Your administrator role is limited to these companies.'}</p></div><span>{companies.length} {companies.length === 1 ? 'company' : 'companies'}</span></div>
          {loading ? <p className="mute pad">Loading company information…</p> : error ? <div className="auth-error company-error" role="alert">{error}</div> : <div className="company-tree">{isAdmin ? renderCompanies(null) : companies.map(company => <article className="company-tree-row" key={company.id}><div className="member-avatar"><Building2 size={16} /></div><div className="member-meta"><b>{company.name}</b><span>{company.parentId ? 'Subsidiary company' : 'Main company'}</span></div><span className="member-role">{company.employeeCount} {company.employeeCount === 1 ? 'employee' : 'employees'}</span></article>)}</div>}
          {isAdmin && <form className="company-create-form" onSubmit={createSubcompany}><h3>Add a subsidiary</h3><label>Subcompany name<input required maxLength={120} value={companyName} onChange={event => setCompanyName(event.target.value)} placeholder="e.g. Mkpochi Logistics" /></label><label>Parent company<select value={parentId} onChange={event => setParentId(event.target.value)}>{companies.map(company => <option key={company.id} value={company.id}>{company.name}</option>)}</select></label><button className="btn dark" disabled={savingCompany || !companies.length}>{savingCompany ? 'Creating…' : 'Create subcompany'}</button></form>}
        </section>
        <section className="panel member-panel company-resource-panel"><div className="member-panel-head"><div><h2>Company folders and documents</h2><p>Browse each company’s folders and its documents in one organized view.</p></div></div>
          {loading ? <p className="mute pad">Loading company documents…</p> : error ? <div className="auth-error company-error" role="alert">{error}</div> : <div className="company-groups">{companies.map(company => {
            const companyFolders = folders.filter(folder => folder.companyId === company.id);
            const companyFiles = files.filter(file => file.companyId === company.id);
            const rootFolders = companyFolders.filter(folder => folder.parent === 'root');
            const rootFiles = companyFiles.filter(file => file.folder === 'root');
            return <details className="company-resource-group" key={company.id}>
              <summary><Building2 size={16} /><span><b>{company.name}</b><small>{rootFolders.length} top-level folders · {companyFiles.length} documents</small></span><ChevronRight size={15} /></summary>
              <div className="company-resource-content">
                {rootFiles.map(file => <button className="company-resource-file" type="button" key={file.id} onClick={() => onOpenDocs('root', file.id)}><File size={14} /><span>{file.name}</span></button>)}
                {rootFolders.map(folder => renderCompanyFolder(folder, companyFolders, companyFiles))}
                {!rootFiles.length && !rootFolders.length && <p className="mute">No folders or documents assigned to this company yet.</p>}
              </div>
            </details>;
          })}</div>}
        </section>
      </>}
    </> : <>
      <section className="panel member-panel"><div className="member-panel-head"><div><h2>Company access</h2><p>Your administrator controls access to company documents.</p></div></div>
        <article className="member-row"><div className="member-avatar"><Building2 size={17} /></div><div className="member-meta"><b>{user?.name || 'Account'}</b><span>{user?.email || 'Password-only sign-in'}</span></div>{user && <span className={'member-status' + (user.emailVerified ? ' verified' : '')}>{user.emailVerified ? 'Email verified' : 'Needs verification'}</span>}<span className="member-role">{user?.companyRoles?.some(assignment => assignment.role === 'admin') ? 'Company administrator' : user?.companyRoles?.some(assignment => assignment.role === 'manager') || user?.managerOf?.length ? 'Company manager' : user ? 'Staff member' : 'Vault account'}</span><span className="member-company">{user?.companyName || 'No company assigned'}</span></article>
        {user?.companyRoles?.some(assignment => ['admin', 'manager'].includes(assignment.role)) && <p className="settings-note manager-note">Your company role provides management access only for the companies listed in your assignments.</p>}
      </section>
      <div className="member-stats company-stats"><div className="panel member-stat"><span>Shared documents</span><b>{sharedCount}</b><small>Visible in your Docs workspace</small></div><div className="panel member-stat"><span>Manager assignments</span><b>{user?.managerOf?.length || 0}</b><small>Company workspaces you help manage</small></div></div>
      <section className="panel company-next"><h2>Need access to another document?</h2><p>Ask your company administrator to share the required folder or document with your account.</p><button className="btn dark" onClick={onOpenDocs}><Home size={15} />Browse shared documents</button></section>
    </>}
    {companyToDelete && <ConfirmModal title={`Delete ${companyToDelete.name}?`} message="A company can only be deleted after all employees and child companies have been reassigned or removed." confirmLabel="Delete company" onClose={() => setCompanyToDelete(null)} onConfirm={removeCompany} />}
  </main>;
}
function SettingsPage({ onOpenUsers, onRestartTour, openCategories, user }) {
  const { view, setV, sort, setSort, folderSort, setFolderSort, theme, setWorkspaceTheme } = useS();
  const isAdmin = user?.role === 'admin';
  return <main className="main admin-main settings-main">
    <div className="top admin-top"><div><div className="crumb">Workspace <ChevronRight size={12} /> Settings</div><h1>Settings</h1></div></div>
    <p className="section-intro">Personalize the appearance and document browsing preferences. These settings are saved in this browser.</p>
    <section className="panel settings-panel"><div className="settings-panel-head"><div><h2>Appearance</h2><p>Choose a color theme for your workspace.</p></div></div>
      <div className="theme-options" role="radiogroup" aria-label="Color theme">
        {[['light', 'Light'], ['sepia', 'Sepia'], ['dim', 'Dim'], ['dark', 'Dark'], ['navy', 'Navy'], ['mindfulness', 'Mindfulness']].map(([value, label]) => <label key={value} className={'theme-option' + (theme === value ? ' active' : '')}>
          <input className="theme-radio" type="radio" name="workspace-theme" value={value} checked={theme === value} onChange={() => setWorkspaceTheme(value)} />
          <span className={'theme-preview ' + value} aria-hidden="true"><i /><i /><i /><i /></span><b>{label}</b>
        </label>)}
      </div>
    </section>
    <section className="panel settings-panel"><div className="settings-panel-head"><div><h2>Document browsing</h2><p>Choose your default layout and sorting preferences.</p></div></div>
      <div className="settings-fields">
        <label>Default document view<select value={view} onChange={event => setV(event.target.value)}><option value="grid">Grid</option><option value="list">List</option><option value="free">Freeform</option></select><small>Used when you open the workspace.</small></label>
        <label>Sort documents by<select value={sort} onChange={event => setSort(event.target.value)}><option value="name">Name</option><option value="type">Type</option><option value="date">Newest first</option><option value="size">File size</option></select><small>Controls the order in document lists.</small></label>
        <label>Sort folders by<select value={folderSort} onChange={event => setFolderSort(event.target.value)}><option value="name">Name</option><option value="date">Newest first</option></select><small>Controls the folder list order.</small></label>
      </div>
    </section>
    <section className="panel settings-panel"><div className="settings-panel-head"><div><h2>Workspace tools</h2><p>Manage onboarding, your categories, and company access.</p></div></div>
      <div className="settings-actions"><button className="btn" onClick={onRestartTour}><CircleHelp size={15} />Restart interactive tour</button><button className="btn" onClick={openCategories}><FolderPlus size={15} />Manage categories</button>{isAdmin && <button className="btn" onClick={onOpenUsers}><Users size={15} />Manage users and access</button>}</div>
      {!isAdmin && <p className="settings-note">You can create and organize your own categories here. Company-wide user and document access is managed by an administrator.</p>}
    </section>
    {isAdmin && <EmailSettingsPanel />}
  </main>;
}
export default function App() {
  const { load, syncState, setConnectionStatus, verifyEmail, folders, files, categories, companies, loadAdminCompanies, cur, go, view, setV, sort, setSort, folderSort, setFolderSort, q, setQ, autoSort, queue, modal, pending, openFolder, openCategories, user, theme, authenticated, authLoading, authError, networkOnline, apiUnavailable } = useS();
  const [section, setSection] = useState('documents');
  const [filters, setFilters] = useState({ category: 'all', company: 'all', protection: 'all', from: '', to: '' });
  const [verificationDismissed, setVerificationDismissed] = useState(false); const [tourRestartKey, setTourRestartKey] = useState(0);
  const emailConfigured = useS(state => state.emailConfigured);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  useEffect(() => {
    const onOnline = () => { setConnectionStatus(true); void load(); };
    const onOffline = () => setConnectionStatus(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => { window.removeEventListener('online', onOnline); window.removeEventListener('offline', onOffline); };
  }, [load, setConnectionStatus]);
  useEffect(() => {
    if (user?.role === 'admin' && user.emailVerified) loadAdminCompanies().catch(error => toast.error(error.message || 'Could not load company names'));
  }, [loadAdminCompanies, user?.emailVerified, user?.role]);
  useEffect(() => { if (emailConfigured === true && user && !user.emailVerified) setVerificationDismissed(false); }, [emailConfigured, user]);
  useEffect(() => {
    const url = new URL(window.location.href), token = url.searchParams.get('verify');
    if (!token) { void load(); return; }
    url.searchParams.delete('verify'); window.history.replaceState({}, '', url.pathname + url.search + url.hash);
    verifyEmail(token).then(() => { toast.success('Your email address is verified.'); setVerificationDismissed(true); void load(); })
      .catch(error => { toast.error(error.message || 'Email verification failed.'); void load(); });
  }, []);
  useEffect(() => {
    if (!authenticated) return undefined;
    const stream = new EventSource('/api/sync/events');
    let syncTimer;
    const sync = () => {
      if (document.visibilityState === 'hidden') return;
      window.clearTimeout(syncTimer);
      syncTimer = window.setTimeout(() => { void syncState(); }, 150);
    };
    stream.addEventListener('ready', sync);
    stream.addEventListener('state-changed', sync);
    const onVisibilityChange = () => { if (document.visibilityState === 'visible') sync(); };
    document.addEventListener('visibilitychange', onVisibilityChange);
    const poll = window.setInterval(sync, 30_000);
    return () => {
      window.clearInterval(poll);
      window.clearTimeout(syncTimer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      stream.close();
    };
  }, [authenticated, syncState]);
  const cf = folders.find(f => f.id === cur);
  const needsVerification = !!user && !user.emailVerified && !verificationDismissed;
  const isAdmin = user?.role === 'admin';
  const companyName = id => companies.find(company => company.id === id)?.name || '';
  const folderPath = id => {
    const names = [];
    let folder = folders.find(item => item.id === id);
    while (folder) { names.unshift(folder.name); folder = folders.find(item => item.id === folder.parent); }
    return names.join(' ');
  };
  const isPasswordProtected = resource => {
    if (resource.passwordProtected) return true;
    let folderId = resource.folder || (resource.parent !== undefined ? resource.id : null);
    while (folderId && folderId !== 'root') {
      const folder = folders.find(item => item.id === folderId);
      if (!folder) break;
      if (folder.passwordProtected) return true;
      folderId = folder.parent;
    }
    return false;
  };
  const matchesFilters = resource => {
    const name = String(resource.name || '').toLowerCase();
    const category = categoryName(resource.type, categories).toLowerCase();
    const company = companyName(resource.companyId).toLowerCase();
    const parentNames = folderPath(resource.folder || resource.id).toLowerCase();
    const queryMatch = !q.trim() || `${name} ${category} ${resource.type || ''} ${company} ${parentNames}`.toLowerCase().includes(q.trim().toLowerCase());
    const categoryMatch = filters.category === 'all' || resource.type === filters.category;
    const companyMatch = !isAdmin || filters.company === 'all' || (filters.company === 'unassigned' ? !resource.companyId : resource.companyId === filters.company);
    const protectedResource = isPasswordProtected(resource);
    const protectionMatch = filters.protection === 'all' || (filters.protection === 'protected' ? protectedResource : !protectedResource);
    const created = dateKey(resource.created);
    const fromMatch = !filters.from || created && created >= filters.from;
    const toMatch = !filters.to || created && created <= filters.to;
    return queryMatch && categoryMatch && companyMatch && protectionMatch && fromMatch && toMatch;
  };
  const list = useMemo(() => {
    const ids = new Set(subtree(folders, cur));
    return files.filter(f => (cur === 'root' || ids.has(f.folder)) && matchesFilters(f))
      .sort((a, b) => sort === 'size' ? b.size - a.size : sort === 'date' ? new Date(b.created) - new Date(a.created) : sort === 'type' ? a.type.localeCompare(b.type) || a.name.localeCompare(b.name) : a.name.localeCompare(b.name));
  }, [files, folders, cur, q, sort, filters, companies, categories]);
  const pie = categories.map(c => ({ name: c.name, t: c.id, color: c.color, v: files.filter(f => f.type === c.id).reduce((s, f) => s + f.size, 0) })).filter(x => x.v);
  const childFolders = sortFolders(kids(folders, cur), folderSort).filter(matchesFilters);
  const folderGroups = isAdmin ? groupByCompany(childFolders, companies) : [];
  const documentGroups = isAdmin ? groupByCompany(list, companies) : [];
  const activeFilterCount = (q.trim() ? 1 : 0) + (filters.category !== 'all' ? 1 : 0) + (isAdmin && filters.company !== 'all' ? 1 : 0) + (filters.protection !== 'all' ? 1 : 0) + (filters.from ? 1 : 0) + (filters.to ? 1 : 0);
  const clearFilters = () => { setQ(''); setFilters({ category: 'all', company: 'all', protection: 'all', from: '', to: '' }); };
  const crumbs = []; for (let f = cf; f; f = folders.find(x => x.id === f.parent)) crumbs.unshift(f);
  const pick = useRef();
  const navigate = next => { setSection(next); if (next === 'documents') go('root'); };
  const openCompanyDocs = (folderId = 'root', fileId) => {
    setSection('documents'); go(folderId || 'root'); if (fileId) useS.getState().select(fileId);
  };
  if (authLoading) return <main className="auth-screen"><p className="auth-loading">Checking secure session…</p></main>;
  if (!authenticated) return <AuthScreen error={authError} />;
  return <div className={'frame' + (section === 'documents' ? '' : ' admin-frame')}>
    {(!networkOnline || apiUnavailable) && <div className="offline-banner" role="status"><b>{networkOnline ? 'Workspace server unavailable' : 'Offline mode'}</b><span>The workspace loaded in this session remains available to view. Changes, downloads, email, and account management need a connection.</span></div>}
    <Sidebar section={section} onSectionChange={navigate} />
    {section === 'users' ? <UsersPage user={user} onOpenSettings={() => navigate('settings')} /> : section === 'company' ? <CompanyPage user={user} files={files} folders={folders} onOpenUsers={() => navigate('users')} onOpenSettings={() => navigate('settings')} onOpenDocs={openCompanyDocs} /> : section === 'email' ? <EmailPage user={user} onOpenSettings={() => navigate('settings')} /> : section === 'settings' ? <SettingsPage user={user} onOpenUsers={() => navigate('users')} onRestartTour={() => { navigate('documents'); setTourRestartKey(value => value + 1); }} openCategories={openCategories} /> : <main className="main" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (cf?.shared) toast.info('Shared folders are read-only'); else queue([...e.dataTransfer.files], cur); }}>
      <div className="top"><div><div className="crumb" onClick={() => go('root')}>Docs{crumbs.map(c => <span key={c.id} onClick={e => { e.stopPropagation(); go(c.id); }}> <ChevronRight size={12} /> {c.name}</span>)}</div><h1>{cf ? cf.name : 'Docs'}</h1>{user?.role === 'admin' && <p className="docs-company-hint">Company badges show which company each folder and document belongs to.</p>}</div>
        <label className="search" data-tour="search"><Search size={16} /><input placeholder="Search documents" value={q} onChange={e => setQ(e.target.value)} /></label></div>
      <details className="search-filters"><summary><SlidersHorizontal size={15} />Advanced search filters<span>{activeFilterCount} active</span></summary><div className="search-filter-grid">
        <label>Category<select value={filters.category} onChange={e => setFilters(value => ({ ...value, category: e.target.value }))}><option value="all">All categories</option>{categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
        {isAdmin && <label>Company<select value={filters.company} onChange={e => setFilters(value => ({ ...value, company: e.target.value }))}><option value="all">All companies</option>{companies.map(company => <option key={company.id} value={company.id}>{company.name}</option>)}<option value="unassigned">Unassigned</option></select></label>}
        <label>Folder or document access<select value={filters.protection} onChange={e => setFilters(value => ({ ...value, protection: e.target.value }))}><option value="all">Any protection</option><option value="protected">Password protected</option><option value="unprotected">Not password protected</option></select></label>
        <label>Created from<input type="date" value={filters.from} onChange={e => setFilters(value => ({ ...value, from: e.target.value }))} /></label>
        <label>Created to<input type="date" value={filters.to} onChange={e => setFilters(value => ({ ...value, to: e.target.value }))} /></label>
        <button className="btn search-filter-clear" type="button" onClick={clearFilters} disabled={!activeFilterCount}>Clear filters</button>
      </div></details>
      {childFolders.length > 0 && <div className="folder-sort"><span>{cf ? 'Subfolders' : 'Folders'} <small>{childFolders.length} shown</small></span><label>Sort by<select aria-label={cf ? 'Sort subfolders' : 'Sort folders'} value={folderSort} onChange={e => setFolderSort(e.target.value)}><option value="name">Name</option><option value="date">Date (newest)</option></select></label></div>}
      {isAdmin ? <div className="company-resource-groups">{folderGroups.map(group => <section className="company-resource-section" key={group.id}><CompanyDivider name={group.name} count={group.resources.length} resourceLabel="folders" /><div className="cards">{group.resources.map(f => <FolderCard key={f.id} f={f} count={files.filter(x => subtree(folders, f.id).includes(x.folder)).length} />)}</div></section>)}</div>
        : <div className="cards">{childFolders.map(f => <FolderCard key={f.id} f={f} count={files.filter(x => subtree(folders, f.id).includes(x.folder)).length} />)}</div>}
      {!childFolders.length && kids(folders, cur).length > 0 && <p className="mute">No folders match these filters.</p>}
      <section className="panel" data-tour="documents"><div className="bar">
        <div className="seg"><button className={view === 'grid' ? 'on' : ''} onClick={() => setV('grid')}><LayoutGrid size={14} />Grid</button><button className={view === 'list' ? 'on' : ''} onClick={() => setV('list')}><List size={14} />List</button><button className={view === 'free' ? 'on' : ''} onClick={() => setV('free')}><Move size={14} />Freeform</button></div>
        <select value={sort} onChange={e => setSort(e.target.value)}><option value="name">Sort: name</option><option value="type">Sort: type</option><option value="date">Sort: newest</option><option value="size">Sort: size</option></select>
        <button className="btn" data-tour="auto-file" onClick={async () => toast.success(`${await autoSort()} documents filed by type`)}><Wand2 size={14} />Auto-file by type</button>
        {!cf?.shared && <button className="btn" onClick={() => openFolder(cur)}><FolderPlus size={14} />{cf ? 'New subfolder' : 'New folder'}</button>}
        <InstallApp />
        {!cf?.shared && <button className="btn" data-tour="upload" onClick={() => pick.current.click()}><Upload size={14} />Upload</button>}<input ref={pick} type="file" multiple hidden onChange={e => { queue([...e.target.files], cur); e.target.value = ''; }} />
        {(user?.role === 'admin' || user?.companyRoles?.some(assignment => ['admin', 'manager'].includes(assignment.role))) && user.emailVerified && <button className="btn" data-tour="sharing" onClick={() => navigate('users')}><Users size={14} />Users</button>}
        <button className="btn tour-trigger" onClick={() => setTourRestartKey(value => value + 1)}><CircleHelp size={14} />Take a tour</button>
        {cf && <FolderActions f={cf} compact />}
      </div>
        {view === 'free' ? <Freeform list={list} /> : view === 'grid' ? isAdmin ? <div className="company-resource-groups">{documentGroups.map(group => <section className="company-resource-section" key={group.id}><CompanyDivider name={group.name} count={group.resources.length} resourceLabel="documents" /><div className="grid">{group.resources.map(f => <Card key={f.id} f={f} />)}</div></section>)}</div> : <div className="grid">{list.map(f => <Card key={f.id} f={f} />)}</div> :
          <table className="tbl"><tbody>{isAdmin ? documentGroups.flatMap(group => [<tr className="company-divider-row" key={`divider-${group.id}`}><td colSpan="5"><CompanyDivider name={group.name} count={group.resources.length} resourceLabel="documents" /></td></tr>, ...group.resources.map(f => <tr key={f.id} {...drag(f.id, !!f.shared)} onClick={() => useS.getState().select(f.id)}><td><span className="tbl-file-meta"><span className="tbl-file-name"><span style={{ color: categoryColor(f.type, categories) }}><Ico t={f.type} /></span>{f.name}</span><CompanyBadge companyId={f.companyId} /></span></td><td>{categoryName(f.type, categories)}</td><td>{fmt(f.size)}</td><td>{new Date(f.created).toLocaleDateString()}</td><td><FileActions f={f} /></td></tr>)]) : list.map(f => <tr key={f.id} {...drag(f.id, !!f.shared)} onClick={() => useS.getState().select(f.id)}><td><span className="tbl-file-meta"><span className="tbl-file-name"><span style={{ color: categoryColor(f.type, categories) }}><Ico t={f.type} /></span>{f.name}</span></span></td><td>{categoryName(f.type, categories)}</td><td>{fmt(f.size)}</td><td>{new Date(f.created).toLocaleDateString()}</td><td><FileActions f={f} /></td></tr>)}</tbody></table>}
        {!list.length && <p className="mute pad">No documents match these search filters. Adjust or clear the filters to see more results.</p>}
      </section>
      <section className="panel stor"><div className="stor-head"><h3>Storage by category</h3><button className="btn" onClick={openCategories}>Manage categories</button></div><div style={{ height: 190, width: 190 }}><ResponsiveContainer><PieChart><Pie data={pie} dataKey="v" innerRadius={55} outerRadius={85} stroke="none">{pie.map(p => <Cell key={p.t} fill={p.color} />)}</Pie><Tooltip formatter={v => fmt(v)} /></PieChart></ResponsiveContainer></div>
        <ul>{pie.map(p => <li key={p.t}><i style={{ background: p.color }} />{p.name}<em>{fmt(p.v)}</em></li>)}</ul></section>
    </main>}
    {section === 'documents' && <Details />}{modal === 'folder' && <FolderModal />}{modal === 'categories' && <CategoryModal />}{modal === 'access' && <AccessModal />}{pending && <UploadModal />}
    {needsVerification && <VerificationPrompt onDismiss={() => setVerificationDismissed(true)} onOpenSettings={() => navigate('settings')} />}
    <OnboardingTour user={user} enabled={!needsVerification} restartKey={tourRestartKey} />
  </div>;
}
