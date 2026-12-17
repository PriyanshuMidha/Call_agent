// Settings (calling keys etc.) come from .env next to this file, if it exists. See .env.example.
const ENV_FILE = require('path').join(__dirname, '.env');
if (!process.env.SKIP_ENV_FILE && require('fs').existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const path = require('path');
const db = require('./db');
const { OUTCOMES, STATUSES, statusFor, WHATSAPP, CALL_LATER } = require('./outcomes');
const calling = require('./calling');

const app = express();
// Response time: every API reply carries Server-Timing (visible in the browser's Network tab);
// anything slower than 50 ms is logged.
app.use((req, res, next) => {
  const t0 = process.hrtime.bigint();
  const writeHead = res.writeHead;
  res.writeHead = function (...args) {
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (!res.headersSent) res.setHeader('Server-Timing', `app;dur=${ms.toFixed(1)}`);
    if (ms > 50 && req.path.startsWith('/api/')) console.log(`slow ${req.method} ${req.path} ${ms.toFixed(0)}ms`);
    return writeHead.apply(this, args);
  };
  next();
});
app.use(require('compression')()); // gzip: the shop list shrinks ~8x
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: false, limit: '100kb' })); // calling-provider status callbacks
// Session middleware is built at start-up (below), once storage is connected.
let sessionMw = (req, res, next) => next();
app.use((req, res, next) => sessionMw(req, res, next));

// ---------- helpers ----------
const COLOR = { not_called: 'red', not_picked: 'yellow', callback: 'blue', picked: 'green' };
// "Add to WhatsApp" shows the employee the shop's full number. Limits against collecting numbers:
const WA_DAILY_LIMIT = Number(process.env.WA_DAILY_LIMIT) || 20; // per employee per day
const WA_DIAL_WINDOW_MS = 6 * 3600 * 1000; // only for a shop they called in the last 6 hours

function localDate(iso) {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function inRange(iso, from, to) {
  const d = localDate(iso);
  return (!from || d >= from) && (!to || d <= to);
}

function publicUser(u) {
  return { id: u.id, name: u.name, username: u.username, role: u.role, active: u.active, phone: u.phone || '' };
}

function userName(id) {
  const u = db.users.find((x) => x.id === id);
  return u ? u.name : null;
}

// Real calls only. Admin color changes are stored in the history too (kind: 'admin') but are not calls.
const realCalls = () => db.calls.filter((c) => c.kind !== 'admin');

// One pass over the history instead of one per shop, so 1000s of shops stay fast.
function callIndex() {
  const idx = new Map();
  for (const c of db.calls) {
    const e = idx.get(c.shop_id) || { count: 0, last: null };
    if (c.kind !== 'admin') { e.count++; if (!e.last || c.created_at >= e.last.created_at) e.last = c; } // newest by date
    idx.set(c.shop_id, e);
  }
  return idx;
}

function shopView(s, idx = callIndex()) {
  const e = idx.get(s.id) || { count: 0, last: null };
  return {
    ...s,
    color: COLOR[s.status],
    staff_name: userName(s.staff_id),
    ...(s.wa_reveal ? { wa_by: userName(s.wa_reveal.staff_id) } : {}),
    // Call history may have been cleaned up by the admin: counts/last result kept on the shop then.
    call_count: e.count + (s.archived_calls || 0),
    last_outcome: e.last ? e.last.outcome : (s.last_outcome ?? null),
    last_remarks: e.last ? e.last.remarks : (s.last_remarks ?? null),
    last_by: e.last ? userName(e.last.staff_id) : null,
  };
}

// Report categories: the shop's colour, with WhatsApp split out of green and Rejected out of yellow.
const REPORT_CATS = ['whatsapp', 'picked', 'callback', 'not_picked', 'rejected', 'not_called'];
function reportCat(v) {
  if (v.status === 'picked') return v.last_outcome === WHATSAPP ? 'whatsapp' : 'picked';
  if (v.status === 'not_picked') return v.last_outcome === 'Rejected' ? 'rejected' : 'not_picked';
  return v.status; // callback, not_called
}

function shopViews(list) {
  const idx = callIndex();
  return list.map((s) => shopView(s, idx));
}

function callView(c) {
  return { ...c, staff_name: userName(c.staff_id), color: COLOR[c.status] };
}

function filterShops(list, q) {
  const text = (q.q || '').toLowerCase().trim();
  return list.filter((s) =>
    (!q.city || s.city === q.city) &&
    (!q.status || s.status === q.status) &&
    (!q.staff_id || (q.staff_id === 'none' ? !s.staff_id : s.staff_id === Number(q.staff_id))) &&
    (!text || [s.name, s.details, s.city, s.phone].join(' ').toLowerCase().includes(text)));
}

function requireLogin(req, res, next) {
  const u = req.session.userId && db.users.find((x) => x.id === req.session.userId);
  if (!u || !u.active) return res.status(401).json({ error: 'Not logged in' });
  // Password change or deactivation bumps the version, which logs out every open session of that user.
  if ((u.session_version || 0) !== (req.session.ver || 0)) {
    return res.status(401).json({ error: 'Session expired. Log in again.' });
  }
  req.user = u;
  next();
}

function requireRole(role) {
  return (req, res, next) => requireLogin(req, res, () => {
    if (req.user.role !== role) return res.status(403).json({ error: 'Forbidden' });
    next();
  });
}

function validPhone(p) {
  return /^[+0-9][0-9\s-]{6,15}$/.test(String(p || '').trim());
}

function bad(res, msg) {
  return res.status(400).json({ error: msg });
}

// ---------- auth ----------
app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  const u = db.users.find((x) => x.username.toLowerCase() === String(username || '').toLowerCase().trim());
  if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash)) {
    return res.status(401).json({ error: 'Wrong username or password' });
  }
  if (!u.active) return res.status(403).json({ error: 'Account is deactivated. Contact admin.' });
  req.session.regenerate(() => {
    req.session.userId = u.id;
    req.session.ver = u.session_version || 0;
    res.json(publicUser(u));
  });
});

app.post('/api/logout', (req, res) => req.session.destroy(() => res.json({ ok: true })));

app.get('/api/me', requireLogin, (req, res) => res.json(publicUser(req.user)));

app.get('/api/meta', requireLogin, (req, res) => {
  const cities = [...new Set(db.shops.map((s) => s.city))].sort();
  res.json({ outcomes: OUTCOMES, cities, call_mode: calling.PROVIDER });
});

// ---------- admin: staff ----------
const admin = express.Router();
admin.use(requireRole('admin'));

admin.get('/staff', (req, res) => {
  const staff = db.users.filter((u) => u.role === 'staff').map((u) => {
    const shops = db.shops.filter((s) => s.staff_id === u.id);
    return {
      ...publicUser(u),
      shop_count: shops.length,
      call_count: realCalls().filter((c) => c.staff_id === u.id).length,
    };
  });
  res.json(staff);
});

// One employee: profile, numbers, every assigned shop, and their latest calls.
admin.get('/staff/:id', (req, res) => {
  const u = db.users.find((x) => x.id === Number(req.params.id) && x.role === 'staff');
  if (!u) return res.status(404).json({ error: 'Employee not found' });
  const shops = db.shops.filter((s) => s.staff_id === u.id);
  const calls = realCalls().filter((c) => c.staff_id === u.id);
  const today = localDate(new Date().toISOString());
  const picked = calls.filter((c) => c.status === 'picked').length;
  const shopName = new Map(db.shops.map((s) => [s.id, s.name]));
  res.json({
    employee: publicUser(u),
    stats: {
      shops: shops.length,
      green: shops.filter((s) => s.status === 'picked').length,
      yellow: shops.filter((s) => s.status === 'not_picked').length,
      blue: shops.filter((s) => s.status === 'callback').length,
      red: shops.filter((s) => s.status === 'not_called').length,
      calls: calls.length,
      calls_today: calls.filter((c) => localDate(c.created_at) === today).length,
      pick_rate: calls.length ? Math.round((picked / calls.length) * 100) : 0,
      last_call_at: calls.length ? calls[calls.length - 1].created_at : null,
    },
    shops: shopViews(shops),
    calls: calls.slice(-50).reverse().map((c) => ({ ...callView(c), shop_name: shopName.get(c.shop_id) || '(deleted shop)' })),
  });
});

admin.post('/staff', (req, res) => {
  const { name, username, password, phone } = req.body || {};
  if (!name || !username || !password) return bad(res, 'Name, username and password are required');
  if (String(password).length < 4) return bad(res, 'Password must be at least 4 characters');
  const uname = String(username).trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,30}$/.test(uname)) return bad(res, 'Username: 3-30 chars, letters/numbers/._- only');
  if (db.users.some((u) => u.username === uname)) return bad(res, 'Username already taken');
  const u = {
    id: db.nextId('users'), name: String(name).trim(), username: uname, phone: String(phone || '').trim(),
    password_hash: bcrypt.hashSync(String(password), 10), role: 'staff', active: true,
    created_at: new Date().toISOString(),
  };
  db.users.push(u);
  db.save();
  res.json(publicUser(u));
});

admin.put('/staff/:id', (req, res) => {
  const u = db.users.find((x) => x.id === Number(req.params.id) && x.role === 'staff');
  if (!u) return res.status(404).json({ error: 'Employee not found' });
  const { name, username, password, phone, active } = req.body || {};
  // Check everything first, so a bad field never leaves a half-saved change.
  const uname = username !== undefined ? String(username).trim().toLowerCase() : undefined;
  if (uname !== undefined) {
    if (!/^[a-z0-9._-]{3,30}$/.test(uname)) return bad(res, 'Username: 3-30 chars, letters/numbers/._- only');
    if (db.users.some((x) => x.username === uname && x.id !== u.id)) return bad(res, 'Username already taken');
  }
  if (password && String(password).length < 4) return bad(res, 'Password must be at least 4 characters');
  if (name !== undefined && !String(name).trim()) return bad(res, 'Name cannot be empty');

  if (uname !== undefined) u.username = uname;
  if (password) {
    u.password_hash = bcrypt.hashSync(String(password), 10);
    u.session_version = (u.session_version || 0) + 1;
  }
  if (name !== undefined) u.name = String(name).trim();
  if (phone !== undefined) u.phone = String(phone).trim();
  if (active !== undefined) {
    if (u.active && !active) u.session_version = (u.session_version || 0) + 1;
    u.active = Boolean(active);
  }
  db.save();
  res.json(publicUser(u));
});

// Delete an employee. Their shops become unassigned; past calls stay in the history.
admin.delete('/staff/:id', (req, res) => {
  const idx = db.users.findIndex((x) => x.id === Number(req.params.id) && x.role === 'staff');
  if (idx < 0) return res.status(404).json({ error: 'Employee not found' });
  const u = db.users[idx];
  let unassigned = 0;
  for (const s of db.shops) if (s.staff_id === u.id) { s.staff_id = null; unassigned++; }
  db.users.splice(idx, 1);
  db.save();
  res.json({ ok: true, unassigned });
});

// ---------- admin: shops ----------
admin.get('/shops', (req, res) => res.json(shopViews(filterShops(db.shops, req.query))));

admin.get('/shops/:id', (req, res) => {
  const s = db.shops.find((x) => x.id === Number(req.params.id));
  if (!s) return res.status(404).json({ error: 'Shop not found' });
  const calls = db.calls.filter((c) => c.shop_id === s.id).map(callView).reverse();
  res.json({ shop: shopView(s), calls });
});

function shopFromBody(body, existing = {}) {
  const s = { ...existing };
  for (const k of ['name', 'details', 'city', 'phone']) {
    if (body[k] !== undefined) s[k] = String(body[k]).trim();
  }
  if (body.staff_id !== undefined) s.staff_id = body.staff_id ? Number(body.staff_id) : null;
  if (!s.name || !s.city) return { error: 'Name and city are required' };
  s.phone = s.phone || ''; // a shop may be added before its number is known; it cannot be called until then
  if (s.phone && !validPhone(s.phone)) return { error: 'Phone number looks invalid' };
  if (s.staff_id && !db.users.some((u) => u.id === s.staff_id && u.role === 'staff')) {
    return { error: 'Selected employee does not exist' };
  }
  return { shop: s };
}

admin.post('/shops', (req, res) => {
  const { shop, error } = shopFromBody(req.body || {}, { details: '', staff_id: null });
  if (error) return bad(res, error);
  Object.assign(shop, {
    id: db.nextId('shops'), status: 'not_called', last_called_at: null, created_at: new Date().toISOString(),
  });
  db.shops.push(shop);
  db.save();
  res.json(shopView(shop));
});

admin.put('/shops/:id', (req, res) => {
  const idx = db.shops.findIndex((x) => x.id === Number(req.params.id));
  if (idx < 0) return res.status(404).json({ error: 'Shop not found' });
  const { shop, error } = shopFromBody(req.body || {}, db.shops[idx]);
  if (error) return bad(res, error);
  db.shops[idx] = shop;
  db.save();
  res.json(shopView(shop));
});

admin.delete('/shops/:id', (req, res) => {
  const id = Number(req.params.id);
  const idx = db.shops.findIndex((x) => x.id === id);
  if (idx < 0) return res.status(404).json({ error: 'Shop not found' });
  db.shops.splice(idx, 1);
  for (let i = db.calls.length - 1; i >= 0; i--) if (db.calls[i].shop_id === id) db.calls.splice(i, 1);
  db.save();
  res.json({ ok: true });
});

admin.post('/shops/assign', (req, res) => {
  const { shop_ids, staff_id } = req.body || {};
  if (!Array.isArray(shop_ids) || shop_ids.length === 0) return bad(res, 'Select at least one shop');
  const sid = staff_id ? Number(staff_id) : null;
  if (sid && !db.users.some((u) => u.id === sid && u.role === 'staff')) return bad(res, 'Employee not found');
  let n = 0;
  for (const s of db.shops) if (shop_ids.includes(s.id)) { s.staff_id = sid; n++; }
  db.save();
  res.json({ updated: n });
});

// Admin sets the color by hand (one shop or many). Logged in history, not counted as a call.
admin.post('/shops/status', (req, res) => {
  const { shop_ids, status } = req.body || {};
  if (!Array.isArray(shop_ids) || shop_ids.length === 0) return bad(res, 'Select at least one shop');
  if (!STATUSES.includes(status)) return bad(res, 'Unknown status');
  const remarks = String((req.body || {}).remarks || '').trim().slice(0, 1000);
  const label = { not_called: 'Not called (red)', not_picked: 'Not picked (yellow)', callback: 'Call later (blue)', picked: 'Picked (green)' }[status];
  const now = new Date().toISOString();
  let n = 0;
  for (const s of db.shops) {
    if (!shop_ids.includes(s.id) || s.status === status) continue;
    s.status = status;
    if (status !== 'callback') delete s.callback_at;
    db.calls.push({
      id: db.nextId('calls'), shop_id: s.id, staff_id: req.user.id, kind: 'admin',
      status, outcome: `Admin set color: ${label}`, remarks, created_at: now,
    });
    n++;
  }
  db.save();
  res.json({ updated: n });
});

// Every time an employee was shown a full number for WhatsApp: who, which shop, when.
admin.get('/whatsapp', (req, res) => {
  const shops = new Map(db.shops.map((s) => [s.id, s]));
  const list = realCalls().filter((c) => c.outcome === WHATSAPP).reverse().slice(0, 500).map((c) => {
    const s = shops.get(c.shop_id) || {};
    return { id: c.id, created_at: c.created_at, shop_id: c.shop_id, shop: s.name || '(deleted)', city: s.city || '',
      phone: s.phone || '', staff_name: userName(c.staff_id), remarks: c.remarks };
  });
  res.json({ limit_per_day: WA_DAILY_LIMIT, list });
});

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') q = false;
      else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

admin.post('/shops/import', (req, res) => {
  const rows = parseCsv(String((req.body || {}).csv || ''));
  if (rows.length < 2) return bad(res, 'CSV needs a header row and at least one shop');
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (n) => head.indexOf(n);
  if (col('name') < 0 || col('city') < 0 || col('phone') < 0) {
    return bad(res, 'CSV header must include: name, city, phone (optional: details, employee_username)');
  }
  const added = [], errors = [];
  // Same mobile already in the list (or earlier in this file) -> skip, so importing twice adds nothing.
  const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
  const known = new Set(db.shops.filter((x) => x.phone).map((x) => last10(x.phone)));
  const nameKey = (x) => `${x.name}|${x.city}`.toUpperCase().replace(/[^A-Z0-9|]/g, '');
  const knownNoPhone = new Set(db.shops.map(nameKey)); // shops without a number: same name + city = same shop
  let duplicates = 0;
  rows.slice(1).forEach((r, i) => {
    const get = (n) => (col(n) >= 0 ? (r[col(n)] || '').trim() : '');
    let staff_id = null;
    const su = (get('employee_username') || get('staff_username')).toLowerCase();
    if (su) {
      const u = db.users.find((x) => x.username === su && x.role === 'staff');
      if (!u) { errors.push(`Row ${i + 2}: employee "${su}" not found`); return; }
      staff_id = u.id;
    }
    const { shop, error } = shopFromBody(
      { name: get('name'), details: get('details'), city: get('city'), phone: get('phone'), staff_id },
      { details: '', staff_id: null });
    if (error) { errors.push(`Row ${i + 2}: ${error}`); return; }
    if (shop.phone) {
      if (known.has(last10(shop.phone))) { duplicates++; return; }
      known.add(last10(shop.phone));
    } else {
      if (knownNoPhone.has(nameKey(shop))) { duplicates++; return; }
    }
    knownNoPhone.add(nameKey(shop));
    Object.assign(shop, { id: db.nextId('shops'), status: 'not_called', last_called_at: null, created_at: new Date().toISOString() });
    db.shops.push(shop);
    added.push(shop.id);
  });
  db.save();
  res.json({ added: added.length, duplicates, errors });
});

// ---------- admin: dashboard ----------
// ---------- admin: storage / clean up old call history ----------
// Shops, employees and logins are small and always kept. Only the call history grows, so the admin can
// download and delete it month by month. Shop colours, last result and call counts are kept on the shop.
const STORAGE_LIMIT_MB = Number(process.env.STORAGE_LIMIT_MB) || 512; // Atlas free plan
const monthOf = (iso) => localDate(iso).slice(0, 7); // "2026-12"

admin.get('/storage', async (req, res) => {
  const months = new Map();
  for (const c of realCalls()) {
    const m = monthOf(c.created_at);
    months.set(m, (months.get(m) || 0) + 1);
  }
  let used = 0;
  try { used = await db.storageBytes(); } catch (e) { used = 0; }
  res.json({
    used_bytes: used,
    limit_bytes: STORAGE_LIMIT_MB * 1024 * 1024,
    total_calls: realCalls().length,
    shops: db.shops.length,
    employees: db.users.filter((u) => u.role === 'staff').length,
    months: [...months].sort((a, b) => b[0].localeCompare(a[0])).map(([month, calls]) => ({ month, calls })),
  });
});

admin.post('/storage/cleanup', (req, res) => {
  const body = req.body || {};
  const months = new Set((Array.isArray(body.months) ? body.months : []).map(String).filter((m) => /^\d{4}-\d{2}$/.test(m)));
  if (!months.size) return bad(res, 'Choose at least one month');
  if (body.confirm !== 'DELETE') return bad(res, 'Not confirmed');
  const doomed = (c) => c.kind !== 'admin' && months.has(monthOf(c.created_at));

  // Before deleting: keep each affected shop's call count and last result on the shop itself.
  const idx = callIndex();
  for (const s of db.shops) {
    const e = idx.get(s.id);
    if (!e || !e.last) continue;
    const gone = db.calls.filter((c) => c.shop_id === s.id && doomed(c)).length;
    if (!gone) continue;
    s.archived_calls = (s.archived_calls || 0) + gone;
    if (doomed(e.last)) { s.last_outcome = e.last.outcome; s.last_remarks = e.last.remarks; }
  }
  const calls = db.removeWhere('calls', doomed);
  const dials = db.removeWhere('dials', (d) => months.has(monthOf(d.created_at)));
  db.save();
  res.json({ deleted_calls: calls, deleted_dials: dials, months: [...months] });
});

admin.get('/stats', (req, res) => {
  const { from, to, city } = req.query;
  const shops = db.shops.filter((s) => !city || s.city === city);
  const shopIds = new Set(shops.map((s) => s.id));
  const calls = realCalls().filter((c) => shopIds.has(c.shop_id) && inRange(c.created_at, from, to));
  const today = localDate(new Date().toISOString());

  const count = (st) => shops.filter((s) => s.status === st).length;
  const staff = db.users.filter((u) => u.role === 'staff').map((u) => {
    const my = shops.filter((s) => s.staff_id === u.id);
    const myCalls = calls.filter((c) => c.staff_id === u.id);
    const picked = myCalls.filter((c) => c.status === 'picked').length;
    return {
      id: u.id, name: u.name, active: u.active,
      shops: my.length,
      green: my.filter((s) => s.status === 'picked').length,
      yellow: my.filter((s) => s.status === 'not_picked').length,
      blue: my.filter((s) => s.status === 'callback').length,
      red: my.filter((s) => s.status === 'not_called').length,
      calls: myCalls.length,
      picked_calls: picked,
      whatsapp: myCalls.filter((c) => c.outcome === WHATSAPP).length,
      pick_rate: myCalls.length ? Math.round((picked / myCalls.length) * 100) : 0,
    };
  });

  const byOutcome = {};
  for (const c of calls) byOutcome[c.outcome] = (byOutcome[c.outcome] || 0) + 1;

  const byCity = {};
  for (const s of shops) {
    byCity[s.city] = byCity[s.city] || { city: s.city, green: 0, yellow: 0, blue: 0, red: 0 };
    byCity[s.city][COLOR[s.status]]++;
  }

  res.json({
    total_shops: shops.length,
    green: count('picked'),
    yellow: count('not_picked'),
    blue: count('callback'),
    red: count('not_called'),
    whatsapp: calls.filter((c) => c.outcome === WHATSAPP).length,
    unassigned: shops.filter((s) => !s.staff_id).length,
    total_calls: calls.length,
    picked_calls: calls.filter((c) => c.status === 'picked').length,
    calls_today: realCalls().filter((c) => shopIds.has(c.shop_id) && localDate(c.created_at) === today).length,
    staff,
    by_outcome: Object.entries(byOutcome).map(([outcome, n]) => ({ outcome, n })).sort((a, b) => b.n - a.n),
    by_city: Object.values(byCity).sort((a, b) => a.city.localeCompare(b.city)),
  });
});

// ---------- reports ----------
// Filters: city, staff_id (assigned employee, or 'none'), from/to (date of the last call; shops never
// called have no date, so a date range leaves them out).
function reportShops(q) {
  const ranged = q.from || q.to;
  return shopViews(filterShops(db.shops, { city: q.city, staff_id: q.staff_id }))
    .filter((v) => !ranged || (v.last_called_at && inRange(v.last_called_at, q.from, q.to)))
    .map((v) => ({ ...v, cat: reportCat(v) }));
}

admin.get('/report', (req, res) => {
  const list = reportShops(req.query);
  const zero = () => Object.fromEntries(REPORT_CATS.map((c) => [c, 0]));
  const counts = zero();
  const byStaff = new Map();
  for (const v of list) {
    counts[v.cat]++;
    const key = v.staff_id || 0;
    if (!byStaff.has(key)) byStaff.set(key, { id: v.staff_id, name: v.staff_name || '— Unassigned —', total: 0, ...zero() });
    const row = byStaff.get(key);
    row[v.cat]++;
    row.total++;
  }
  res.json({
    total: list.length, counts,
    by_staff: [...byStaff.values()].sort((a, b) => (a.id ? 0 : 1) - (b.id ? 0 : 1) || a.name.localeCompare(b.name)),
  });
});

function reportRows(q) {
  const cat = REPORT_CATS.includes(q.cat) ? q.cat : null;
  return reportShops(q).filter((v) => !cat || v.cat === cat)
    .sort((a, b) => String(b.last_called_at || '').localeCompare(String(a.last_called_at || '')) || a.name.localeCompare(b.name));
}

admin.get('/report/list', (req, res) => {
  const rows = reportRows(req.query);
  const limit = Math.min(Number(req.query.limit) || 500, 5000);
  res.json({
    total: rows.length,
    rows: rows.slice(0, limit).map((v) => ({
      id: v.id, name: v.name, city: v.city, phone: v.phone, details: v.details, cat: v.cat, status: v.status,
      staff_name: v.staff_name, last_by: v.last_by, last_outcome: v.last_outcome, last_remarks: v.last_remarks,
      last_called_at: v.last_called_at, callback_at: v.callback_at || null, calls: v.call_count,
    })),
  });
});

const CAT_LABEL = { whatsapp: 'WhatsApp', picked: 'Picked', callback: 'Call later', not_picked: 'Not picked', rejected: 'Rejected', not_called: 'Not called' };
admin.get('/export/report.csv', (req, res) => {
  const head = ['shop', 'city', 'phone', 'result', 'assigned_employee', 'last_call_by', 'last_called_at', 'call_back_at', 'calls', 'remarks', 'details'];
  const lines = [head.join(',')];
  for (const v of reportRows(req.query)) {
    lines.push([v.name, v.city, v.phone, CAT_LABEL[v.cat], v.staff_name, v.last_by, v.last_called_at, v.callback_at,
      v.call_count, v.last_remarks, v.details].map(csvCell).join(','));
  }
  const name = `report-${REPORT_CATS.includes(req.query.cat) ? req.query.cat : 'all'}.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send(lines.join('\n'));
});

function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

admin.get('/export/shops.csv', (req, res) => {
  const head = ['id', 'name', 'details', 'city', 'phone', 'employee', 'status', 'color', 'calls', 'last_outcome', 'last_remarks', 'last_called_at'];
  const lines = [head.join(',')];
  for (const s of shopViews(filterShops(db.shops, req.query))) {
    lines.push([s.id, s.name, s.details, s.city, s.phone, s.staff_name, s.status, s.color, s.call_count,
      s.last_outcome, s.last_remarks, s.last_called_at].map(csvCell).join(','));
  }
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="shops.csv"');
  res.send(lines.join('\n'));
});

admin.get('/export/calls.csv', (req, res) => {
  const { from, to } = req.query;
  // ?months=2026-10,2026-11 -> just those months (used before cleaning up)
  const months = req.query.months ? new Set(String(req.query.months).split(',')) : null;
  const head = ['id', 'date_time', 'shop', 'city', 'phone', 'employee', 'status', 'outcome', 'remarks'];
  const lines = [head.join(',')];
  for (const c of realCalls().filter((x) => inRange(x.created_at, from, to) && (!months || months.has(monthOf(x.created_at))))) {
    const s = db.shops.find((x) => x.id === c.shop_id) || {};
    lines.push([c.id, c.created_at, s.name, s.city, s.phone, userName(c.staff_id), c.status, c.outcome, c.remarks]
      .map(csvCell).join(','));
  }
  res.setHeader('Content-Type', 'text/csv');
  const fname = months ? `calls-${[...months].sort().join('_')}.csv` : 'calls.csv';
  res.setHeader('Content-Disposition', `attachment; filename="${fname.replace(/[^\w.-]/g, '')}"`);
  res.send(lines.join('\n'));
});

app.use('/api/admin', admin);

// ---------- staff ----------
const staff = express.Router();
staff.use(requireRole('staff'));

function myShop(req, res) {
  const s = db.shops.find((x) => x.id === Number(req.params.id) && x.staff_id === req.user.id);
  if (!s) { res.status(404).json({ error: 'Shop not found' }); return null; }
  return s;
}

// Employees never receive a shop's real number: only the masked form. Calls go through /dial.
// Exception: after the employee marks a call "Add to WhatsApp", they see that shop's full number
// (WhatsApp shows it anyway) and get a link that opens the chat.
// Notes employees don't see: sales figures, and extra phone numbers (those would undo the masking).
const STAFF_HIDDEN_NOTE = /^(net\s*sale|other\s*numbers?)\s*:/i;
function staffDetails(details) {
  return String(details || '').split('|').map((p) => p.trim()).filter((p) => p && !STAFF_HIDDEN_NOTE.test(p)).join(' | ');
}

function staffView(v, userId) {
  const { phone, wa_reveal, wa_by, ...rest } = v;
  const out = { ...rest, details: staffDetails(rest.details), phone_masked: phone ? calling.maskPhone(phone) : '' };
  if (phone && wa_reveal && wa_reveal.staff_id === userId) {
    out.phone_full = phone;
    out.whatsapp_url = `https://wa.me/${calling.simNumber(phone).replace(/\D/g, '')}`;
  }
  return out;
}

staff.get('/shops', (req, res) => {
  const mine = db.shops.filter((s) => s.staff_id === req.user.id);
  res.json(shopViews(filterShops(mine, { ...req.query, q: undefined, staff_id: undefined })).map((v) => staffView(v, req.user.id)));
});

staff.get('/shops/:id', (req, res) => {
  const s = myShop(req, res);
  if (!s) return;
  const calls = db.calls.filter((c) => c.shop_id === s.id).map(callView).reverse();
  res.json({ shop: staffView(shopView(s), req.user.id), calls });
});

// Masked call: the provider rings the employee from the company number, then joins the shop.
const lastDial = new Map(); // employee id -> time, to stop accidental double taps / abuse
function dialWait(req, res) {
  const wait = 5000 - (Date.now() - (lastDial.get(req.user.id) || 0)); // stops accidental double taps
  if (wait > 0) { res.status(429).json({ error: `Wait ${Math.ceil(wait / 1000)}s before the next call` }); return true; }
  lastDial.set(req.user.id, Date.now());
  return false;
}

function logDial(s, req, provider, sid, status) {
  const dial = {
    id: db.nextId('dials'), shop_id: s.id, staff_id: req.user.id, provider,
    sid, status, duration: null, created_at: new Date().toISOString(),
  };
  db.dials.push(dial);
  db.save();
  return dial;
}

staff.post('/shops/:id/dial', async (req, res) => {
  const s = myShop(req, res);
  if (!s) return;
  if (!s.phone) return bad(res, 'This shop has no phone number yet. Ask your admin to add it.');
  if (calling.PROVIDER === 'sim') return bad(res, 'Calls work in the Shop Caller Android app. Open the app to call.');
  if (!validPhone(req.user.phone)) return bad(res, 'Your phone number is missing. Ask your admin to add it.');
  if (dialWait(req, res)) return;

  const base = process.env.PUBLIC_URL;
  const statusUrl = base ? `${base.replace(/\/$/, '')}/api/calling/status?token=${CALLBACK_TOKEN}` : null;
  try {
    const r = await calling.placeCall({ agentPhone: req.user.phone, shopPhone: s.phone, statusUrl });
    const dial = logDial(s, req, r.provider, r.sid, r.status);
    res.json({ ok: true, demo: r.provider === 'demo', dial_id: dial.id });
  } catch (e) {
    lastDial.delete(req.user.id);
    res.status(502).json({ error: e.message });
  }
});

// Free SIM calling: ONLY the Android app's native code calls this (it sends X-ShopCaller-App), and it
// dials the number itself. The web page never sees it. Each reveal is logged and rate-limited.
staff.post('/shops/:id/sim-dial', (req, res) => {
  const s = myShop(req, res);
  if (!s) return;
  if (!s.phone) return bad(res, 'This shop has no phone number yet. Ask your admin to add it.');
  if (calling.PROVIDER !== 'sim') return bad(res, 'SIM calling is turned off');
  if (req.get('X-ShopCaller-App') !== '1') return res.status(403).json({ error: 'Calls work only in the Shop Caller app' });
  if (dialWait(req, res)) return;
  const dial = logDial(s, req, 'sim', null, 'started');
  res.json({ dial_id: dial.id, number: calling.simNumber(s.phone) });
});

// The app reports when a call ends, so the admin can see real talk time.
staff.post('/dials/:id/end', (req, res) => {
  const d = db.dials.find((x) => x.id === Number(req.params.id) && x.staff_id === req.user.id);
  if (!d) return res.status(404).json({ error: 'Call not found' });
  const dur = Math.round(Number((req.body || {}).duration));
  d.status = 'ended';
  d.duration = Number.isFinite(dur) ? Math.min(Math.max(dur, 0), 86400) : null;
  db.save();
  res.json({ ok: true });
});

staff.post('/shops/:id/calls', (req, res) => {
  const s = myShop(req, res);
  if (!s) return;
  const outcome = String((req.body || {}).outcome || '');
  const status = statusFor(outcome);
  if (!status) return bad(res, 'Pick a call result');
  const remarks = String((req.body || {}).remarks || '').trim().slice(0, 1000);
  // The phone sends one id per result form. If a weak connection makes it send the same result twice,
  // the second copy is recognised and not saved again.
  const clientId = String((req.body || {}).client_id || '').slice(0, 64) || null;
  if (clientId) {
    const dup = db.calls.find((c) => c.client_id === clientId && c.staff_id === req.user.id);
    if (dup) return res.json({ shop: staffView(shopView(s), req.user.id), call: callView(dup), duplicate: true });
  }
  const now = new Date();

  // "Call me later": when to call back (from now up to 60 days ahead).
  let callbackAt = null;
  if (outcome === CALL_LATER) {
    const t = new Date(String((req.body || {}).callback_at || ''));
    if (Number.isNaN(t.getTime())) return bad(res, 'Pick when to call back');
    if (t < new Date(now.getTime() - 5 * 60000) || t > new Date(now.getTime() + 60 * 86400000)) {
      return bad(res, 'Call-back time must be within the next 60 days');
    }
    callbackAt = t.toISOString();
  }

  // "Add to WhatsApp" reveals the full number, so: only right after calling this shop, and a daily cap.
  if (outcome === WHATSAPP) {
    if (!s.phone) return bad(res, 'This shop has no phone number');
    const since = now.getTime() - WA_DIAL_WINDOW_MS;
    const called = db.dials.some((d) => d.shop_id === s.id && d.staff_id === req.user.id && Date.parse(d.created_at) >= since);
    if (!called) return bad(res, 'Call the shop first. WhatsApp can be added right after a call.');
    const today = localDate(now.toISOString());
    const usedToday = db.calls.filter((c) => c.staff_id === req.user.id && c.outcome === WHATSAPP &&
      localDate(c.created_at) === today && c.shop_id !== s.id).length;
    if (usedToday >= WA_DAILY_LIMIT) {
      return res.status(429).json({ error: `Daily WhatsApp limit reached (${WA_DAILY_LIMIT}). Ask your admin.` });
    }
  }

  const call = {
    id: db.nextId('calls'), shop_id: s.id, staff_id: req.user.id,
    status, outcome, remarks, created_at: now.toISOString(),
    ...(callbackAt ? { callback_at: callbackAt } : {}),
    ...(clientId ? { client_id: clientId } : {}),
  };
  db.calls.push(call);
  // Once a shop has been picked, a later missed call shouldn't turn it back to yellow.
  if (!(s.status === 'picked' && status === 'not_picked')) s.status = status;
  s.last_called_at = call.created_at;
  if (callbackAt) s.callback_at = callbackAt; else delete s.callback_at; // any other result ends the call-back
  if (outcome === WHATSAPP) s.wa_reveal = { staff_id: req.user.id, at: call.created_at };
  db.save();
  res.json({ shop: staffView(shopView(s), req.user.id), call: callView(call) });
});

staff.get('/stats', (req, res) => {
  const mine = db.shops.filter((s) => s.staff_id === req.user.id);
  const today = localDate(new Date().toISOString());
  const calls = realCalls().filter((c) => c.staff_id === req.user.id);
  res.json({
    shops: mine.length,
    green: mine.filter((s) => s.status === 'picked').length,
    yellow: mine.filter((s) => s.status === 'not_picked').length,
    blue: mine.filter((s) => s.status === 'callback').length,
    callbacks_due: mine.filter((s) => s.callback_at && Date.parse(s.callback_at) <= Date.now() + 3600000).length,
    red: mine.filter((s) => s.status === 'not_called').length,
    calls: calls.length,
    calls_today: calls.filter((c) => localDate(c.created_at) === today).length,
  });
});

app.use('/api/staff', staff);

// ---------- calling provider status callback ----------
// The provider posts here when a masked call ends (needs PUBLIC_URL so it can reach this server).
const CALLBACK_TOKEN = process.env.CALLBACK_TOKEN || crypto.randomBytes(16).toString('hex');
app.post('/api/calling/status', (req, res) => {
  if (req.query.token !== CALLBACK_TOKEN) return res.status(403).end();
  const b = req.body || {};
  const d = db.dials.find((x) => x.sid && x.sid === b.CallSid);
  if (d) {
    d.status = String(b.Status || d.status).slice(0, 40);
    const dur = Number(b.ConversationDuration || b.DialCallDuration || b.Duration);
    if (Number.isFinite(dur)) d.duration = dur;
    db.save();
  }
  res.status(200).end();
});

// ---------- pages ----------
app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (req, res) => res.redirect('/login.html'));

const PORT = process.env.PORT || 3000;

(async function start() {
  const mode = await db.init();
  if (db.users.length === 0) require('./seed').seed({ demo: process.env.SEED_DEMO === '1' });

  const opts = {
    secret: await db.sessionSecret(),
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', maxAge: 1000 * 60 * 60 * 12 },
  };
  // With MongoDB, logins are stored there too, so a server restart doesn't log everyone out.
  if (db.mongoClient) {
    const { CachedMongoStore } = require('./session-store');
    opts.store = new CachedMongoStore({ client: db.mongoClient, dbName: process.env.MONGODB_DB || 'shopcaller', ttlSeconds: 12 * 60 * 60 });
  }
  sessionMw = session(opts);

  const server = app.listen(PORT, () =>
    console.log(`Shop Caller running at http://localhost:${PORT} (storage: ${mode}, calls: ${calling.PROVIDER})`));

  // Finish pending database writes before exiting.
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => { server.close(); db.close().finally(() => process.exit(0)); });
  }
}()).catch((e) => {
  console.error('Could not start:', e.message);
  process.exit(1);
});
