# Shop Caller

Admin + employee calling CRM. Admin adds employees and shops and assigns shops to employees.
Each employee logs in, sees only their own shops, taps to call, and saves the result.
Admin dashboard shows every shop as 🟢 picked, 🟡 called but not picked, or 🔴 not called, plus call counts.

## Run

```bash
npm install
npm start          # http://localhost:3000
npm run seed       # WIPE everything, keep only admin (stop the server first; add -- --demo for dummy data)
npm test           # full end-to-end test (uses its own temporary data, never touches yours)
```

Logins:

| Role  | Username | Password |
|-------|----------|----------|
| Admin | `admin` | `ADMIN_PASSWORD` from `.env` (`admin123` if not set, e.g. in tests). Change it: set it in `.env`, stop the server, `npm run set-admin-password`, start again. |
| Employee | `rahul`, `priya`, `amit`, `sneha` (plus 96 more, e.g. `arjun4`) | `emp123` (dummy data; set real ones from the admin screen) |

A new database starts with only the admin user. To try the app with dummy data instead: `npm run seed -- --demo` (this WIPES the database). `npm run seed` wipes it back to admin only.

## Features

**Admin** (`/admin.html`)
- Dashboard: total calls, calls today, green/yellow/red counts, per-employee performance (tap a name to open that employee), call results breakdown, by-city status. Filter by date range and city. Export calls as CSV.
- Shops: add, edit, delete, search and filter (50 per page), bulk select and assign to an employee, import from CSV, export CSV, view call history.
- Change a shop's color by hand: open the shop and click Not called / Not picked / Picked, or select many shops and use "Set color". These changes show in the history as "Admin" and are not counted as calls.
- Employees: add an employee with username and password.
- Dashboard: tap an employee name to pop up all their assigned shops with color and last result (filter by color).
- Employee page: open from the Employees tab (or "Open full page" in the popup) to see their numbers, every assigned shop (filter by color, search), and their last 50 calls. Buttons: Edit details, Change password, Deactivate / Activate, Delete.
  - Change password or Deactivate logs the employee out on every phone right away.
  - Delete: their shops become unassigned; their past calls stay in the history as "Deleted employee".

**Employee** (`/employee.html`, mobile-first)
- Sees only shops assigned to them (enforced on the server).
- Tap **Call** to open the phone dialer; the result form opens right after.
- Pick a result, **Picked**, **Not picked** or **Rejected** (they cut the call), and write what they said in remarks.
- Only admin can edit shop details.
- Installable on the phone: open the site in Chrome and use "Add to Home screen".
- List is sorted red, then yellow, then green, so the next shop to call is on top.
- Screenshot protection (`public/js/shield.js`): phone numbers show only first 2 + last 3 digits;
  copy, long-press, right-click and print are blocked;
  the screen blurs when the app goes to the background or screenshot keys are pressed on a computer.
  A website cannot fully block phone screenshots.

## Status rules

- New shop is 🔴 `not_called`.
- Not picked or Rejected sets 🟡 `not_picked`.
- Picked sets 🟢 `picked`. A later missed call does not turn a green shop back to yellow.
- Colors never reset by themselves. Only a new call result or the admin changes them.
- Result buttons are listed in `outcomes.js`; edit that file to add or rename them.
- Every call is stored in the call history with employee, time, result and remarks.

## CSV import format

```
name,details,city,phone,employee_username
Raj Kirana,Near station,Mumbai,+91 98200 12345,rahul
```

`name`, `city` and `phone` are required. `employee_username` is optional.

## Code

- `server.js`: Express API, sessions, role checks.
- `db.js`: JSON file storage (`data.json`). Swap this file for Postgres/Supabase in production.
- `seed.js`: first-time setup (admin only, or dummy data with --demo).
- `public/`: plain HTML/CSS/JS, no build step.

## Before going live

- Replace the JSON file with a real database (Postgres or Supabase).
- Set `SESSION_SECRET` and run behind HTTPS.
- Use a persistent session store, so logins survive restarts.
- HTTPS is required for "Add to Home screen" on a real domain.

## Masked calling (shop numbers never reach employees)

Works like delivery apps that hide the customer's number from the rider (`calling.js`):

1. Employee taps **Call**. The page does not open the dialer.
2. The server asks the calling service to ring the **employee's own phone** from the company's virtual number.
3. When the employee picks up, the service dials the shop and joins the two calls.
4. The employee's call log shows only the company number. The shop sees the company number too.

The server never sends a shop's real number to an employee: their screens get only `+91 95••• ••353`.
Admin screens and exports still show full numbers. Each call attempt is saved in `dials` (with Exotel's call id).
An employee can place one call every 10 seconds, only to their own shops.

**Demo mode** (default, no settings): no real call is placed; the page says so.

**Go live with Exotel** (India; Knowlarity/Plivo work the same way and need only a new function in `calling.js`):

1. Sign up at Exotel, finish KYC, buy one ExoPhone (virtual number).
2. Make sure each employee's phone number is filled in (admin > Employees > Edit details). That is the phone that rings.
3. Start the server with:
   ```
   EXOTEL_SID=your_sid EXOTEL_API_KEY=... EXOTEL_API_TOKEN=... EXOTEL_CALLER_ID=your_exophone \
   EXOTEL_SUBDOMAIN=api.exotel.com PUBLIC_URL=https://your-domain CALLBACK_TOKEN=some-long-secret npm start
   ```
   `PUBLIC_URL` and `CALLBACK_TOKEN` are optional: with them, Exotel reports each call's final status and length.
4. Calls are recorded by Exotel (`Record=true`); recordings are in the Exotel dashboard.

## Database: MongoDB

Set `MONGODB_URI` in `.env` (copy `.env.example`). Without it, data stays in `data.json`.

- First start with an empty database copies the current `data.json` in (users, shops, call history).
- Logins are stored in MongoDB too, so restarting the server doesn't log anyone out.
- Run **one** server process per database: the server keeps a copy in memory for speed and writes each change through.
- `npm run seed` wipes everything except a fresh admin user, in whichever storage `.env` points to.
- Atlas: under Network Access, allow the IP address of the machine running the server.
- Test against MongoDB: `TEST_MONGODB_URI=mongodb://localhost:27017 npm test` (uses a throwaway database).

## Android app (`android/`)

A small native app that opens the site full screen, with Android's secure-screen flag on:
**screenshots and screen recordings of the app come out black**, and the recent-apps preview is hidden.

Build (uses the Android SDK from Android Studio; no Gradle, nothing downloaded):
```
APP_URL=https://your-domain.com android/build.sh
```
Output: `android/build/ShopCaller.apk`. Send it to employees (WhatsApp/Drive); they tap it and allow
"install unknown apps" once. No Play Store needed.

- First build creates the signing key `android/release.keystore` + `release.keystore.pass`. **Back both up.**
  Every later version must be signed with the same key, or phones refuse the update.
- For a new version: raise `versionCode` in `android/AndroidManifest.xml`, rebuild, send the new APK.
- Testing on the same Wi-Fi before the site is online: `APP_URL=http://<this computer's Wi-Fi IP>:3000`.

## Free SIM calling (default, Android app)

Without Exotel keys, calls go from the employee's own SIM, inside the Android app (`android/.../SimCaller.java`):

1. Tap **Call** -> popup "Call <shop>? +91 96••• ••020" -> **Call**.
2. The app's native code (not the web page) gets the number from `POST /api/staff/shops/:id/sim-dial`
   (needs the app's `X-ShopCaller-App` header; logged; one call per 10 s), dials it, and brings the
   app's own call screen back on top: shop name, masked number, timer, **Speaker**, **End**.
3. When the call ends: the call is deleted from the phone's call history, the talk time is saved,
   and the "How did the call go?" form opens.

First call asks for the **Phone** and **Call logs** permissions. On the plain website, Call says to use the app.

Limits: Android's own call screen flashes for about a second, the ongoing-call notification can show the
number, the shop sees the employee's own number, and there's no Mute button. For full masking, add Exotel
keys (`CALL_PROVIDER` switches automatically) or set `CALL_PROVIDER=sim|exotel` in `.env`.
