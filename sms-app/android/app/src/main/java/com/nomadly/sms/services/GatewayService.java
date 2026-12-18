package com.nomadly.sms.services;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.os.BatteryManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.provider.Settings;
import android.telephony.SmsManager;
import android.telephony.SubscriptionInfo;
import android.telephony.SubscriptionManager;
import android.util.Log;

import androidx.core.app.NotificationCompat;

import com.nomadly.sms.MainActivity;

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
 * Phone gateway mode: this phone becomes a BulkSMS sender for the Nomadly server (the Spenza backup).
 * Loop: long-poll the server for texts → send each on the requested SIM → report sent/failed and the delivery report.
 * A heartbeat every minute reports the SIM lines, battery and Android's SMS limit; GatewaySmsReceiver forwards replies.
 */
public class GatewayService extends Service {
    public static final String PREFS = "nomadly_gateway";
    private static final String TAG = "NomadlyGateway";
    private static final String CHANNEL = "nomadly_gateway";
    private static final int NOTIF_ID = 7301;
    private static final String APP_VERSION = "gw-1.0";
    private static final long HEARTBEAT_MS = 60_000L;
    private static final long SENT_WAIT_S = 40;
    private static volatile boolean running = false;
    private static volatile String lastError = "";
    private static volatile long lastPollAt = 0;
    private static final AtomicInteger sentCount = new AtomicInteger();
    private static final AtomicInteger failedCount = new AtomicInteger();
    private Thread poller, beater;
    private PowerManager.WakeLock wakeLock;

    public static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }
    public static boolean isRunning() { return running; }
    public static String lastError() { return lastError; }
    public static long lastPollAt() { return lastPollAt; }
    public static int sent() { return sentCount.get(); }
    public static int failed() { return failedCount.get(); }

    public static void start(Context c) {
        Intent i = new Intent(c, GatewayService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) c.startForegroundService(i); else c.startService(i);
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        createChannel();
        startForeground(NOTIF_ID, notification("Phone gateway on — waiting for texts"));
        if (!prefs(this).getBoolean("enabled", false) || prefs(this).getString("token", "").isEmpty()) { stopSelf(); return START_NOT_STICKY; }
        if (!running) {
            running = true;
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "nomadly:gateway");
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

    // ---------- loops ----------
    private void pollLoop() {
        long backoff = 2000;
        while (running) {
            try {
                JSONObject r = http(this, "GET", "/api/bulk-gateway/jobs?wait=20", null, 35_000);
                lastPollAt = System.currentTimeMillis();
                backoff = 2000; lastError = "";
                JSONArray jobs = r.optJSONArray("jobs");
                if (r.optBoolean("paused")) { notify("Phone gateway paused by admin"); sleep(15_000); continue; }
                if (jobs != null) for (int i = 0; i < jobs.length() && running; i++) handle(jobs.getJSONObject(i));
            } catch (InterruptedException e) {
                return;
            } catch (Exception e) {
                lastError = String.valueOf(e.getMessage());
                Log.w(TAG, "poll failed", e);
                try { sleep(backoff); } catch (InterruptedException ie) { return; }
                backoff = Math.min(backoff * 2, 60_000);
            }
        }
    }

    private void beatLoop() {
        while (running) {
            try {
                heartbeat(this);
                GatewaySmsReceiver.flush(this);
                sleep(HEARTBEAT_MS);
            } catch (InterruptedException e) {
                return;
            } catch (Exception e) {
                lastError = String.valueOf(e.getMessage());
                try { sleep(15_000); } catch (InterruptedException ie) { return; }
            }
        }
    }

    // ---------- sending ----------
    private void handle(JSONObject job) throws Exception {
        String id = job.getString("id"), to = job.getString("to"), text = job.getString("text");
        int subId = job.getInt("subId");
        JSONObject res = new JSONObject().put("id", id);
        try {
            int code = sendOn(subId, id, to, text);
            if (code == -1 || code == android.app.Activity.RESULT_OK) { res.put("status", "sent"); if (code == -1) res.put("unconfirmed", true); sentCount.incrementAndGet(); }
            else { res.put("status", "failed").put("code", code).put("error", "Android send error " + code); failedCount.incrementAndGet(); }
        } catch (Exception e) {
            res.put("status", "failed").put("code", 0).put("error", String.valueOf(e.getMessage())); failedCount.incrementAndGet();
        }
        postWithRetry("/api/bulk-gateway/result", res);
        notify("Phone gateway on — sent " + sentCount.get() + ", failed " + failedCount.get());
    }

    private SmsManager managerFor(int subId) {
        if (Build.VERSION.SDK_INT >= 31) {
            SmsManager base = getSystemService(SmsManager.class);
            if (base != null) return base.createForSubscriptionId(subId);
        }
        return SmsManager.getSmsManagerForSubscriptionId(subId);
    }

    /** Sends on the given SIM; returns the first non-OK part result, RESULT_OK, or -1 when Android never confirmed (IMS). */
    private int sendOn(int subId, String id, String to, String text) throws Exception {
        SmsManager sm = managerFor(subId);
        ArrayList<String> parts = sm.divideMessage(text);
        int n = parts.size();
        CountDownLatch latch = new CountDownLatch(n);
        AtomicInteger worst = new AtomicInteger(android.app.Activity.RESULT_OK);
        String sentAction = "com.nomadly.sms.GW_SENT_" + id, dlrAction = "com.nomadly.sms.GW_DLR_" + id;
        AtomicInteger dlrLeft = new AtomicInteger(n);
        BroadcastReceiver sentRx = new BroadcastReceiver() {
            @Override public void onReceive(Context c, Intent i) { int rc = getResultCode(); if (rc != android.app.Activity.RESULT_OK) worst.set(rc); latch.countDown(); }
        };
        BroadcastReceiver dlrRx = new BroadcastReceiver() {
            @Override public void onReceive(Context c, Intent i) {
                String status = "delivered";
                try {
                    byte[] pdu = i.getByteArrayExtra("pdu");
                    String fmt = i.getStringExtra("format");
                    if (pdu != null) { android.telephony.SmsMessage m = Build.VERSION.SDK_INT >= 23 ? android.telephony.SmsMessage.createFromPdu(pdu, fmt) : android.telephony.SmsMessage.createFromPdu(pdu); if (m != null && m.getStatus() >= 0x40) status = "failed"; }
                } catch (Exception ignore) {}
                if (dlrLeft.decrementAndGet() <= 0 || "failed".equals(status)) {
                    try { c.unregisterReceiver(this); } catch (Exception ignore) {}
                    final String st = status;
                    new Thread(() -> { try { postWithRetry("/api/bulk-gateway/delivery", new JSONObject().put("id", id).put("status", st)); } catch (Exception ignore) {} }).start();
                }
            }
        };
        register(sentRx, sentAction); register(dlrRx, dlrAction);
        int flags = PendingIntent.FLAG_ONE_SHOT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        ArrayList<PendingIntent> sentPIs = new ArrayList<>(), dlrPIs = new ArrayList<>();
        for (int p = 0; p < n; p++) {
            sentPIs.add(PendingIntent.getBroadcast(this, (id + "s" + p).hashCode(), new Intent(sentAction).setPackage(getPackageName()), flags));
            dlrPIs.add(PendingIntent.getBroadcast(this, (id + "d" + p).hashCode(), new Intent(dlrAction).setPackage(getPackageName()), flags));
        }
        if (n > 1) sm.sendMultipartTextMessage(to, null, parts, sentPIs, dlrPIs);
        else sm.sendTextMessage(to, null, text, sentPIs.get(0), dlrPIs.get(0));
        boolean confirmed = latch.await(SENT_WAIT_S, TimeUnit.SECONDS);
        try { unregisterReceiver(sentRx); } catch (Exception ignore) {}
        // Delivery receiver stays registered for the report; drop it after 10 minutes if the carrier never sends one.
        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> { try { unregisterReceiver(dlrRx); } catch (Exception ignore) {} }, 10 * 60_000L);
        return confirmed ? worst.get() : -1;
    }

    private void register(BroadcastReceiver rx, String action) {
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(rx, new IntentFilter(action), Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(rx, new IntentFilter(action));
    }

    private void postWithRetry(String path, JSONObject body) throws InterruptedException {
        for (int i = 0; i < 6; i++) {
            try { http(this, "POST", path, body, 20_000); return; } catch (Exception e) { lastError = String.valueOf(e.getMessage()); sleep(2000L << i); }
        }
    }

    // ---------- heartbeat ----------
    public static JSONArray lines(Context c) {
        JSONArray out = new JSONArray();
        try {
            SubscriptionManager sm = (SubscriptionManager) c.getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE);
            List<SubscriptionInfo> subs = sm != null ? sm.getActiveSubscriptionInfoList() : null;
            JSONObject numbers = new JSONObject(prefs(c).getString("numbers", "{}"));
            if (subs != null) for (SubscriptionInfo s : subs) {
                int id = s.getSubscriptionId();
                String num = numbers.optString(String.valueOf(id), "");
                if (num.isEmpty()) {
                    try { num = Build.VERSION.SDK_INT >= 33 ? sm.getPhoneNumber(id) : s.getNumber(); } catch (Exception ignore) {}
                }
                CharSequence carrier = s.getCarrierName();
                out.put(new JSONObject().put("subId", id).put("slot", s.getSimSlotIndex()).put("number", num == null ? "" : num).put("carrier", carrier == null ? "" : carrier.toString()));
            }
        } catch (Exception e) { Log.w(TAG, "lines failed", e); }
        return out;
    }

    public static void heartbeat(Context c) throws Exception {
        BatteryManager bm = (BatteryManager) c.getSystemService(Context.BATTERY_SERVICE);
        int battery = bm != null ? bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) : -1;
        boolean charging = bm != null && Build.VERSION.SDK_INT >= 23 && bm.isCharging();
        int smsLimit = Settings.Global.getInt(c.getContentResolver(), "sms_outgoing_check_max_count", 30);
        JSONObject body = new JSONObject().put("lines", lines(c)).put("battery", battery).put("charging", charging).put("smsLimit", smsLimit).put("appVersion", APP_VERSION);
        http(c, "POST", "/api/bulk-gateway/heartbeat", body, 20_000);
    }

    // ---------- HTTP ----------
    public static JSONObject http(Context c, String method, String path, JSONObject body, int timeoutMs) throws Exception {
        SharedPreferences p = prefs(c);
        String base = p.getString("url", "").replaceAll("/+$", "");
        HttpURLConnection con = (HttpURLConnection) new URL(base + path).openConnection();
        con.setRequestMethod(method);
        con.setConnectTimeout(15_000);
        con.setReadTimeout(timeoutMs);
        con.setRequestProperty("Content-Type", "application/json");
        String token = p.getString("token", "");
        if (!token.isEmpty()) con.setRequestProperty("Authorization", "Bearer " + token);
        if (body != null) {
            con.setDoOutput(true);
            try (OutputStream os = con.getOutputStream()) { os.write(body.toString().getBytes(StandardCharsets.UTF_8)); }
        }
        int code = con.getResponseCode();
        StringBuilder sb = new StringBuilder();
        try (BufferedReader br = new BufferedReader(new InputStreamReader(code >= 400 ? con.getErrorStream() : con.getInputStream(), StandardCharsets.UTF_8))) {
            String line; while ((line = br.readLine()) != null) sb.append(line);
        } catch (Exception ignore) {}
        JSONObject r = sb.length() > 0 ? new JSONObject(sb.toString()) : new JSONObject();
        if (code == 401) throw new Exception("Server no longer knows this phone — pair it again");
        if (code >= 400) throw new Exception(r.optString("error", "HTTP " + code));
        return r;
    }

    // ---------- notification ----------
    private void createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Phone gateway", NotificationManager.IMPORTANCE_LOW);
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    private Notification notification(String text) {
        int flags = Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0;
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), flags);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setContentTitle("Nomadly phone gateway")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentIntent(open)
            .setOngoing(true)
            .build();
    }

    private void notify(String text) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(NOTIF_ID, notification(text));
    }

    private static void sleep(long ms) throws InterruptedException { Thread.sleep(ms); }
}
