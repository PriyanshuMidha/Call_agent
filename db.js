// Storage. Two modes, same API for the rest of the app:
//
//   MongoDB    - when MONGODB_URI is set (in .env). Everything is loaded into memory at start, so reads
//                stay instant; every save() writes only the records that changed to MongoDB.
//                Run ONE server process per database (the in-memory copy is the source of truth).
//   JSON file  - otherwise: data.json next to this file (or DATA_FILE). Used by tests and local demos.
//
// IMPORT_DATA_FILE=1: on the first start against an empty MongoDB, copy data.json in.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const TABLES = ['users', 'shops', 'calls', 'dials'];
const EMPTY = { seq: { users: 0, shops: 0, calls: 0, dials: 0 }, users: [], shops: [], calls: [], dials: [] };

let data = structuredClone(EMPTY);
let mongo = null; // { client, db }
const snapshot = {}; // table -> Map(id -> JSON last written to MongoDB)
let flushing = Promise.resolve();
let dirty = false;

function normalize(d) {
  for (const t of TABLES) d[t] = d[t] || [];
  d.seq = { ...EMPTY.seq, ...(d.seq || {}) };
  return d;
}

function loadFile() {
  return fs.existsSync(FILE) ? normalize(JSON.parse(fs.readFileSync(FILE, 'utf8'))) : structuredClone(EMPTY);
}

async function init() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    data = loadFile();
    return 'file';
  }
  const { MongoClient } = require('mongodb');
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  const mdb = client.db(process.env.MONGODB_DB || 'shopcaller');
  mongo = { client, db: mdb };

  const loaded = structuredClone(EMPTY);
  for (const t of TABLES) {
    const docs = await mdb.collection(t).find({}).sort({ _id: 1 }).toArray();
    loaded[t] = docs.map(({ _id, ...rest }) => rest);
    snapshot[t] = new Map(loaded[t].map((r) => [r.id, JSON.stringify(r)]));
  }
  const meta = await mdb.collection('meta').findOne({ _id: 'seq' });
  if (meta) loaded.seq = { ...EMPTY.seq, ...meta.seq };
  data = loaded;

  if (data.users.length === 0 && process.env.IMPORT_DATA_FILE === '1' && fs.existsSync(FILE)) {
    data = loadFile();
    await flush();
    console.log(`Copied ${path.basename(FILE)} into MongoDB: ${data.users.length} users, ${data.shops.length} shops, ${data.calls.length} calls`);
  }
  await mdb.collection('calls').createIndex({ shop_id: 1 });
  await mdb.collection('dials').createIndex({ sid: 1 });
  return 'mongodb';
}

// Write only what changed since the last write: new/edited records are upserted, removed ones deleted.
async function writeChanges() {
  dirty = false;
  const jobs = [];
  for (const t of TABLES) {
    const prev = snapshot[t] || new Map();
    const next = new Map();
    const bulk = [];
    for (const r of data[t]) {
      const json = JSON.stringify(r);
      next.set(r.id, json);
      if (prev.get(r.id) !== json) {
        bulk.push({ replaceOne: { filter: { _id: r.id }, replacement: { _id: r.id, ...r }, upsert: true } });
      }
    }
    for (const id of prev.keys()) if (!next.has(id)) bulk.push({ deleteOne: { filter: { _id: id } } });
    if (bulk.length) {
      jobs.push(mongo.db.collection(t).bulkWrite(bulk, { ordered: false }).then(() => { snapshot[t] = next; }));
    } else {
      snapshot[t] = next;
    }
  }
  // $max: the counter only ever goes up, so a second server with an older copy can't wind it back
  // (which would hand out an id that is already used and overwrite that record).
  const seqMax = {};
  for (const [k, v] of Object.entries(data.seq)) seqMax[`seq.${k}`] = v;
  jobs.push(mongo.db.collection('meta').updateOne({ _id: 'seq' }, { $max: seqMax }, { upsert: true }));
  await Promise.all(jobs);
}

// Writes run one after another; several quick saves collapse into one write.
function flush() {
  if (!mongo) return Promise.resolve();
  dirty = true;
  flushing = flushing.then(() => (dirty ? writeChanges() : null)).catch((e) => {
    console.error('MongoDB write failed, will retry on next save:', e.message);
    dirty = true;
    for (const t of TABLES) snapshot[t] = new Map(); // rewrite everything next time
  });
  return flushing;
}

function save() {
  if (mongo) return flush();
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, FILE);
  return Promise.resolve();
}

// Session-cookie secret that survives restarts (so logins survive them too) when using MongoDB.
async function sessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (!mongo) return crypto.randomBytes(32).toString('hex');
  const col = mongo.db.collection('meta');
  await col.updateOne({ _id: 'session_secret' }, { $setOnInsert: { value: crypto.randomBytes(32).toString('hex') } }, { upsert: true });
  return (await col.findOne({ _id: 'session_secret' })).value;
}

async function close() {
  await flushing;
  if (mongo) await mongo.client.close();
}

function nextId(table) {
  data.seq[table] += 1;
  return data.seq[table];
}

function reset() {
  data = structuredClone(EMPTY);
}

// Remove records matching pred from a table (saved to MongoDB on the next save()). Returns how many.
function removeWhere(table, pred) {
  const before = data[table].length;
  data[table] = data[table].filter((r) => !pred(r));
  return before - data[table].length;
}

// Space used: MongoDB data + indexes (what the Atlas free-plan limit counts), or the JSON file size.
async function storageBytes() {
  if (mongo) {
    const st = await mongo.db.stats();
    return (st.dataSize || 0) + (st.indexSize || 0);
  }
  try { return fs.statSync(FILE).size; } catch (e) { return 0; }
}

module.exports = {
  get users() { return data.users; },
  get shops() { return data.shops; },
  get calls() { return data.calls; },
  get dials() { return data.dials; },
  get mongoClient() { return mongo && mongo.client; },
  init,
  nextId,
  save,
  close,
  reset,
  sessionSecret,
  removeWhere,
  storageBytes,
};
