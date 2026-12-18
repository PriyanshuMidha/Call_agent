// Employee page: only shows shops assigned to the logged-in employee (enforced by the server).
const $ = (id) => document.getElementById(id);
let meta = { outcomes: { picked: [], callback: [], not_picked: [] } };
const WHATSAPP = 'Add to WhatsApp';
const CALL_LATER = 'Call me later';
const isDue = (s) => s.callback_at && Date.parse(s.callback_at) <= Date.now() + 3600000; // within the hour
let shops = [];
let status = '';

(async function init() {
  const me = await api('/api/me');
  if (me.role !== 'staff') { location.href = '/admin.html'; return; }
  $('who').textContent = me.name;
  meta = await api('/api/meta');
  await load();
  // Came back after a call but the result screen never showed (page was reloaded): open it now.
  const p = getPending();
  if (p && !activeCall && !document.getElementById('modal')) openResult(p.id, true).catch(() => {});
})();

window.refreshPage = () => load(); // refresh button / pull-down

async function load() {
  const [all, stats] = await Promise.all([api('/api/staff/shops'), api('/api/staff/stats')]);
  showPendingBanner();

  // City filter: only cities this employee actually has.
  const cities = [...new Set(all.map((s) => s.city))].sort();
  const cv = $('city').value;
  $('city').innerHTML = `<option value="">All cities</option>${cities.map((c) => `<option>${esc(c)}</option>`).join('')}`;
  $('city').value = cities.includes(cv) ? cv : '';

  $('stats').innerHTML = `
    <div class="card"><div class="v">${stats.calls_today}</div><div class="l">Calls today</div></div>
    <div class="card red"><div class="v">${stats.red}</div><div class="l">Not called</div></div>
    <div class="card yellow"><div class="v">${stats.yellow}</div><div class="l">Not picked</div></div>
    <div class="card blue"><div class="v">${stats.blue || 0}</div><div class="l">Call later</div></div>
    <div class="card green"><div class="v">${stats.green}</div><div class="l">Picked</div></div>`;

  const chip = (val, label, n) =>
    `<button class="chip ${status === val ? 'active' : ''}" data-s="${val}">${label} <span class="count">${n}</span></button>`;
  $('chips').innerHTML =
    chip('', 'All', stats.shops) +
    (stats.callbacks_due ? chip('due', '⏰ Call back now', stats.callbacks_due) : '') +
    chip('not_called', '🔴 Not called', stats.red) +
    chip('not_picked', '🟡 Not picked', stats.yellow) +
    chip('callback', '🔵 Call later', stats.blue || 0) +
    chip('picked', '🟢 Picked', stats.green);

  shops = all;
  render();
}

function render() {
  const q = $('q').value.toLowerCase().trim();
  const city = $('city').value;
  const list = shops.filter((s) =>
    (!status || (status === 'due' ? isDue(s) : s.status === status)) && (!city || s.city === city) &&
    (!q || [s.name, s.details, s.city, s.phone_masked, s.phone_full].join(' ').toLowerCase().includes(q)));

  // Call-backs that are due first, then red (to do), yellow (retry), blue (later, soonest first), green.
  const order = { not_called: 1, not_picked: 2, callback: 3, picked: 4 };
  const rank = (s) => (isDue(s) ? 0 : order[s.status] ?? 5);
  list.sort((a, b) => rank(a) - rank(b) ||
    (a.callback_at && b.callback_at ? a.callback_at.localeCompare(b.callback_at) : 0) ||
    String(a.last_called_at || '').localeCompare(String(b.last_called_at || '')));

  $('list').innerHTML = list.length ? list.map((s) => `
    <div class="card shop-card">
      <div class="stripe ${s.color}"></div>
      <div class="body">
        <div class="top">
          <div style="min-width:0">
            <div class="name">${esc(s.name)}</div>
            <div class="details">${esc(s.details)}</div>
            <div class="details">📍 ${esc(s.city)} · ${s.phone_full ? `<span class="wa-num">${esc(s.phone_full)}</span>`
              : s.phone_masked ? esc(s.phone_masked) : '<span class="muted">No number yet</span>'}</div>
            ${s.callback_at ? `<div class="cb-line ${isDue(s) ? 'due' : ''}">🕐 Call back ${esc(fmtLater(s.callback_at))}</div>` : ''}
          </div>
          ${statusPill(s.status)}
        </div>
        ${s.last_outcome ? `<div class="last"><b>${esc(s.last_outcome)}</b>${s.last_remarks ? ` — ${esc(s.last_remarks)}` : ''}
          <span class="muted"> · ${esc(fmtWhen(s.last_called_at))}</span></div>` : ''}
        <div class="actions">
          ${s.phone_masked ? `<button type="button" class="call-btn" data-call="${s.id}">📞 Call${s.phone_full ? '' : ` ${esc(s.phone_masked)}`}</button>`
            : '<button type="button" class="call-btn" disabled title="Ask your admin to add the number">No number yet</button>'}
          ${s.whatsapp_url ? `<a class="wa-btn" href="${esc(s.whatsapp_url)}">💬 WhatsApp</a>` : ''}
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

// Call button: confirm popup first, then the call.
// Dual-SIM phones (Android app) get one button per SIM; the last SIM used is remembered and shown first.
function phoneSims() {
  try {
    if (meta.call_mode !== 'sim' || !window.ShopCallerNative || !window.ShopCallerNative.getSims) return [];
    const list = JSON.parse(window.ShopCallerNative.getSims() || '[]');
    return Array.isArray(list) && list.length > 1 ? list : [];
  } catch (e) { return []; }
}

function dial(btn) {
  const id = Number(btn.dataset.call);
  const s = shops.find((x) => x.id === id);
  if (!s) return;
  const sims = phoneSims();
  const last = localStorage.getItem('sc_sim');
  const buttons = sims.length
    ? sims.map((m) => `<button type="button" class="btn call-go sim-go${m.key === last ? ' last' : ''}" data-sim="${esc(m.key)}">
         📞 SIM ${esc(String(m.slot))}${m.name ? `<span class="sim-name">${esc(m.name)}</span>` : ''}</button>`).join('')
    : '<button type="button" class="btn call-go" data-sim="">📞 Call</button>';
  openModal(`
    <div class="modal-body confirm-call">
      <div class="cc-icon">📞</div>
      <h3>Call ${esc(s.name)}?</h3>
      <div class="cc-num">${esc(s.phone_masked)}</div>
      <div class="muted small">${esc(s.city)}</div>
      ${sims.length ? '<div class="muted small sim-hint">Choose the SIM to call from</div>' : ''}
    </div>
    <div class="modal-foot${sims.length ? ' sim-foot' : ''}">
      ${sims.length ? '' : '<button type="button" class="btn" data-close>Cancel</button>'}
      ${buttons}
      ${sims.length ? '<button type="button" class="btn sim-cancel" data-close>Cancel</button>' : ''}
    </div>`);
  document.activeElement.blur();
  document.querySelectorAll('#modal [data-sim]').forEach((b) => b.addEventListener('click', () => {
    const sim = b.dataset.sim;
    if (sim) localStorage.setItem('sc_sim', sim);
    closeModal();
    if (meta.call_mode === 'sim') simCall(s, sim);
    else bridgeCall(s);
  }));
}

// ---- Free SIM calling (Android app) ----
// The app's native code fetches the number from the server and dials it from the employee's SIM, then
// brings this page back and reports what happens through window.ShopCallerCall.onState().
const inApp = () => typeof window.ShopCallerNative !== 'undefined';
let activeCall = null; // { shop, started, timer, speaker }

// A call whose result is not saved yet. Kept in the phone's storage, so it survives Android reloading
// this page while the dialer was open, and a failed load right after the call (data reconnecting).
const PENDING_KEY = 'sc_pending_result';
function getPending() {
  try {
    const p = JSON.parse(localStorage.getItem(PENDING_KEY) || 'null');
    return p && p.id && Date.now() - p.at < 24 * 3600000 ? p : null;
  } catch { return null; }
}
function setPending(s) { localStorage.setItem(PENDING_KEY, JSON.stringify({ id: s.id, name: s.name, at: Date.now() })); }
function clearPending(id) {
  const p = getPending();
  if (!p || id == null || p.id === id) localStorage.removeItem(PENDING_KEY);
  showPendingBanner();
}
function showPendingBanner() {
  const p = getPending();
  let el = $('pending-result');
  if (!p) { if (el) el.remove(); return; }
  if (!el) {
    el = document.createElement('div');
    el.id = 'pending-result';
    el.className = 'pending-result';
    $('stats').before(el);
  }
  el.innerHTML = `<span>⚠️ Result not saved for <b>${esc(p.name || 'last call')}</b></span>
    <button type="button" class="btn primary" id="pr-save">Save now</button>
    <button type="button" class="x" id="pr-skip" aria-label="Dismiss">×</button>`;
  $('pr-save').addEventListener('click', () => openResult(p.id, true).catch((e) => toast(e.message || 'No connection. Try again.', true)));
  $('pr-skip').addEventListener('click', () => clearPending(p.id));
}

function simCall(s, sim) {
  if (!inApp()) {
    toast('Calls work in the Shop Caller Android app. Open the app to call.', true);
    return;
  }
  activeCall = { shop: s, started: null, timer: null, speaker: false };
  setPending(s);
  showCallScreen('Calling…');
  if (sim && window.ShopCallerNative.callShopSim) window.ShopCallerNative.callShopSim(String(s.id), s.name, s.phone_masked, sim);
  else if (window.ShopCallerNative.callShop) window.ShopCallerNative.callShop(String(s.id), s.name, s.phone_masked);
  else window.ShopCallerNative.call(String(s.id)); // older app versions
}

function showCallScreen(state) {
  const c = activeCall;
  let el = $('callscreen');
  if (!el) {
    el = document.createElement('div');
    el.id = 'callscreen';
    document.body.appendChild(el);
  }
  el.innerHTML = `
    <div class="cs-top">
      <div class="cs-avatar">${esc((c.shop.name || '?').trim().charAt(0).toUpperCase())}</div>
      <div class="cs-name">${esc(c.shop.name)}</div>
      <div class="cs-num">${esc(c.shop.phone_masked)}</div>
      <div class="cs-state" id="cs-state">${esc(state)}</div>
    </div>
    <div class="cs-actions">
      <button type="button" class="cs-btn ${c.speaker ? 'on' : ''}" id="cs-speaker"><span>🔊</span>Speaker</button>
      <button type="button" class="cs-btn end" id="cs-end"><span><svg viewBox="0 0 24 24" width="30" height="30" style="transform:rotate(135deg)"><path fill="#fff" d="M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z"/></svg></span>End</button>
    </div>`;
  $('cs-speaker').addEventListener('click', () => {
    c.speaker = !c.speaker;
    window.ShopCallerNative.setSpeaker(c.speaker);
    $('cs-speaker').classList.toggle('on', c.speaker);
  });
  $('cs-end').addEventListener('click', () => {
    if (window.ShopCallerNative.endCall()) {
      $('cs-state').textContent = 'Ending…';
    } else {
      toast('This phone does not let apps end calls. End it from the call notification at the top.', true);
    }
  });
}

function fmtDuration(sec) {
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

function closeCallScreen() {
  if (activeCall && activeCall.timer) clearInterval(activeCall.timer);
  const el = $('callscreen');
  if (el) el.remove();
}

// Called by the Android app: state is 'dialing', 'error' or 'ended'.
window.ShopCallerCall = {
  onState(state, info) {
    const c = activeCall;
    if (state === 'ended') {
      // The page may have been reloaded during the call (activeCall lost): fall back to the saved shop.
      const p = c ? { id: c.shop.id } : getPending();
      closeCallScreen();
      activeCall = null;
      if (p) openResult(p.id, true).catch(() => { showPendingBanner(); toast('Save the result of your last call (button at the top).', true); });
      return;
    }
    if (!c) return;
    if (state === 'dialing') {
      c.started = Date.now();
      const st = $('cs-state');
      if (st) st.textContent = '00:00';
      c.timer = setInterval(() => {
        const el = $('cs-state');
        if (el) el.textContent = fmtDuration(Math.floor((Date.now() - c.started) / 1000));
      }, 1000);
    } else if (state === 'error') {
      closeCallScreen();
      activeCall = null;
      clearPending(c.shop.id);
      toast(info || 'Could not place the call', true);
    }
  },
};

// ---- Masked calling through Exotel (or demo mode) ----
async function bridgeCall(s) {
  try {
    const r = await api(`/api/staff/shops/${s.id}/dial`, { method: 'POST' });
    toast(r.demo
      ? 'Demo mode: no real call. With calling set up, your phone rings from the office number.'
      : 'Your phone will ring from the office number. Pick up to talk to the shop.');
    openResult(s.id, true);
  } catch (e) {
    toast(e.message, true);
  }
}

// Right after a phone call mobile data is often still reconnecting: retry a few times on network errors.
async function apiRetry(url, tries = 5) {
  for (let i = 1; ; i++) {
    try { return await api(url); } catch (e) {
      if (!(e instanceof TypeError) || i >= tries) throw e;
      await new Promise((r) => setTimeout(r, 1500 * i));
    }
  }
}

async function openResult(id, fromCall) {
  const { shop: s, calls } = await apiRetry(`/api/staff/shops/${id}`);
  const HINT = { Picked: 'they answered', [WHATSAPP]: 'talk on WhatsApp — shows the full number',
    [CALL_LATER]: 'they asked you to call again', 'Not picked': 'no answer / busy / off', Rejected: 'they cut the call' };
  const btn = (o, cls, dot) => `<button type="button" class="result-btn ${cls}" data-o="${esc(o)}">
      <span class="dot ${dot}"></span>${esc(o)}<span class="hint">${esc(HINT[o] || '')}</span></button>`;
  const buttons = (meta.outcomes.picked || []).filter((o) => o !== WHATSAPP || s.phone_masked).map((o) => btn(o, 'g', 'green')).join('') +
    (meta.outcomes.callback || []).map((o) => btn(o, 'b', 'blue')).join('') +
    (meta.outcomes.not_picked || []).map((o) => btn(o, 'y', 'yellow')).join('');
  // Quick call-back times
  const at = (days, h, m = 0) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, m, 0, 0); return d; };
  const inHours = (h) => new Date(Date.now() + h * 3600000);
  const quick = [['In 1 hour', inHours(1)], ['In 2 hours', inHours(2)], ['Today 6 pm', at(0, 18)],
    ['Tomorrow 11 am', at(1, 11)], ['Tomorrow 5 pm', at(1, 17)]].filter(([, d]) => d > new Date());
  const localInput = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  openModal(`
    <div class="modal-head">
      <div><h3>${esc(s.name)}</h3><div class="small muted">${esc(s.city)} · ${esc(s.phone_full || s.phone_masked || 'No number yet')}</div></div>
      <button class="x" data-close aria-label="Close">×</button>
    </div>
    <form>
      <div class="modal-body">
        ${fromCall ? '<div class="pill grey" style="margin-bottom:12px">After the call, save the result here</div>' : ''}
        <div class="outcome-group"><h4>How did the call go?</h4></div>
        <div class="result-btns">${buttons}</div>
        <div class="cb-pick hidden" id="cb-pick">
          <b>When should you call back?</b>
          <div class="cb-quick">${quick.map(([l, d]) => `<button type="button" data-at="${localInput(d)}">${l}</button>`).join('')}</div>
          <input type="datetime-local" id="cb-at" min="${localInput(new Date())}" max="${localInput(at(60, 23, 59))}">
        </div>
        <div class="wa-note hidden" id="wa-note">💬 After saving, you'll see this shop's <b>full number</b> and a button to open the WhatsApp chat.</div>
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
  const clientId = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`).slice(0, 64);
  modal.querySelectorAll('.result-btn').forEach((b) => b.addEventListener('click', () => {
    modal.querySelectorAll('.result-btn').forEach((x) => x.classList.toggle('sel', x === b));
    outcome = b.dataset.o;
    $('cb-pick').classList.toggle('hidden', outcome !== CALL_LATER);
    $('wa-note').classList.toggle('hidden', outcome !== WHATSAPP);
    $('save').disabled = false;
  }));
  modal.querySelectorAll('#cb-pick [data-at]').forEach((b) => b.addEventListener('click', () => {
    $('cb-at').value = b.dataset.at;
    modal.querySelectorAll('#cb-pick [data-at]').forEach((x) => x.classList.toggle('sel', x === b));
  }));
  $('cb-at').addEventListener('input', () => modal.querySelectorAll('#cb-pick [data-at]').forEach((x) => x.classList.remove('sel')));
  // No auto-focus: avoids the phone keyboard popping up and a misleading ring on the first button.
  document.activeElement.blur();

  modal.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = modal.querySelector('.error');
    err.classList.add('hidden');
    $('save').disabled = true;
    const body = { outcome, remarks: e.target.remarks.value, client_id: clientId };
    if (outcome === CALL_LATER) {
      if (!$('cb-at').value) {
        err.textContent = 'Pick when to call back.';
        err.classList.remove('hidden');
        $('save').disabled = false;
        return;
      }
      body.callback_at = new Date($('cb-at').value).toISOString();
    }
    // Weak signal: try up to 4 times. The server ignores repeats of the same client_id, so no duplicates.
    for (let attempt = 1; ; attempt++) {
      try {
        $('save').textContent = attempt === 1 ? 'Saving…' : `Retrying (${attempt}/4)…`;
        const res = await api(`/api/staff/shops/${id}/calls`, { method: 'POST', body });
        clearPending(id);
        closeModal();
        toast(outcome === CALL_LATER ? `Saved: call back ${fmtLater(body.callback_at)}` : `Saved: ${outcome}`);
        load().catch(() => {});
        if (outcome === WHATSAPP && res.shop.whatsapp_url) showWhatsApp(res.shop);
        return;
      } catch (ex) {
        const network = ex instanceof TypeError; // fetch() failed: no connection / server unreachable
        if (network && attempt < 4) { await new Promise((r) => setTimeout(r, 1500 * attempt)); continue; }
        err.textContent = network
          ? 'No connection to the server. Check your internet and tap Save again (it will not be saved twice).'
          : ex.message;
        err.classList.remove('hidden');
        $('save').disabled = false;
        $('save').textContent = 'Save result';
        return;
      }
    }
  });
}

// After "Add to WhatsApp": the full number and a button that opens the chat in WhatsApp.
function showWhatsApp(s) {
  openModal(`
    <div class="modal-head">
      <div><h3>${esc(s.name)}</h3><div class="small muted">${esc(s.city)}</div></div>
      <button class="x" data-close aria-label="Close">×</button>
    </div>
    <div class="modal-body wa-big">
      <div class="small muted">WhatsApp number</div>
      <span class="wa-num">${esc(s.phone_full)}</span>
      <a class="wa-btn" href="${esc(s.whatsapp_url)}">💬 Open WhatsApp chat</a>
      <p class="small muted" style="margin-top:12px">The number stays visible on this shop's card, with a WhatsApp button.</p>
    </div>`);
}
