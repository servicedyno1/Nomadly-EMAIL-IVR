package com.nomadly.gateway;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.provider.Settings;
import android.util.Log;

import java.lang.reflect.Method;

import rikka.shizuku.Shizuku;

/**
 * Android's texting limit (sms_outgoing_check_max_count) can only be changed with developer-level access.
 * Once: Shizuku (started with Wireless debugging, no computer) grants Gateway WRITE_SECURE_SETTINGS.
 * After that Gateway sets the limit itself — including when the admin changes it from the bot — even after reboots.
 */
public class SmsLimit {
    static final String KEY = "sms_outgoing_check_max_count", SHIZUKU = "moe.shizuku.privileged.api";
    static final int TARGET = 10000;
    private static final String TAG = "NomadlyGateway";

    static int current(Context c) { return Settings.Global.getInt(c.getContentResolver(), KEY, 30); }
    static boolean canWrite(Context c) { return c.checkSelfPermission("android.permission.WRITE_SECURE_SETTINGS") == PackageManager.PERMISSION_GRANTED; }
    static boolean shizukuInstalled(Context c) { try { c.getPackageManager().getPackageInfo(SHIZUKU, 0); return true; } catch (Exception e) { return false; } }
    static boolean shizukuRunning() { try { return Shizuku.pingBinder(); } catch (Throwable t) { return false; } }
    static boolean shizukuAllowed() { try { return Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED; } catch (Throwable t) { return false; } }

    /** Set the limit if Gateway already holds the permission. Returns true when the phone now uses `want`. */
    static boolean apply(Context c, int want) {
        if (want <= 0 || current(c) == want) return current(c) == want;
        if (!canWrite(c)) return false;
        try { return Settings.Global.putInt(c.getContentResolver(), KEY, want); } catch (Exception e) { Log.w(TAG, "limit", e); return false; }
    }

    /** One-time: through Shizuku, give Gateway the settings permission (persists), then set the limit. */
    static String unlock(Context c, int want) {
        if (canWrite(c)) return apply(c, want) ? null : "Could not change the limit";
        try {
            Method m = Shizuku.class.getDeclaredMethod("newProcess", String[].class, String[].class, String.class);
            m.setAccessible(true);
            Process p = (Process) m.invoke(null, new String[]{"sh", "-c", "pm grant " + c.getPackageName() + " android.permission.WRITE_SECURE_SETTINGS && settings put global " + KEY + " " + want}, null, null);
            int code = p.waitFor();
            if (code != 0) return "Shizuku command failed (" + code + ")";
            return null;
        } catch (Throwable t) { Log.w(TAG, "shizuku", t); return "Shizuku error: " + t.getMessage(); }
    }

    static Intent getShizuku() { return new Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=" + SHIZUKU)); }
    static Intent openShizuku(Context c) { Intent i = c.getPackageManager().getLaunchIntentForPackage(SHIZUKU); return i != null ? i : getShizuku(); }
}
