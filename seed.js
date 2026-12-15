// Dummy data. Run `npm run seed` to wipe and reload.
const bcrypt = require('bcryptjs');
const db = require('./db');
const { statusFor } = require('./outcomes');

// Deterministic random so the demo looks the same every reset.
let s = 42;
const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
const pick = (a) => a[Math.floor(rnd() * a.length)];

const STAFF_COUNT = 100;
const SHOP_COUNT = 1000;
const UNASSIGNED = 20; // left for admin to assign

// 4 easy demo logins, then generated staff (username = firstname + number).
const STAFF = [
  { name: 'Rahul Sharma', username: 'rahul', phone: '+91 98100 11111' },
  { name: 'Priya Patel', username: 'priya', phone: '+91 98100 22222' },
  { name: 'Amit Verma', username: 'amit', phone: '+91 98100 33333' },
  { name: 'Sneha Iyer', username: 'sneha', phone: '+91 98100 44444' },
];
const FIRST = ['Arjun', 'Neha', 'Vikram', 'Pooja', 'Karan', 'Anjali', 'Rohit', 'Kavya', 'Suresh', 'Divya', 'Manoj', 'Ritu'];
const LAST = ['Singh', 'Kumar', 'Reddy', 'Nair', 'Joshi', 'Mehta', 'Das', 'Rao'];
for (let i = STAFF.length; i < STAFF_COUNT; i++) {
  const f = FIRST[i % FIRST.length];
  STAFF.push({
    name: `${f} ${LAST[Math.floor(i / FIRST.length) % LAST.length]}`,
    username: `${f.toLowerCase()}${i}`,
    phone: `+91 98200 ${String(10000 + i).slice(-5)}`,
  });
}

const CITIES = ['Mumbai', 'Delhi', 'Bengaluru', 'Pune', 'Jaipur', 'Hyderabad'];
const KINDS = [
  ['Kirana Store', 'General store, daily groceries'],
  ['Medical', 'Pharmacy, open 9am-10pm'],
  ['Mobile Point', 'Phones, recharge and accessories'],
  ['Sweets', 'Mithai and namkeen shop'],
  ['Hardware', 'Paint, tools and fittings'],
  ['Stationers', 'Books, xerox and stationery'],
  ['Electronics', 'TV, fridge and small appliances'],
  ['Bakery', 'Fresh bread, cakes and snacks'],
];
const OWNERS = ['Gupta', 'Shree Ganesh', 'Balaji', 'New India', 'Krishna', 'Laxmi', 'Sai', 'Royal', 'Om', 'Jai Hind', 'Mahalaxmi', 'Star'];
const AREAS = {
  Mumbai: ['Andheri West', 'Dadar', 'Borivali', 'Ghatkopar'],
  Delhi: ['Karol Bagh', 'Lajpat Nagar', 'Rohini', 'Chandni Chowk'],
  Bengaluru: ['Jayanagar', 'Indiranagar', 'Malleshwaram', 'BTM Layout'],
  Pune: ['Kothrud', 'Hadapsar', 'Shivajinagar', 'Baner'],
  Jaipur: ['Malviya Nagar', 'Vaishali Nagar', 'Johari Bazaar', 'Mansarovar'],
  Hyderabad: ['Ameerpet', 'Kukatpally', 'Begumpet', 'Dilsukhnagar'],
};
const REMARKS = {
  Picked: ['Owner interested, send details on WhatsApp', 'Wants a demo next week', 'Not interested, has a supplier',
    'Call back after 6pm', 'Asked for price list', 'Already a customer', ''],
  'Not picked': ['Rang fully, no answer', 'Phone switched off', 'Busy, try in evening', ''],
  Rejected: ['Cut the call', 'Rejected twice', ''],
};

// demo = false: just the admin user (real use). demo = true: plus dummy employees, shops and calls.
function seed({ demo = false } = {}) {
  db.reset();
  const now = new Date();

  db.users.push({
    id: db.nextId('users'), name: 'Admin', username: 'admin', phone: '',
    password_hash: bcrypt.hashSync(process.env.ADMIN_PASSWORD || 'admin123', 10), role: 'admin', active: true, created_at: now.toISOString(),
  });
  if (!demo) {
    db.save();
    console.log('Set up: admin user only (no dummy data)');
    return;
  }
  const staffHash = bcrypt.hashSync('emp123', 10); // same demo password for all, hash once
  const staffIds = STAFF.map((st) => {
    const id = db.nextId('users');
    db.users.push({
      id, ...st, password_hash: staffHash, role: 'staff', active: true,
      created_at: now.toISOString(),
    });
    return id;
  });

  for (let i = 0; i < SHOP_COUNT; i++) {
    const city = CITIES[i % CITIES.length];
    const [kind, details] = pick(KINDS);
    const phone = `+91 9${Math.floor(rnd() * 9) + 1}${String(Math.floor(rnd() * 1e8)).padStart(8, '0')}`
      .replace(/^(\+91 \d{5})(\d{5})$/, '$1 $2');
    // Round-robin to staff; the last few stay unassigned so admin has something to assign.
    const staff_id = i < SHOP_COUNT - UNASSIGNED ? staffIds[i % staffIds.length] : null;
    db.shops.push({
      id: db.nextId('shops'),
      name: `${pick(OWNERS)} ${kind}`,
      details: `${details}. ${pick(AREAS[city])}.`,
      city, phone, staff_id,
      status: 'not_called', last_called_at: null, created_at: now.toISOString(),
    });
  }

  // Call history across the last 7 days, oldest first.
  // Weighted: picked 50%, not picked 35%, rejected 15%.
  const all = ['Picked', 'Picked', 'Picked', 'Picked', 'Picked', 'Not picked', 'Not picked', 'Not picked', 'Not picked', 'Rejected', 'Rejected'];
  const events = [];
  for (const shop of db.shops) {
    if (!shop.staff_id || rnd() < 0.3) continue; // ~30% stay red (never called)
    const n = 1 + Math.floor(rnd() * 3);
    for (let k = 0; k < n; k++) {
      const t = new Date(now.getTime() - rnd() * 7 * 864e5);
      t.setHours(9 + Math.floor(rnd() * 10), Math.floor(rnd() * 60));
      if (t > now) t.setTime(now.getTime() - rnd() * 36e5);
      events.push({ shop, t });
    }
  }
  events.sort((a, b) => a.t - b.t);
  for (const { shop, t } of events) {
    const outcome = pick(all);
    const status = statusFor(outcome);
    db.calls.push({
      id: db.nextId('calls'), shop_id: shop.id, staff_id: shop.staff_id,
      status, outcome, remarks: pick(REMARKS[outcome]), created_at: t.toISOString(),
    });
    if (!(shop.status === 'picked' && status === 'not_picked')) shop.status = status;
    shop.last_called_at = t.toISOString();
  }

  db.save();
  console.log(`Seeded: 1 admin, ${STAFF.length} employees, ${db.shops.length} shops, ${db.calls.length} calls`);
}

module.exports = { seed };
// `npm run seed`: WIPES everything and leaves only the admin user, in whichever storage .env points to.
// `npm run seed -- --demo`: wipes and loads dummy data instead (for trying the app out).
if (require.main === module) {
  const envFile = require('path').join(__dirname, '.env');
  if (require('fs').existsSync(envFile)) process.loadEnvFile(envFile);
  db.init().then(() => { seed({ demo: process.argv.includes('--demo') }); return db.close(); }).catch((e) => { console.error(e.message); process.exit(1); });
}
