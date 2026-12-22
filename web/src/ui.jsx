import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Check, FolderPlus, Loader2, FileText, Pencil, Trash2, Plus, CornerDownRight, UsersRound } from 'lucide-react';
import { toast } from 'react-toastify';
import { useS, TONE, detect, fmt, kids, subtree, categoryColor } from './store.js';

const flat = (folders, id = 'root', d = 0) => kids(folders, id).flatMap(f => [{ ...f, d }, ...flat(folders, f.id, d + 1)]);
const label = f => '\u00A0\u00A0'.repeat(f.d) + (f.d ? '↳ ' : '') + f.name;
const fileExtension = name => { const dot = name.lastIndexOf('.'); return dot > 0 ? name.slice(dot) : ''; };

export function FolderIcon({ color, bump, className = '' }) {
  const body = 'M6 40q0-6 6-6h96q6 0 6 6v50q0 6-6 6H12q-6 0-6-6z', back = 'M12 12q0-6 6-6h26q5 0 8 5l3 5h44q6 0 6 6v58H12z';
  return <div className={'fi ' + className + (bump ? ' bump' : '')} style={{ '--c': color }}>
    <svg viewBox="0 0 120 100" aria-hidden="true">
      <defs><linearGradient id="fg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#fff" stopOpacity=".28" /><stop offset="1" stopColor="#000" stopOpacity=".08" /></linearGradient></defs>
      <path d={back} fill="var(--c)" /><path d={back} fill="#000" opacity=".16" />
      <g className="paper"><rect x="22" y="20" width="76" height="52" rx="3" fill="#f0e9e0" /><rect x="20" y="26" width="80" height="50" rx="3" fill="#fff" /></g>
      <g className="front"><path d={body} fill="var(--c)" /><path d={body} fill="url(#fg)" />{[85, 88.5, 92].map(y => <path key={y} d={`M10 ${y}h100`} stroke="#fff" strokeOpacity=".3" strokeWidth="1.2" />)}</g>
      <path d="M30 16v34a6 6 0 0 0 12 0V24a3.5 3.5 0 0 0-7 0v24" fill="none" stroke="#5d5d63" strokeWidth="2.6" strokeLinecap="round" />
    </svg>{bump && <span className="plus">+1</span>}</div>;
}

function Modal({ title, onClose, children, wide }) {
  const [out, setOut] = useState(false); const scrim = useRef(null);
  const close = () => { setOut(true); setTimeout(onClose, 220); };
  useEffect(() => {
    const k = e => {
      const dialogs = document.querySelectorAll('.scrim');
      if (e.key === 'Escape' && dialogs[dialogs.length - 1] === scrim.current && !out) close();
    };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  });
  return <div ref={scrim} className={'scrim' + (out ? ' out' : '')} onMouseDown={close}>
    <div className={'modal' + (wide ? ' wide' : '')} role="dialog" aria-modal="true" aria-label={title} onMouseDown={e => e.stopPropagation()}>
      <button className="x" aria-label="Close" onClick={close}><X size={16} /></button><h2>{title}</h2>{children(close)}</div></div>;
}

const Swatches = ({ value, onPick, sm, categories }) => <div className={'sw' + (sm ? ' sm' : '')}>{categories.map(c =>
  <button key={c.id} className={value === c.id ? 'on' : ''} style={{ '--c': c.color }} onClick={() => onPick(c.id)}><i />{c.name}</button>)}</div>;

const wheelColor = (hue, saturation) => {
  const h = hue / 60, s = saturation / 100, c = .5 * s, x = c * (1 - Math.abs(h % 2 - 1)), m = .5 - c;
  const rgb = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  return '#' + rgb.map(v => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('');
};

function ColorWheel({ onPick, point, setPoint }) {
  const pointer = React.useRef(null);
  const pick = e => {
    const rect = e.currentTarget.getBoundingClientRect(), radius = Math.min(rect.width, rect.height) / 2;
    const dx = (e.clientX - (rect.left + rect.width / 2)) / radius, dy = (e.clientY - (rect.top + rect.height / 2)) / radius;
    const saturation = Math.min(1, Math.hypot(dx, dy)), hue = (Math.atan2(dy, dx) * 180 / Math.PI + 90 + 360) % 360;
    setPoint({ x: 50 + dx * 50, y: 50 + dy * 50 }); onPick(wheelColor(hue, saturation * 100));
  };
  return <div className="color-wheel" role="img" aria-label="Color wheel; click or drag to choose a folder color"
    onPointerDown={e => { pointer.current = e.pointerId; e.currentTarget.setPointerCapture(e.pointerId); pick(e); }}
    onPointerMove={e => { if (pointer.current === e.pointerId) pick(e); }}
    onPointerUp={e => { pointer.current = null; e.currentTarget.releasePointerCapture(e.pointerId); }}>
    {point && <span className="color-wheel-point" style={{ left: point.x + '%', top: point.y + '%' }} />}
  </div>;
}

export function ConfirmModal({ title, message, confirmLabel = 'Delete', busy = false, onClose, onConfirm }) {
  return createPortal(<Modal title={title} onClose={onClose}>{close => <>
    <p className="confirm-message">{message}</p>
    <div className="confirm-actions">
      <button className="btn" disabled={busy} onClick={close}>Cancel</button>
      <button className="btn danger" disabled={busy} onClick={() => onConfirm(close)}>{confirmLabel}</button>
    </div>
  </>}</Modal>, document.body);
}

export function FilePasswordModal({ file, managing = false, onClose, onSubmit }) {
  const [password, setPassword] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const submit = async (value, close) => {
    setBusy(true); setError('');
    try { await onSubmit(value); close(); }
    catch (failure) { setError(failure.message || (managing ? 'Could not update file password.' : 'Could not unlock document.')); }
    finally { setBusy(false); }
  };
  return createPortal(<Modal title={managing ? file.passwordProtected ? 'Change file password' : 'Protect file' : 'Unlock file'} onClose={onClose}>{close => <>
    <p className="confirm-message">{managing ? 'This password gates downloads and email sending inside Mkpochi Resources. Copies users download or attach to email are not encrypted with it; only the company administrator or an assigned company manager can change or remove it.' : `Enter the password set by the company administrator or manager to download ${file.name}.`}</p>
    {error && <div className="auth-error" role="alert">{error}</div>}
    <form onSubmit={event => { event.preventDefault(); void submit(password, close); }}>
      <label>{managing ? 'File password' : 'Password'}<input autoFocus type="password" autoComplete={managing ? 'new-password' : 'current-password'} minLength={managing ? 8 : undefined} maxLength={1024} required={!managing} value={password} onChange={event => setPassword(event.target.value)} placeholder={managing ? 'At least 8 characters' : 'Enter the file password'} /></label>
      <div className="confirm-actions">
        <button type="button" className="btn" onClick={close}>Cancel</button>
        {managing && file.passwordProtected && <button type="button" className="btn danger" disabled={busy} onClick={() => void submit('', close)}>Remove password</button>}
        <button type="submit" className="btn dark" disabled={busy || managing && !password}>{busy ? 'Please wait…' : managing ? file.passwordProtected ? 'Change password' : 'Set password' : 'Unlock and download'}</button>
      </div>
    </form>
  </>}</Modal>, document.body);
}

export function FolderPasswordModal({ folder, managing = false, onClose, onSubmit }) {
  const [password, setPassword] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const submit = async (value, close) => {
    setBusy(true); setError('');
    try { await onSubmit(value); close(); }
    catch (failure) { setError(failure.message || (managing ? 'Could not update folder password.' : 'Could not unlock folder.')); }
    finally { setBusy(false); }
  };
  return createPortal(<Modal title={managing ? folder.passwordProtected ? 'Change folder password' : 'Protect folder' : `Unlock ${folder.name}` } onClose={onClose}>{close => <>
    <p className="confirm-message">{managing
      ? 'This password protects the folder and everything inside it in Mkpochi Resources. Employees must unlock it before browsing its contents; their document view and download permissions still apply.'
      : `Enter the password set by your company administrator or manager to open ${folder.name}.`}</p>
    {error && <div className="auth-error" role="alert">{error}</div>}
    <form onSubmit={event => { event.preventDefault(); void submit(password, close); }}>
      <label>{managing ? 'Folder password' : 'Password'}<input autoFocus type="password" autoComplete={managing ? 'new-password' : 'current-password'} minLength={managing ? 8 : undefined} maxLength={1024} required={!managing} value={password} onChange={event => setPassword(event.target.value)} placeholder={managing ? 'At least 8 characters' : 'Enter the folder password'} /></label>
      <div className="confirm-actions">
        <button type="button" className="btn" onClick={close}>Cancel</button>
        {managing && folder.passwordProtected && <button type="button" className="btn danger" disabled={busy} onClick={() => void submit('', close)}>Remove password</button>}
        <button type="submit" className="btn dark" disabled={busy || managing && !password}>{busy ? 'Please wait…' : managing ? folder.passwordProtected ? 'Change password' : 'Set password' : 'Unlock folder'}</button>
      </div>
    </form>
  </>}</Modal>, document.body);
}

export function FolderModal() {
  const { closeModal, addFolder, patchFolder, addCategory, folders, categories, modalParent, editingFolder, user, companies, loadAdminCompanies } = useS();
  const current = folders.find(f => f.id === editingFolder);
  const canAssignCompany = user?.role === 'admin' || user?.companyRoles?.some(assignment => assignment.role === 'admin');
  const defaultType = categories.find(c => c.id === 'contract')?.id || categories[0]?.id || 'other';
  const [name, setName] = useState(current?.name || ''); const [type, setType] = useState(current?.type || defaultType); const [color, setColor] = useState(current?.color || categoryColor(current?.type || defaultType, categories)); const [wheelPoint, setWheelPoint] = useState(null); const [parent, setParent] = useState(current?.parent || modalParent || 'root');
  const [companyId, setCompanyId] = useState(current?.companyId || user?.companyId || '');
  const [addingCategory, setAddingCategory] = useState(false); const [categoryName, setCategoryName] = useState(''); const [newCategoryColor, setNewCategoryColor] = useState(TONE.other);
  const blockedParents = current ? new Set(subtree(folders, current.id)) : new Set();
  useEffect(() => {
    if (canAssignCompany && user?.emailVerified) loadAdminCompanies().catch(error => toast.error(error.message || 'Could not load companies'));
  }, [canAssignCompany, loadAdminCompanies, user?.emailVerified]);
  useEffect(() => {
    if (canAssignCompany && companies.length && !companies.some(company => company.id === companyId)) setCompanyId(companies[0].id);
  }, [canAssignCompany, companies, companyId]);
  useEffect(() => {
    if (parent !== 'root') {
      const parentCompanyId = folders.find(folder => folder.id === parent)?.companyId;
      if (parentCompanyId) setCompanyId(parentCompanyId);
    }
  }, [folders, parent]);
  const createCategory = async event => {
    event.preventDefault();
    if (!categoryName.trim()) return toast.error('Give the category a name');
    try {
      const category = await addCategory(categoryName.trim(), newCategoryColor);
      setType(category.id); setColor(category.color); setWheelPoint(null); setCategoryName(''); setAddingCategory(false);
      toast.success('Category created');
    } catch (error) { toast.error(error.message || 'Could not save category'); }
  };
  const make = async close => {
    if (!name.trim()) return toast.error('Give the folder a name');
    try {
      if (current) { await patchFolder(current.id, { name: name.trim(), parent, type, color }); toast.success(`Folder “${name.trim()}” updated`); }
      else { const assignedCompanyId = parent === 'root' ? companyId : folders.find(folder => folder.id === parent)?.companyId || companyId; await addFolder(name.trim(), parent, type, color, canAssignCompany ? assignedCompanyId : undefined); toast.success(`Folder “${name.trim()}” created`); }
      close();
    } catch (error) { toast.error(error.message || 'Could not save folder'); }
  };
  return <Modal title={current ? 'Edit folder' : parent === 'root' ? 'New folder' : 'New subfolder'} onClose={closeModal}>{close => <>
    <div className="prev"><FolderIcon key={type} color={color} className="pop big" /><span className="pill" style={{ color }}>{name || 'New Folder'}</span>{parent !== 'root' && <span className="folder-kind"><CornerDownRight size={12} />Subfolder of {folders.find(f => f.id === parent)?.name}</span>}</div>
    <label>Name<input autoFocus value={name} onChange={e => setName(e.target.value)} onKeyDown={e => e.key === 'Enter' && make(close)} placeholder="e.g. Harbor Mall 2026" /></label>
    <div className="folder-category-section"><div className="lab">Category</div><Swatches categories={categories} value={type} onPick={t => { setType(t); setColor(categoryColor(t, categories)); setWheelPoint(null); }} />
      {!addingCategory ? <button type="button" className="btn category-add folder-category-add" onClick={() => setAddingCategory(true)}><Plus size={14} />Add category</button> : <form className="inline-category-form" onSubmit={createCategory}>
        <label>Category name<input autoFocus value={categoryName} onChange={event => setCategoryName(event.target.value)} placeholder="e.g. Legal" /></label>
        <label className="category-color">Color<input aria-label="New category color" type="color" value={newCategoryColor} onChange={event => setNewCategoryColor(event.target.value)} /></label>
        <div className="inline-category-actions"><button type="button" className="btn" onClick={() => { setAddingCategory(false); setCategoryName(''); }}>Cancel</button><button type="submit" className="btn dark"><Check size={14} />Save category</button></div>
      </form>}
    </div>
    <div className="color-picker"><div className="lab">Choose folder color</div><ColorWheel onPick={setColor} point={wheelPoint} setPoint={setWheelPoint} />
      <label>Selected color<input aria-label="Folder color" type="color" value={color} onChange={e => { setColor(e.target.value); setWheelPoint(null); }} /></label><small>{color.toUpperCase()}</small></div>
    {canAssignCompany && !current && <><label>Company<select value={parent === 'root' ? companyId : folders.find(folder => folder.id === parent)?.companyId || companyId} disabled={parent !== 'root'} onChange={event => setCompanyId(event.target.value)}>{(companies.length ? companies : [{ id: user.companyId, name: user.companyName || 'Your company' }]).map(company => <option key={company.id} value={company.id}>{company.name}</option>)}</select></label><p className="settings-note">Employees in other companies cannot access this folder. Use Users → Permissions to give an employee in this company access.</p></>}
    <label>Parent folder<select value={parent} onChange={e => setParent(e.target.value)}><option value="root">Top level</option>{flat(folders).filter(f => !blockedParents.has(f.id)).map(f => <option key={f.id} value={f.id}>{label(f)}</option>)}</select></label>
    <button className="btn dark" onClick={() => make(close)}><FolderPlus size={15} />{current ? 'Save changes' : parent === 'root' ? 'Create folder' : 'Create subfolder'}</button></>}</Modal>;
}

export function CategoryModal() {
  const { categories, closeModal, addCategory, patchCategory, delCategory } = useS();
  const fallbackCategory = categories.find(c => c.id === 'other')?.name || 'Unsorted';
  const [editing, setEditing] = useState(false); const [name, setName] = useState(''); const [color, setColor] = useState(TONE.other); const [confirming, setConfirming] = useState(null);
  const start = category => { setEditing(category || 'new'); setName(category?.name || ''); setColor(category?.color || TONE.other); };
  const save = async close => {
    if (!name.trim()) return toast.error('Give the category a name');
    try {
      if (editing && editing !== 'new') { await patchCategory(editing.id, { name: name.trim(), color }); toast.success('Category updated'); }
      else { await addCategory(name.trim(), color); toast.success('Category created'); }
      setEditing(false); setName(''); setColor(TONE.other);
    } catch (error) { toast.error(error.message || 'Could not save category'); }
  };
  const remove = async close => {
    if (!confirming || confirming.id === 'other') return;
    try { await delCategory(confirming.id); toast.success('Category deleted'); close(); }
    catch (error) { toast.error(error.message || 'Could not delete category'); }
  };
  return <><Modal title={editing && editing !== 'new' ? 'Edit category' : editing === 'new' ? 'Add category' : 'Manage categories'} onClose={closeModal}>{close => <>
    {editing !== false && <>
      <label>Name<input autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Legal" /></label>
      <label className="category-color">Color<input aria-label="Category color" type="color" value={color} onChange={e => setColor(e.target.value)} /></label>
      <button className="btn dark" onClick={() => save(close)}><Check size={15} />{editing && editing !== 'new' ? 'Save changes' : 'Add category'}</button>
      <button className="btn" onClick={() => { setEditing(false); setName(''); setColor(TONE.other); }}>Back to categories</button>
    </>}
    {editing === false && <>
      <button className="btn category-add" onClick={() => start(null)}><Plus size={14} />Add category</button>
      <div className="category-list">{categories.map(category => <div className="category-row" key={category.id}>
        <i style={{ background: category.color }} /><span>{category.name}</span>
        <button className="ib" aria-label={`Edit ${category.name}`} title={category.shared ? 'Shared categories are managed by their company administrator' : undefined} disabled={category.shared} onClick={() => start(category)}><Pencil size={14} /></button>
        <button className="ib" aria-label={`Delete ${category.name}`} title={category.shared ? 'Shared categories are managed by their company administrator' : undefined} disabled={category.id === 'other' || category.shared} onClick={() => setConfirming(category)}><Trash2 size={14} /></button>
      </div>)}</div>
    </>}
  </>}</Modal>{confirming && <ConfirmModal title={`Delete ${confirming.name}?`} message={`Folders and documents will be reassigned to ${fallbackCategory}.`} onClose={() => setConfirming(null)} onConfirm={remove} />}</>;
}

export function AccessModal() {
  const { closeModal, adminUsers, accessUserId, accessResources, accessGrants, loadAccessUser, saveAccess } = useS();
  const [draft, setDraft] = useState(accessGrants); const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(accessGrants), [accessGrants]);
  const selectUser = async event => {
    try { await loadAccessUser(event.target.value); }
    catch (error) { toast.error(error.message || 'Could not load user access'); }
  };
  const permissionFor = resource => draft.find(grant => grant.ownerId === resource.ownerId && grant.resourceType === resource.resourceType && grant.resourceId === resource.resourceId);
  const setPermission = (resource, field, checked) => {
    const key = grant => grant.ownerId === resource.ownerId && grant.resourceType === resource.resourceType && grant.resourceId === resource.resourceId;
    setDraft(current => {
      const existing = current.find(key) || { ownerId: resource.ownerId, resourceType: resource.resourceType, resourceId: resource.resourceId, canView: false, canDownload: false };
      if (field === 'deny') return [...current.filter(grant => !key(grant)), ...(checked ? [{ ...existing, canView: false, canDownload: false, canDelete: false, deny: true }] : [])];
      const next = { ...existing, [field]: checked, deny: false,
        ...(field === 'canView' && !checked ? { canDownload: false, ...(!resource.ownResource ? { canDelete: false } : {}) } : {}),
        ...(field === 'canDelete' && checked && !resource.ownResource ? { canView: true } : {}),
        ...(field === 'canDownload' && checked ? { canView: true } : {}) };
      return [...current.filter(grant => !key(grant)), ...(next.canView || next.canDelete ? [next] : [])];
    });
  };
  const save = async close => {
    if (!accessUserId) return;
    setBusy(true);
    try { await saveAccess(accessUserId, draft); toast.success('User access updated'); }
    catch (error) { toast.error(error.message || 'Could not update user access'); }
    finally { setBusy(false); }
  };
  const selectedUser = adminUsers.find(user => user.id === accessUserId);
  return <Modal title="Manage user access" wide onClose={closeModal}>{close => <>
    <p className="access-intro">Choose which folders and documents this user can view, download, or delete. Folder permissions apply to viewing and downloading their contents; deletion is granted per document.</p>
    <label>User<select value={accessUserId} onChange={selectUser}><option value="">Choose a user</option>{adminUsers.filter(user => user.role === 'staff').map(user => <option key={user.id} value={user.id}>{user.name} · {user.email}</option>)}</select></label>
    {selectedUser && <div className="access-user-status"><UsersRound size={15} />{selectedUser.emailVerified ? 'Email verified' : 'Email not verified'}</div>}
    {accessUserId && <div className="access-resources">
      <div className="access-head"><span>Resource</span><span>View</span><span>Download</span><span>Delete</span><span>Block</span></div>
      {accessResources.map(resource => {
        const grant = permissionFor(resource);
        const inherited = [resource.inheritedView && 'view', resource.inheritedDownload && 'download'].filter(Boolean);
        return <div className="access-row" key={`${resource.ownerId}:${resource.resourceType}:${resource.resourceId}`}>
          <div className="access-resource"><span>{resource.resourceType === 'folder' ? <FolderPlus size={15} /> : <FileText size={15} />}</span><b>{resource.name}</b><small>{resource.path}</small><small>Owned by {resource.ownerName}</small>{inherited.length > 0 && <small className="access-inherited">Inherits {inherited.join(' and ')} access from a folder</small>}</div>
          <label className="access-check"><input type="checkbox" aria-label={`Allow viewing ${resource.resourceType} ${resource.name}`} checked={!!grant?.canView} disabled={!!grant?.deny} onChange={event => setPermission(resource, 'canView', event.target.checked)} /></label>
          <label className="access-check"><input type="checkbox" aria-label={`Allow downloading ${resource.resourceType} ${resource.name}`} checked={!!grant?.canDownload} disabled={!!grant?.deny || (!grant?.canView && !resource.inheritedView)} onChange={event => setPermission(resource, 'canDownload', event.target.checked)} /></label>
          <label className="access-check"><input type="checkbox" aria-label={`Allow deleting document ${resource.name}`} checked={!!grant?.canDelete} disabled={resource.resourceType !== 'file' || !!grant?.deny || (!resource.ownResource && !grant?.canView && !resource.inheritedView)} onChange={event => setPermission(resource, 'canDelete', event.target.checked)} /></label>
          <label className="access-check"><input type="checkbox" aria-label={`Block access to ${resource.resourceType} ${resource.name}`} checked={!!grant?.deny} onChange={event => setPermission(resource, 'deny', event.target.checked)} /></label>
        </div>;
      })}
      {!accessResources.length && <p className="mute">Add a folder or document before assigning access.</p>}
    </div>}
    {adminUsers.filter(user => user.role === 'staff').length === 0 && <p className="mute">No other users have signed up yet.</p>}
    <button className="btn dark" disabled={busy || !accessUserId} onClick={() => save(close)}>{busy ? 'Saving access…' : 'Save access'}</button>
  </>}</Modal>;
}

export function UploadModal() {
  const { pending, closeModal, upload, folders, categories } = useS(); const fl = flat(folders);
  const mk = file => { const detected = detect(file.name), given = pending.folder !== 'root' ? folders.find(f => f.id === pending.folder) : null, t = given?.type || (categories.some(c => c.id === detected) ? detected : 'other');
    const folder = given ? given.id : fl.find(f => f.id === 'f-' + t)?.id || fl.find(f => f.parent === 'root')?.id || 'root'; return { file, name: file.name, extension: fileExtension(file.name), type: given?.type || t, folder, manual: !!given }; };
  const [rows, setRows] = useState(() => pending.files.map(mk)); const [busy, setBusy] = useState(false); const [done, setDone] = useState(0);
  const set = (i, p) => setRows(r => r.map((x, j) => j === i ? { ...x, ...p } : x));
  const n = rows.length, s = n > 1 ? 's' : '';
  const save = async close => { setBusy(true); for (const r of rows) { await upload(r.file, r); setDone(d => d + 1); } toast.success(`${n} document${s} filed`); close(); };
  return <Modal wide title={`Add ${n} document${s}`} onClose={closeModal}>{close => <>
    <div className="rows">{rows.map((r, i) => {
      const { extension } = r;
      return <div key={i} className="urow" style={{ '--c': categoryColor(r.type, categories), animationDelay: i * 80 + 'ms' }}>
      <div className="uh"><span className="chip" style={{ color: categoryColor(r.type, categories) }}><FileText size={16} /></span><div className="filename-field"><input aria-label="File name without extension" value={r.name.slice(0, r.name.length - extension.length)} onChange={e => set(i, { name: e.target.value + extension })} /><span className="filename-extension" aria-label={extension ? `File extension ${extension}` : 'No file extension'}>{extension}</span></div><small>{fmt(r.file.size)}</small></div>
      <Swatches sm categories={categories} value={r.type} onPick={t => set(i, { type: t, ...(r.manual ? {} : { folder: fl.find(f => f.id === 'f-' + t)?.id || fl.find(f => f.type === t)?.id || r.folder }) })} />
      <label className="inl">Folder<select value={r.folder} onChange={e => set(i, { folder: e.target.value, manual: true })}><option value="root">All documents</option>{fl.map(f => <option key={f.id} value={f.id}>{label(f)}</option>)}</select></label>
    </div>;
    })}</div>
    <div className="meter"><div style={{ width: (done / n) * 100 + '%' }} /></div>
    <button disabled={busy} className="btn dark" onClick={() => save(close)}>{busy ? <><Loader2 className="spin" size={15} />Filing…</> : <><Check size={15} />File {n} document{s}</>}</button></>}</Modal>;
}
