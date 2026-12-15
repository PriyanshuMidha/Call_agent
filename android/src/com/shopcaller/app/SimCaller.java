package com.shopcaller.app;

import android.Manifest;
import android.app.Activity;
import android.app.ActivityManager;
import android.app.AlertDialog;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.telecom.PhoneAccountHandle;
import android.telecom.PhoneAccount;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.CallLog;
import android.provider.Settings;
import android.telecom.TelecomManager;
import android.telephony.PhoneStateListener;
import android.telephony.TelephonyCallback;
import android.telephony.TelephonyManager;
import android.telephony.SubscriptionManager;
import android.telephony.SubscriptionInfo;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executor;

/**
 * Free calling from the employee's own SIM, with the app's own call screen.
 *
 * The web page calls ShopCallerNative.call(shopId). This class (not the page) asks the server for the
 * shop's number, dials it, brings the app back over Android's call screen, and when the call ends
 * deletes it from the phone's call history and tells the page: ShopCallerCall.onState('ended').
 */
public class SimCaller {
    static final int PERMISSION_REQUEST = 41;
    static final String[] PERMISSIONS = buildPermissions();

    private final Activity activity;
    private final WebView web;
    private final String base; // e.g. https://example.com
    private final Handler ui = new Handler(Looper.getMainLooper());

    private String pendingShopId;
    private String pendingOverlayShopId; // waiting for "Display over other apps"
    private String shopName = "";
    private String shopMasked = "";
    private long dialElapsed;
    private boolean appVisible = true;
    private CallCover cover;
    private String chosenSim; // PhoneAccountHandle id picked in the popup, or null = phone default
    private String number;
    private long dialId;
    private long callStartedAt;
    private long offhookAt;
    private boolean sawOffhook;
    private boolean inCall;

    private TelephonyManager telephony;
    private Object listener; // TelephonyCallback (Android 12+) or PhoneStateListener

    SimCaller(Activity activity, WebView web, String home) {
        this.activity = activity;
        this.web = web;
        Uri u = Uri.parse(home);
        this.base = u.getScheme() + "://" + u.getAuthority();
    }

    private static String[] buildPermissions() {
        List<String> p = new ArrayList<>();
        p.add(Manifest.permission.CALL_PHONE);
        p.add(Manifest.permission.READ_PHONE_STATE);
        p.add(Manifest.permission.READ_CALL_LOG);
        p.add(Manifest.permission.WRITE_CALL_LOG);
        if (Build.VERSION.SDK_INT >= 28) p.add(Manifest.permission.ANSWER_PHONE_CALLS);
        return p.toArray(new String[0]);
    }

    private boolean has(String perm) {
        return activity.checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED;
    }

    // ---------------------------------------------------------------- called from the web page

    /** Same as call(), plus the name and masked number for the cover screen. */
    /**
     * The SIMs this phone can call with, for the SIM 1 / SIM 2 buttons:
     * [{"key": "...", "slot": 1, "name": "Jio"}, ...] sorted by slot. Empty when there is only one SIM,
     * or the phone permission hasn't been given yet (then the popup shows a single Call button).
     */
    @JavascriptInterface
    public String getSims() {
        JSONArray out = new JSONArray();
        try {
            if (!has(Manifest.permission.READ_PHONE_STATE)) return "[]";
            TelecomManager tm = (TelecomManager) activity.getSystemService(Context.TELECOM_SERVICE);
            List<PhoneAccountHandle> all = tm.getCallCapablePhoneAccounts();
            if (all == null || all.size() < 2) return "[]";
            TelephonyManager tel = (TelephonyManager) activity.getSystemService(Context.TELEPHONY_SERVICE);
            SubscriptionManager subs = (SubscriptionManager) activity.getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE);
            List<JSONObject> rows = new ArrayList<>();
            int n = 0;
            for (PhoneAccountHandle h : all) {
                n++;
                int slot = n;
                String name = null;
                try {
                    if (Build.VERSION.SDK_INT >= 30 && tel != null && subs != null) {
                        SubscriptionInfo info = subs.getActiveSubscriptionInfo(tel.getSubscriptionId(h));
                        if (info != null) {
                            slot = info.getSimSlotIndex() + 1;
                            CharSequence c = info.getDisplayName();
                            if (c == null || c.length() == 0) c = info.getCarrierName();
                            if (c != null) name = c.toString();
                        }
                    }
                } catch (Exception ignored) { }
                if (name == null) {
                    PhoneAccount acc = tm.getPhoneAccount(h);
                    if (acc != null && acc.getLabel() != null) name = acc.getLabel().toString();
                }
                JSONObject o = new JSONObject();
                o.put("key", h.getId());
                o.put("slot", slot);
                o.put("name", name == null ? "" : name);
                rows.add(o);
            }
            rows.sort((a, b) -> Integer.compare(a.optInt("slot"), b.optInt("slot")));
            for (JSONObject o : rows) out.put(o);
        } catch (Exception ignored) { return "[]"; }
        return out.toString();
    }

    /** Same as callShop(), on a chosen SIM (key from getSims()). */
    @JavascriptInterface
    public void callShopSim(String shopId, String name, String masked, String simKey) {
        chosenSim = simKey == null || simKey.isEmpty() ? null : simKey;
        callShop(shopId, name, masked);
    }

    @JavascriptInterface
    public void callShop(String shopId, String name, String masked) {
        shopName = name == null ? "" : name;
        shopMasked = masked == null ? "" : masked;
        call(shopId);
    }

    @JavascriptInterface
    public void call(String shopId) {
        ui.post(() -> {
            if (inCall) { notifyPage("error", "A call is already in progress"); return; }
            if (!has(Manifest.permission.CALL_PHONE) || !has(Manifest.permission.READ_PHONE_STATE)) {
                pendingShopId = shopId;
                activity.requestPermissions(PERMISSIONS, PERMISSION_REQUEST);
                return;
            }
            if (!askOverlayIfNeeded(shopId)) return;
            fetchAndDial(shopId);
        });
    }

    @JavascriptInterface
    public boolean endCall() {
        try {
            if (Build.VERSION.SDK_INT >= 28 && has(Manifest.permission.ANSWER_PHONE_CALLS)) {
                TelecomManager tm = (TelecomManager) activity.getSystemService(Context.TELECOM_SERVICE);
                //noinspection deprecation
                return tm != null && tm.endCall();
            }
            if (Build.VERSION.SDK_INT < 28) {
                // Android 8.0/8.1 have no public way to end a call; the phone's own internal one works there
                // (needs CALL_PHONE, which we have). Android 9+ uses TelecomManager above.
                TelephonyManager t = (TelephonyManager) activity.getSystemService(Context.TELEPHONY_SERVICE);
                java.lang.reflect.Method get = TelephonyManager.class.getDeclaredMethod("getITelephony");
                get.setAccessible(true);
                Object it = get.invoke(t);
                return (Boolean) it.getClass().getMethod("endCall").invoke(it);
            }
        } catch (Throwable ignored) { }
        return false;
    }

    @JavascriptInterface
    public void setSpeaker(boolean on) {
        ui.post(() -> {
            AudioManager am = (AudioManager) activity.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return;
            try {
                if (Build.VERSION.SDK_INT >= 31) {
                    if (on) {
                        for (AudioDeviceInfo d : am.getAvailableCommunicationDevices()) {
                            if (d.getType() == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) { am.setCommunicationDevice(d); break; }
                        }
                    } else {
                        am.clearCommunicationDevice();
                    }
                }
                //noinspection deprecation
                am.setSpeakerphoneOn(on); // still what routes cellular calls on many phones
            } catch (Exception ignored) { }
        });
    }

    // ---------------------------------------------------------------- permissions

    void onPermissionResult(int requestCode) {
        if (requestCode != PERMISSION_REQUEST || pendingShopId == null) return;
        String shopId = pendingShopId;
        pendingShopId = null;
        if (has(Manifest.permission.CALL_PHONE) && has(Manifest.permission.READ_PHONE_STATE)) {
            if (askOverlayIfNeeded(shopId)) fetchAndDial(shopId);
        } else {
            notifyPage("error", "Allow the Phone permission to make calls (Settings > Apps > Shop Caller > Permissions).");
        }
    }

    /**
     * Android 10+ stops an app from coming back to the front while the phone's own call screen is showing,
     * so that screen (with the real number) would stay on top. "Display over other apps" lifts that block.
     * Returns true when it is already allowed; otherwise explains, opens the setting, and returns false.
     */
    private boolean askOverlayIfNeeded(String shopId) {
        // Android 9 and older don't block an app from coming back to the front, so no extra permission needed.
        if (Build.VERSION.SDK_INT < 29) return true;
        if (Settings.canDrawOverlays(activity)) return true;
        pendingOverlayShopId = shopId;
        new AlertDialog.Builder(activity)
            .setTitle("One more permission")
            .setMessage("To keep the shop's number hidden during calls, allow \"Display over other apps\" "
                + "for Shop Caller on the next screen, then come back.")
            .setPositiveButton("Open setting", (d, w) -> {
                try {
                    activity.startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        Uri.parse("package:" + activity.getPackageName())));
                } catch (Exception e) {
                    activity.startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION));
                }
            })
            .setNegativeButton("Cancel", (d, w) -> {
                pendingOverlayShopId = null;
                notifyPage("error", "Calls need \"Display over other apps\" so the number stays hidden.");
            })
            .setCancelable(false)
            .show();
        return false;
    }

    /** Back from the settings screen: if the permission is now on, place the call that was waiting. */
    void onResume() {
        if (pendingOverlayShopId == null) return;
        String shopId = pendingOverlayShopId;
        pendingOverlayShopId = null;
        if (Settings.canDrawOverlays(activity)) fetchAndDial(shopId);
        else showUnlockHelp(shopId);
    }

    /**
     * Still not allowed after visiting the setting. On Android 13+ an app installed from a file has that
     * switch greyed out ("Restricted setting") until it is unlocked from App info -> ⋮ -> Allow restricted settings.
     */
    private void showUnlockHelp(String shopId) {
        boolean locked = Build.VERSION.SDK_INT >= 33;
        String msg = locked
            ? "If the switch was greyed out (\"Restricted setting\"), unlock it once:\n\n"
              + "1. Tap \"Open App info\" below\n"
              + "2. Tap ⋮ (three dots, top right)\n"
              + "3. Tap \"Allow restricted settings\" and confirm with your PIN\n"
              + "4. Come back here and tap Call again, then turn the switch on\n\n"
              + "If you don't see ⋮ or that option, ask your admin."
            : "Turn on \"Allow display over other apps\" for Shop Caller, then tap Call again.";
        new AlertDialog.Builder(activity)
            .setTitle("Allow \"Display over other apps\"")
            .setMessage(msg)
            .setPositiveButton(locked ? "Open App info" : "Open setting", (d, w) -> {
                Intent i = locked
                    ? new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + activity.getPackageName()))
                    : new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + activity.getPackageName()));
                try { activity.startActivity(i); } catch (Exception ignored) { }
            })
            .setNegativeButton("Cancel", null)
            .show();
        notifyPage("error", "Calls need \"Display over other apps\" so the number stays hidden.");
    }

    // ---------------------------------------------------------------- the call

    private void fetchAndDial(String shopId) {
        Executor bg = r -> new Thread(r, "sim-dial").start();
        bg.execute(() -> {
            try {
                JSONObject res = post("/api/staff/shops/" + Uri.encode(shopId) + "/sim-dial", "{}");
                String num = res.getString("number");
                long id = res.getLong("dial_id");
                ui.post(() -> dial(num, id));
            } catch (Exception e) {
                ui.post(() -> notifyPage("error", friendly(e)));
            }
        });
    }

    private void dial(String num, long id) {
        number = num;
        dialId = id;
        callStartedAt = System.currentTimeMillis();
        sawOffhook = false;
        inCall = true;
        listenForCallState();
        if (!placeCall(num)) {
            finishCall(false);
            notifyPage("error", "This phone could not start the call");
            return;
        }
        dialElapsed = SystemClock.elapsedRealtime();
        notifyPage("dialing", null);
        // Our screen comes back on top only once the call has really started (OFFHOOK, see onState).
        // Doing it earlier hid the phone's "Call with SIM 1 / SIM 2?" question, so the call never started.
        // Not started within 60s (SIM question ignored, no signal, airplane mode): give up.
        ui.postDelayed(() -> {
            if (inCall && !sawOffhook) {
                finishCall(false);
                notifyPage("error", "The call didn't start. Check the SIM / signal and try again.");
            }
        }, 60000);
    }

    /**
     * Starts the SIM call. Uses the phone's default calling SIM directly when there is one (no "which SIM?"
     * question); otherwise Android asks, and nothing of ours covers that question.
     */
    private boolean placeCall(String num) {
        Uri uri = Uri.fromParts("tel", num, null);
        try {
            TelecomManager tm = (TelecomManager) activity.getSystemService(Context.TELECOM_SERVICE);
            if (tm != null) {
                Bundle extras = new Bundle();
                PhoneAccountHandle sim = null;
                try {
                    if (chosenSim != null) { // picked in the popup
                        for (PhoneAccountHandle h : tm.getCallCapablePhoneAccounts())
                            if (chosenSim.equals(h.getId())) { sim = h; break; }
                    }
                    chosenSim = null;
                    if (sim == null) sim = tm.getDefaultOutgoingPhoneAccount(PhoneAccount.SCHEME_TEL);
                    if (sim == null) {
                        List<PhoneAccountHandle> all = tm.getCallCapablePhoneAccounts();
                        if (all != null && all.size() == 1) sim = all.get(0); // only one SIM: use it
                    }
                } catch (SecurityException ignored) { }
                if (sim != null) extras.putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, sim);
                tm.placeCall(uri, extras);
                return true;
            }
        } catch (Exception ignored) { }
        try { // fallback: the classic way
            Intent i = new Intent(Intent.ACTION_CALL, uri);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(i);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /** Called by MainActivity when the app comes on screen / leaves it. */
    void setVisible(boolean visible) {
        appVisible = visible;
        if (visible && cover != null) cover.hide(); // our own call screen is showing again
        if (!visible && inCall) ui.postDelayed(this::coverIfHidden, 700);
    }

    private void coverIfHidden() {
        if (!inCall || appVisible || !Settings.canDrawOverlays(activity)) return;
        if (cover == null) cover = new CallCover(activity);
        if (cover.isShowing()) return;
        cover.show(shopName, shopMasked, dialElapsed, new CallCover.Actions() {
            @Override public void end() { endCall(); }
            @Override public void speaker(boolean on) { setSpeaker(on); }
            @Override public void openApp() { bringAppToFront(); }
        });
    }

    private void bringAppToFront() {
        if (!inCall) return;
        try {
            ActivityManager am = (ActivityManager) activity.getSystemService(Context.ACTIVITY_SERVICE);
            if (am != null) am.moveTaskToFront(activity.getTaskId(), 0);
        } catch (Exception ignored) { }
        try {
            Intent i = new Intent(activity, MainActivity.class);
            i.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            activity.startActivity(i);
        } catch (Exception ignored) { }
    }

    @SuppressWarnings("deprecation")
    private void listenForCallState() {
        telephony = (TelephonyManager) activity.getSystemService(Context.TELEPHONY_SERVICE);
        if (telephony == null) return;
        if (Build.VERSION.SDK_INT >= 31) {
            Executor main = activity.getMainExecutor();
            class Cb extends TelephonyCallback implements TelephonyCallback.CallStateListener {
                @Override public void onCallStateChanged(int state) { onState(state); }
            }
            Cb cb = new Cb();
            telephony.registerTelephonyCallback(main, cb);
            listener = cb;
        } else {
            PhoneStateListener l = new PhoneStateListener() {
                @Override public void onCallStateChanged(int state, String n) { onState(state); }
            };
            telephony.listen(l, PhoneStateListener.LISTEN_CALL_STATE);
            listener = l;
        }
    }

    private void onState(int state) {
        if (!inCall) return;
        if (state == TelephonyManager.CALL_STATE_OFFHOOK && !sawOffhook) {
            sawOffhook = true;
            offhookAt = System.currentTimeMillis();
            // The call is really going now: bring our call screen back over the phone's own, quickly and a few
            // times (phones differ in how fast theirs opens); cover it if the phone won't let us come back.
            for (long ms : new long[]{150, 500, 1000, 1600, 2500, 4000}) ui.postDelayed(this::bringAppToFront, ms);
            for (long ms : new long[]{700, 1500, 3000, 6000}) ui.postDelayed(this::coverIfHidden, ms);
        } else if (state == TelephonyManager.CALL_STATE_IDLE && sawOffhook) {
            callEnded();
        }
    }

    private void callEnded() {
        if (!inCall) return;
        long seconds = sawOffhook ? Math.max(0, (System.currentTimeMillis() - offhookAt) / 1000) : 0;
        finishCall(true);
        if (cover != null) cover.hide();
        setSpeaker(false);
        bringAppToFront();
        notifyPage("ended", String.valueOf(seconds));
        final long id = dialId;
        new Thread(() -> {
            for (int attempt = 0; attempt < 4; attempt++) { // weak signal: retry the talk-time report
                try { post("/api/staff/dials/" + id + "/end", "{\"duration\":" + seconds + "}"); return; }
                catch (Exception e) { try { Thread.sleep(2000L * (attempt + 1)); } catch (InterruptedException ie) { return; } }
            }
        }, "dial-end").start();
        // The phone writes the call log a moment after the call ends: clean it a few times.
        ui.postDelayed(this::removeFromCallLog, 1500);
        ui.postDelayed(this::removeFromCallLog, 5000);
        ui.postDelayed(this::removeFromCallLog, 12000);
    }

    @SuppressWarnings("deprecation")
    private void finishCall(boolean keepNumberForCleanup) {
        inCall = false;
        if (telephony != null && listener != null) {
            if (Build.VERSION.SDK_INT >= 31) telephony.unregisterTelephonyCallback((TelephonyCallback) listener);
            else telephony.listen((PhoneStateListener) listener, PhoneStateListener.LISTEN_NONE);
        }
        listener = null;
        if (!keepNumberForCleanup) number = null;
    }

    /** Deletes this call from the phone's call history, matching the last 10 digits and the call time. */
    private void removeFromCallLog() {
        if (number == null) return;
        if (!has(Manifest.permission.READ_CALL_LOG) || !has(Manifest.permission.WRITE_CALL_LOG)) return;
        String digits = number.replaceAll("\\D", "");
        String last10 = digits.length() > 10 ? digits.substring(digits.length() - 10) : digits;
        ContentResolver cr = activity.getContentResolver();
        try (Cursor c = cr.query(CallLog.Calls.CONTENT_URI, new String[]{CallLog.Calls._ID, CallLog.Calls.NUMBER},
                CallLog.Calls.DATE + " >= ?", new String[]{String.valueOf(callStartedAt - 60000)}, null)) {
            if (c == null) return;
            while (c.moveToNext()) {
                String n = c.getString(1);
                if (n != null && n.replaceAll("\\D", "").endsWith(last10)) {
                    cr.delete(CallLog.Calls.CONTENT_URI, CallLog.Calls._ID + " = ?", new String[]{c.getString(0)});
                }
            }
        } catch (Exception ignored) { }
    }

    // ---------------------------------------------------------------- helpers

    private static String friendly(Exception e) {
        if (e instanceof ConnectException || e instanceof UnknownHostException)
            return "Can't reach the server. Check your internet and try again.";
        if (e instanceof SocketTimeoutException)
            return "The server is taking too long. Try again in a moment.";
        String m = e.getMessage();
        return m == null || m.isEmpty() ? "Could not start the call" : m;
    }

    private void notifyPage(String state, String info) {
        String js = "window.ShopCallerCall && window.ShopCallerCall.onState(" + JSONObject.quote(state) + ","
            + (info == null ? "null" : JSONObject.quote(info)) + ")";
        ui.post(() -> web.evaluateJavascript(js, null));
    }

    /** POST to our own server with the WebView's login cookie. Throws with the server's error message. */
    private JSONObject post(String path, String body) throws Exception {
        HttpURLConnection con = (HttpURLConnection) new URL(base + path).openConnection();
        con.setRequestMethod("POST");
        con.setConnectTimeout(30000);
        con.setReadTimeout(75000); // the free server can take up to a minute to wake up
        con.setDoOutput(true);
        con.setRequestProperty("Content-Type", "application/json");
        con.setRequestProperty("X-ShopCaller-App", "1");
        String cookie = CookieManager.getInstance().getCookie(base);
        if (cookie != null) con.setRequestProperty("Cookie", cookie);
        try (OutputStream o = con.getOutputStream()) { o.write(body.getBytes(StandardCharsets.UTF_8)); }
        int code = con.getResponseCode();
        InputStream in = code < 400 ? con.getInputStream() : con.getErrorStream();
        String text = "";
        if (in != null) {
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            byte[] b = new byte[4096];
            int r;
            while ((r = in.read(b)) > 0) buf.write(b, 0, r);
            in.close();
            text = buf.toString("UTF-8");
        }
        JSONObject json = text.isEmpty() ? new JSONObject() : new JSONObject(text);
        if (code >= 400) throw new Exception(json.optString("error", "Could not start the call (" + code + ")"));
        return json;
    }
}
