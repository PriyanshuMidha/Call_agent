// Login sessions: kept in memory for speed, saved to MongoDB in the background so they survive restarts.
//
// The stock MongoDB session store reads the database on EVERY request and writes on every request too
// (to refresh the expiry). With the server in Singapore and the database in Mumbai that adds ~120 ms to
// every click. Here a request never waits for the database:
//   get     -> memory (database only once per session after a restart)
//   set     -> memory now, database in the background
//   touch   -> memory now, database at most every 30 minutes per session
//   destroy -> memory now, database in the background
// Database writes for one session run strictly in order (a logout's delete can never be overtaken by the
// login's earlier save), and a destroyed session is remembered so it can never be loaded back.
const session = require('express-session');

const TOUCH_EVERY_MS = 30 * 60 * 1000;

class CachedMongoStore extends session.Store {
  constructor({ client, dbName, ttlSeconds }) {
    super();
    this.col = client.db(dbName).collection('sessions');
    this.ttl = ttlSeconds * 1000;
    this.cache = new Map(); // sid -> { sess, expires, savedAt }
    this.queue = new Map(); // sid -> promise of the last database write, to keep writes in order
    this.gone = new Map();  // sid -> time destroyed (logged out / revoked)
    this.col.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }).catch(() => {});
    // Drop expired sessions from memory every 10 minutes.
    setInterval(() => {
      const now = Date.now();
      for (const [sid, e] of this.cache) if (e.expires <= now) this.cache.delete(sid);
      for (const [sid, t] of this.gone) if (now - t > this.ttl) this.gone.delete(sid);
    }, 10 * 60 * 1000).unref();
  }

  expiryOf(sess) {
    const e = sess && sess.cookie && sess.cookie.expires;
    return e ? new Date(e).getTime() : Date.now() + this.ttl;
  }

  // Run database writes for one session one after another.
  write(sid, fn) {
    const p = (this.queue.get(sid) || Promise.resolve())
      .then(fn)
      .catch((e) => console.error('session write failed:', e.message))
      .finally(() => { if (this.queue.get(sid) === p) this.queue.delete(sid); });
    this.queue.set(sid, p);
    return p;
  }

  persist(sid, entry) {
    entry.savedAt = Date.now();
    const doc = { _id: sid, session: JSON.stringify(entry.sess), expires: new Date(entry.expires) };
    this.write(sid, () => this.col.replaceOne({ _id: sid }, doc, { upsert: true }));
  }

  get(sid, cb) {
    if (this.gone.has(sid)) return cb(null, null);
    const hit = this.cache.get(sid);
    if (hit) {
      if (hit.expires > Date.now()) return cb(null, hit.sess);
      this.cache.delete(sid);
      return cb(null, null);
    }
    // Not in memory (server restarted): look once in the database.
    this.col.findOne({ _id: sid }).then((doc) => {
      if (!doc || this.gone.has(sid) || new Date(doc.expires).getTime() <= Date.now()) return cb(null, null);
      const sess = JSON.parse(doc.session);
      this.cache.set(sid, { sess, expires: new Date(doc.expires).getTime(), savedAt: Date.now() });
      cb(null, sess);
    }, (e) => cb(e));
  }

  set(sid, sess, cb) {
    if (this.gone.has(sid)) { if (cb) cb(null); return; } // never bring a logged-out session back
    const entry = { sess: JSON.parse(JSON.stringify(sess)), expires: this.expiryOf(sess), savedAt: 0 };
    this.cache.set(sid, entry);
    this.persist(sid, entry);
    if (cb) cb(null);
  }

  touch(sid, sess, cb) {
    const entry = this.cache.get(sid);
    if (entry) {
      entry.expires = this.expiryOf(sess);
      entry.sess.cookie = JSON.parse(JSON.stringify(sess.cookie));
      if (Date.now() - entry.savedAt > TOUCH_EVERY_MS) this.persist(sid, entry);
    }
    if (cb) cb(null);
  }

  destroy(sid, cb) {
    this.cache.delete(sid);
    this.gone.set(sid, Date.now());
    this.write(sid, () => this.col.deleteOne({ _id: sid }));
    if (cb) cb(null);
  }
}

module.exports = { CachedMongoStore };
