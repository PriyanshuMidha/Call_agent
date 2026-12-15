// Changes the 'admin' user's password in whichever storage .env points to (MongoDB or data.json).
//   npm run set-admin-password            uses ADMIN_PASSWORD from .env
// Stop the server first and start it again after: the server keeps a copy of the data in memory.
// Every open admin login is signed out.
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
const db = require('./db');

(async () => {
  const pw = process.env.ADMIN_PASSWORD || '';
  if (pw.length < 6) throw new Error('Set ADMIN_PASSWORD (at least 6 characters) in .env first.');
  const mode = await db.init();
  const admin = db.users.find((u) => u.username === 'admin' && u.role === 'admin');
  if (!admin) throw new Error('No admin user found.');
  admin.password_hash = bcrypt.hashSync(pw, 10);
  admin.session_version = (admin.session_version || 0) + 1;
  await db.save();
  await db.close();
  console.log(`Admin password changed (${mode}). Restart the server.`);
})().catch((e) => { console.error(e.message); process.exit(1); });
