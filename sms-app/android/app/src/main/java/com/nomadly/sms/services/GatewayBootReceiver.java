package com.nomadly.sms.services;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Restarts the phone gateway after a reboot or app update when it was switched on. */
public class GatewayBootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent intent) {
        if (!GatewayService.prefs(c).getBoolean("enabled", false)) return;
        try { GatewayService.start(c); } catch (Exception e) { android.util.Log.w("NomadlyGateway", "boot start blocked — open the app", e); }
    }
}
