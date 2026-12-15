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

const STATUS_LABEL = { not_called: 'Not called', not_picked: 'Not picked', picked: 'Picked' };
const STATUS_COLOR = { not_called: 'red', not_picked: 'yellow', picked: 'green' };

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
