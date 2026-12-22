import { create } from 'zustand';
const api = (p, m = 'GET', b) => fetch('/api' + p, { method: m, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then(async r => { const data = await r.json(); if (!r.ok) { const error = new Error(data.error || 'Request failed'); error.status = r.status; throw error; } return data; });
const readPreference = (key, values, fallback) => {
  if (typeof window === 'undefined') return fallback;
  try { const value = localStorage.getItem('guardvault-' + key); return values.includes(value) ? value : fallback; }
  catch { return fallback; }
};
const savePreference = (key, value) => {
  if (typeof window === 'undefined') return;
  try { localStorage.setItem('guardvault-' + key, value); } catch { /* Preferences still apply for this session. */ }
};
export const useS = create((set, get) => ({
  folders: [], files: [], categories: [], cur: 'root', pending: null, modal: null, modalParent: 'root', editingFolder: null, fresh: {}, view: readPreference('view', ['grid', 'list', 'free'], 'grid'), sort: readPreference('sort', ['name', 'type', 'date', 'size'], 'name'), folderSort: readPreference('folder-sort', ['name', 'date'], 'name'), theme: readPreference('theme', ['light', 'sepia', 'dim', 'dark', 'navy', 'mindfulness'], 'light'), q: '', sel: null, authenticated: false, authEnabled: false, canResetPassword: false, legacyLoginEnabled: false, registrationEnabled: false, user: null, emailConfigured: null, adminUsers: [], companies: [], accessUserId: '', accessResources: [], accessGrants: [], authLoading: true, authError: null, networkOnline: typeof navigator === 'undefined' || navigator.onLine, apiUnavailable: false,
  load: async () => {
    if (!get().authenticated) set({ authLoading: true });
    try {
      const session = await api('/auth/session');
      const authState = {
        authenticated: !!session.authenticated, authEnabled: !!session.authEnabled, canResetPassword: !!session.canResetPassword,
        legacyLoginEnabled: !!session.legacyLoginEnabled, registrationEnabled: !!session.registrationEnabled,
        emailConfigured: session.emailConfigured === undefined ? null : !!session.emailConfigured, user: session.user || null
      };
      if (!session.authenticated) { set({ ...authState, authLoading: false, authError: null, apiUnavailable: false, folders: [], files: [], categories: [] }); return; }
      set({ ...await api('/state'), ...authState, authLoading: false, authError: null, apiUnavailable: false });
    } catch (error) {
      const apiUnavailable = !get().networkOnline || error instanceof TypeError;
      const authError = error instanceof TypeError ? 'The workspace server could not be reached. Check the connection and try again.' : error.message;
      if (get().authenticated && apiUnavailable) { set({ authLoading: false, authError, apiUnavailable: true }); return; }
      set({ authenticated: false, authEnabled: false, canResetPassword: false, legacyLoginEnabled: false, registrationEnabled: false, user: null, emailConfigured: null, authLoading: false, authError, apiUnavailable, folders: [], files: [], categories: [] });
    }
  },
  setConnectionStatus: networkOnline => set({ networkOnline, ...(!networkOnline ? { apiUnavailable: true } : {}) }),
  syncState: async () => {
    if (!get().authenticated) return;
    try { const state = await api('/state'); if (get().authenticated) set({ ...state, apiUnavailable: false }); }
    catch (error) { if (error.status === 401) await get().load(); else if (error instanceof TypeError) set({ apiUnavailable: true }); }
  },
  login: async (email, password) => {
    await api('/auth/login', 'POST', password === undefined ? { password: email } : { email, password });
    await get().load();
    if (!get().authenticated) throw new Error(get().authError || 'Could not start a secure session');
  },
  signup: async (name, email, password) => {
    const result = await api('/auth/signup', 'POST', { name, email, password });
    await get().load();
    if (!get().authenticated) throw new Error(get().authError || 'Could not start a secure session');
    return result;
  },
  verifyEmail: async token => {
    const result = await api('/auth/verify-email', 'POST', { token });
    if (get().user?.id === result.user?.id) set({ user: result.user });
    return result;
  },
  resendVerification: () => api('/auth/resend-verification', 'POST', {}),
  logout: async () => {
    await api('/auth/logout', 'POST', {});
    set({ authenticated: false, user: null, emailConfigured: null, authLoading: false, authError: null, folders: [], files: [], categories: [], adminUsers: [], companies: [], accessUserId: '', accessResources: [], accessGrants: [], sel: null, cur: 'root' });
  },
  resetPassword: (email, recoveryKey, newPassword) => api('/auth/reset-password', 'POST', { ...(email ? { email } : {}), recoveryKey, newPassword }),
  go: cur => set({ cur, sel: null }), setV: view => { if (['grid', 'list', 'free'].includes(view)) { savePreference('view', view); set({ view }); } }, setSort: sort => { if (['name', 'type', 'date', 'size'].includes(sort)) { savePreference('sort', sort); set({ sort }); } }, setFolderSort: folderSort => {
    if (['name', 'date'].includes(folderSort)) { savePreference('folder-sort', folderSort); set({ folderSort }); }
  }, setWorkspaceTheme: theme => {
    if (['light', 'sepia', 'dim', 'dark', 'navy', 'mindfulness'].includes(theme)) { savePreference('theme', theme); set({ theme }); }
  }, setQ: q => set({ q }), select: sel => set({ sel }),
  moveFile: async (id, folder) => { set(s => ({ files: s.files.map(f => f.id === id ? { ...f, folder } : f) })); await api('/files/' + id, 'PATCH', { folder }); get().load(); },
  patchFile: (id, p) => { set(s => ({ files: s.files.map(f => f.id === id ? { ...f, ...p } : f) })); return api('/files/' + id, 'PATCH', p); },
  setFilePassword: async (id, password, ownerId) => { const owner = ownerId ? '?owner=' + encodeURIComponent(ownerId) : ''; const result = await api('/admin/files/' + encodeURIComponent(id) + '/password' + owner, 'PUT', { password }); await get().load(); return result; },
  setFolderPassword: async (id, password, ownerId) => { const owner = ownerId ? '?owner=' + encodeURIComponent(ownerId) : ''; const result = await api('/admin/folders/' + encodeURIComponent(id) + '/password' + owner, 'PUT', { password }); await get().load(); return result; },
  unlockFolder: async (id, password, ownerId) => { const owner = ownerId ? '?owner=' + encodeURIComponent(ownerId) : ''; const result = await api('/folders/' + encodeURIComponent(id) + '/unlock' + owner, 'POST', { password }); await get().load(); return result; },
  downloadFile: async (file, password = '') => {
    const id = file.shared ? file.sourceId : file.id;
    const owner = file.shared ? '?owner=' + encodeURIComponent(file.sharedOwnerId) : '';
    const protectedFile = !!file.passwordProtected;
    const response = await fetch('/api/files/' + encodeURIComponent(id) + owner, {
      method: protectedFile ? 'POST' : 'GET', credentials: 'same-origin',
      ...(protectedFile ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) } : {})
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || 'Could not download this document.');
    }
    const url = URL.createObjectURL(await response.blob()), link = document.createElement('a');
    link.href = url; link.download = file.name; document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
  delFile: async (id, ownerId) => { const owner = ownerId ? '?owner=' + encodeURIComponent(ownerId) : ''; await api('/files/' + encodeURIComponent(id) + owner, 'DELETE'); set({ sel: null }); await get().load(); },
  addFolder: async (name, parent, type, color, companyId) => { await api('/folders', 'POST', { name, parent, type, color, ...(companyId ? { companyId } : {}) }); await get().load(); },
  patchFolder: async (id, patch) => { await api('/folders/' + id, 'PATCH', patch); await get().load(); },
  openFolder: p => set({ modal: 'folder', editingFolder: null, modalParent: p || 'root' }),
  editFolder: id => { const folder = get().folders.find(x => x.id === id); if (folder) set({ modal: 'folder', editingFolder: id, modalParent: folder.parent }); },
  openCategories: () => set({ modal: 'categories' }),
  loadAdminUsers: async () => {
    const result = await api('/admin/users');
    set({ adminUsers: result.users || [] });
    return result.users || [];
  },
  loadAdminCompanies: async () => {
    const result = await api('/admin/companies');
    set({ companies: result.companies || [] });
    return result.companies || [];
  },
  addCompany: async (name, parentId) => { const result = await api('/admin/companies', 'POST', { name, parentId }); await get().loadAdminCompanies(); return result; },
  patchCompany: async (id, patch) => { const result = await api('/admin/companies/' + encodeURIComponent(id), 'PATCH', patch); await get().loadAdminCompanies(); return result; },
  delCompany: async id => { await api('/admin/companies/' + encodeURIComponent(id), 'DELETE'); await get().loadAdminCompanies(); },
  createAdminUser: async details => { const result = await api('/admin/users', 'POST', details); await get().loadAdminUsers(); return result; },
  removeAdminUser: async userId => { await api('/admin/users/' + encodeURIComponent(userId), 'DELETE'); await Promise.all([get().loadAdminUsers(), get().loadAdminCompanies()]); },
  setUserCompany: async (userId, companyId) => { const result = await api('/admin/users/' + encodeURIComponent(userId) + '/company', 'PUT', { companyId }); await Promise.all([get().loadAdminUsers(), get().loadAdminCompanies()]); return result; },
  setUserCompanyRole: async (userId, companyId, role) => { const result = await api('/admin/users/' + encodeURIComponent(userId) + '/company-role', 'PUT', { companyId, role }); await get().loadAdminUsers(); return result; },
  setUserManager: (userId, enabled) => api('/admin/users/' + encodeURIComponent(userId) + '/manager', 'PUT', { enabled }),
  loadEmailStatus: async () => {
    const result = await api('/email/status');
    set({ emailConfigured: !!result.configured });
    return result;
  },
  loadEmailSettings: () => api('/admin/email/settings'),
  verifyEmailConnection: () => api('/admin/email/verify', 'POST', {}),
  sendEmailTest: currentPassword => api('/admin/email/test', 'POST', { currentPassword }),
  sendDocumentsEmail: message => api('/email/send', 'POST', message),
  openAccess: async selectedUserId => {
    set({ modal: 'access', adminUsers: [], accessUserId: selectedUserId || '', accessResources: [], accessGrants: [] });
    const users = await get().loadAdminUsers();
    if (selectedUserId && users.some(user => user.id === selectedUserId && user.role === 'staff')) await get().loadAccessUser(selectedUserId);
  },
  loadAccessUser: async accessUserId => {
    set({ accessUserId, accessResources: [], accessGrants: [] });
    if (!accessUserId) return;
    const result = await api('/admin/access?userId=' + encodeURIComponent(accessUserId));
    if (get().accessUserId === accessUserId) set({ accessResources: result.resources || [], accessGrants: result.grants || [] });
    return result;
  },
  saveAccess: async (userId, grants) => {
    const result = await api('/admin/access', 'PUT', { userId, grants });
    await get().loadAccessUser(userId);
    return result;
  },
  addCategory: async (name, color) => { const category = await api('/categories', 'POST', { name, color }); await get().load(); return category; },
  patchCategory: async (id, patch) => { await api('/categories/' + id, 'PATCH', patch); await get().load(); },
  delCategory: async id => { await api('/categories/' + id, 'DELETE'); await get().load(); },
  closeModal: () => set({ modal: null, pending: null, editingFolder: null }), queue: (files, folder) => files.length && set({ pending: { files, folder } }),
  delFolder: async id => {
    const { folders, cur } = get(), folder = folders.find(x => x.id === id); if (!folder) return;
    const containsCurrent = subtree(folders, id).includes(cur);
    await api('/folders/' + id, 'DELETE');
    set({ cur: cur === id ? folder.parent : cur, sel: containsCurrent && cur === id ? null : get().sel });
    await get().load();
  },
  autoSort: async () => { const r = await api('/auto-sort', 'POST'); await get().load(); return r.moved; },
  upload: async (file, { name, type, folder }) => {
    const response = await fetch(`/api/upload?name=${encodeURIComponent(name)}&type=${encodeURIComponent(type)}&folder=${encodeURIComponent(folder)}`, { method: 'POST', credentials: 'same-origin', body: file });
    const f = await response.json();
    if (!response.ok) throw new Error(f.error || 'Upload failed');
    set(s => ({ fresh: { ...s.fresh, [f.id]: 1 } })); setTimeout(() => set(s => { const { [f.id]: _, ...rest } = s.fresh; return { fresh: rest }; }), 2500); await get().load();
  },
}));
export const TYPES = { invoice: 'Invoices', spreadsheet: 'Spreadsheets', incident: 'Incident Reports', contract: 'Contracts', survey: 'Site Surveys', compliance: 'Compliance & Licenses', schedule: 'Guard Schedules', other: 'Unsorted' };
export const kids = (folders, id) => folders.filter(f => f.parent === id);
export const sortFolders = (folders, sort = 'name') => [...folders].sort((a, b) => sort === 'date'
  ? (Date.parse(b.created || '') || 0) - (Date.parse(a.created || '') || 0) || a.name.localeCompare(b.name)
  : a.name.localeCompare(b.name));
export const subtree = (folders, id) => [id, ...kids(folders, id).flatMap(k => subtree(folders, k.id))];
export const fmt = n => n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB';
export const TONE = { invoice: '#e2a93b', spreadsheet: '#43a56f', incident: '#dd5a33', contract: '#3d8bdc', survey: '#2fa1a8', compliance: '#8a5cc7', schedule: '#d9568f', other: '#9a9a9a' };
export const categoryName = (type, categories = []) => categories.find(c => c.id === type)?.name || TYPES[type] || type || TYPES.other;
export const categoryColor = (type, categories = []) => categories.find(c => c.id === type)?.color || TONE[type] || TONE.other;
const RX = [['invoice', /invoice|inv-|receipt/], ['incident', /incident|breach|alarm/], ['contract', /contract|agreement|sla|nda/], ['survey', /survey|floorplan|site|cctv/], ['compliance', /licen[sc]e|psira|compliance|audit|insurance/], ['schedule', /roster|schedule|shift|patrol/], ['spreadsheet', /\.(xlsx?|csv)$/]];
export const detect = n => { n = n.toLowerCase(); return (RX.find(([, r]) => r.test(n)) || ['other'])[0]; };
