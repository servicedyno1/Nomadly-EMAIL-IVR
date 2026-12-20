package com.nomadly.setup;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Installs Nomadly Gateway through Android's app-installer service (like an app store does), so Android lets
 * Gateway ask for SMS and phone permissions normally — no "restricted setting", no wipe, no computer.
 */
public class SetupActivity extends Activity {
    private static final String GW = "com.nomadly.gateway";
    private static final int BG = 0xFF0B1F1A, CARD = 0xFF12302A, ACCENT = 0xFF10D9A0, TEXT = 0xFFFFFFFF, MUTED = 0xFF8FB3A8, WARN = 0xFFF5B84A, BAD = 0xFFFF6B6B;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private LinearLayout steps;
    private TextView status;
    private volatile int latest = 0;
    private volatile String busy = "";

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().setStatusBarColor(BG);
        LinearLayout root = col(); root.setPadding(dp(18), dp(22), dp(18), dp(28));
        ScrollView sv = new ScrollView(this); sv.setBackgroundColor(BG); sv.addView(root); setContentView(sv);
        TextView brand = text("NOMADLY SETUP", 12, ACCENT, true); brand.setLetterSpacing(0.2f); root.addView(brand);
        TextView h = text("Install Nomadly Gateway", 26, TEXT, true); h.setPadding(0, dp(6), 0, 0); root.addView(h);
        root.addView(text("Installed this way, Android lets Gateway ask for SMS and phone access normally.", 14, MUTED, false));
        steps = col(); LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2); lp.topMargin = dp(18); root.addView(steps, lp);
        status = text("", 14, WARN, false); status.setPadding(0, dp(14), 0, 0); root.addView(status);
        new Thread(this::loadLatest).start();
    }

    @Override protected void onResume() { super.onResume(); tick(); }
    @Override protected void onPause() { super.onPause(); ui.removeCallbacksAndMessages(null); }
    private void tick() { render(); ui.postDelayed(this::tick, 1500); }

    private void loadLatest() {
        try { latest = new JSONObject(get(BuildConfig.SERVER_URL + "/api/sms-app/gateway.json")).optInt("versionCode"); } catch (Exception e) { latest = 0; }
        ui.post(this::render);
    }

    private PackageInfo gateway() { try { return getPackageManager().getPackageInfo(GW, 0); } catch (PackageManager.NameNotFoundException e) { return null; } }
    private String installer() {
        try { return Build.VERSION.SDK_INT >= 30 ? getPackageManager().getInstallSourceInfo(GW).getInstallingPackageName() : getPackageManager().getInstallerPackageName(GW); } catch (Exception e) { return null; }
    }

    private void render() {
        steps.removeAllViews();
        PackageInfo gw = gateway();
        boolean ours = gw != null && getPackageName().equals(installer());
        long have = gw == null ? 0 : (Build.VERSION.SDK_INT >= 28 ? gw.getLongVersionCode() : gw.versionCode);
        boolean canInstall = getPackageManager().canRequestPackageInstalls();
        int n = 1;
        if (gw != null && !ours) step(n++, false, "Remove the Gateway copy installed from the browser (Android keeps blocking its SMS access)", "Remove",
            () -> startActivity(new Intent(Intent.ACTION_DELETE, Uri.parse("package:" + GW))));
        step(n++, canInstall, "Allow Nomadly Setup to install apps", "Allow",
            () -> startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName()))));
        boolean upToDate = ours && latest > 0 && have >= latest;
        step(n++, ours && (latest == 0 || upToDate), ours ? (upToDate ? "Nomadly Gateway installed" : "Update Nomadly Gateway") : "Install Nomadly Gateway", ours ? "Update" : "Install",
            (gw != null && !ours) || !canInstall || !busy.isEmpty() ? null : this::install);
        step(n, null, "Open Gateway and tap Allow for SMS and phone", "Open", ours ? () -> { Intent i = getPackageManager().getLaunchIntentForPackage(GW); if (i != null) startActivity(i); } : null);
        String r = InstallResult.last;
        status.setText(!busy.isEmpty() ? busy : "ok".equals(r) ? "Installed — open Gateway" : r);
        status.setTextColor("ok".equals(r) && busy.isEmpty() ? ACCENT : r.startsWith("Install failed") ? BAD : WARN);
    }

    private void install() {
        busy = "Downloading Gateway…"; InstallResult.last = ""; render();
        new Thread(() -> {
            try {
                PackageInstaller pi = getPackageManager().getPackageInstaller();
                PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                sp.setAppPackageName(GW);
                if (Build.VERSION.SDK_INT >= 33) sp.setPackageSource(PackageInstaller.PACKAGE_SOURCE_STORE);
                if (Build.VERSION.SDK_INT >= 31) sp.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED); // updates of a Gateway we installed: no prompt
                int id = pi.createSession(sp);
                try (PackageInstaller.Session s = pi.openSession(id)) {
                    HttpURLConnection con = (HttpURLConnection) new URL(BuildConfig.SERVER_URL + "/api/sms-app/gateway.apk").openConnection();
                    con.setConnectTimeout(20_000); con.setReadTimeout(60_000);
                    try (InputStream in = con.getInputStream(); OutputStream out = s.openWrite("gateway.apk", 0, -1)) {
                        byte[] buf = new byte[65536]; int k; while ((k = in.read(buf)) > 0) out.write(buf, 0, k); s.fsync(out);
                    }
                    PendingIntent done = PendingIntent.getBroadcast(this, 1, new Intent(this, InstallResult.class), PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0));
                    s.commit(done.getIntentSender());
                }
                busy = "";
            } catch (Exception e) { busy = ""; InstallResult.last = "Install failed: " + e.getMessage(); }
            ui.post(this::render);
        }).start();
    }

    private void step(int n, Boolean done, String label, String action, Runnable click) {
        LinearLayout row = new LinearLayout(this); row.setGravity(Gravity.CENTER_VERTICAL); row.setPadding(dp(14), dp(12), dp(14), dp(12)); row.setBackground(round(CARD, 12));
        TextView mark = text(Boolean.TRUE.equals(done) ? "✓" : String.valueOf(n), 18, Boolean.TRUE.equals(done) ? ACCENT : TEXT, true); mark.setMinWidth(dp(30)); row.addView(mark);
        row.addView(text(label, 15, TEXT, false), new LinearLayout.LayoutParams(0, -2, 1));
        if (!Boolean.TRUE.equals(done) && click != null) {
            Button b = new Button(this); b.setText(action); b.setAllCaps(false); b.setTextColor(BG); b.setBackground(round(ACCENT, 10)); b.setOnClickListener(v -> click.run()); row.addView(b);
        }
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2); lp.topMargin = dp(10); steps.addView(row, lp);
    }

    private static String get(String url) throws Exception {
        HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection(); con.setConnectTimeout(15_000); con.setReadTimeout(20_000);
        try (InputStream in = con.getInputStream(); ByteArrayOutputStream o = new ByteArrayOutputStream()) { byte[] b = new byte[8192]; int k; while ((k = in.read(b)) > 0) o.write(b, 0, k); return o.toString("UTF-8"); }
    }

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
    private LinearLayout col() { LinearLayout l = new LinearLayout(this); l.setOrientation(LinearLayout.VERTICAL); return l; }
    private GradientDrawable round(int color, int r) { GradientDrawable g = new GradientDrawable(); g.setColor(color); g.setCornerRadius(dp(r)); return g; }
    private TextView text(String s, int size, int color, boolean bold) { TextView t = new TextView(this); t.setText(s); t.setTextSize(size); t.setTextColor(color); if (bold) t.setTypeface(Typeface.DEFAULT_BOLD); return t; }
}
