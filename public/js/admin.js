// Admin page: dashboard, shops, employees, one employee's detail.
// (The API still calls employees "staff"; everything the admin sees says "employee".)
const $ = (id) => document.getElementById(id);
let meta = { cities: [], outcomes: {} };
let staffList = [];
let shops = [];
const selected = new Set();

// Table cell with a label, so rows can turn into cards on phones.
const td = (label, html, cls = '', attrs = '') =>
  `<td data-label="${label}"${cls ? ` class="${cls}"` : ''}${attrs ? ` ${attrs}` : ''}><div class="cv">${html}</div></td>`;

const sbar = (g, y, r, b = 0) => {
  const t = g + y + r + b;
  const w = (n) => `${t ? (n / t) * 100 : 0}%`;
  return `<div class="sbar"><span class="g" style="width:${w(g)}"></span><span class="b" style="width:${w(b)}"></span><span class="y" style="width:${w(y)}"></span><span class="r" style="width:${w(r)}"></span></div>`;
};

const lastResult = (s) => (s.last_outcome
  ? `<b>${esc(s.last_outcome)}</b>${s.last_remarks ? `<div class="muted">${esc(s.last_remarks)}</div>` : ''}<div class="muted">${esc(fmtWhen(s.last_called_at))}</div>`
  : '<span class="muted">—</span>');

// ---------- boot / routing ----------
(async function init() {
  const me = await api('/api/me');
  if (me.role !== 'admin') { location.href = '/employee.html'; return; }
  $('who').textContent = `Signed in as ${me.name}`;
  await reloadMeta();
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => go(t.dataset.tab)));
  window.addEventListener('hashchange', route);
  route();
})();

function go(hash) {
  if (location.hash === `#${hash}`) route(); else location.hash = hash;
}

window.refreshPage = () => route(); // refresh button / pull-down: reload the open view

function route() {
  const [name, arg] = location.hash.slice(1).split('/');
  const view = ['dashboard', 'shops', 'employees', 'employee', 'reports'].includes(name) ? name : 'dashboard';
  const tab = view === 'employee' ? 'employees' : view;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
  document.querySelectorAll('main.page').forEach((m) => m.classList.toggle('hidden', m.id !== `tab-${view}`));
  window.scrollTo(0, 0);
  closeModal();
  ({ dashboard: loadDashboard, shops: loadShops, employees: loadEmployees, employee: () => loadEmployee(Number(arg)),
    reports: () => loadReports(arg || '') })[view]();
}

async function reloadMeta() {
  [meta, staffList] = await Promise.all([api('/api/meta'), api('/api/admin/staff')]);
  const cityOpts = meta.cities.map((c) => `<option>${esc(c)}</option>`).join('');
  for (const id of ['d-city', 's-city', 'r-city']) {
    const sel = $(id); const v = sel.value;
    sel.innerHTML = `<option value="">All cities</option>${cityOpts}`;
    sel.value = v;
  }
  const staffOpts = staffList.map((s) => `<option value="${s.id}">${esc(s.name)}${s.active ? '' : ' (inactive)'}</option>`).join('');
  const sf = $('s-staff'); const v = sf.value;
  sf.innerHTML = `<option value="">All employees</option><option value="none">— Unassigned —</option>${staffOpts}`;
  sf.value = v;
  const rs = $('r-staff'); const rv = rs.value;
  rs.innerHTML = `<option value="">All employees</option><option value="none">— Unassigned —</option>${staffOpts}`;
  rs.value = rv;
  $('s-bulk-staff').innerHTML = `${staffOpts}<option value="">— Unassign —</option>`;
}

// ---------- dashboard ----------
function dashRange() {
  const r = $('d-range').value;
  if (r === 'today') return { from: today(), to: today() };
  if (r === '7') return { from: today(-6), to: today() };
  if (r === '30') return { from: today(-29), to: today() };
  if (r === 'custom') return { from: $('d-from').value, to: $('d-to').value };
  return {};
}

$('d-range').addEventListener('change', () => {
  const custom = $('d-range').value === 'custom';
  $('d-from').classList.toggle('hidden', !custom);
  $('d-to').classList.toggle('hidden', !custom);
  if (custom && !$('d-from').value) { $('d-from').value = today(-6); $('d-to').value = today(); }
  loadDashboard();
});
['d-from', 'd-to', 'd-city'].forEach((id) => $(id).addEventListener('change', loadDashboard));

const OUTCOME_COLOR = () => {
  const m = {};
  (meta.outcomes.picked || []).forEach((o) => { m[o] = 'var(--green)'; });
  (meta.outcomes.not_picked || []).forEach((o) => { m[o] = 'var(--yellow)'; });
  (meta.outcomes.callback || []).forEach((o) => { m[o] = 'var(--blue)'; });
  m['Add to WhatsApp'] = 'var(--wa)';
  return m;
};

function tilesHtml(list) {
  return list.map(([c, l, v, sub]) => `
    <div class="card tile ${c}">
      <div class="label">${l}</div><div class="value">${v}</div><div class="sub">${sub}</div>
    </div>`).join('');
}

// ---- Storage (admin only) ----
const fmtBytes = (b) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const monthName = (m) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
let storageInfo = null;

async function loadStorage() {
  const st = await api('/api/admin/storage');
  storageInfo = st;
  const pct = st.limit_bytes ? (st.used_bytes / st.limit_bytes) * 100 : 0;
  const level = pct >= 90 ? 'red' : pct >= 70 ? 'yellow' : 'green';
  $('st-plan').textContent = `limit ${fmtBytes(st.limit_bytes)} (free plan)`;
  $('st-used').textContent = `${fmtBytes(st.used_bytes)} used`;
  $('st-pct').textContent = `${pct < 1 ? pct.toFixed(1) : Math.round(pct)}%`;
  $('st-pct').className = `st-pct ${level}`;
  $('st-fill').style.width = `${Math.min(100, Math.max(pct, 0.5))}%`;
  $('st-fill').className = level;
  $('st-note').innerHTML = (level === 'red' ? '<b class="red-text">Almost full — clean up old call history now.</b> '
    : level === 'yellow' ? '<b class="yellow-text">Getting full — consider cleaning up old months.</b> ' : '')
    + `${st.shops} shops · ${st.employees} employees · ${st.total_calls} calls in history. Shops, employees and logins are always kept.`;
}

function openCleanup() {
  const st = storageInfo;
  if (!st || !st.months.length) { toast('No call history to clean up'); return; }
  const thisMonth = new Date().toISOString().slice(0, 7);
  openModal(`
    <div class="modal-head"><h3>Clean up call history</h3><button class="x" data-close aria-label="Close">×</button></div>
    <div class="modal-body">
      <p class="muted small" style="margin-top:0">Choose the months to delete. Shops keep their colour, last result and call count; only the old history rows are removed.</p>
      <div class="month-list">
        ${st.months.map((m) => `
          <label class="month-row">
            <input type="checkbox" value="${esc(m.month)}">
            <span class="m-name">${esc(monthName(m.month))}${m.month === thisMonth ? ' <span class="pill grey">this month</span>' : ''}</span>
            <span class="m-count">${m.calls} call${m.calls === 1 ? '' : 's'}</span>
          </label>`).join('')}
      </div>
      <div class="error hidden"></div>
    </div>
    <div class="modal-foot cl-foot">
      <button type="button" class="btn" id="cl-download" disabled>⬇ Download CSV</button>
      <button type="button" class="btn danger-fill" id="cl-delete" disabled>🗑 Delete</button>
      <button type="button" class="btn cl-cancel" data-close>Cancel</button>
    </div>`);
  const m = $('modal');
  const picked = () => [...m.querySelectorAll('.month-row input:checked')].map((i) => i.value);
  const count = () => st.months.filter((x) => picked().includes(x.month)).reduce((a, x) => a + x.calls, 0);
  const refresh = () => {
    const n = picked().length;
    $('cl-download').disabled = !n;
    $('cl-delete').disabled = !n;
    $('cl-delete').textContent = n ? `🗑 Delete ${count()} calls` : '🗑 Delete';
  };
  m.querySelectorAll('.month-row input').forEach((i) => i.addEventListener('change', refresh));
  let downloaded = false;
  $('cl-download').addEventListener('click', () => {
    downloaded = true;
    location.href = `/api/admin/export/calls.csv?months=${encodeURIComponent(picked().join(','))}`;
  });
  $('cl-delete').addEventListener('click', async () => {
    const months = picked();
    const names = months.map(monthName).join(', ');
    const warn = downloaded ? '' : '\n\nYou have not downloaded a copy (CSV) of these calls.';
    if (!(await askConfirm(`Delete ${count()} calls from ${names}?\n\nThis cannot be undone.${warn}`, `Delete ${count()} calls`))) return;
    const err = m.querySelector('.error');
    try {
      $('cl-delete').disabled = true;
      const r = await api('/api/admin/storage/cleanup', { method: 'POST', body: { months, confirm: 'DELETE' } });
      closeModal();
      toast(`Deleted ${r.deleted_calls} calls`);
      loadDashboard().catch(() => {});
    } catch (ex) {
      err.textContent = ex.message; err.classList.remove('hidden'); $('cl-delete').disabled = false;
    }
  });
}
document.addEventListener('DOMContentLoaded', () => {
  const b = $('st-clean');
  if (b) b.addEventListener('click', () => (storageInfo ? openCleanup() : loadStorage().then(openCleanup)));
});

async function loadDashboard() {
  loadStorage().catch(() => {});
  loadPie($('d-city').value).catch(() => {});
  const range = dashRange();
  const city = $('d-city').value;
  $('d-export').href = `/api/admin/export/calls.csv${qs(range)}`;
  const s = await api(`/api/admin/stats${qs({ ...range, city })}`);

  const pct = (n) => (s.total_shops ? Math.round((n / s.total_shops) * 100) : 0);
  $('d-tiles').innerHTML = tilesHtml([
    ['', 'Total calls', s.total_calls, `${s.calls_today} today`],
    ['green', 'Picked', s.green, `${pct(s.green)}% of shops · ${s.whatsapp || 0} on WhatsApp`],
    ['blue', 'Call later', s.blue || 0, `${pct(s.blue || 0)}% of shops`],
    ['yellow', 'Not picked', s.yellow, `${pct(s.yellow)}% of shops`],
    ['red', 'Not called', s.red, `${pct(s.red)}% of shops`],
    ['', 'Total shops', s.total_shops, `${s.unassigned} unassigned`],
  ]);

  $('d-progress').textContent = `${s.total_shops - s.red} of ${s.total_shops} shops called at least once`;

  $('d-staff').innerHTML = s.staff.length ? s.staff.map((st) => `
    <tr class="clickable" onclick="quickEmployee(${st.id})">
      ${td('Employee', `<a class="emp-link">${esc(st.name)}</a>${st.active ? '' : ' <span class="pill grey">inactive</span>'}`, 'card-title')}
      ${td('Shops', st.shops, 'num')}
      ${td('Status', `${sbar(st.green, st.yellow, st.red, st.blue || 0)}<div class="small muted" style="margin-top:4px">${st.green} 🟢 · ${st.blue || 0} 🔵 · ${st.yellow} 🟡 · ${st.red} 🔴${st.whatsapp ? ` · ${st.whatsapp} 💬` : ''}</div>`, 'wide-cell')}
      ${td('Calls', st.calls, 'num')}
      ${td('Picked %', `${st.pick_rate}%`, 'num')}
    </tr>`).join('') : '<tr><td colspan="5" class="empty">No employees yet</td></tr>';

  const oc = OUTCOME_COLOR();
  const maxO = Math.max(1, ...s.by_outcome.map((o) => o.n));
  $('d-outcomes').innerHTML = s.by_outcome.length ? s.by_outcome.map((o) => `
    <div class="hbar"><span>${esc(o.outcome)}</span>
      <div class="track"><div class="fill" style="width:${(o.n / maxO) * 100}%;background:${oc[o.outcome]}"></div></div>
      <span class="n">${o.n}</span></div>`).join('') : '<div class="empty">No calls in this period</div>';

  $('d-cities').innerHTML = s.by_city.map((c) => `
    <div class="hbar"><span>${esc(c.city)}</span>${sbar(c.green, c.yellow, c.red, c.blue || 0)}<span class="n">${c.green + c.yellow + c.red + (c.blue || 0)}</span></div>`).join('')
    || '<div class="empty">No shops</div>';
}

// Dashboard: tap an employee -> popup with every assigned shop and its status.
window.quickEmployee = async (id) => {
  const d = await api(`/api/admin/staff/${id}`);
  const u = d.employee;
  const st = d.stats;
  let filter = '';
  openModal(`
    <div class="modal-head">
      <div><h3>${esc(u.name)} ${u.active ? '' : '<span class="pill grey">inactive</span>'}</h3>
        <div class="small muted">${st.shops} shops · ${st.calls} calls (${st.calls_today} today) · ${st.pick_rate}% picked</div></div>
      <button class="x" data-close aria-label="Close">×</button>
    </div>
    <div class="modal-body">
      ${sbar(st.green, st.yellow, st.red, st.blue || 0)}
      <div class="chips" id="q-chips" style="margin:12px 0"></div>
      <div class="qlist" id="q-list"></div>
    </div>
    <div class="modal-foot">
      <button class="btn" data-close>Close</button>
      <button class="btn primary" onclick="go('employee/${u.id}')">Open full page ›</button>
    </div>`, { wide: true });
  const render = () => {
    const chip = (val, label, n) =>
      `<button class="chip ${filter === val ? 'active' : ''}" data-s="${val}">${label} <span class="count">${n}</span></button>`;
    $('q-chips').innerHTML = chip('', 'All', st.shops) + chip('not_called', '🔴 Not called', st.red) +
      chip('not_picked', '🟡 Not picked', st.yellow) + chip('callback', '🔵 Call later', st.blue || 0) + chip('picked', '🟢 Picked', st.green);
    const list = d.shops.filter((s) => !filter || s.status === filter);
    $('q-list').innerHTML = list.length ? list.map((s) => `
      <div class="qrow ${s.color}" onclick="openShop(${s.id})">
        <div class="qmain">
          <div class="shop-name">${esc(s.name)}</div>
          <div class="small muted">${esc(s.city)} · ${s.phone ? esc(s.phone) : 'No number'}</div>
          ${s.last_outcome ? `<div class="small"><b>${esc(s.last_outcome)}</b>${s.last_remarks ? ` — ${esc(s.last_remarks)}` : ''} <span class="muted">· ${esc(fmtWhen(s.last_called_at))}</span></div>` : ''}
        </div>
        ${statusPill(s.status)}
      </div>`).join('') : `<div class="empty">${d.shops.length ? 'No shops with this status.' : 'No shops assigned yet.'}</div>`;
  };
  render();
  $('q-chips').addEventListener('click', (e) => {
    const b = e.target.closest('.chip');
    if (b) { filter = b.dataset.s; render(); }
  });
};

// ---------- shops ----------
function shopFilters() {
  return { q: $('s-q').value, city: $('s-city').value, status: $('s-status').value, staff_id: $('s-staff').value };
}

let qTimer;
const PAGE_SIZE = 50;
let page = 0;
$('s-q').addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(() => { page = 0; loadShops(); }, 200); });
['s-city', 's-status', 's-staff'].forEach((id) => $(id).addEventListener('change', () => { page = 0; loadShops(); }));

async function loadShops() {
  const f = shopFilters();
  $('s-export').href = `/api/admin/export/shops.csv${qs(f)}`;
  shops = await api(`/api/admin/shops${qs(f)}`);
  $('s-count').textContent = `${shops.length} shop${shops.length === 1 ? '' : 's'}`;
  const ids = new Set(shops.map((s) => s.id));
  for (const id of [...selected]) if (!ids.has(id)) selected.delete(id);
  renderShops();
}

function renderShops() {
  const pages = Math.max(1, Math.ceil(shops.length / PAGE_SIZE));
  page = Math.min(page, pages - 1);
  const rows = shops.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  $('s-pager').innerHTML = pages > 1 ? `
    <button class="btn sm" ${page === 0 ? 'disabled' : ''} onclick="goPage(-1)">‹ Prev</button>
    <span class="muted small">Page ${page + 1} of ${pages} · ${page * PAGE_SIZE + 1}–${page * PAGE_SIZE + rows.length} of ${shops.length}</span>
    <button class="btn sm" ${page >= pages - 1 ? 'disabled' : ''} onclick="goPage(1)">Next ›</button>` : '';
  $('s-rows').innerHTML = rows.length ? rows.map((s) => `
    <tr class="row-${s.color}">
      ${td('', `<input type="checkbox" data-id="${s.id}" ${selected.has(s.id) ? 'checked' : ''} aria-label="Select ${esc(s.name)}">`, 'check-cell')}
      ${td('Shop', `<div class="shop-name">${esc(s.name)}</div><div class="small muted">${esc(s.details)}</div>`, 'clickable card-title', `onclick="openShop(${s.id})"`)}
      ${td('City', esc(s.city))}
      ${td('Phone', s.phone ? `<a href="${telHref(s.phone)}">${esc(s.phone)}</a>` : '<span class="muted">No number</span>', 'nowrap')}
      ${td('Employee', s.staff_name ? `<a href="#employee/${s.staff_id}">${esc(s.staff_name)}</a>` : '<span class="pill grey">Unassigned</span>')}
      ${td('Status', statusPill(s.status))}
      ${td('Calls', s.call_count, 'num')}
      ${td('Last result', lastResult(s), 'small')}
      ${td('', `<button class="btn sm" onclick="editShop(${s.id})">Edit</button>
        <button class="btn sm danger" onclick="deleteShop(${s.id})">Delete</button>`, 'nowrap row-actions')}
    </tr>`).join('') : '<tr><td colspan="9" class="empty">No shops match these filters</td></tr>';
  syncBulk();
}

window.goPage = (d) => { page += d; renderShops(); window.scrollTo(0, 0); };

$('s-rows').addEventListener('change', (e) => {
  if (!e.target.dataset.id) return;
  const id = Number(e.target.dataset.id);
  if (e.target.checked) selected.add(id); else selected.delete(id);
  syncBulk();
});
// "Select all" picks every shop matching the filters, across all pages.
$('s-all').addEventListener('change', (e) => {
  shops.forEach((s) => (e.target.checked ? selected.add(s.id) : selected.delete(s.id)));
  renderShops();
});
$('s-bulk-clear').addEventListener('click', () => { selected.clear(); renderShops(); });

async function setColor(shopIds, status) {
  const r = await api('/api/admin/shops/status', { method: 'POST', body: { shop_ids: shopIds, status } });
  toast(`${r.updated} shop(s) changed to ${STATUS_LABEL[status]}`);
  return r;
}

$('s-color-go').addEventListener('click', async () => {
  const status = $('s-color').value;
  if (!status) { toast('Pick a color first', true); return; }
  try {
    await setColor([...selected], status);
    selected.clear();
    $('s-color').value = '';
    loadShops();
  } catch (ex) { toast(ex.message, true); }
});
$('s-bulk-go').addEventListener('click', async () => {
  const staff_id = $('s-bulk-staff').value || null;
  try {
    const r = await api('/api/admin/shops/assign', { method: 'POST', body: { shop_ids: [...selected], staff_id } });
    const who = staff_id ? staffList.find((s) => s.id === Number(staff_id)).name : 'nobody';
    toast(`${r.updated} shop(s) assigned to ${who}`);
    selected.clear();
    loadShops();
  } catch (ex) { toast(ex.message, true); }
});

function syncBulk() {
  $('s-bulk').classList.toggle('hidden', selected.size === 0);
  $('s-selcount').textContent = `${selected.size} selected`;
  $('s-all').checked = shops.length > 0 && shops.every((s) => selected.has(s.id));
}

function shopForm(s = {}) {
  const staffOpts = staffList.filter((u) => u.active || u.id === s.staff_id)
    .map((u) => `<option value="${u.id}" ${u.id === s.staff_id ? 'selected' : ''}>${esc(u.name)}</option>`).join('');
  return `
    <div class="modal-head"><h3>${s.id ? 'Edit shop' : 'Add shop'}</h3><button class="x" data-close aria-label="Close">×</button></div>
    <form id="shop-form">
      <div class="modal-body form-grid">
        <label class="field full">Shop name<input name="name" required value="${esc(s.name || '')}"></label>
        <label class="field">City<input name="city" required list="city-list" value="${esc(s.city || '')}"></label>
        <label class="field">Phone (leave empty if not known yet)<input name="phone" type="tel" value="${esc(s.phone || '')}" placeholder="+91 98765 43210"></label>
        <label class="field full">Details<textarea name="details" rows="3" placeholder="Area, owner name, what they sell…">${esc(s.details || '')}</textarea></label>
        <label class="field full">Assigned employee
          <select name="staff_id"><option value="">— Unassigned —</option>${staffOpts}</select>
        </label>
        <datalist id="city-list">${meta.cities.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
        <div class="error full hidden"></div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn" data-close>Cancel</button>
        <button class="btn primary">${s.id ? 'Save' : 'Add shop'}</button>
      </div>
    </form>`;
}

function bindForm(onSubmit) {
  const form = document.querySelector('#modal form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = form.querySelector('.error');
    err.classList.add('hidden');
    try { await onSubmit(formData(form), form); } catch (ex) { err.textContent = ex.message; err.classList.remove('hidden'); }
  });
}

$('s-add').addEventListener('click', () => {
  openModal(shopForm());
  bindForm(async (body) => {
    await api('/api/admin/shops', { method: 'POST', body });
    closeModal(); toast('Shop added'); await reloadMeta(); loadShops();
  });
});

window.editShop = (id) => {
  const s = shops.find((x) => x.id === id);
  openModal(shopForm(s));
  bindForm(async (body) => {
    await api(`/api/admin/shops/${id}`, { method: 'PUT', body });
    closeModal(); toast('Shop saved'); await reloadMeta(); loadShops();
  });
};

window.deleteShop = async (id) => {
  const s = shops.find((x) => x.id === id);
  if (!(await askConfirm(`Delete "${s.name}" and its ${s.call_count} call record(s)? This cannot be undone.`, 'Delete shop'))) return;
  try {
    await api(`/api/admin/shops/${id}`, { method: 'DELETE' });
    toast('Shop deleted'); selected.delete(id); loadShops();
  } catch (ex) { toast(ex.message, true); }
};

window.openShop = async (id) => {
  const { shop: s, calls } = await api(`/api/admin/shops/${id}`);
  openModal(`
    <div class="modal-head">
      <div><h3>${esc(s.name)}</h3><div class="small muted">${esc(s.city)} · ${s.phone ? `<a href="${telHref(s.phone)}">${esc(s.phone)}</a>` : 'No number'}</div></div>
      <button class="x" data-close aria-label="Close">×</button>
    </div>
    <div class="modal-body">
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
        ${statusPill(s.status)}
        ${s.staff_name ? `<a class="pill grey" href="#employee/${s.staff_id}">Employee: ${esc(s.staff_name)}</a>` : '<span class="pill grey">Unassigned</span>'}
        <span class="pill grey">${s.call_count} call(s)</span>
        ${s.callback_at ? `<span class="pill blue">🕐 Call back ${esc(fmtLater(s.callback_at))}</span>` : ''}
        ${s.wa_reveal ? `<span class="pill green">💬 Number shown to ${esc(s.wa_by || 'an employee')} for WhatsApp</span>` : ''}
      </div>
      ${s.details ? `<p style="margin:0 0 16px">${esc(s.details)}</p>` : ''}
      <div class="color-set">
        <span class="small muted" style="font-weight:600">Change color:</span>
        ${['not_called', 'not_picked', 'callback', 'picked'].map((st) => `
          <button class="opt ${STATUS_COLOR[st]}-opt ${s.status === st ? 'sel' : ''}" data-st="${st}" ${s.status === st ? 'disabled' : ''}>
            <span class="dot ${STATUS_COLOR[st]}"></span> ${STATUS_LABEL[st]}
          </button>`).join('')}
      </div>
      <h3 style="margin-bottom:6px">Call history</h3>
      ${historyHtml(calls)}
    </div>`, { wide: true });
  document.querySelectorAll('#modal [data-st]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await setColor([id], b.dataset.st);
      openShop(id);
      refreshCurrent();
    } catch (ex) { toast(ex.message, true); }
  }));
};

// Reload whatever page is showing (after a change made in a popup).
function refreshCurrent() {
  const [name, arg] = location.hash.slice(1).split('/');
  if (name === 'shops') loadShops();
  else if (name === 'employee') loadEmployee(Number(arg));
  else if (name === 'employees') loadEmployees();
  else loadDashboard();
}

$('s-import').addEventListener('click', () => {
  const names = staffList.map((s) => s.username).slice(0, 8).join(', ');
  openModal(`
    <div class="modal-head"><h3>Import shops from CSV</h3><button class="x" data-close aria-label="Close">×</button></div>
    <form>
      <div class="modal-body">
        <p class="muted small" style="margin-top:0">
          First row must be the header. Required columns: <b>name, city, phone</b> (phone may be empty).
          Optional: <b>details, employee_username</b> (e.g. ${esc(names)}…).
        </p>
        <label class="field">CSV file<input type="file" accept=".csv,text/csv" id="csv-file"></label>
        <label class="field" style="margin-top:12px">…or paste CSV
          <textarea name="csv" id="csv-text" rows="8" placeholder="name,details,city,phone,employee_username&#10;Raj Kirana,Near station,Mumbai,+91 98200 12345,rahul"></textarea>
        </label>
        <div class="error hidden"></div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn" data-close>Cancel</button>
        <button class="btn primary">Import</button>
      </div>
    </form>`);
  $('csv-file').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (f) $('csv-text').value = await f.text();
  });
  bindForm(async (body) => {
    const r = await api('/api/admin/shops/import', { method: 'POST', body });
    if (r.errors.length) {
      const err = document.querySelector('#modal .error');
      err.innerHTML = `Imported ${r.added}.${r.duplicates ? ` ${r.duplicates} already in the list (skipped).` : ''} Skipped ${r.errors.length}:<br>${r.errors.map(esc).join('<br>')}`;
      err.classList.remove('hidden');
    } else closeModal();
    toast(`Imported ${r.added} shop(s)${r.duplicates ? ` · ${r.duplicates} already in the list, skipped` : ''}`);
    await reloadMeta(); loadShops();
  });
});

// ---------- employees list ----------
$('t-q').addEventListener('input', () => renderEmployees());

async function loadEmployees() {
  staffList = await api('/api/admin/staff');
  renderEmployees();
}

function renderEmployees() {
  const q = $('t-q').value.toLowerCase().trim();
  const list = staffList.filter((s) => !q || `${s.name} ${s.username} ${s.phone}`.toLowerCase().includes(q));
  $('t-rows').innerHTML = list.length ? list.map((s) => `
    <tr class="clickable" onclick="go('employee/${s.id}')">
      ${td('Name', `<a class="emp-link">${esc(s.name)}</a>`, 'card-title')}
      ${td('Username', `<code>${esc(s.username)}</code>`)}
      ${td('Phone', s.phone ? `<a href="${telHref(s.phone)}" onclick="event.stopPropagation()">${esc(s.phone)}</a>` : '<span class="muted">—</span>')}
      ${td('Shops', s.shop_count, 'num')}
      ${td('Calls', s.call_count, 'num')}
      ${td('Status', s.active ? '<span class="pill green">Active</span>' : '<span class="pill grey">Inactive</span>')}
      ${td('', `<button class="btn sm" onclick="event.stopPropagation();editEmployee(${s.id})">Edit</button>`, 'nowrap row-actions')}
    </tr>`).join('') : `<tr><td colspan="7" class="empty">${staffList.length ? 'No employees match.' : 'No employees yet. Add your first employee.'}</td></tr>`;
}

// ---------- one employee ----------
let emp = null;
let empStatus = '';
$('e-q').addEventListener('input', () => renderEmpShops());
$('e-chips').addEventListener('click', (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  empStatus = b.dataset.s;
  renderEmpShops();
});
$('e-assign').addEventListener('click', () => {
  // Jump to Shops showing unassigned ones, with this employee pre-picked for "Assign to".
  const id = emp.employee.id;
  $('s-staff').value = 'none'; $('s-q').value = ''; $('s-city').value = ''; $('s-status').value = '';
  selected.clear();
  go('shops');
  $('s-bulk-staff').value = String(id);
});

async function loadEmployee(id) {
  try {
    emp = await api(`/api/admin/staff/${id}`);
  } catch (ex) {
    toast(ex.message, true); go('employees'); return;
  }
  empStatus = '';
  $('e-q').value = '';
  const u = emp.employee;
  const st = emp.stats;
  $('e-head').innerHTML = `
    <div class="avatar">${esc(u.name.split(' ').map((p) => p[0]).join('').slice(0, 2).toUpperCase())}</div>
    <div class="emp-info">
      <h2>${esc(u.name)} ${u.active ? '<span class="pill green">Active</span>' : '<span class="pill grey">Inactive</span>'}</h2>
      <div class="muted">Login: <code>${esc(u.username)}</code>${u.phone ? ` · <a href="${telHref(u.phone)}">${esc(u.phone)}</a>` : ''}</div>
      <div class="muted small">Last call: ${esc(fmtWhen(st.last_call_at))}</div>
    </div>
    <div class="emp-actions">
      <button class="btn" onclick="editEmployee(${u.id})">✏️ Edit details</button>
      <button class="btn" onclick="changePassword(${u.id})">🔑 Change password</button>
      ${u.active
    ? `<button class="btn" onclick="setActive(${u.id}, false)">⏸ Deactivate</button>`
    : `<button class="btn" onclick="setActive(${u.id}, true)">▶️ Activate</button>`}
      <button class="btn danger" onclick="deleteEmployee(${u.id})">🗑 Delete</button>
    </div>`;
  const pct = (n) => (st.shops ? Math.round((n / st.shops) * 100) : 0);
  $('e-tiles').innerHTML = tilesHtml([
    ['', 'Total calls', st.calls, `${st.calls_today} today · ${st.pick_rate}% picked`],
    ['green', 'Picked', st.green, `${pct(st.green)}% of shops`],
    ['blue', 'Call later', st.blue || 0, `${pct(st.blue || 0)}% of shops`],
    ['yellow', 'Not picked', st.yellow, `${pct(st.yellow)}% of shops`],
    ['red', 'Not called', st.red, `${pct(st.red)}% of shops`],
    ['', 'Shops assigned', st.shops, ''],
  ]);
  $('e-sbar').outerHTML = sbar(st.green, st.yellow, st.red, st.blue || 0).replace('class="sbar"', 'class="sbar" id="e-sbar"');
  $('e-progress').textContent = `${st.shops - st.red} of ${st.shops} called at least once`;
  $('e-calls').innerHTML = emp.calls.length ? `<div class="history">${emp.calls.map((c) => `
    <div class="hist-item clickable" onclick="openShop(${c.shop_id})">
      <span class="dot ${c.color}"></span>
      <div>
        <div><b>${esc(c.shop_name)}</b> · ${esc(c.outcome)}</div>
        ${c.remarks ? `<div>${esc(c.remarks)}</div>` : ''}
        <div class="meta">${esc(fmtWhen(c.created_at))}</div>
      </div>
    </div>`).join('')}</div>` : '<div class="empty">No calls yet</div>';
  renderEmpShops();
}

function renderEmpShops() {
  const st = emp.stats;
  const chip = (val, label, n) =>
    `<button class="chip ${empStatus === val ? 'active' : ''}" data-s="${val}">${label} <span class="count">${n}</span></button>`;
  $('e-chips').innerHTML = chip('', 'All', st.shops) + chip('not_called', '🔴', st.red) +
    chip('not_picked', '🟡', st.yellow) + chip('callback', '🔵', st.blue || 0) + chip('picked', '🟢', st.green);
  const q = $('e-q').value.toLowerCase().trim();
  const list = emp.shops.filter((s) => (!empStatus || s.status === empStatus) &&
    (!q || `${s.name} ${s.details} ${s.city} ${s.phone}`.toLowerCase().includes(q)));
  $('e-count').textContent = `(${emp.shops.length})`;
  $('e-shops').innerHTML = list.length ? list.map((s) => `
    <tr class="row-${s.color} clickable" onclick="openShop(${s.id})">
      ${td('Shop', `<div class="shop-name">${esc(s.name)}</div><div class="small muted">${esc(s.details)}</div>`, 'card-title')}
      ${td('City', esc(s.city))}
      ${td('Phone', s.phone ? `<a href="${telHref(s.phone)}" onclick="event.stopPropagation()">${esc(s.phone)}</a>` : '<span class="muted">No number</span>', 'nowrap')}
      ${td('Status', statusPill(s.status))}
      ${td('Calls', s.call_count, 'num')}
      ${td('Last result', lastResult(s), 'small')}
    </tr>`).join('') : `<tr><td colspan="6" class="empty">${emp.shops.length ? 'No shops match.' : 'No shops assigned yet.'}</td></tr>`;
}

// ---------- add / edit employee ----------
function genPassword() {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(crypto.getRandomValues(new Uint32Array(8)), (n) => chars[n % chars.length]).join('');
}

function employeeForm(s = {}) {
  const isNew = !s.id;
  return `
    <div class="modal-head"><h3>${isNew ? 'Add employee' : `Edit ${esc(s.name)}`}</h3><button class="x" data-close aria-label="Close">×</button></div>
    <form>
      <div class="modal-body form-grid">
        <label class="field">Full name<input name="name" required value="${esc(s.name || '')}"></label>
        <label class="field">Phone (optional)<input name="phone" type="tel" value="${esc(s.phone || '')}"></label>
        <label class="field">Username (for login)<input name="username" required autocomplete="off" autocapitalize="none" value="${esc(s.username || '')}"></label>
        ${isNew ? `<label class="field">Password${passwordInput()}</label>
        <div class="muted small full">Share the username and password with the employee. They will only see shops you assign to them.</div>` : ''}
        <div class="error full hidden"></div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn" data-close>Cancel</button>
        <button class="btn primary">${isNew ? 'Add employee' : 'Save'}</button>
      </div>
    </form>`;
}

$('t-add').addEventListener('click', () => {
  openModal(employeeForm());
  $('pw-gen').addEventListener('click', () => { $('pw').value = genPassword(); });
  bindForm(async (body) => {
    const u = await api('/api/admin/staff', { method: 'POST', body });
    closeModal(); toast(`Employee added. Login: ${body.username}`); await reloadMeta();
    go(`employee/${u.id}`);
  });
});

function passwordInput() {
  return `<div style="display:flex;gap:6px">
      <input name="password" id="pw" type="text" autocomplete="new-password" autocapitalize="none" required minlength="4" style="flex:1">
      <button type="button" class="btn" id="pw-gen">Generate</button>
    </div>`;
}

const findEmployee = (id) => staffList.find((x) => x.id === id) || (emp && emp.employee.id === id ? emp.employee : null);

window.editEmployee = (id) => {
  openModal(employeeForm(findEmployee(id)));
  bindForm(async (body) => {
    await api(`/api/admin/staff/${id}`, { method: 'PUT', body });
    closeModal(); toast('Saved'); await reloadMeta(); refreshCurrent();
  });
};

window.changePassword = (id) => {
  const u = findEmployee(id);
  openModal(`
    <div class="modal-head"><h3>Change password · ${esc(u.name)}</h3><button class="x" data-close aria-label="Close">×</button></div>
    <form>
      <div class="modal-body">
        <label class="field">New password${passwordInput()}</label>
        <p class="muted small">Login stays <code>${esc(u.username)}</code>. ${esc(u.name)} will be logged out on every phone and must log in with the new password.</p>
        <div class="error hidden"></div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn" data-close>Cancel</button>
        <button class="btn primary">Change password</button>
      </div>
    </form>`);
  $('pw-gen').addEventListener('click', () => { $('pw').value = genPassword(); });
  bindForm(async (body) => {
    await api(`/api/admin/staff/${id}`, { method: 'PUT', body: { password: body.password } });
    closeModal(); toast(`Password changed for ${u.name}`);
  });
};

window.setActive = async (id, active) => {
  const u = findEmployee(id);
  if (!active && !(await askConfirm(`Deactivate ${u.name}? They are logged out now and cannot log in until you activate them again. Their shops stay assigned.`, 'Deactivate'))) return;
  try {
    await api(`/api/admin/staff/${id}`, { method: 'PUT', body: { active } });
    toast(active ? `${u.name} can log in again` : `${u.name} is deactivated`);
    await reloadMeta(); refreshCurrent();
  } catch (ex) { toast(ex.message, true); }
};

window.deleteEmployee = async (id) => {
  const u = findEmployee(id);
  const n = emp && emp.employee.id === id ? emp.stats.shops : (u.shop_count || 0);
  if (!(await askConfirm(`Delete ${u.name} (${u.username})?\n\nTheir ${n} shop(s) become unassigned. Their past calls stay in the history. This cannot be undone.`, 'Delete employee'))) return;
  try {
    const r = await api(`/api/admin/staff/${id}`, { method: 'DELETE' });
    toast(`${u.name} deleted. ${r.unassigned} shop(s) now unassigned.`);
    await reloadMeta();
    go('employees');
  } catch (ex) { toast(ex.message, true); }
};

// ===================== Reports =====================
const pctTxt = (n, t) => (!t || !n ? '0%' : n / t < 0.01 ? '<1%' : `${Math.round((n / t) * 100)}%`);
// Categories: shop colour, with WhatsApp split out of green and Rejected out of yellow.
// Colours checked for colour-blind separation (dataviz validator); each always has its name next to it.
const CATS = [
  { key: 'whatsapp', label: 'WhatsApp', icon: '💬', color: '#0891b2' },
  { key: 'picked', label: 'Picked', icon: '🟢', color: '#16a34a' },
  { key: 'callback', label: 'Call later', icon: '🔵', color: '#2563eb' },
  { key: 'not_picked', label: 'Not picked', icon: '🟡', color: '#d99a06' },
  { key: 'rejected', label: 'Rejected', icon: '⛔', color: '#9333ea' },
  { key: 'not_called', label: 'Not called', icon: '🔴', color: '#dc2626' },
];
const CAT = Object.fromEntries(CATS.map((c) => [c.key, c]));
const catPill = (k) => `<span class="cat-pill" style="--c:${CAT[k].color}"><span class="dot" style="background:${CAT[k].color}"></span>${CAT[k].label}</span>`;

// Donut chart: one slice per category, 2px white gaps, hover shows the count, tap opens the report.
function pieSvg(counts, total) {
  const R = 80, r0 = 50, C = 100;
  const pt = (a, rad) => [C + rad * Math.sin(a), C - rad * Math.cos(a)];
  let a = 0;
  const shown = CATS.filter((c) => counts[c.key] > 0);
  const slices = shown.map((c) => {
    const n = counts[c.key];
    const frac = n / total;
    const a0 = a; a += frac * Math.PI * 2;
    const tip = `${c.label}: ${n} (${Math.round(frac * 100)}%)`;
    if (shown.length === 1) {
      return `<g class="slice" data-cat="${c.key}"><title>${esc(tip)}</title>
        <circle cx="${C}" cy="${C}" r="${(R + r0) / 2}" fill="none" stroke="${c.color}" stroke-width="${R - r0}"/></g>`;
    }
    const big = a - a0 > Math.PI ? 1 : 0;
    const [x1, y1] = pt(a0, R), [x2, y2] = pt(a, R), [x3, y3] = pt(a, r0), [x4, y4] = pt(a0, r0);
    return `<g class="slice" data-cat="${c.key}"><title>${esc(tip)}</title>
      <path d="M${x1},${y1} A${R},${R} 0 ${big} 1 ${x2},${y2} L${x3},${y3} A${r0},${r0} 0 ${big} 0 ${x4},${y4} Z"
        fill="${c.color}" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></g>`;
  }).join('');
  return `<svg viewBox="0 0 200 200" role="img" aria-label="Shop status: ${CATS.map((c) => `${c.label} ${counts[c.key]}`).join(', ')}">
    ${slices || `<circle cx="${C}" cy="${C}" r="${(R + r0) / 2}" fill="none" stroke="#e4e7ee" stroke-width="${R - r0}"/>`}
    <text x="${C}" y="${C - 2}" text-anchor="middle" class="pie-total">${total}</text>
    <text x="${C}" y="${C + 16}" text-anchor="middle" class="pie-sub">shops</text></svg>`;
}

function legendHtml(counts, total) {
  return CATS.map((c) => `
    <button type="button" class="pl-row" data-cat="${c.key}">
      <span class="dot" style="background:${c.color}"></span>
      <span class="pl-label">${c.label}</span>
      <span class="pl-n">${counts[c.key]}</span>
      <span class="pl-pct">${pctTxt(counts[c.key], total)}</span>
    </button>`).join('');
}

async function loadPie(city) {
  const d = await api(`/api/admin/report${qs({ city })}`);
  $('d-pie').innerHTML = pieSvg(d.counts, d.total);
  $('d-pie-legend').innerHTML = legendHtml(d.counts, d.total);
}
['d-pie', 'd-pie-legend'].forEach((id) => $(id).addEventListener('click', (e) => {
  const t = e.target.closest('[data-cat]');
  if (t) go(`reports/${t.dataset.cat}`);
}));

let repCat = '';
let repRows = [];
function repFilters() {
  const v = $('r-range').value;
  const range = v === 'today' ? { from: today(), to: today() } : v === '7' ? { from: today(-6), to: today() }
    : v === '30' ? { from: today(-29), to: today() } : v === 'custom' ? { from: $('r-from').value, to: $('r-to').value } : {};
  return { ...range, city: $('r-city').value, staff_id: $('r-staff').value };
}

async function loadReports(cat) {
  repCat = CAT[cat] ? cat : '';
  if (!$('r-city').options.length || $('r-city').options.length < 2) await reloadMeta();
  const f = repFilters();
  $('r-note').textContent = f.from || f.to
    ? 'Showing shops whose last call was in this period (shops never called are left out).'
    : 'Each shop is counted once, by its latest result.';
  const [sum, list] = await Promise.all([
    api(`/api/admin/report${qs(f)}`),
    api(`/api/admin/report/list${qs({ ...f, cat: repCat, limit: 2000 })}`),
  ]);

  $('r-cats').innerHTML = `<button type="button" class="rep-cat ${repCat ? '' : 'sel'}" data-cat="" style="--c:#1c2230">
      <div class="rc-label">All shops</div><div class="rc-n">${sum.total}</div><div class="rc-sub">&nbsp;</div></button>` +
    CATS.map((c) => `<button type="button" class="rep-cat ${repCat === c.key ? 'sel' : ''}" data-cat="${c.key}" style="--c:${c.color}">
      <div class="rc-label"><span class="dot" style="background:${c.color}"></span>${c.label}</div>
      <div class="rc-n">${sum.counts[c.key]}</div>
      <div class="rc-sub">${pctTxt(sum.counts[c.key], sum.total)} of shops</div></button>`).join('');

  $('r-staff-head').innerHTML = `<th>Employee</th><th class="num">Shops</th>${CATS.map((c) =>
    `<th class="num"><span class="dot" style="background:${c.color}"></span> ${c.label}</th>`).join('')}`;
  $('r-staff-rows').innerHTML = sum.by_staff.length ? sum.by_staff.map((st) => `
    <tr>
      ${td('Employee', st.id ? `<a class="emp-link" href="#employee/${st.id}">${esc(st.name)}</a>` : `<span class="muted">${esc(st.name)}</span>`, 'card-title')}
      ${td('Shops', st.total, 'num')}
      ${CATS.map((c) => td(c.label, st[c.key] ? `<a class="rep-n" data-staff="${st.id || 'none'}" data-cat="${c.key}">${st[c.key]}</a>` : '<span class="muted">0</span>', 'num')).join('')}
    </tr>`).join('') : '<tr><td colspan="8" class="empty">No shops</td></tr>';

  repRows = list.rows;
  $('r-list-title').innerHTML = repCat ? catPill(repCat) : 'All shops';
  $('r-export').href = `/api/admin/export/report.csv${qs({ ...f, cat: repCat })}`;
  $('r-more').textContent = list.total > list.rows.length ? `Showing ${list.rows.length} of ${list.total}. Export CSV has all of them.` : '';
  renderReportRows();
  if (repCat) $('r-list-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderReportRows() {
  const q = $('r-q').value.toLowerCase().trim();
  const rows = repRows.filter((v) => !q || `${v.name} ${v.city} ${v.phone} ${v.staff_name || ''} ${v.last_by || ''}`.toLowerCase().includes(q));
  $('r-list-count').textContent = `${rows.length} shop(s)`;
  $('r-rows').innerHTML = rows.length ? rows.slice(0, 500).map((v) => `
    <tr class="clickable" onclick="openShop(${v.id})">
      ${td('Shop', `<b>${esc(v.name)}</b><div class="small muted">${esc(v.city)}</div>`, 'card-title')}
      ${td('Number', v.phone ? `<a href="${telHref(v.phone)}" onclick="event.stopPropagation()">${esc(v.phone)}</a>` : '<span class="muted">No number</span>', 'nowrap')}
      ${td('Result', `${catPill(v.cat)}${v.callback_at ? `<div class="small">🕐 ${esc(fmtLater(v.callback_at))}</div>` : ''}`)}
      ${td('Assigned to', v.staff_name ? esc(v.staff_name) : '<span class="muted">Unassigned</span>')}
      ${td('Last call', v.last_called_at ? `${esc(fmtWhen(v.last_called_at))}${v.last_by ? `<div class="small muted">by ${esc(v.last_by)}</div>` : ''}` : '<span class="muted">—</span>')}
      ${td('Remarks', v.last_remarks ? esc(v.last_remarks) : '<span class="muted">—</span>')}
    </tr>`).join('') : '<tr><td colspan="6" class="empty">No shops in this group</td></tr>';
}

$('r-cats').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cat]');
  if (b) go(b.dataset.cat ? `reports/${b.dataset.cat}` : 'reports');
});
$('r-staff-rows').addEventListener('click', (e) => {
  const a = e.target.closest('.rep-n');
  if (!a) return;
  $('r-staff').value = a.dataset.staff;
  go(`reports/${a.dataset.cat}`);
});
$('r-range').addEventListener('change', () => {
  const custom = $('r-range').value === 'custom';
  $('r-from').classList.toggle('hidden', !custom);
  $('r-to').classList.toggle('hidden', !custom);
  if (custom && !$('r-from').value) { $('r-from').value = today(-6); $('r-to').value = today(); }
  loadReports(repCat);
});
['r-from', 'r-to', 'r-city', 'r-staff'].forEach((id) => $(id).addEventListener('change', () => loadReports(repCat)));
$('r-q').addEventListener('input', renderReportRows);
