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

    /** Download the newer app and install it silently (device owner only); the app restarts itself after the update. */
    static void update(Context c, String url) {
        if (!isOwner(c) || updating) return;
        updating = true;
        new Thread(() -> {
            try {
                PackageInstaller pi = c.getPackageManager().getPackageInstaller();
                PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                sp.setAppPackageName(c.getPackageName());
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
