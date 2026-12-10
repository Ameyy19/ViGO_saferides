import { esc, icon, api, toast, $, $$, modal, formData, fmtDT, confirmBox, avatar } from '../util.js';
import { store } from '../live.js';

const ROLE = { admin: 'Full control, users, settings, device keys', operator: 'Handle SOS, tracking, drivers, zones', viewer: 'Watch only' };

export default function users(el, params, ctx) {
  ctx.setTitle('Users', 'Who can sign in to the command centre');
  if (store.user.role !== 'admin') { el.innerHTML = '<div class="empty">Admins only.</div>'; return; }
  ctx.actions(`<button class="btn primary" id="add">${icon('plus', 'sm')} Add user</button>`).querySelector('#add').onclick = () => edit(null);
  el.innerHTML = `<div class="card" style="overflow:auto"><table class="tbl"><thead><tr><th>User</th><th>Role</th><th>Status</th><th>Last sign-in</th><th>Created</th><th></th></tr></thead><tbody id="tb"></tbody></table></div>
    <div class="grid3" style="margin-top:16px">${Object.entries(ROLE).map(([r, d]) => `<div class="card card-b"><b style="text-transform:capitalize">${r}</b><div class="small muted" style="margin-top:4px">${d}</div></div>`).join('')}</div>`;
  let list = [];
  async function load() {
    list = await api('/users');
    $('#tb').innerHTML = list.map((u) => `<tr class="click" data-id="${u.id}"><td><div class="row">${avatar({ name: u.name })}<div><b>${esc(u.name)}</b><div class="small muted mono">${esc(u.username)}</div></div></div></td>
      <td><span class="badge ${u.role === 'admin' ? 'crit' : u.role === 'operator' ? 'info' : 'off'}">${u.role.toUpperCase()}</span></td>
      <td>${u.active ? '<span class="badge ok">ACTIVE</span>' : '<span class="badge off">DISABLED</span>'}</td>
      <td class="small">${fmtDT(u.last_login)}</td><td class="small">${fmtDT(u.created_at)}</td><td>${icon('chev')}</td></tr>`).join('');
    $$('#tb tr').forEach((tr) => tr.onclick = () => edit(list.find((u) => String(u.id) === tr.dataset.id)));
  }
  function edit(u) {
    modal({
      title: u ? `Edit ${esc(u.username)}` : 'Add user',
      body: `<div class="grid2">
        <div class="field"><label>Username</label><input class="input mono" name="username" value="${esc(u ? u.username : '')}" ${u ? 'readonly' : ''}></div>
        <div class="field"><label>Full name</label><input class="input" name="name" value="${esc(u ? u.name : '')}"></div>
        <div class="field"><label>Role</label><select class="input" name="role">${Object.keys(ROLE).map((r) => `<option ${u && u.role === r ? 'selected' : !u && r === 'operator' ? 'selected' : ''}>${r}</option>`).join('')}</select></div>
        <div class="field"><label>${u ? 'Reset password' : 'Password'}</label><input class="input" type="password" name="password" placeholder="${u ? 'leave blank to keep' : 'min. 6 characters'}"></div>
        ${u ? `<label class="check span2"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Account active</label>` : ''}</div>`,
      actions: [
        ...(u && u.id !== store.user.id ? [{ label: `${icon('trash', 'sm')} Delete`, cls: 'ghost', onClick: async () => {
          if (!await confirmBox(`Delete ${esc(u.username)}?`, 'Their past actions stay in the audit trail.', 'Delete')) return false;
          await api(`/users/${u.id}`, { method: 'DELETE' }); toast('User deleted', 'ok'); load();
        } }] : []),
        { label: 'Cancel' },
        { label: u ? 'Save' : 'Create', cls: 'primary', onClick: async (m) => {
          const b = formData(m);
          if (u) await api(`/users/${u.id}`, { method: 'PUT', body: b }); else await api('/users', { method: 'POST', body: b });
          toast('Saved', 'ok'); load();
        } },
      ],
    });
  }
  load();
}
