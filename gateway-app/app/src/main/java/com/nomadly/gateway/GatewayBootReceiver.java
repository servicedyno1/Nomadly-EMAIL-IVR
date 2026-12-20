package com.nomadly.gateway;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Restarts the gateway after a reboot or app update when it was switched on. */
public class GatewayBootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent intent) {
        if ("com.nomadly.gateway.UPDATED".equals(intent.getAction())) { onUpdate(c, intent); return; }
        Managed.grant(c);
        if (!GatewayService.prefs(c).getBoolean("enabled", false)) return;
        try { GatewayService.start(c); } catch (Exception e) { android.util.Log.w("NomadlyGateway", "boot start blocked — open the app", e); }
    }

    /** Result of a self-update: if Android wants a tap, show one notification that opens its "Update?" screen. */
    private void onUpdate(Context c, Intent i) {
        int st = i.getIntExtra(android.content.pm.PackageInstaller.EXTRA_STATUS, android.content.pm.PackageInstaller.STATUS_FAILURE);
        if (st == android.content.pm.PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = i.getParcelableExtra(Intent.EXTRA_INTENT); if (confirm == null) return;
            confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            android.app.NotificationManager nm = c.getSystemService(android.app.NotificationManager.class);
            nm.createNotificationChannel(new android.app.NotificationChannel("update", "App updates", android.app.NotificationManager.IMPORTANCE_DEFAULT));
            android.app.PendingIntent pi = android.app.PendingIntent.getActivity(c, 7303, confirm, android.app.PendingIntent.FLAG_UPDATE_CURRENT | android.app.PendingIntent.FLAG_IMMUTABLE);
            nm.notify(7303, new android.app.Notification.Builder(c, "update").setContentTitle("Nomadly Gateway update ready").setContentText("Tap to install the new version").setSmallIcon(R.drawable.ic_gateway).setContentIntent(pi).setAutoCancel(true).build());
        } else if (st != android.content.pm.PackageInstaller.STATUS_SUCCESS) {
            GatewayService.lastError = "Update failed: " + i.getStringExtra(android.content.pm.PackageInstaller.EXTRA_STATUS_MESSAGE);
        }
    }
}
