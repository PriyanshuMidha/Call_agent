// Employee page: only shows shops assigned to the logged-in employee (enforced by the server).
const $ = (id) => document.getElementById(id);
let meta = { outcomes: { picked: [], not_picked: [] } };
let shops = [];
let status = '';

(async function init() {
  const me = await api('/api/me');
  if (me.role !== 'staff') { location.href = '/admin.html'; return; }
  $('who').textContent = me.name;
  meta = await api('/api/meta');
  await load();
})();

async function load() {
  const [all, stats] = await Promise.all([api('/api/staff/shops'), api('/api/staff/stats')]);

  // City filter: only cities this employee actually has.
  const cities = [...new Set(all.map((s) => s.city))].sort();
  const cv = $('city').value;
  $('city').innerHTML = `<option value="">All cities</option>${cities.map((c) => `<option>${esc(c)}</option>`).join('')}`;
  $('city').value = cities.includes(cv) ? cv : '';

  $('stats').innerHTML = `
    <div class="card"><div class="v">${stats.calls_today}</div><div class="l">Calls today</div></div>
    <div class="card red"><div class="v">${stats.red}</div><div class="l">Not called</div></div>
    <div class="card yellow"><div class="v">${stats.yellow}</div><div class="l">Not picked</div></div>
    <div class="card green"><div class="v">${stats.green}</div><div class="l">Picked</div></div>`;

  const chip = (val, label, n) =>
    `<button class="chip ${status === val ? 'active' : ''}" data-s="${val}">${label} <span class="count">${n}</span></button>`;
  $('chips').innerHTML =
    chip('', 'All', stats.shops) +
    chip('not_called', '🔴 Not called', stats.red) +
    chip('not_picked', '🟡 Not picked', stats.yellow) +
    chip('picked', '🟢 Picked', stats.green);

  shops = all;
  render();
}

function render() {
  const q = $('q').value.toLowerCase().trim();
  const city = $('city').value;
  const list = shops.filter((s) =>
    (!status || s.status === status) && (!city || s.city === city) &&
    (!q || [s.name, s.details, s.city, s.phone_masked].join(' ').toLowerCase().includes(q)));

  // Red first (to do), then yellow (retry), then green; oldest call first inside each group.
  const order = { not_called: 0, not_picked: 1, picked: 2 };
  list.sort((a, b) => order[a.status] - order[b.status] ||
    String(a.last_called_at || '').localeCompare(String(b.last_called_at || '')));

  $('list').innerHTML = list.length ? list.map((s) => `
    <div class="card shop-card">
      <div class="stripe ${s.color}"></div>
      <div class="body">
        <div class="top">
          <div style="min-width:0">
            <div class="name">${esc(s.name)}</div>
            <div class="details">${esc(s.details)}</div>
            <div class="details">📍 ${esc(s.city)} · ${esc(s.phone_masked)}</div>
          </div>
          ${statusPill(s.status)}
        </div>
        ${s.last_outcome ? `<div class="last"><b>${esc(s.last_outcome)}</b>${s.last_remarks ? ` — ${esc(s.last_remarks)}` : ''}
          <span class="muted"> · ${esc(fmtWhen(s.last_called_at))}</span></div>` : ''}
        <div class="actions">
          <button type="button" class="call-btn" data-call="${s.id}">📞 Call ${esc(s.phone_masked)}</button>
          <button class="btn" data-log="${s.id}">Update</button>
        </div>
      </div>
    </div>`).join('')
    : `<div class="card empty">${shops.length ? 'No shops match this filter.' : 'No shops assigned to you yet. Ask your admin.'}</div>`;
}

$('chips').addEventListener('click', (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  status = b.dataset.s;
  document.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === b));
  render();
});
$('q').addEventListener('input', render);
$('city').addEventListener('change', render);

$('list').addEventListener('click', (e) => {
  const call = e.target.closest('[data-call]');
  if (call) { dial(call); return; }
  const log = e.target.closest('[data-log]');
  if (log) openResult(Number(log.dataset.log), false);
});

// Masked call: the server asks the calling service to ring THIS phone from the office number,
// then connects the shop. The shop's real number never reaches this phone or its call log.
async function dial(btn) {
  const id = Number(btn.dataset.call);
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = '📞 Connecting…';
  try {
    const r = await api(`/api/staff/shops/${id}/dial`, { method: 'POST' });
    toast(r.demo
      ? 'Demo mode: no real call. With calling set up, your phone rings from the office number.'
      : 'Your phone will ring from the office number. Pick up to talk to the shop.');
    openResult(id, true);
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

async function openResult(id, fromCall) {
  const { shop: s, calls } = await api(`/api/staff/shops/${id}`);
  const HINT = { Picked: 'they answered', 'Not picked': 'no answer / busy / off', Rejected: 'they cut the call' };
  const btn = (o, cls, dot) => `<button type="button" class="result-btn ${cls}" data-o="${esc(o)}">
      <span class="dot ${dot}"></span>${esc(o)}<span class="hint">${esc(HINT[o] || '')}</span></button>`;
  const buttons = meta.outcomes.picked.map((o) => btn(o, 'g', 'green')).join('') +
    meta.outcomes.not_picked.map((o) => btn(o, 'y', 'yellow')).join('');
  openModal(`
    <div class="modal-head">
      <div><h3>${esc(s.name)}</h3><div class="small muted">${esc(s.city)} · ${esc(s.phone_masked)}</div></div>
      <button class="x" data-close aria-label="Close">×</button>
    </div>
    <form>
      <div class="modal-body">
        ${fromCall ? '<div class="pill grey" style="margin-bottom:12px">After the call, save the result here</div>' : ''}
        <div class="outcome-group"><h4>How did the call go?</h4></div>
        <div class="result-btns">${buttons}</div>
        <label class="field">Remarks — what did they say?
          <textarea name="remarks" rows="3" placeholder="e.g. Owner interested, call back after 6pm"></textarea>
        </label>
        <div class="error hidden"></div>
        <h3 style="margin:20px 0 6px">Previous calls</h3>
        ${historyHtml(calls)}
      </div>
      <div class="modal-foot">
        <button type="button" class="btn" data-close>Cancel</button>
        <button class="btn primary" id="save" disabled>Save result</button>
      </div>
    </form>`);

  const modal = document.getElementById('modal');
  let outcome = '';
  modal.querySelectorAll('.result-btn').forEach((b) => b.addEventListener('click', () => {
    modal.querySelectorAll('.result-btn').forEach((x) => x.classList.toggle('sel', x === b));
    outcome = b.dataset.o;
    $('save').disabled = false;
  }));
  // No auto-focus: avoids the phone keyboard popping up and a misleading ring on the first button.
  document.activeElement.blur();

  modal.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = modal.querySelector('.error');
    try {
      $('save').disabled = true;
      await api(`/api/staff/shops/${id}/calls`, { method: 'POST', body: { outcome, remarks: e.target.remarks.value } });
      closeModal();
      toast(`Saved: ${outcome}`);
      load();
    } catch (ex) {
      err.textContent = ex.message; err.classList.remove('hidden'); $('save').disabled = false;
    }
  });
}
