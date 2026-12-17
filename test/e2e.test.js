// End-to-end test of every section, through the real HTTP API.
// Runs its own server on a throwaway data file, so the demo data is never touched.
//   npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3100 + Math.floor(Math.random() * 500);
const BASE = `http://localhost:${PORT}`;
const DATA_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shopcaller-')), 'data.json');
let server;

// TEST_MONGODB_URI=mongodb://localhost:27017 npm test  -> same tests against MongoDB (throwaway database).
const MONGO_DB = `shopcaller_test_${process.pid}`;
const SERVER_ENV = {
  ...process.env, PORT: String(PORT), DATA_FILE, CALL_PROVIDER: 'demo', CALLBACK_TOKEN: 'test-token', SKIP_ENV_FILE: '1', SEED_DEMO: '1',
  MONGODB_URI: process.env.TEST_MONGODB_URI || '', MONGODB_DB: MONGO_DB,
};

// Small client that keeps its own login cookie, like a separate browser.
class Client {
  constructor() { this.cookie = ''; }
  async req(method, url, body) {
    const res = await fetch(BASE + url, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  }
  get(u) { return this.req('GET', u); }
  post(u, b) { return this.req('POST', u, b || {}); }
  put(u, b) { return this.req('PUT', u, b || {}); }
  del(u) { return this.req('DELETE', u); }
  async login(username, password) { return this.post('/api/login', { username, password }); }
}

const admin = new Client();
async function loginAs(username, password) {
  const c = new Client();
  const r = await c.login(username, password);
  assert.equal(r.status, 200, `login ${username}: ${JSON.stringify(r.data)}`);
  return c;
}

before(async () => {
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: SERVER_ENV,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errOut = '';
  server.stderr.on('data', (d) => { errOut += d; });
  for (let i = 0; i < 100; i++) {
    try { await fetch(`${BASE}/login.html`); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error(`server did not start: ${errOut}`);
});

after(async () => {
  server.kill();
  await new Promise((r) => server.once('exit', r));
  fs.rmSync(path.dirname(DATA_FILE), { recursive: true, force: true });
  if (process.env.TEST_MONGODB_URI) {
    const { MongoClient } = require('mongodb');
    const c = await MongoClient.connect(process.env.TEST_MONGODB_URI);
    await c.db(MONGO_DB).dropDatabase();
    await c.close();
  }
});

// ---------------------------------------------------------------- login
test('login: wrong password, right password, logged-out access', async () => {
  const anon = new Client();
  assert.equal((await anon.get('/api/me')).status, 401);
  assert.equal((await anon.get('/api/admin/stats')).status, 401);
  assert.equal((await anon.get('/api/staff/shops')).status, 401);
  assert.equal((await anon.login('admin', 'nope')).status, 401);
  assert.equal((await anon.login('ghost', 'x')).status, 401);

  const r = await admin.login('ADMIN ', 'admin123'); // case and spaces forgiven in username
  assert.equal(r.status, 200);
  assert.equal(r.data.role, 'admin');
  assert.equal(r.data.password_hash, undefined, 'password hash must never be sent');
  assert.equal((await admin.get('/api/me')).data.username, 'admin');

  const out = new Client();
  await out.login('admin', 'admin123');
  await out.post('/api/logout');
  assert.equal((await out.get('/api/me')).status, 401, 'logout ends the session');

  // Regression: with MongoDB, the logout's database delete once raced the login's background save,
  // so a logged-out session could come back. Hammer it.
  for (let i = 0; i < 15; i++) {
    const c = new Client();
    await c.login('admin', 'admin123');
    await c.post('/api/logout');
    assert.equal((await c.get('/api/me')).status, 401, `logout #${i + 1} must stick`);
  }
});

test('masked numbers always show the country code', () => {
  const { maskPhone } = require('../calling');
  assert.equal(maskPhone('9829022334'), '+91 98••• ••334');
  assert.equal(maskPhone('09829022334'), '+91 98••• ••334');
  assert.equal(maskPhone('+91 98290 11223'), '+91 98••• ••223');
  assert.equal(maskPhone('+1 415 555 0100'), '+1 41••• ••100');
});

test('pages are served', async () => {
  for (const p of ['/login.html', '/admin.html', '/employee.html', '/manifest.json', '/sw.js', '/icon.svg']) {
    assert.equal((await fetch(BASE + p)).status, 200, p);
  }
  assert.equal((await fetch(BASE + '/staff.html')).status, 404, 'old page name is gone');
});

// ---------------------------------------------------------------- employees
let newEmp;
test('admin adds an employee (with validation)', async () => {
  const bad = [
    [{ name: 'X', username: 'x', password: 'abcd' }, /Username/],
    [{ name: 'X', username: 'rahul', password: 'abcd' }, /taken/],
    [{ name: 'X', username: 'newguy', password: 'ab' }, /at least 4/],
    [{ username: 'newguy', password: 'abcd' }, /required/],
  ];
  for (const [body, msg] of bad) {
    const r = await admin.post('/api/admin/staff', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.data.error, msg);
  }
  const r = await admin.post('/api/admin/staff', { name: 'Test Worker', username: 'TestWorker', password: 'pass1', phone: '+91 90000 00001' });
  assert.equal(r.status, 200);
  assert.equal(r.data.username, 'testworker', 'username stored lowercase');
  newEmp = r.data;
  const list = (await admin.get('/api/admin/staff')).data;
  assert.ok(list.some((u) => u.id === newEmp.id && u.shop_count === 0));
});

test('new employee logs in and sees no shops yet', async () => {
  const e = await loginAs('testworker', 'pass1');
  const shops = (await e.get('/api/staff/shops')).data;
  assert.deepEqual(shops, []);
  const stats = (await e.get('/api/staff/stats')).data;
  assert.equal(stats.shops, 0);
});

// ---------------------------------------------------------------- shops
let shopA; let shopB;
test('admin adds shops (with validation)', async () => {
  const bad = [
    [{ name: 'S', phone: '+91 90000 11111' }, /required/], // city missing (phone may be empty, see below)
    [{ name: 'S', city: 'Pune', phone: 'abc' }, /invalid/],
    [{ name: 'S', city: 'Pune', phone: '+91 90000 11111', staff_id: 99999 }, /does not exist/],
  ];
  for (const [body, msg] of bad) {
    const r = await admin.post('/api/admin/shops', body);
    assert.equal(r.status, 400);
    assert.match(r.data.error, msg);
  }
  shopA = (await admin.post('/api/admin/shops', { name: 'Test Shop A', details: 'Near test gate', city: 'Testpur', phone: '+91 90000 11111', staff_id: newEmp.id })).data;
  assert.equal(shopA.status, 'not_called');
  assert.equal(shopA.color, 'red');
  assert.equal(shopA.staff_name, 'Test Worker');
  shopB = (await admin.post('/api/admin/shops', { name: 'Test Shop B', city: 'Testpur', phone: '+91 90000 22222' })).data;
  assert.equal(shopB.staff_id, null);
});

test('admin edits a shop', async () => {
  const r = await admin.put(`/api/admin/shops/${shopB.id}`, { details: 'Edited details' });
  assert.equal(r.status, 200);
  assert.equal(r.data.details, 'Edited details');
  assert.equal(r.data.name, 'Test Shop B', 'other fields kept');
  assert.equal((await admin.put(`/api/admin/shops/${shopB.id}`, { phone: 'abc' })).status, 400);
  assert.equal((await admin.put('/api/admin/shops/999999', { name: 'x' })).status, 404);
});

test('admin bulk-assigns and unassigns shops', async () => {
  let r = await admin.post('/api/admin/shops/assign', { shop_ids: [shopB.id], staff_id: newEmp.id });
  assert.equal(r.data.updated, 1);
  const e = await loginAs('testworker', 'pass1');
  assert.deepEqual((await e.get('/api/staff/shops')).data.map((s) => s.id).sort(), [shopA.id, shopB.id].sort());

  r = await admin.post('/api/admin/shops/assign', { shop_ids: [shopB.id], staff_id: null });
  assert.equal(r.data.updated, 1);
  assert.deepEqual((await e.get('/api/staff/shops')).data.map((s) => s.id), [shopA.id]);
  assert.equal((await admin.post('/api/admin/shops/assign', { shop_ids: [] })).status, 400);
  // put it back for later tests
  await admin.post('/api/admin/shops/assign', { shop_ids: [shopB.id], staff_id: newEmp.id });
});

test('shop filters: search, city, status, employee, unassigned', async () => {
  const q = async (params) => (await admin.get(`/api/admin/shops?${new URLSearchParams(params)}`)).data;
  assert.deepEqual((await q({ city: 'Testpur' })).map((s) => s.name).sort(), ['Test Shop A', 'Test Shop B']);
  assert.equal((await q({ q: 'near test gate' })).length, 1);
  assert.equal((await q({ q: '90000 22222' }))[0].id, shopB.id);
  assert.ok((await q({ staff_id: newEmp.id })).every((s) => s.staff_id === newEmp.id));
  assert.ok((await q({ staff_id: 'none' })).every((s) => s.staff_id === null));
  assert.ok((await q({ status: 'picked' })).every((s) => s.status === 'picked'));
  assert.equal((await q({})).length, 1002, '1000 seeded + 2 new');
});

test('CSV import: good rows added, bad rows reported', async () => {
  const csv = [
    'name,details,city,phone,employee_username',
    'CSV One,"Has, a comma",Testpur,+91 90000 33333,testworker',
    'CSV Two,,Testpur,+91 90000 44444,',
    'CSV Bad Phone,,Testpur,xyz,',
    'CSV Bad Emp,,Testpur,+91 90000 55555,nobody',
  ].join('\n');
  const r = await admin.post('/api/admin/shops/import', { csv });
  assert.equal(r.status, 200);
  assert.equal(r.data.added, 2);
  assert.equal(r.data.errors.length, 2);
  const one = (await admin.get('/api/admin/shops?q=CSV%20One')).data[0];
  assert.equal(one.details, 'Has, a comma', 'quoted comma kept');
  assert.equal(one.staff_id, newEmp.id);
  assert.equal((await admin.post('/api/admin/shops/import', { csv: 'foo,bar\n1,2' })).status, 400);
  // old column name still accepted
  const old = await admin.post('/api/admin/shops/import', { csv: 'name,city,phone,staff_username\nCSV Old,Testpur,+91 90000 66666,testworker' });
  assert.equal(old.data.added, 1);
});

test('CSV export has employee column and rows', async () => {
  const r = await fetch(`${BASE}/api/admin/export/shops.csv?city=Testpur`, { headers: { Cookie: admin.cookie } });
  assert.equal(r.status, 200);
  const text = await r.text();
  assert.match(text.split('\n')[0], /^id,name,details,city,phone,employee,status/);
  assert.ok(text.includes('"Has, a comma"'));
  const calls = await fetch(`${BASE}/api/admin/export/calls.csv`, { headers: { Cookie: admin.cookie } });
  assert.match((await calls.text()).split('\n')[0], /employee/);
});

// ---------------------------------------------------------------- employee calling
test('employee sees only their own shops, cannot touch others or admin', async () => {
  const e = await loginAs('testworker', 'pass1');
  const mine = (await e.get('/api/staff/shops')).data;
  assert.ok(mine.length >= 3 && mine.every((s) => s.staff_id === newEmp.id));
  const someoneElses = (await admin.get('/api/admin/shops?staff_id=2')).data[0];
  assert.equal((await e.get(`/api/staff/shops/${someoneElses.id}`)).status, 404);
  assert.equal((await e.post(`/api/staff/shops/${someoneElses.id}/calls`, { outcome: 'Picked' })).status, 404);
  for (const [m, u] of [['get', '/api/admin/stats'], ['get', '/api/admin/shops'], ['get', '/api/admin/staff'],
    ['post', '/api/admin/shops/status'], ['del', `/api/admin/staff/${newEmp.id}`], ['put', `/api/admin/shops/${shopA.id}`]]) {
    assert.equal((await e[m](u, {})).status, 403, `${m} ${u}`);
  }
  // admin cannot use the employee calling endpoints
  assert.equal((await admin.get('/api/staff/shops')).status, 403);
});

test('employee does not see Net sale or other numbers in shop notes; admin does', async () => {
  const notes = 'Group: A | Net sale: 119732.0 | Other number: 7047949623 | Near gate';
  const s = (await admin.post('/api/admin/shops', { name: 'Notes Shop', city: 'Testpur', phone: '9000022222', details: notes, staff_id: newEmp.id })).data;
  const e = await loginAs('testworker', 'pass1');
  const mine = (await e.get('/api/staff/shops')).data.find((x) => x.id === s.id);
  assert.equal(mine.details, 'Group: A | Near gate');
  assert.equal((await e.get(`/api/staff/shops/${s.id}`)).data.shop.details, 'Group: A | Near gate');
  assert.ok(!JSON.stringify((await e.get('/api/staff/shops')).data).includes('7047949623'));
  assert.equal((await admin.get(`/api/admin/shops?q=Notes Shop`)).data.find((x) => x.id === s.id).details, notes);
  await admin.del(`/api/admin/shops/${s.id}`);
});

test('call results: Not picked -> yellow, Picked -> green, stays green, Rejected -> yellow', async () => {
  const e = await loginAs('testworker', 'pass1');
  assert.equal((await e.post(`/api/staff/shops/${shopA.id}/calls`, { outcome: 'Interested' })).status, 400, 'old outcome refused');
  assert.equal((await e.post(`/api/staff/shops/${shopA.id}/calls`, {})).status, 400);

  let r = await e.post(`/api/staff/shops/${shopA.id}/calls`, { outcome: 'Not picked', remarks: 'rang out' });
  assert.equal(r.data.shop.color, 'yellow');
  r = await e.post(`/api/staff/shops/${shopA.id}/calls`, { outcome: 'Picked', remarks: 'Owner wants price list' });
  assert.equal(r.data.shop.color, 'green');
  r = await e.post(`/api/staff/shops/${shopA.id}/calls`, { outcome: 'Not picked' });
  assert.equal(r.data.shop.color, 'green', 'a later missed call keeps green');

  r = await e.post(`/api/staff/shops/${shopB.id}/calls`, { outcome: 'Rejected', remarks: 'cut the call' });
  assert.equal(r.data.shop.color, 'yellow');

  const detail = (await e.get(`/api/staff/shops/${shopA.id}`)).data;
  assert.equal(detail.calls.length, 3);
  assert.equal(detail.calls[1].remarks, 'Owner wants price list');
  assert.equal(detail.shop.call_count, 3);

  const stats = (await e.get('/api/staff/stats')).data;
  assert.equal(stats.calls_today, 4);
  assert.equal(stats.calls, 4);
});

test('remarks are trimmed and capped; HTML is stored as text, not run', async () => {
  const e = await loginAs('testworker', 'pass1');
  const r = await e.post(`/api/staff/shops/${shopB.id}/calls`, { outcome: 'Not picked', remarks: `  <script>x</script>${'a'.repeat(2000)}  ` });
  assert.ok(r.data.call.remarks.startsWith('<script>'), 'kept as plain text (pages escape it)');
  assert.equal(r.data.call.remarks.length, 1000);
});

// ---------------------------------------------------------------- admin color change
test('masked calling: employee never receives real numbers; call goes through the server', async () => {
  const emp = await loginAs('rahul', 'emp123');
  const list = await emp.get('/api/staff/shops');
  assert.ok(list.data.length > 0);
  const raw = JSON.stringify(list.data);
  for (const s of list.data) {
    assert.equal(s.phone, undefined, 'real number must not be sent to employees');
    assert.match(s.phone_masked, /^\+91 \d\d••• ••\d{3}$/);
  }
  // Cross-check against the admin's view: no full number appears anywhere in the employee's data.
  const full = (await admin.get('/api/admin/shops?staff_id=' + list.data[0].staff_id)).data;
  for (const s of full) assert.ok(!raw.includes(s.phone.replace(/\D/g, '').slice(-10)), `${s.name} number leaked`);

  const one = await emp.get(`/api/staff/shops/${list.data[0].id}`);
  assert.equal(one.data.shop.phone, undefined);
  assert.equal((await emp.get(`/api/staff/shops?q=98`)).data.length, list.data.length, 'no searching by real digits');

  // Dial: works in demo mode, logged, rate-limited, own shops only.
  const d = await emp.post(`/api/staff/shops/${list.data[0].id}/dial`);
  assert.equal(d.status, 200, JSON.stringify(d.data));
  assert.equal(d.data.demo, true);
  assert.equal((await emp.post(`/api/staff/shops/${list.data[1].id}/dial`)).status, 429, 'double tap blocked');
  const other = full.length ? (await admin.get('/api/admin/shops')).data.find((s) => s.staff_id && s.staff_id !== list.data[0].staff_id) : null;
  assert.equal((await emp.post(`/api/staff/shops/${other.id}/dial`)).status, 404);
  assert.equal((await admin.post(`/api/staff/shops/${list.data[0].id}/dial`)).status, 403);

  // Employee without a phone number gets a clear message.
  const np = (await admin.post('/api/admin/staff', { name: 'No Phone', username: 'nophone', password: 'abcd' })).data;
  const shop = (await admin.post('/api/admin/shops', { name: 'NP Shop', city: 'Pune', phone: '+91 90000 55555', staff_id: np.id })).data;
  const npc = await loginAs('nophone', 'abcd');
  const r = await npc.post(`/api/staff/shops/${shop.id}/dial`);
  assert.equal(r.status, 400);
  assert.match(r.data.error, /phone number is missing/);

  // Provider status callback: needs the secret token.
  assert.equal((await fetch(`${BASE}/api/calling/status?token=wrong`, { method: 'POST' })).status, 403);
  const cb = await fetch(`${BASE}/api/calling/status?token=test-token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'CallSid=nope&Status=completed&ConversationDuration=42',
  });
  assert.equal(cb.status, 200);
  await admin.del(`/api/admin/shops/${shop.id}`);
  await admin.del(`/api/admin/staff/${np.id}`);
});

test('admin changes color: one shop and many; not counted as a call', async () => {
  const before = (await admin.get('/api/admin/stats')).data;
  let r = await admin.post('/api/admin/shops/status', { shop_ids: [shopA.id], status: 'not_called' });
  assert.equal(r.data.updated, 1);
  r = await admin.post('/api/admin/shops/status', { shop_ids: [shopA.id, shopB.id], status: 'picked' });
  assert.equal(r.data.updated, 2);
  r = await admin.post('/api/admin/shops/status', { shop_ids: [shopA.id], status: 'picked' });
  assert.equal(r.data.updated, 0, 'already that color');
  assert.equal((await admin.post('/api/admin/shops/status', { shop_ids: [shopA.id], status: 'blue' })).status, 400);

  const after = (await admin.get('/api/admin/stats')).data;
  assert.equal(after.total_calls, before.total_calls, 'admin changes are not calls');
  const hist = (await admin.get(`/api/admin/shops/${shopA.id}`)).data;
  assert.match(hist.calls[0].outcome, /Admin set color/);
  assert.equal(hist.calls[0].staff_name, 'Admin');
  assert.equal(hist.shop.call_count, 3, 'shop call count ignores admin changes');
});

// ---------------------------------------------------------------- dashboard
test('dashboard numbers add up; filters work', async () => {
  const s = (await admin.get('/api/admin/stats')).data;
  assert.equal(s.green + s.yellow + s.red, s.total_shops);
  assert.equal(s.recent_calls, undefined, 'recent calls removed from dashboard');
  assert.ok(s.staff.some((x) => x.id === newEmp.id && x.calls === 5));
  assert.equal(s.by_outcome.reduce((a, o) => a + o.n, 0), s.total_calls);

  const t = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const today = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
  const todayStats = (await admin.get(`/api/admin/stats?from=${today}&to=${today}`)).data;
  assert.equal(todayStats.total_calls, todayStats.calls_today);

  const city = (await admin.get('/api/admin/stats?city=Testpur')).data;
  assert.equal(city.total_shops, 5);
  assert.deepEqual(city.by_city.map((c) => c.city), ['Testpur']);
});

test('employee detail (dashboard popup / employee page)', async () => {
  const d = (await admin.get(`/api/admin/staff/${newEmp.id}`)).data;
  assert.equal(d.employee.name, 'Test Worker');
  assert.equal(d.stats.shops, d.shops.length);
  assert.equal(d.stats.green + d.stats.yellow + d.stats.red, d.stats.shops);
  assert.equal(d.stats.calls, 5);
  assert.equal(d.calls.length, 5);
  assert.equal(d.calls[0].shop_name, 'Test Shop B', 'newest call first');
  assert.ok(d.calls.every((c) => c.kind !== 'admin'), 'admin color changes are not listed as calls');
  assert.equal((await admin.get('/api/admin/staff/999999')).status, 404);
  assert.equal((await admin.get('/api/admin/staff/1')).status, 404, 'admin account is not an employee');
});

// ---------------------------------------------------------------- password / deactivate / delete
test('admin edits employee details (bad input changes nothing)', async () => {
  let r = await admin.put(`/api/admin/staff/${newEmp.id}`, { username: 'rahul', name: 'Should Not Save' });
  assert.equal(r.status, 400);
  let d = (await admin.get(`/api/admin/staff/${newEmp.id}`)).data;
  assert.equal(d.employee.name, 'Test Worker', 'nothing saved when one field is bad');
  r = await admin.put(`/api/admin/staff/${newEmp.id}`, { name: 'Test Worker Two', phone: '+91 90000 99999' });
  assert.equal(r.status, 200);
  d = (await admin.get(`/api/admin/staff/${newEmp.id}`)).data;
  assert.equal(d.employee.name, 'Test Worker Two');
  assert.equal((await admin.put(`/api/admin/staff/${newEmp.id}`, { name: '  ' })).status, 400);
});

test('change password: old one stops working, open sessions are logged out', async () => {
  const phone = await loginAs('testworker', 'pass1');
  assert.equal((await phone.get('/api/staff/shops')).status, 200);
  assert.equal((await admin.put(`/api/admin/staff/${newEmp.id}`, { password: 'ab' })).status, 400);
  assert.equal((await admin.put(`/api/admin/staff/${newEmp.id}`, { password: 'newpass9' })).status, 200);
  assert.equal((await phone.get('/api/staff/shops')).status, 401, 'already-open session is logged out');
  assert.equal((await new Client().login('testworker', 'pass1')).status, 401);
  await loginAs('testworker', 'newpass9');
});

test('deactivate: logged out and blocked; activate: can log in again', async () => {
  const phone = await loginAs('testworker', 'newpass9');
  await admin.put(`/api/admin/staff/${newEmp.id}`, { active: false });
  assert.equal((await phone.get('/api/staff/shops')).status, 401);
  const r = await new Client().login('testworker', 'newpass9');
  assert.equal(r.status, 403);
  assert.match(r.data.error, /deactivated/);
  const d = (await admin.get(`/api/admin/staff/${newEmp.id}`)).data;
  assert.equal(d.stats.shops, 4, 'shops stay assigned while inactive (A, B, CSV One, CSV Old)');

  await admin.put(`/api/admin/staff/${newEmp.id}`, { active: true });
  await loginAs('testworker', 'newpass9');
});

test('delete employee: shops unassigned, login gone, history kept', async () => {
  const phone = await loginAs('testworker', 'newpass9');
  const r = await admin.del(`/api/admin/staff/${newEmp.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.unassigned, 4);
  assert.equal((await phone.get('/api/staff/shops')).status, 401);
  assert.equal((await new Client().login('testworker', 'newpass9')).status, 401);
  assert.equal((await admin.get(`/api/admin/staff/${newEmp.id}`)).status, 404);
  assert.equal((await admin.del(`/api/admin/staff/${newEmp.id}`)).status, 404);
  assert.equal((await admin.del('/api/admin/staff/1')).status, 404, 'cannot delete the admin');

  const shop = (await admin.get(`/api/admin/shops/${shopA.id}`)).data;
  assert.equal(shop.shop.staff_id, null);
  assert.equal(shop.calls.filter((c) => c.kind !== 'admin').length, 3, 'call history kept');
  assert.equal(shop.calls.find((c) => c.kind !== 'admin').staff_name, null, 'shown as deleted employee');
  // username is free again
  const again = await admin.post('/api/admin/staff', { name: 'Reuse', username: 'testworker', password: 'abcd' });
  assert.equal(again.status, 200);
});

test('delete shop removes it and its calls', async () => {
  assert.equal((await admin.del(`/api/admin/shops/${shopB.id}`)).status, 200);
  assert.equal((await admin.get(`/api/admin/shops/${shopB.id}`)).status, 404);
  assert.equal((await admin.del(`/api/admin/shops/${shopB.id}`)).status, 404);
});

test('data survives a restart', async () => {
  server.kill();
  await new Promise((r) => server.once('exit', r));
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: SERVER_ENV, stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    try { await fetch(`${BASE}/login.html`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  const c = await loginAs('admin', 'admin123');
  const shop = (await c.get(`/api/admin/shops/${shopA.id}`)).data;
  assert.equal(shop.shop.name, 'Test Shop A');
  assert.equal((await c.get('/api/admin/shops?city=Testpur')).data.length, 4);
});

// ---------------------------------------------------------------- storage clean-up (runs last: deletes history)
test('admin cleans up a month of call history; shops keep colour, last result and count', async () => {
  const c = await loginAs('admin', 'admin123');
  const st = (await c.get('/api/admin/storage')).data;
  assert.ok(st.limit_bytes > 0 && st.used_bytes > 0, 'storage numbers');
  assert.ok(st.months.length >= 1 && st.total_calls > 0, 'months listed');
  const month = st.months[0].month;
  assert.match(month, /^\d{4}-\d{2}$/);

  const before = (await c.get('/api/admin/shops')).data.filter((s) => s.call_count > 0);
  assert.ok(before.length > 0);

  // employees can't see or use it
  assert.equal((await c.post('/api/admin/staff', { name: 'Store Test', username: 'storetest', password: 'pass9' })).status, 200);
  const emp = await loginAs('storetest', 'pass9');
  assert.equal((await emp.get('/api/admin/storage')).status, 403);
  assert.equal((await emp.post('/api/admin/storage/cleanup', { months: [month], confirm: 'DELETE' })).status, 403);

  // must be confirmed, must name a month
  assert.equal((await c.post('/api/admin/storage/cleanup', { months: [month] })).status, 400);
  assert.equal((await c.post('/api/admin/storage/cleanup', { months: [], confirm: 'DELETE' })).status, 400);

  // CSV of just that month before deleting
  const csv = await fetch(`${BASE}/api/admin/export/calls.csv?months=${month}`, { headers: { cookie: c.cookie } });
  assert.equal(csv.status, 200);
  assert.ok((await csv.text()).split('\n').length - 1 >= st.months[0].calls);

  const r = await c.post('/api/admin/storage/cleanup', { months: [month], confirm: 'DELETE' });
  assert.equal(r.status, 200);
  assert.equal(r.data.deleted_calls, st.months[0].calls);

  const after = (await c.get('/api/admin/shops')).data;
  for (const b of before) {
    const a = after.find((x) => x.id === b.id);
    assert.equal(a.status, b.status, 'colour kept');
    assert.equal(a.call_count, b.call_count, 'call count kept');
    assert.equal(a.last_outcome, b.last_outcome, 'last result kept');
  }
  const st2 = (await c.get('/api/admin/storage')).data;
  assert.ok(!st2.months.some((m) => m.month === month), 'month gone from the list');
});

test('shops without a number: can be added and imported, cannot be called, no duplicates', async () => {
  const c = await loginAs('admin', 'admin123');
  assert.equal((await c.post('/api/admin/staff', { name: 'No Num', username: 'nonum', password: 'pass9' })).status, 200);
  const staff = (await c.get('/api/admin/staff')).data.find((u) => u.username === 'nonum');

  const r = await c.post('/api/admin/shops', { name: 'Numberless Store', city: 'Gaya', phone: '', staff_id: staff.id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await c.post('/api/admin/shops', { name: 'Bad', city: 'Gaya', phone: 'abc' })).status, 400, 'bad number still refused');
  assert.equal((await c.post('/api/admin/shops', { name: '', city: 'Gaya', phone: '' })).status, 400, 'name still required');

  const csv = 'name,city,phone\nEmpty One,Ranchi,\nEmpty One,Ranchi,\nNumberless Store,Gaya,\nWith Num,Ranchi,9123456780\n';
  const imp = (await c.post('/api/admin/shops/import', { csv })).data;
  assert.equal(imp.added, 2, JSON.stringify(imp));
  assert.equal(imp.duplicates, 2, 'same name+city without number, and existing shop, are skipped');
  const again = (await c.post('/api/admin/shops/import', { csv })).data;
  assert.equal(again.added, 0);

  const emp = await loginAs('nonum', 'pass9');
  const s = (await emp.get('/api/staff/shops')).data.find((x) => x.name === 'Numberless Store');
  assert.equal(s.phone_masked, '');
  const sim = await fetch(`${BASE}/api/staff/shops/${s.id}/sim-dial`, { method: 'POST', headers: { cookie: emp.cookie, 'X-ShopCaller-App': '1' } });
  assert.equal(sim.status, 400);
  assert.match((await sim.json()).error, /no phone number/);
});

test('call results: call me later (blue, needs a time) and WhatsApp (shows number only after a call)', async () => {
  const c = await loginAs('admin', 'admin123');
  assert.equal((await c.post('/api/admin/staff', { name: 'Wa Worker', username: 'waworker', password: 'pass9', phone: '+91 90000 77777' })).status, 200);
  const other = 'waother';
  assert.equal((await c.post('/api/admin/staff', { name: 'Wa Other', username: other, password: 'pass9' })).status, 200);
  const staffList = (await c.get('/api/admin/staff')).data;
  const wid = staffList.find((u) => u.username === 'waworker').id;
  const shop = (await c.post('/api/admin/shops', { name: 'WA Shop', city: 'Gaya', phone: '98765 43210', staff_id: wid })).data;
  const w = await loginAs('waworker', 'pass9');
  const post = (body) => w.post(`/api/staff/shops/${shop.id}/calls`, body);

  // Normal result: number is never in the reply
  let r = await post({ outcome: 'Not picked' });
  assert.equal(r.status, 200);
  assert.equal(r.data.shop.phone, undefined, 'no real number in the reply');
  assert.equal(r.data.shop.phone_full, undefined);

  // Call me later: needs a valid time; shop turns blue and keeps the time
  assert.equal((await post({ outcome: 'Call me later' })).status, 400);
  assert.equal((await post({ outcome: 'Call me later', callback_at: new Date(Date.now() + 90 * 86400000).toISOString() })).status, 400);
  const when = new Date(Date.now() + 3600000).toISOString();
  r = await post({ outcome: 'Call me later', callback_at: when });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.shop.status, 'callback');
  assert.equal(r.data.shop.color, 'blue');
  assert.equal(r.data.shop.callback_at, when);
  assert.ok((await w.get('/api/staff/stats')).data.callbacks_due >= 1);
  assert.equal((await c.get('/api/admin/stats')).data.blue >= 1, true);

  // WhatsApp without calling first: refused, number stays hidden
  r = await post({ outcome: 'Add to WhatsApp' });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Call the shop first/);
  let mine = (await w.get('/api/staff/shops')).data.find((s) => s.id === shop.id);
  assert.equal(mine.phone_full, undefined);

  // After a call: allowed, full number + WhatsApp link, call-back cleared
  assert.equal((await w.post(`/api/staff/shops/${shop.id}/dial`, {})).status, 200);
  r = await post({ outcome: 'Add to WhatsApp', remarks: 'send catalogue' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.shop.status, 'picked');
  assert.equal(r.data.shop.phone_full, '98765 43210');
  assert.equal(r.data.shop.whatsapp_url, 'https://wa.me/919876543210');
  assert.equal(r.data.shop.callback_at, undefined);
  mine = (await w.get('/api/staff/shops')).data.find((s) => s.id === shop.id);
  assert.equal(mine.whatsapp_url, 'https://wa.me/919876543210');

  // Admin sees it in the log; another employee given the shop does NOT see the number
  const log = (await c.get('/api/admin/whatsapp')).data.list;
  assert.ok(log.some((x) => x.shop_id === shop.id && x.staff_name === 'Wa Worker'));
  const oid = staffList.find((u) => u.username === other).id;
  await c.post('/api/admin/shops/assign', { shop_ids: [shop.id], staff_id: oid });
  const o = await loginAs(other, 'pass9');
  const theirs = (await o.get('/api/staff/shops')).data.find((s) => s.id === shop.id);
  assert.equal(theirs.phone_full, undefined);
  assert.equal(theirs.wa_by, undefined);
});

test('reports: counts per result, drill-down list, employee filter, CSV, admin only', async () => {
  const c = await loginAs('admin', 'admin123');
  const sum = (await c.get('/api/admin/report')).data;
  const cats = ['whatsapp', 'picked', 'callback', 'not_picked', 'rejected', 'not_called'];
  assert.deepEqual(Object.keys(sum.counts).sort(), [...cats].sort());
  assert.equal(cats.reduce((n, k) => n + sum.counts[k], 0), sum.total, 'every shop counted once');
  assert.equal(sum.by_staff.reduce((n, s) => n + s.total, 0), sum.total);
  assert.ok(sum.counts.whatsapp >= 1, 'WhatsApp shop from the earlier test');

  const wa = (await c.get('/api/admin/report/list?cat=whatsapp')).data;
  assert.equal(wa.total, sum.counts.whatsapp);
  const row = wa.rows.find((r) => r.name === 'WA Shop');
  assert.ok(row && row.phone && row.last_by === 'Wa Worker', JSON.stringify(row));

  const st = sum.by_staff.find((s) => s.id && s.rejected + s.not_picked > 0) || sum.by_staff[0];
  const mine = (await c.get(`/api/admin/report/list?staff_id=${st.id}`)).data;
  assert.equal(mine.total, st.total);

  const csv = await fetch(`${BASE}/api/admin/export/report.csv?cat=whatsapp`, { headers: { cookie: c.cookie } });
  assert.equal(csv.status, 200);
  assert.equal((await csv.text()).trim().split('\n').length - 1, sum.counts.whatsapp);

  const emp = await loginAs('waworker', 'pass9');
  assert.equal((await emp.get('/api/admin/report')).status, 403);
  assert.equal((await emp.get('/api/admin/report/list?cat=whatsapp')).status, 403);
});
