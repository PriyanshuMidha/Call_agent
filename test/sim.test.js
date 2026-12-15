// Free SIM calling mode: the number goes only to the Android app's native code, never to the web page.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3700 + Math.floor(Math.random() * 200);
const BASE = `http://localhost:${PORT}`;
const DATA_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shopcaller-sim-')), 'data.json');
let server;

async function client(username, password) {
  let cookie = '';
  const req = async (method, url, body, headers = {}) => {
    const res = await fetch(BASE + url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const r = await req('POST', '/api/login', { username, password });
  assert.equal(r.status, 200);
  return req;
}

before(async () => {
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_FILE, CALL_PROVIDER: 'sim', SKIP_ENV_FILE: '1', SEED_DEMO: '1', MONGODB_URI: '' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    try { await fetch(`${BASE}/login.html`); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
});

after(() => {
  server.kill();
  fs.rmSync(path.dirname(DATA_FILE), { recursive: true, force: true });
});

test('SIM mode: number only for the app, logged, rate-limited, own shops only', async () => {
  const emp = await client('rahul', 'emp123');
  assert.equal((await emp('GET', '/api/meta')).data.call_mode, 'sim');

  const shops = (await emp('GET', '/api/staff/shops')).data;
  assert.equal(shops[0].phone, undefined, 'web page still never gets the real number');

  // The web page (no app header) cannot get the number, and the old bridge route is off.
  assert.equal((await emp('POST', `/api/staff/shops/${shops[0].id}/sim-dial`)).status, 403);
  assert.equal((await emp('POST', `/api/staff/shops/${shops[0].id}/dial`)).status, 400);

  // The app's native code can.
  const APP = { 'X-ShopCaller-App': '1' };
  const r = await emp('POST', `/api/staff/shops/${shops[0].id}/sim-dial`, {}, APP);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.number, /^\+91\d{10}$/);
  assert.ok(r.data.dial_id > 0);

  // One call at a time (10 s), and only own shops.
  assert.equal((await emp('POST', `/api/staff/shops/${shops[1].id}/sim-dial`, {}, APP)).status, 429);
  const admin = await client('admin', 'admin123');
  const other = (await admin('GET', '/api/admin/shops')).data.find((s) => s.staff_id && s.staff_id !== shops[0].staff_id);
  assert.equal((await emp('POST', `/api/staff/shops/${other.id}/sim-dial`, {}, APP)).status, 404);

  // Call end is recorded with talk time; nobody else can touch this call record.
  assert.equal((await emp('POST', `/api/staff/dials/${r.data.dial_id}/end`, { duration: 42 })).status, 200);
  const priya = await client('priya', 'emp123');
  assert.equal((await priya('POST', `/api/staff/dials/${r.data.dial_id}/end`, { duration: 1 })).status, 404);

  // Weak signal: the same result sent twice is saved once.
  const body = { outcome: 'Picked', remarks: 'retry test', client_id: 'form-abc-123' };
  const a = await emp('POST', `/api/staff/shops/${shops[0].id}/calls`, body);
  const b = await emp('POST', `/api/staff/shops/${shops[0].id}/calls`, body);
  assert.equal(a.status, 200);
  assert.equal(b.data.duplicate, true);
  assert.equal(b.data.call.id, a.data.call.id);
  const hist = (await emp('GET', `/api/staff/shops/${shops[0].id}`)).data.calls.filter((c) => c.remarks === 'retry test');
  assert.equal(hist.length, 1, 'saved once');
});
