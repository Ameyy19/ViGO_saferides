import { esc, icon, api, toast, $, $$, fmtDT, dur, confirmBox, copy } from '../util.js';
import { on, devices, store } from '../live.js';

export default function recordings(el, params, ctx) {
  ctx.setTitle('Recordings', 'Cabin audio captured during SOS and tracking mode');
  let kind = '', device = '', rows = [];
  el.innerHTML = `
  <div class="toolbar">
    <div class="seg" id="k"><button data-k="" class="on">All</button><button data-k="sos">SOS evidence</button><button data-k="tracking">Tracking</button></div>
    <select class="input" id="dev" style="width:200px"><option value="">All devices</option>${devices().map((d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('')}</select>
    <span class="grow"></span><span class="small muted" id="tot"></span>
  </div>
  <div class="card" style="overflow:auto"><table class="tbl"><thead><tr><th>#</th><th>Type</th><th>Device</th><th>Started</th><th>Length</th><th>Started by</th><th>Playback</th><th>Integrity</th><th></th></tr></thead><tbody id="tb"></tbody></table></div>
  <div class="small muted" style="margin-top:12px">${icon('lock', 'sm')} SOS recordings are evidence: they cannot be deleted from the panel, every download is written to the audit log, and each file carries a SHA-256 hash taken when it was closed.</div>`;
  $$('#k button').forEach((b) => b.onclick = () => { kind = b.dataset.k; $$('#k button').forEach((x) => x.classList.toggle('on', x === b)); load(); });
  $('#dev').onchange = (e) => { device = e.target.value; load(); };

  async function load() {
    const q = new URLSearchParams();
    if (kind) q.set('kind', kind);
    if (device) q.set('device', device);
    rows = await api(`/recordings?${q}`);
    const total = rows.reduce((s, r) => s + (r.duration_s || 0), 0);
    $('#tot').textContent = `${rows.length} recordings · ${dur(total)} total`;
    $('#tb').innerHTML = rows.length ? rows.map((r) => `<tr>
      <td class="mono">#${r.id}</td>
      <td>${r.kind === 'sos' ? '<span class="badge crit">SOS</span>' : '<span class="badge track">TRACKING</span>'}${r.incident_id ? `<div class="tiny"><a href="#/incidents/${r.incident_id}">incident #${r.incident_id}</a></div>` : ''}</td>
      <td>${esc(r.device_name || r.device_id)}</td>
      <td class="small nowrap">${fmtDT(r.started_at)}</td>
      <td class="mono">${r.ended_at ? dur(r.duration_s) : '<span class="badge crit">LIVE</span>'}</td>
      <td class="small">${esc(r.started_by || '—')}</td>
      <td>${r.ended_at ? `<audio controls preload="none" src="/api/recordings/${r.id}/file"></audio>` : '<span class="muted small">recording…</span>'}</td>
      <td>${r.sha256 ? `<button class="btn sm ghost mono" data-h="${esc(r.sha256)}" title="${esc(r.sha256)}">${esc(r.sha256.slice(0, 10))}…</button>` : '—'}</td>
      <td class="nowrap">${r.ended_at ? `<a class="btn sm icon" href="/api/recordings/${r.id}/file?download=1" title="Download WAV">${icon('download', 'sm')}</a>` : ''}
        ${store.user.role === 'admin' && r.kind !== 'sos' && r.ended_at ? `<button class="btn sm icon ghost" data-del="${r.id}" title="Delete">${icon('trash', 'sm')}</button>` : ''}</td></tr>`).join('')
      : `<tr><td colspan="9"><div class="empty">${icon('mic')}<div>No recordings yet. Audio is recorded only while a hub is in SOS or tracking mode.</div></div></td></tr>`;
    $$('[data-h]').forEach((b) => b.onclick = () => copy(b.dataset.h));
    $$('[data-del]').forEach((b) => b.onclick = async () => {
      if (!await confirmBox('Delete recording?', 'This tracking recording will be removed permanently.', 'Delete')) return;
      try { await api(`/recordings/${b.dataset.del}`, { method: 'DELETE' }); toast('Deleted', 'ok'); load(); } catch (e) { toast(esc(e.message), 'crit'); }
    });
  }
  load();
  const off = on('recording', load);
  return () => off();
}
