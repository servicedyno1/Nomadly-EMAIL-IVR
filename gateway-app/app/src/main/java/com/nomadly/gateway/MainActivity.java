package com.nomadly.gateway;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** One screen, no login: who this phone is, whether the admin approved it, what's missing, its SIM numbers, Start/Stop. */
public class MainActivity extends Activity {
    private static final int BG = 0xFF0B1F1A, CARD = 0xFF12302A, ACCENT = 0xFF10D9A0, TEXT = 0xFFFFFFFF, MUTED = 0xFF8FB3A8, WARN = 0xFFF5B84A, BAD = 0xFFFF6B6B;
    private static final String[] PERMS = Build.VERSION.SDK_INT >= 33
        ? new String[]{Manifest.permission.SEND_SMS, Manifest.permission.RECEIVE_SMS, Manifest.permission.READ_PHONE_STATE, Manifest.permission.READ_PHONE_NUMBERS, Manifest.permission.POST_NOTIFICATIONS}
        : new String[]{Manifest.permission.SEND_SMS, Manifest.permission.RECEIVE_SMS, Manifest.permission.READ_PHONE_STATE, Manifest.permission.READ_PHONE_NUMBERS};
    private final Handler ui = new Handler(Looper.getMainLooper());
    private TextView name, id, status, stats, err;
    private LinearLayout checks, sims;
    private Button toggle;
    private EditText url;
    private final List<EditText> numberFields = new ArrayList<>();
    private String simKey = "";

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().setStatusBarColor(BG);
        LinearLayout root = col(); root.setPadding(dp(18), dp(22), dp(18), dp(28));
        ScrollView sv = new ScrollView(this); sv.setBackgroundColor(BG); sv.addView(root); setContentView(sv);

        TextView brand = text("NOMADLY GATEWAY", 12, ACCENT, true); brand.setLetterSpacing(0.2f); root.addView(brand);
        name = text("—", 26, TEXT, true); name.setPadding(0, dp(6), 0, 0); root.addView(name);
        id = text("", 13, MUTED, false); id.setTypeface(Typeface.MONOSPACE); root.addView(id);
        status = text("", 15, TEXT, true); status.setPadding(dp(14), dp(10), dp(14), dp(10)); LinearLayout.LayoutParams sp = wrap(); sp.topMargin = dp(14); root.addView(status, sp);

        toggle = button("", true); toggle.setOnClickListener(v -> onToggle()); LinearLayout.LayoutParams tp = full(); tp.topMargin = dp(16); root.addView(toggle, tp);
        stats = text("", 13, MUTED, false); stats.setPadding(0, dp(8), 0, 0); root.addView(stats);
        err = text("", 13, BAD, false); root.addView(err);

        LinearLayout c1 = card(root, "Ready checklist"); checks = col(); c1.addView(checks);
        LinearLayout c2 = card(root, "SIM numbers");
        c2.addView(text("Android often can't read an eSIM's own number — type each one (+1…).", 13, MUTED, false));
        sims = col(); c2.addView(sims);
        Button save = button("Save numbers", false); save.setOnClickListener(v -> saveNumbers()); LinearLayout.LayoutParams svp = full(); svp.topMargin = dp(8); c2.addView(save, svp);

        LinearLayout c3 = card(root, "Server");
        url = new EditText(this); url.setText(GatewayService.server(this)); url.setTextColor(TEXT); url.setTextSize(14); url.setSingleLine(); url.setInputType(InputType.TYPE_TEXT_VARIATION_URI); c3.addView(url, full());
        Button su = button("Save server", false); su.setOnClickListener(v -> { GatewayService.prefs(this).edit().putString("url", url.getText().toString().trim()).remove("token").apply(); toast("Saved — the phone registers again"); announce(); }); c3.addView(su, full());

        Managed.grant(this);
        try { rikka.shizuku.Shizuku.addRequestPermissionResultListener(shizukuResult); } catch (Throwable ignored) { }
        if (!hasPerms()) askPerms(); else announce();
    }

    @Override protected void onDestroy() { try { rikka.shizuku.Shizuku.removeRequestPermissionResultListener(shizukuResult); } catch (Throwable ignored) { } super.onDestroy(); }
    @Override protected void onResume() { super.onResume(); if (hasPerms() && GatewayService.prefs(this).getBoolean("permBlocked", false)) { GatewayService.prefs(this).edit().remove("permBlocked").apply(); simKey = ""; announce(); } tick(); }
    @Override protected void onPause() { super.onPause(); ui.removeCallbacksAndMessages(null); }
    // Android 13+ silently refuses SMS permission for apps installed from a browser ("restricted settings"): no dialog shows.
    // A refusal that comes back in under ~700 ms had no dialog → explain how to unlock it in App info.
    private long askedAt = 0;
    private void askPerms() {
        if (GatewayService.prefs(this).getBoolean("permBlocked", false)) { permHelp(); return; }
        askedAt = System.currentTimeMillis(); requestPermissions(PERMS, 1);
    }
    @Override public void onRequestPermissionsResult(int rc, String[] p, int[] r) {
        simKey = ""; announce(); render();
        if (hasPerms()) { GatewayService.prefs(this).edit().remove("permBlocked").apply(); return; }
        boolean noDialog = System.currentTimeMillis() - askedAt < 700 || !shouldShowRequestPermissionRationale(Manifest.permission.SEND_SMS);
        if (noDialog) { GatewayService.prefs(this).edit().putBoolean("permBlocked", true).apply(); permHelp(); }
    }
    private void permHelp() {
        String steps = (Build.VERSION.SDK_INT >= 33 ? "Android blocks SMS permission for apps installed from a browser until you unlock it:\n\n"
            + "1. Tap Open app settings.\n2. Tap Permissions → SMS. If it says \"Restricted setting\", tap OK and go back.\n"
            + "3. Tap ⋮ (top right) → Allow restricted settings, confirm with your PIN or fingerprint.\n"
            + "4. Tap Permissions → SMS → Allow, Phone → Allow, Notifications → Allow.\n5. Come back to this app."
            : "Tap Open app settings → Permissions → SMS → Allow, and Phone → Allow, then come back to this app.");
        new AlertDialog.Builder(this).setTitle("Allow SMS and phone").setMessage(steps)
            .setPositiveButton("Open app settings", (d, w) -> startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))))
            .setNeutralButton("Ask again", (d, w) -> { GatewayService.prefs(this).edit().remove("permBlocked").apply(); askedAt = System.currentTimeMillis(); requestPermissions(PERMS, 1); })
            .setNegativeButton("Later", null).show();
    }

    // Register + first heartbeat right away, so the phone shows up in the admin bot for approval.
    private void announce() {
        new Thread(() -> { try { GatewayService.ensureRegistered(this); GatewayService.heartbeat(this); GatewayService.lastError = ""; } catch (Exception e) { GatewayService.lastError = String.valueOf(e.getMessage()); } ui.post(this::render); }).start();
    }

    private void tick() { render(); ui.postDelayed(this::tick, 3000); }

    private void render() {
        android.content.SharedPreferences p = GatewayService.prefs(this);
        boolean registered = !p.getString("token", "").isEmpty(), approved = p.getBoolean("approved", false), paused = p.getBoolean("paused", false), on = p.getBoolean("enabled", false);
        String devId = p.getString("deviceId", "");
        name.setText(p.getString("name", "").isEmpty() || p.getString("name", "").equals(devId) ? Build.MODEL : p.getString("name", ""));
        id.setText((registered ? "ID " + devId + " · " + Build.MODEL : "Registering…") + (Managed.isOwner(this) ? " · managed" : "") + " · v" + BuildConfig.VERSION_NAME);
        long ago = GatewayService.lastContactAt == 0 ? -1 : (System.currentTimeMillis() - GatewayService.lastContactAt) / 1000;
        String st; int color;
        if (!registered) { st = "Connecting to the server…"; color = WARN; }
        else if (!approved) { st = "Waiting for admin approval — /bulkphones approve " + devId; color = WARN; }
        else if (paused) { st = "Paused by admin"; color = WARN; }
        else if (!on) { st = "Approved — press Start"; color = MUTED; }
        else if (ago >= 0 && ago < 90) { st = "Sending is ON — connected"; color = ACCENT; }
        else { st = "ON — no contact with the server" + (ago > 0 ? " for " + ago + "s" : ""); color = BAD; }
        status.setText(st); status.setTextColor(color == MUTED ? TEXT : BG); status.setBackground(round(color == MUTED ? CARD : color, 10));
        toggle.setText(on ? "Stop gateway" : "Start gateway");
        toggle.setBackground(round(on ? CARD : ACCENT, 12)); toggle.setTextColor(on ? TEXT : BG);
        stats.setText("Sent " + GatewayService.sentCount.get() + " · failed " + GatewayService.failedCount.get() + (ago >= 0 ? " · last contact " + ago + "s ago" : ""));
        err.setText(GatewayService.lastError == null ? "" : GatewayService.lastError);
        renderChecks();
        renderSims();
    }

    private void renderChecks() {
        checks.removeAllViews();
        PowerManager pm = getSystemService(PowerManager.class);
        int limit = GatewayService.smsLimit(this);
        boolean charging = getSystemService(android.os.BatteryManager.class).isCharging();
        check(hasPerms(), "SMS and phone permissions", "Allow", v -> askPerms());
        check(pm.isIgnoringBatteryOptimizations(getPackageName()), "Battery: unrestricted", "Fix", v -> startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()))));
        check(limit >= 1000, "Android texting limit: " + limit + (limit >= 1000 ? (SmsLimit.canWrite(this) ? " · set from the bot" : "") : " per 30 min — lift it once with Shizuku"), limit >= 1000 ? null : "Lift", v -> liftLimit());
        check(Managed.canUpdate(this), "Automatic updates" + (Managed.canUpdate(this) ? "" : " — allow Gateway to install its own updates"), "Allow", v -> startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName()))));
        check(charging, "Plugged in", null, null);
        check(null, selfTestSummary(), "Test", v -> { GatewayService.selfTestWanted = true; toast("Testing both SIMs — about 2 minutes"); });
        check(null, "Chat features (RCS) OFF in Google Messages, so replies arrive as SMS", "Open", v -> { Intent i = getPackageManager().getLaunchIntentForPackage("com.google.android.apps.messaging"); if (i != null) startActivity(i); });
    }

    // One time per phone: Shizuku (Wireless debugging, no computer) gives Gateway the permission to set the limit itself.
    private final rikka.shizuku.Shizuku.OnRequestPermissionResultListener shizukuResult = (code, result) -> runOnUiThread(() -> {
        if (result == android.content.pm.PackageManager.PERMISSION_GRANTED) unlockLimit(); else toast("Shizuku permission refused");
    });
    private void liftLimit() {
        if (SmsLimit.canWrite(this)) { toast(SmsLimit.apply(this, SmsLimit.TARGET) ? "Limit lifted" : "Could not change the limit"); render(); return; }
        if (!SmsLimit.shizukuInstalled(this)) {
            new AlertDialog.Builder(this).setTitle("Lift Android's texting limit").setMessage("Android allows only about 30 texts per 30 minutes per app. To lift it once (no computer):\n\n1. Install Shizuku (free, Play Store).\n2. Come back here and tap Lift again.")
                .setPositiveButton("Get Shizuku", (d, w) -> startActivity(SmsLimit.getShizuku())).setNegativeButton("Later", null).show();
            return;
        }
        if (!SmsLimit.shizukuRunning()) {
            new AlertDialog.Builder(this).setTitle("Start Shizuku (one time)").setMessage("1. Settings → About phone → tap Build number 7 times (turns on Developer options).\n"
                + "2. Open Shizuku → Start via Wireless debugging → Pairing, and follow its steps (Developer options → Wireless debugging ON → Pair device with pairing code → type the code in Shizuku's notification).\n"
                + "3. In Shizuku tap Start.\n4. Come back here and tap Lift — then allow Gateway.\n\nNeeds Wi-Fi. You can turn Wireless debugging off afterwards; the limit stays lifted.")
                .setPositiveButton("Open Shizuku", (d, w) -> startActivity(SmsLimit.openShizuku(this))).setNegativeButton("Later", null).show();
            return;
        }
        if (!SmsLimit.shizukuAllowed()) { rikka.shizuku.Shizuku.requestPermission(77); return; }
        unlockLimit();
    }
    private void unlockLimit() {
        toast("Lifting the limit…");
        new Thread(() -> { String e = SmsLimit.unlock(this, SmsLimit.TARGET); runOnUiThread(() -> { toast(e == null ? "Limit lifted — the bot can now change it remotely" : e); simKey = ""; announce(); render(); }); }).start();
    }

    private String selfTestSummary() {
        try {
            JSONObject t = new JSONObject(GatewayService.prefs(this).getString("selfTest", "{}"));
            if (!t.has("at")) return "SIM test: not run yet";
            if (t.has("error")) return "SIM test: " + t.getString("error");
            StringBuilder b = new StringBuilder("SIM test");
            JSONArray r = t.getJSONArray("results");
            for (int i = 0; i < r.length(); i++) { JSONObject x = r.getJSONObject(i); b.append("\n").append(x.optString("from", "?")).append(" → ").append(x.optString("to", "?")).append(": ")
                .append(x.has("error") ? x.optString("error") : x.optBoolean("received") ? "✓ arrived in " + x.optInt("secs") + " s" : "✗ not received (send " + x.optString("send") + (x.has("radioError") ? ", radio " + x.optInt("radioError") : "") + ")"); }
            return b.toString();
        } catch (Exception e) { return "SIM test: —"; }
    }

    private void check(Boolean ok, String label, String action, View.OnClickListener click) {
        LinearLayout row = new LinearLayout(this); row.setGravity(Gravity.CENTER_VERTICAL); row.setPadding(0, dp(7), 0, dp(7));
        TextView mark = text(ok == null ? "•" : ok ? "✓" : "✗", 18, ok == null ? WARN : ok ? ACCENT : BAD, true); mark.setMinWidth(dp(28)); row.addView(mark);
        TextView l = text(label, 14, TEXT, false); row.addView(l, new LinearLayout.LayoutParams(0, -2, 1));
        if (action != null && (ok == null || !ok)) { Button b = button(action, false); b.setOnClickListener(click); b.setMinHeight(0); b.setMinimumHeight(0); b.setPadding(dp(14), dp(6), dp(14), dp(6)); row.addView(b); }
        checks.addView(row);
    }

    private void renderSims() {
        JSONArray lines = GatewayService.lines(this);
        if (simKey.equals(lines.toString()) && numberFields.size() == lines.length()) return;
        simKey = lines.toString(); sims.removeAllViews(); numberFields.clear();
        if (lines.length() == 0) { sims.addView(text(hasPerms() ? "No active SIM found" : "Allow phone permission to see the SIMs", 14, WARN, false)); return; }
        for (int i = 0; i < lines.length(); i++) {
            JSONObject l = lines.optJSONObject(i);
            LinearLayout row = new LinearLayout(this); row.setGravity(Gravity.CENTER_VERTICAL);
            row.addView(text("SIM " + (l.optInt("slot") + 1) + " · " + l.optString("carrier", "?"), 14, TEXT, false), new LinearLayout.LayoutParams(dp(130), -2));
            EditText e = new EditText(this); e.setHint("+1…"); e.setHintTextColor(MUTED); e.setTextColor(TEXT); e.setInputType(InputType.TYPE_CLASS_PHONE); e.setText(l.optString("number")); e.setTag(l.optInt("subId"));
            row.addView(e, new LinearLayout.LayoutParams(0, -2, 1)); numberFields.add(e); sims.addView(row);
        }
    }

    private void saveNumbers() {
        try {
            JSONObject nums = new JSONObject();
            for (EditText e : numberFields) {
                String v = e.getText().toString().replaceAll("[^\\d+]", "");
                if (v.isEmpty()) continue;
                nums.put(String.valueOf(e.getTag()), v.startsWith("+") ? v : v.length() == 10 ? "+1" + v : "+" + v);
            }
            GatewayService.prefs(this).edit().putString("numbers", nums.toString()).apply();
            simKey = ""; toast("Numbers saved"); announce();
        } catch (Exception e) { toast(e.getMessage()); }
    }

    private void onToggle() {
        android.content.SharedPreferences p = GatewayService.prefs(this);
        if (p.getBoolean("enabled", false)) { p.edit().putBoolean("enabled", false).apply(); stopService(new Intent(this, GatewayService.class)); render(); return; }
        if (!hasPerms()) { toast("Allow the permissions first"); askPerms(); return; }
        p.edit().putBoolean("enabled", true).apply(); GatewayService.start(this); render();
    }

    private boolean hasPerms() {
        for (String s : new String[]{Manifest.permission.SEND_SMS, Manifest.permission.RECEIVE_SMS, Manifest.permission.READ_PHONE_STATE}) if (checkSelfPermission(s) != PackageManager.PERMISSION_GRANTED) return false;
        return true;
    }

    // ---------- tiny view helpers ----------
    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
    private LinearLayout col() { LinearLayout l = new LinearLayout(this); l.setOrientation(LinearLayout.VERTICAL); return l; }
    private LinearLayout.LayoutParams full() { return new LinearLayout.LayoutParams(-1, -2); }
    private LinearLayout.LayoutParams wrap() { return new LinearLayout.LayoutParams(-2, -2); }
    private GradientDrawable round(int color, int r) { GradientDrawable g = new GradientDrawable(); g.setColor(color); g.setCornerRadius(dp(r)); return g; }
    private TextView text(String s, int size, int color, boolean bold) { TextView t = new TextView(this); t.setText(s); t.setTextSize(size); t.setTextColor(color); if (bold) t.setTypeface(Typeface.DEFAULT_BOLD); return t; }
    private Button button(String s, boolean primary) { Button b = new Button(this); b.setText(s); b.setAllCaps(false); b.setTextSize(15); b.setTextColor(primary ? BG : TEXT); b.setBackground(round(primary ? ACCENT : 0xFF1C4A40, 12)); return b; }
    private LinearLayout card(LinearLayout root, String title) {
        LinearLayout c = col(); c.setPadding(dp(16), dp(14), dp(16), dp(14)); c.setBackground(round(CARD, 14));
        TextView t = text(title.toUpperCase(), 12, ACCENT, true); t.setLetterSpacing(0.12f); t.setPadding(0, 0, 0, dp(6)); c.addView(t);
        LinearLayout.LayoutParams lp = full(); lp.topMargin = dp(18); root.addView(c, lp); return c;
    }
    private void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_SHORT).show(); }
}
