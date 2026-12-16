// Shared helpers for every page.
async function api(path, opts = {}) {
  const init = { method: opts.method || 'GET', headers: {} };
  if (opts.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  const res = await fetch(path, init);
  if (res.status === 401 && !path.endsWith('/login')) {
    location.href = '/login.html';
    throw new Error('Not logged in');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function qs(obj) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) if (v !== '' && v != null) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
}

let toastTimer;
function toast(msg, isErr) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg;
  t.className = `show${isErr ? ' err' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, 2600);
}

function openModal(html, { wide } = {}) {
  closeModal();
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.id = 'modal';
  back.innerHTML = `<div class="modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true">${html}</div>`;
  back.addEventListener('mousedown', (e) => { if (e.target === back) closeModal(); });
  back.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
  document.body.appendChild(back);
  const first = back.querySelector('input:not([type=hidden]), select, textarea');
  if (first) first.focus();
  return back;
}

function closeModal() {
  const m = document.getElementById('modal');
  if (m) m.remove();
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

const STATUS_LABEL = { not_called: 'Not called', not_picked: 'Not picked', callback: 'Call later', picked: 'Picked' };
const STATUS_COLOR = { not_called: 'red', not_picked: 'yellow', callback: 'blue', picked: 'green' };

// A future time in plain words: "Today 6:00 pm", "Tomorrow 11:00 am", "Fri 18 Dec, 11:00 am".
function fmtLater(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const t = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase();
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(new Date())) / 86400000);
  if (diff === 0) return `Today ${t}`;
  if (diff === 1) return `Tomorrow ${t}`;
  if (diff === -1) return `Yesterday ${t}`;
  return `${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}, ${t}`;
}

function statusPill(status) {
  const c = STATUS_COLOR[status];
  return `<span class="pill ${c}"><span class="dot ${c}"></span>${STATUS_LABEL[status]}</span>`;
}

function telHref(phone) {
  return `tel:${String(phone).replace(/[^\d+]/g, '')}`;
}

function fmtWhen(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  const now = new Date();
  const mins = Math.round((now - d) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (sameDay) return `Today ${time}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Yesterday ${time}`;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
}

function historyHtml(calls) {
  if (!calls.length) return '<div class="muted small">No calls yet.</div>';
  return `<div class="history">${calls.map((c) => `
    <div class="hist-item">
      <span class="dot ${c.color}"></span>
      <div>
        <div><b>${esc(c.outcome)}</b>${c.remarks ? ` — ${esc(c.remarks)}` : ''}</div>
        <div class="meta">${esc(fmtWhen(c.created_at))} · ${esc(c.staff_name || 'Deleted employee')}</div>
      </div>
    </div>`).join('')}</div>`;
}

function formData(form) {
  return Object.fromEntries(new FormData(form).entries());
}

async function logout() {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  location.href = '/login.html';
}

function today(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Installable on phones ("Add to Home screen").
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// ---- Refresh: top-bar button + pull down from the top of the page -------------------------
(function setupRefresh() {
  let busy = false;
  async function refresh() {
    if (busy || typeof window.refreshPage !== 'function') return;
    busy = true;
    const btn = document.getElementById('refresh-btn');
    if (btn) btn.classList.add('spinning');
    try { await window.refreshPage(); toast('Updated'); }
    catch (e) { toast(e instanceof TypeError ? 'No connection. Try again.' : (e.message || 'Could not refresh')); }
    finally { busy = false; if (btn) btn.classList.remove('spinning'); }
  }
  window.doRefresh = refresh;

  document.addEventListener('DOMContentLoaded', () => {
    const btn = document.getElementById('refresh-btn');
    if (btn) btn.addEventListener('click', refresh);

    // Pull to refresh (phones): drag down at the very top, release past the line.
    const ind = document.createElement('div');
    ind.id = 'ptr';
    ind.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>';
    document.body.appendChild(ind);
    const LIMIT = 70;
    let startY = null, dist = 0;
    const blocked = () => document.getElementById('modal') || document.getElementById('callscreen');
    document.addEventListener('touchstart', (e) => {
      startY = (window.scrollY <= 0 && e.touches.length === 1 && !blocked()) ? e.touches[0].clientY : null;
      dist = 0;
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
      if (startY === null) return;
      dist = Math.max(0, e.touches[0].clientY - startY);
      if (window.scrollY > 0) { startY = null; dist = 0; }
      const d = Math.min(dist * 0.5, LIMIT + 20);
      ind.style.transform = `translate(-50%, ${d - 44}px) rotate(${d * 4}deg)`;
      ind.style.opacity = Math.min(1, d / LIMIT);
      ind.classList.toggle('ready', d >= LIMIT);
    }, { passive: true });
    document.addEventListener('touchend', async () => {
      if (startY === null) return;
      const go = dist * 0.5 >= LIMIT;
      startY = null; dist = 0;
      if (!go) { ind.style.transform = ''; ind.style.opacity = 0; ind.classList.remove('ready'); return; }
      ind.classList.add('spinning');
      ind.style.transform = `translate(-50%, ${LIMIT - 44}px)`;
      await refresh();
      ind.classList.remove('spinning', 'ready');
      ind.style.transform = ''; ind.style.opacity = 0;
    });
  });
})();

// ---- Keep the (free-plan) server awake while the app is open ---------------------------------
// Render's free plan sleeps after 15 minutes without requests, and the first request after that
// takes 30-60s (a call would hang that long). A tiny request every 4 minutes while the page is
// on screen, and one as soon as it comes back on screen, keeps it awake during working hours.
(function keepAwake() {
  const ping = () => { if (document.visibilityState === 'visible') fetch('/api/meta', { cache: 'no-store' }).catch(() => {}); };
  setInterval(ping, 4 * 60 * 1000);
  document.addEventListener('visibilitychange', ping);
})();

// ---- Our own "Are you sure?" box --------------------------------------------------------------
// The phone app's WebView silently answers "No" to the browser's confirm(), so deletes never ran there.
// This works the same in the app and in any browser. Resolves true only when the red button is tapped.
function askConfirm(message, okLabel = 'Delete') {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-back confirm-back';
    back.innerHTML = `<div class="modal confirm-box" role="alertdialog" aria-modal="true">
      <div class="modal-body"><p class="confirm-msg"></p></div>
      <div class="modal-foot"><button type="button" class="btn" data-no>Cancel</button>
      <button type="button" class="btn danger-fill" data-yes></button></div></div>`;
    back.querySelector('.confirm-msg').textContent = message;
    back.querySelector('[data-yes]').textContent = okLabel;
    const done = (v) => { back.remove(); resolve(v); };
    back.querySelector('[data-no]').addEventListener('click', () => done(false));
    back.querySelector('[data-yes]').addEventListener('click', () => done(true));
    back.addEventListener('mousedown', (e) => { if (e.target === back) done(false); });
    document.body.appendChild(back);
  });
}
