package com.nomadly.gateway;

import android.Manifest;
import android.app.PendingIntent;
import android.app.admin.DevicePolicyManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.BatteryManager;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Things only a device-owner (QR-provisioned) phone can do without anyone touching it: grant permissions, update, reboot. */
public class Managed {
    private static final String TAG = "NomadlyGateway";
    private static volatile boolean updating = false;

    static ComponentName admin(Context c) { return new ComponentName(c, GatewayAdmin.class); }
    static boolean isOwner(Context c) { return c.getSystemService(DevicePolicyManager.class).isDeviceOwnerApp(c.getPackageName()); }

    /** Grant SMS/phone/notification permissions, keep the screen-on-while-charging setting, switch sending on. */
    static void setup(Context c) {
        if (!isOwner(c)) return;
        grant(c);
        GatewayService.prefs(c).edit().putBoolean("enabled", true).apply();
        try { GatewayService.start(c); } catch (Exception e) { Log.w(TAG, "start", e); }
    }

    static void grant(Context c) {
        if (!isOwner(c)) return;
        DevicePolicyManager dpm = c.getSystemService(DevicePolicyManager.class);
        String[] perms = Build.VERSION.SDK_INT >= 33
            ? new String[]{Manifest.permission.SEND_SMS, Manifest.permission.RECEIVE_SMS, Manifest.permission.READ_PHONE_STATE, Manifest.permission.READ_PHONE_NUMBERS, Manifest.permission.POST_NOTIFICATIONS}
            : new String[]{Manifest.permission.SEND_SMS, Manifest.permission.RECEIVE_SMS, Manifest.permission.READ_PHONE_STATE, Manifest.permission.READ_PHONE_NUMBERS};
        for (String p : perms) {
            try { dpm.setPermissionGrantState(admin(c), c.getPackageName(), p, DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED); } catch (Exception e) { Log.w(TAG, "grant " + p, e); }
        }
        try { dpm.setGlobalSetting(admin(c), Settings.Global.STAY_ON_WHILE_PLUGGED_IN, String.valueOf(BatteryManager.BATTERY_PLUGGED_AC | BatteryManager.BATTERY_PLUGGED_USB | BatteryManager.BATTERY_PLUGGED_WIRELESS)); } catch (Exception e) { Log.w(TAG, "stay on", e); }
    }

    static void reboot(Context c) {
        if (!isOwner(c) || Build.VERSION.SDK_INT < 24) return;
        try { c.getSystemService(DevicePolicyManager.class).reboot(admin(c)); } catch (Exception e) { Log.w(TAG, "reboot", e); }
    }

    /** Can this phone update Gateway by itself? Managed phones always; others once "Install unknown apps" is allowed for Gateway. */
    static boolean canUpdate(Context c) { return isOwner(c) || c.getPackageManager().canRequestPackageInstalls(); }

    /**
     * Download the newer app and install it. Managed phones: silent. Other phones: Android 12+ lets an app update itself without a
     * prompt once Gateway may install apps; if Android still wants a tap, one "Tap to update" notification is shown (never a pop-up loop).
     * Tried at most once per version every 6 h.
     */
    static void update(Context c, String url, int version) {
        if (!canUpdate(c) || updating) return;
        android.content.SharedPreferences p = GatewayService.prefs(c);
        if (p.getInt("updTried", 0) == version && System.currentTimeMillis() - p.getLong("updAt", 0) < 6 * 3600_000L) return;
        p.edit().putInt("updTried", version).putLong("updAt", System.currentTimeMillis()).apply();
        updating = true;
        new Thread(() -> {
            try {
                PackageInstaller pi = c.getPackageManager().getPackageInstaller();
                PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                sp.setAppPackageName(c.getPackageName());
                if (Build.VERSION.SDK_INT >= 31) sp.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
                if (Build.VERSION.SDK_INT >= 33) sp.setPackageSource(PackageInstaller.PACKAGE_SOURCE_STORE);
                int id = pi.createSession(sp);
                try (PackageInstaller.Session s = pi.openSession(id)) {
                    HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
                    con.setConnectTimeout(20_000); con.setReadTimeout(60_000);
                    try (InputStream in = con.getInputStream(); OutputStream out = s.openWrite("gateway.apk", 0, -1)) {
                        byte[] buf = new byte[65536]; int n; while ((n = in.read(buf)) > 0) out.write(buf, 0, n); s.fsync(out);
                    }
                    PendingIntent done = PendingIntent.getBroadcast(c, 7302, new Intent(c, GatewayBootReceiver.class).setAction("com.nomadly.gateway.UPDATED"), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
                    s.commit(done.getIntentSender());
                }
            } catch (Exception e) { GatewayService.lastError = "Update failed: " + e.getMessage(); Log.w(TAG, "update", e); }
            finally { updating = false; }
        }, "gw-update").start();
    }
}
