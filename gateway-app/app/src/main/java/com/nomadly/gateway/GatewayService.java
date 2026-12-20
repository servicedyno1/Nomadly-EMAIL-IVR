package com.nomadly.gateway;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.pm.PackageManager;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.telephony.SmsManager;
import android.telephony.SmsMessage;
import android.telephony.SubscriptionInfo;
import android.telephony.SubscriptionManager;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Gateway loop: register (no login — the admin approves the phone in the bot), long-poll for texts,
 * send each on the requested SIM, report sent/failed + delivery; heartbeat every minute with SIMs, battery and SMS limit.
 */
public class GatewayService extends Service {
    private static final String TAG = "NomadlyGateway";
    private static final String CHANNEL = "gateway";
    private static final int NOTIF_ID = 7301;
    private static final long HEARTBEAT_MS = 60_000L;
    private static final long SENT_WAIT_S = 40;
    static volatile boolean running = false;
    static volatile String lastError = "";
    static volatile long lastContactAt = 0;
    static final AtomicInteger sentCount = new AtomicInteger();
    static final AtomicInteger failedCount = new AtomicInteger();
    private Thread poller, beater;
    private PowerManager.WakeLock wakeLock;

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("gateway", Context.MODE_PRIVATE); }
    static String server(Context c) { return prefs(c).getString("url", BuildConfig.SERVER_URL).replaceAll("/+$", ""); }

    static void start(Context c) {
        Intent i = new Intent(c, GatewayService.class);
        if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Gateway", NotificationManager.IMPORTANCE_LOW));
        startForeground(NOTIF_ID, notification("Starting…"));
        if (!prefs(this).getBoolean("enabled", false)) { stopSelf(); return START_NOT_STICKY; }
        if (!running) {
            running = true;
            wakeLock = ((PowerManager) getSystemService(Context.POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "nomadly:gateway");
            wakeLock.acquire();
            poller = new Thread(this::pollLoop, "gw-poll"); poller.start();
            beater = new Thread(this::beatLoop, "gw-beat"); beater.start();
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        if (poller != null) poller.interrupt();
        if (beater != null) beater.interrupt();
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        super.onDestroy();
    }

    // ---------- identity ----------
    static String hwId(Context c) { return Settings.Secure.getString(c.getContentResolver(), Settings.Secure.ANDROID_ID); }

    /** First run / reinstall / 401: announce this phone; the server answers with its fixed ID and waits for admin approval. */
    static synchronized void ensureRegistered(Context c) throws Exception {
        SharedPreferences p = prefs(c);
        if (!p.getString("token", "").isEmpty()) return;
        JSONObject r = http(c, "POST", "/api/bulk-gateway/register", new JSONObject().put("hwId", hwId(c)).put("model", Build.MODEL), 20_000, false);
        p.edit().putString("token", r.getString("token")).putString("deviceId", r.getString("deviceId")).putString("name", r.optString("name", r.getString("deviceId"))).putBoolean("approved", false).apply();
    }

    // ---------- loops ----------
    private void pollLoop() {
        long backoff = 2000;
        while (running) {
            try {
                ensureRegistered(this);
                JSONObject r = http(this, "GET", "/api/bulk-gateway/jobs?wait=20", null, 35_000, true);
                lastContactAt = System.currentTimeMillis(); lastError = ""; backoff = 2000;
                if (r.optBoolean("pending")) { prefs(this).edit().putBoolean("approved", false).apply(); notifyText("Waiting for admin approval"); Thread.sleep(10_000); continue; }
                prefs(this).edit().putBoolean("approved", true).putBoolean("paused", r.optBoolean("paused")).apply();
                if (r.optBoolean("paused")) { notifyText("Paused by admin"); Thread.sleep(15_000); continue; }
                if (selfTestWanted) runSelfTest();
                JSONArray jobs = r.optJSONArray("jobs");
                if (jobs != null) for (int i = 0; i < jobs.length() && running; i++) handle(jobs.getJSONObject(i));
                if (jobs == null || jobs.length() == 0) notifyText("Ready — sent " + sentCount.get() + ", failed " + failedCount.get());
            } catch (InterruptedException e) {
                return;
            } catch (Exception e) {
                lastError = String.valueOf(e.getMessage());
                Log.w(TAG, "poll failed", e);
                try { Thread.sleep(backoff); } catch (InterruptedException ie) { return; }
                backoff = Math.min(backoff * 2, 60_000);
            }
        }
    }

    private void beatLoop() {
        while (running) {
            try {
                ensureRegistered(this);
                heartbeat(this);
                GatewaySmsReceiver.flush(this);
                Thread.sleep(HEARTBEAT_MS);
            } catch (InterruptedException e) {
                return;
            } catch (Exception e) {
                lastError = String.valueOf(e.getMessage());
                try { Thread.sleep(15_000); } catch (InterruptedException ie) { return; }
            }
        }
    }

    // ---------- sending ----------
    private void handle(JSONObject job) throws Exception {
        String id = job.getString("id");
        JSONObject res = new JSONObject().put("id", id);
        try {
            int code = simMatches(job.getInt("subId"), job.optString("from", "")) ? sendOn(job.getInt("subId"), id, job.getString("to"), job.getString("text")) : WRONG_SIM;
            if (lastRadioError != 0) res.put("radioError", lastRadioError);
            if (code == UNCONFIRMED || code == Activity.RESULT_OK) { res.put("status", "sent"); if (code == UNCONFIRMED) res.put("unconfirmed", true); sentCount.incrementAndGet(); }
            else { res.put("status", "failed").put("code", code).put("error", code == WRONG_SIM ? "SIM not active or its number changed — not sent (never falls back to another SIM)" : "Android send error " + code); failedCount.incrementAndGet(); if (code == WRONG_SIM) new Thread(() -> { try { heartbeat(this); } catch (Exception ignore) { } }).start(); }
        } catch (Exception e) {
            res.put("status", "failed").put("code", 0).put("error", String.valueOf(e.getMessage())); failedCount.incrementAndGet();
        }
        postWithRetry("/api/bulk-gateway/result", res);
        notifyText("Sending — sent " + sentCount.get() + ", failed " + failedCount.get());
    }

    static final int WRONG_SIM = 100;
    /** The job's SIM must still be active and carry the job's number: otherwise Android could silently use the default SIM. */
    private boolean simMatches(int subId, String from) {
        try {
            SubscriptionManager sm = getSystemService(SubscriptionManager.class);
            SubscriptionInfo si = sm.getActiveSubscriptionInfo(subId);
            if (si == null) return false;
            if (from.isEmpty()) return true;
            String num = new JSONObject(prefs(this).getString("numbers", "{}")).optString(String.valueOf(subId), "");
            if (num.isEmpty()) { try { num = Build.VERSION.SDK_INT >= 33 ? sm.getPhoneNumber(subId) : si.getNumber(); } catch (Exception ignore) { } }
            String a = digits(num), b = digits(from);
            return a.isEmpty() || a.endsWith(b.length() > 10 ? b.substring(b.length() - 10) : b) || b.endsWith(a.length() > 10 ? a.substring(a.length() - 10) : a);
        } catch (Exception e) { return false; }
    }
    private static String digits(String x) { return x == null ? "" : x.replaceAll("\\D", ""); }

    private SmsManager managerFor(int subId) {
        if (Build.VERSION.SDK_INT >= 31) return getSystemService(SmsManager.class).createForSubscriptionId(subId);
        return SmsManager.getSmsManagerForSubscriptionId(subId);
    }

    /** Sends on the given SIM; returns the first failed part's code, RESULT_OK, or -1 when Android never confirmed (IMS). */
    private int sendOn(int subId, String id, String to, String text) throws Exception {
        SmsManager sm = managerFor(subId);
        ArrayList<String> parts = sm.divideMessage(text);
        int n = parts.size();
        CountDownLatch latch = new CountDownLatch(n);
        AtomicInteger worst = new AtomicInteger(Activity.RESULT_OK), dlrLeft = new AtomicInteger(n), radio = new AtomicInteger(0);
        String sentAction = getPackageName() + ".SENT_" + id, dlrAction = getPackageName() + ".DLR_" + id;
        BroadcastReceiver sentRx = new BroadcastReceiver() {
            @Override public void onReceive(Context c, Intent i) { int rc = getResultCode(); if (rc != Activity.RESULT_OK) { worst.set(rc); radio.set(i.getIntExtra("errorCode", 0)); } latch.countDown(); }
        };
        BroadcastReceiver dlrRx = new BroadcastReceiver() {
            @Override public void onReceive(Context c, Intent i) {
                // GSM TP-Status: 0x00–0x1F delivered, 0x20–0x3F still trying (another report follows), 0x40+ failed.
                String status = "delivered";
                try { byte[] pdu = i.getByteArrayExtra("pdu"); if (pdu != null) { SmsMessage m = SmsMessage.createFromPdu(pdu, i.getStringExtra("format")); int st = m == null ? 0 : m.getStatus();
                    if ("3gpp".equals(i.getStringExtra("format")) || i.getStringExtra("format") == null) { if (st >= 0x40) status = "failed"; else if (st >= 0x20) return; } } } catch (Exception ignore) {}
                if (dlrLeft.decrementAndGet() <= 0 || "failed".equals(status)) {
                    try { c.unregisterReceiver(this); } catch (Exception ignore) {}
                    final String st = status;
                    new Thread(() -> { try { postWithRetry("/api/bulk-gateway/delivery", new JSONObject().put("id", id).put("status", st)); } catch (Exception ignore) {} }).start();
                }
            }
        };
        register(sentRx, sentAction); register(dlrRx, dlrAction);
        int flags = PendingIntent.FLAG_ONE_SHOT | PendingIntent.FLAG_IMMUTABLE;
        ArrayList<PendingIntent> sentPIs = new ArrayList<>(), dlrPIs = new ArrayList<>();
        for (int p = 0; p < n; p++) {
            sentPIs.add(PendingIntent.getBroadcast(this, (id + "s" + p).hashCode(), new Intent(sentAction).setPackage(getPackageName()), flags));
            dlrPIs.add(PendingIntent.getBroadcast(this, (id + "d" + p).hashCode(), new Intent(dlrAction).setPackage(getPackageName()), PendingIntent.FLAG_ONE_SHOT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0))); // mutable: Android attaches the delivery-report PDU
        }
        if (n > 1) sm.sendMultipartTextMessage(to, null, parts, sentPIs, dlrPIs);
        else sm.sendTextMessage(to, null, text, sentPIs.get(0), dlrPIs.get(0));
        boolean confirmed = latch.await(SENT_WAIT_S, TimeUnit.SECONDS);
        try { unregisterReceiver(sentRx); } catch (Exception ignore) {}
        new Handler(Looper.getMainLooper()).postDelayed(() -> { try { unregisterReceiver(dlrRx); } catch (Exception ignore) {} }, 10 * 60_000L);
        lastRadioError = radio.get();
        return confirmed ? worst.get() : UNCONFIRMED; // (Activity.RESULT_OK is -1, so "no confirmation" needs its own code)
    }
    static final int UNCONFIRMED = 99;
    private volatile int lastRadioError = 0;

    // ---------- SIM self-test: each SIM texts the other; shows exactly which SIM sent, Android's result and whether it arrived ----------
    static volatile boolean selfTestWanted = false;
    static final java.util.concurrent.ConcurrentHashMap<String, Integer> selfGot = new java.util.concurrent.ConcurrentHashMap<>();
    static final java.util.concurrent.ConcurrentHashMap<String, String> selfFrom = new java.util.concurrent.ConcurrentHashMap<>();
    static final java.util.regex.Pattern SELF = java.util.regex.Pattern.compile("^Nomadly line test ([0-9a-f]{4})$");

    private void runSelfTest() {
        selfTestWanted = false;
        JSONObject out = new JSONObject();
        try {
            notifyText("Testing both SIMs…");
            JSONArray ls = lines(this), res = new JSONArray();
            out.put("at", System.currentTimeMillis()).put("lines", ls.length());
            if (ls.length() < 2) out.put("error", "needs 2 active SIMs, found " + ls.length());
            else for (int k = 0; k < 2; k++) {
                JSONObject a = ls.getJSONObject(k), b = ls.getJSONObject(1 - k);
                String code = String.format("%04x", new java.util.Random().nextInt(0x10000)), to = b.optString("number");
                JSONObject r = new JSONObject().put("fromSub", a.getInt("subId")).put("fromSlot", a.optInt("slot")).put("from", a.optString("number")).put("toSub", b.getInt("subId")).put("to", to);
                if (to.isEmpty()) { res.put(r.put("error", "the other SIM's number is unknown — type it in the app")); continue; }
                long t0 = System.currentTimeMillis();
                int rc;
                try { rc = sendOn(a.getInt("subId"), "selftest" + code, to, "Nomadly line test " + code); } catch (Exception e) { res.put(r.put("error", e.getClass().getSimpleName() + ": " + e.getMessage())); continue; }
                r.put("send", rc == Activity.RESULT_OK ? "ok" : rc == UNCONFIRMED ? "unconfirmed" : "error " + rc).put("sendSecs", (System.currentTimeMillis() - t0) / 1000);
                if (lastRadioError != 0) r.put("radioError", lastRadioError);
                Integer got = null;
                for (int i = 0; i < 120 && got == null && running; i++) { got = selfGot.remove(code); if (got == null) Thread.sleep(1000); }
                r.put("received", got != null);
                if (got != null) r.put("receivedOnSub", got).put("receivedFrom", String.valueOf(selfFrom.remove(code))).put("secs", (System.currentTimeMillis() - t0) / 1000);
                res.put(r);
            }
            out.put("results", res);
        } catch (Exception e) { try { out.put("error", String.valueOf(e.getMessage())); } catch (Exception ignore) { } }
        prefs(this).edit().putString("selfTest", out.toString()).putBoolean("selfTestNew", true).apply();
        new Thread(() -> { try { heartbeat(this); } catch (Exception ignore) { } }).start();
    }

    private void register(BroadcastReceiver rx, String action) {
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(rx, new IntentFilter(action), Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(rx, new IntentFilter(action));
    }

    private void postWithRetry(String path, JSONObject body) throws InterruptedException {
        for (int i = 0; i < 6; i++) {
            try { http(this, "POST", path, body, 20_000, true); return; } catch (Exception e) { lastError = String.valueOf(e.getMessage()); Thread.sleep(2000L << i); }
        }
    }

    // ---------- SIMs + heartbeat ----------
    static JSONArray lines(Context c) {
        JSONArray out = new JSONArray();
        try {
            SubscriptionManager sm = c.getSystemService(SubscriptionManager.class);
            List<SubscriptionInfo> subs = sm.getActiveSubscriptionInfoList();
            JSONObject numbers = new JSONObject(prefs(c).getString("numbers", "{}"));
            if (subs != null) for (SubscriptionInfo s : subs) {
                int id = s.getSubscriptionId();
                String num = numbers.optString(String.valueOf(id), "");
                if (num.isEmpty()) { try { num = Build.VERSION.SDK_INT >= 33 ? sm.getPhoneNumber(id) : s.getNumber(); } catch (Exception ignore) {} }
                CharSequence carrier = s.getCarrierName();
                out.put(new JSONObject().put("subId", id).put("slot", s.getSimSlotIndex()).put("number", num == null ? "" : num).put("carrier", carrier == null ? "" : carrier.toString()).put("signal", signal(c, id)));
            }
        } catch (Exception e) { Log.w(TAG, "lines failed", e); linesError = e.getClass().getSimpleName() + ": " + e.getMessage(); return out; }
        linesError = null;
        return out;
    }
    static volatile String linesError = null;

    /** Signal bars 0–4 for one line (-1 unknown). */
    static int signal(Context c, int subId) {
        try { android.telephony.SignalStrength ss = c.getSystemService(android.telephony.TelephonyManager.class).createForSubscriptionId(subId).getSignalStrength(); return ss == null ? -1 : ss.getLevel(); } catch (Exception e) { return -1; }
    }

    private static String simState(int st) {
        switch (st) {
            case android.telephony.TelephonyManager.SIM_STATE_ABSENT: return "absent";
            case android.telephony.TelephonyManager.SIM_STATE_READY: return "ready";
            case android.telephony.TelephonyManager.SIM_STATE_PIN_REQUIRED: return "pin";
            case android.telephony.TelephonyManager.SIM_STATE_PUK_REQUIRED: return "puk";
            case android.telephony.TelephonyManager.SIM_STATE_NOT_READY: return "not_ready";
            case android.telephony.TelephonyManager.SIM_STATE_PERM_DISABLED: return "disabled";
            case android.telephony.TelephonyManager.SIM_STATE_CARD_IO_ERROR: return "error";
            case android.telephony.TelephonyManager.SIM_STATE_CARD_RESTRICTED: return "restricted";
            default: return "unknown";
        }
    }

    /** Why lines may be missing: permissions, SIM slots and their state, eSIM profiles Android knows about. */
    static JSONObject diag(Context c) {
        JSONObject d = new JSONObject();
        try {
            d.put("permSms", c.checkSelfPermission(android.Manifest.permission.SEND_SMS) == PackageManager.PERMISSION_GRANTED && c.checkSelfPermission(android.Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED);
            d.put("permPhone", c.checkSelfPermission(android.Manifest.permission.READ_PHONE_STATE) == PackageManager.PERMISSION_GRANTED);
            d.put("permNumbers", c.checkSelfPermission(android.Manifest.permission.READ_PHONE_NUMBERS) == PackageManager.PERMISSION_GRANTED);
            android.telephony.TelephonyManager tm = c.getSystemService(android.telephony.TelephonyManager.class);
            int slots = Build.VERSION.SDK_INT >= 30 ? tm.getActiveModemCount() : tm.getPhoneCount();
            d.put("modems", slots);
            JSONArray st = new JSONArray(); for (int i = 0; i < Math.min(slots, 4); i++) st.put(simState(tm.getSimState(i))); d.put("simStates", st);
            try { SubscriptionManager sm = c.getSystemService(SubscriptionManager.class); d.put("activeSubs", sm.getActiveSubscriptionInfoCount()); d.put("maxSubs", sm.getActiveSubscriptionInfoCountMax());
                if (Build.VERSION.SDK_INT >= 28) { List<SubscriptionInfo> all = sm.getAccessibleSubscriptionInfoList(); d.put("esimProfiles", all == null ? -1 : all.size()); } } catch (Exception e) { d.put("subsError", e.getClass().getSimpleName()); }
            d.put("airplane", Settings.Global.getInt(c.getContentResolver(), Settings.Global.AIRPLANE_MODE_ON, 0) == 1);
            if (linesError != null) d.put("linesError", linesError);
        } catch (Exception e) { try { d.put("error", e.getClass().getSimpleName() + ": " + e.getMessage()); } catch (Exception ignore) { } }
        return d;
    }

    static int smsLimit(Context c) { return SmsLimit.current(c); }

    static void heartbeat(Context c) throws Exception {
        BatteryManager bm = c.getSystemService(BatteryManager.class);
        JSONObject body = new JSONObject().put("lines", lines(c)).put("battery", bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)).put("charging", bm.isCharging()).put("smsLimit", smsLimit(c)).put("appVersion", BuildConfig.VERSION_NAME).put("versionCode", BuildConfig.VERSION_CODE).put("managed", Managed.isOwner(c)).put("limitControl", SmsLimit.canWrite(c)).put("diag", diag(c));
        boolean stNew = prefs(c).getBoolean("selfTestNew", false);
        if (stNew) body.put("selfTest", new JSONObject(prefs(c).getString("selfTest", "{}")));
        JSONObject r = http(c, "POST", "/api/bulk-gateway/heartbeat", body, 20_000, true);
        if (stNew) prefs(c).edit().putBoolean("selfTestNew", false).apply();
        if (r.optBoolean("selfTest")) selfTestWanted = true;
        lastContactAt = System.currentTimeMillis();
        prefs(c).edit().putString("name", r.optString("name", prefs(c).getString("name", ""))).putBoolean("approved", r.optBoolean("approved")).putBoolean("paused", r.optBoolean("paused")).apply();
        JSONObject up = r.optJSONObject("update");
        if (up != null && up.optInt("versionCode") > BuildConfig.VERSION_CODE) Managed.update(c, up.optString("url"), up.optInt("versionCode"));
        if (r.optBoolean("reboot")) Managed.reboot(c);
        if (r.optInt("smsLimit") > 0) SmsLimit.apply(c, r.optInt("smsLimit"));
    }

    // ---------- HTTP ----------
    static JSONObject http(Context c, String method, String path, JSONObject body, int timeoutMs, boolean auth) throws Exception {
        HttpURLConnection con = (HttpURLConnection) new URL(server(c) + path).openConnection();
        con.setRequestMethod(method);
        con.setConnectTimeout(15_000);
        con.setReadTimeout(timeoutMs);
        con.setRequestProperty("Content-Type", "application/json");
        if (auth) con.setRequestProperty("Authorization", "Bearer " + prefs(c).getString("token", ""));
        if (body != null) { con.setDoOutput(true); try (OutputStream os = con.getOutputStream()) { os.write(body.toString().getBytes(StandardCharsets.UTF_8)); } }
        int code = con.getResponseCode();
        StringBuilder sb = new StringBuilder();
        try (BufferedReader br = new BufferedReader(new InputStreamReader(code >= 400 ? con.getErrorStream() : con.getInputStream(), StandardCharsets.UTF_8))) {
            String line; while ((line = br.readLine()) != null) sb.append(line);
        } catch (Exception ignore) {}
        JSONObject r; try { r = sb.length() > 0 ? new JSONObject(sb.toString()) : new JSONObject(); } catch (Exception e) { r = new JSONObject(); }
        if (code == 401 && auth) { prefs(c).edit().remove("token").putBoolean("approved", false).apply(); throw new Exception("Server doesn't know this phone yet — registering again"); }
        if (code >= 400) throw new Exception(r.optString("error", "Server error " + code));
        return r;
    }

    // ---------- notification ----------
    private Notification notification(String text) {
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL).setContentTitle("Nomadly Gateway").setContentText(text).setSmallIcon(R.drawable.ic_gateway).setContentIntent(open).setOngoing(true).build();
    }

    private void notifyText(String text) { getSystemService(NotificationManager.class).notify(NOTIF_ID, notification(text)); }
}
