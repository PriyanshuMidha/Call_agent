// Masked calling, the way delivery apps hide customer numbers from riders.
//
// The employee's phone never dials the shop. Instead the server asks a calling provider to:
//   1. ring the employee's own phone from the company's virtual number, then
//   2. when they answer, dial the shop and join the two calls.
// The employee's call log shows only the virtual number. The shop's real number stays on the server.
//
// Providers:
//   exotel - real calls. Set EXOTEL_SID, EXOTEL_API_KEY, EXOTEL_API_TOKEN, EXOTEL_CALLER_ID
//            (your ExoPhone virtual number) and optionally EXOTEL_SUBDOMAIN (default api.exotel.com;
//            use api.in.exotel.com for the Mumbai cluster).
//   sim    - free: the Android app calls from the employee's own SIM and shows its own call screen.
//            The number goes only to the app's native code, never to the web page. Default without Exotel.
//   demo   - no call is placed (tests).

const PROVIDER = process.env.CALL_PROVIDER || (process.env.EXOTEL_SID ? 'exotel' : 'sim');

// Exotel wants plain digits with a leading 0 or country code, e.g. 09876543210.
function dialable(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.length === 10) return `0${d}`;
  if (d.length === 12 && d.startsWith('91')) return `0${d.slice(2)}`;
  return d;
}

// "+91 95735 42353" -> "+91 95••• ••353". The only form of a shop number an employee ever receives.
function maskPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 7) return '•••••';
  const local = digits.slice(-10);
  let cc = digits.slice(0, -10);
  if (cc === '' || cc === '0') cc = '91'; // plain 10-digit Indian number (or 0-prefixed): show as +91

  return `${cc ? `+${cc} ` : ''}${local.slice(0, 2)}••• ••${local.slice(-3)}`;
}

async function exotelConnect({ agentPhone, shopPhone, statusUrl }) {
  const { EXOTEL_SID: sid, EXOTEL_API_KEY: key, EXOTEL_API_TOKEN: token, EXOTEL_CALLER_ID: callerId } = process.env;
  const host = process.env.EXOTEL_SUBDOMAIN || 'api.exotel.com';
  if (!sid || !key || !token || !callerId) throw new Error('Calling is not set up. Ask your admin.');

  const body = new URLSearchParams({
    From: dialable(agentPhone), // rung first: the employee
    To: dialable(shopPhone), // dialled once the employee answers: the shop
    CallerId: callerId, // what BOTH sides see: the company's virtual number
    Record: 'true',
  });
  if (statusUrl) body.set('StatusCallback', statusUrl);

  const res = await fetch(`https://${host}/v1/Accounts/${encodeURIComponent(sid)}/Calls/connect.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${key}:${token}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
    signal: AbortSignal.timeout(15000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error('Exotel error', res.status, JSON.stringify(json));
    throw new Error('Could not place the call. Try again in a minute.');
  }
  return { sid: json.Call && json.Call.Sid, status: (json.Call && json.Call.Status) || 'queued' };
}

async function placeCall(opts) {
  if (PROVIDER === 'exotel') return { provider: 'exotel', ...(await exotelConnect(opts)) };
  return { provider: 'demo', sid: `demo-${Date.now()}`, status: 'demo' };
}

// What the phone dials for SIM calls: +<country><number>, e.g. +919573542353 (10 digits get +91).
function simNumber(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.length === 10) return `+91${d}`;
  if (d.length === 11 && d.startsWith('0')) return `+91${d.slice(1)}`;
  return `+${d}`;
}

module.exports = { PROVIDER, placeCall, maskPhone, dialable, simNumber };
