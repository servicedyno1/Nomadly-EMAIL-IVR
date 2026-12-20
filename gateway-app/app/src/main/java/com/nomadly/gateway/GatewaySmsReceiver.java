package com.nomadly.gateway;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.provider.Telephony;
import android.telephony.SmsMessage;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.LinkedHashMap;
import java.util.Map;

/** Forwards every incoming text (replies, STOP, line checks) to the server with the SIM it arrived on; queued while offline. */
public class GatewaySmsReceiver extends BroadcastReceiver {
    private static final Object LOCK = new Object();

    @Override
    public void onReceive(Context c, Intent intent) {
        if (!GatewayService.prefs(c).getBoolean("enabled", false) || !Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) return;
        SmsMessage[] msgs = Telephony.Sms.Intents.getMessagesFromIntent(intent);
        if (msgs == null || msgs.length == 0) return;
        int subId = intent.getIntExtra("android.telephony.extra.SUBSCRIPTION_INDEX", intent.getIntExtra("subscription", -1));
        Map<String, StringBuilder> byFrom = new LinkedHashMap<>();
        long at = 0;
        for (SmsMessage m : msgs) {
            if (m == null) continue;
            byFrom.computeIfAbsent(String.valueOf(m.getOriginatingAddress()), k -> new StringBuilder()).append(m.getMessageBody());
            at = Math.max(at, m.getTimestampMillis());
        }
        // SIM self-test text: note which SIM got it, don't forward it as a reply.
        for (java.util.Iterator<Map.Entry<String, StringBuilder>> it = byFrom.entrySet().iterator(); it.hasNext(); ) {
            Map.Entry<String, StringBuilder> en = it.next();
            java.util.regex.Matcher mt = GatewayService.SELF.matcher(en.getValue().toString().trim());
            if (mt.matches()) { GatewayService.selfFrom.put(mt.group(1), en.getKey()); GatewayService.selfGot.put(mt.group(1), subId); it.remove(); }
        }
        if (byFrom.isEmpty()) return;
        try {
            for (Map.Entry<String, StringBuilder> e : byFrom.entrySet())
                enqueue(c, new JSONObject().put("subId", subId).put("from", e.getKey()).put("text", e.getValue().toString()).put("at", at).put("id", subId + "-" + at + "-" + e.getKey().hashCode()));
        } catch (Exception ignore) {}
        final PendingResult pr = goAsync();
        new Thread(() -> { try { flush(c); } finally { pr.finish(); } }).start();
    }

    private static void enqueue(Context c, JSONObject j) throws Exception {
        synchronized (LOCK) {
            SharedPreferences p = GatewayService.prefs(c);
            JSONArray q = new JSONArray(p.getString("inbox", "[]"));
            q.put(j);
            p.edit().putString("inbox", q.toString()).apply();
        }
    }

    static void flush(Context c) {
        synchronized (LOCK) {
            SharedPreferences p = GatewayService.prefs(c);
            try {
                JSONArray q = new JSONArray(p.getString("inbox", "[]")), left = new JSONArray();
                for (int i = 0; i < q.length(); i++) {
                    try { GatewayService.http(c, "POST", "/api/bulk-gateway/inbound", q.getJSONObject(i), 20_000, true); } catch (Exception e) { left.put(q.get(i)); }
                }
                p.edit().putString("inbox", left.toString()).apply();
            } catch (Exception ignore) {}
        }
    }
}
