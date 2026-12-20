package com.nomadly.setup;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;

/** Installer callback: shows Android's "Install?" confirmation, then reports the result to the setup screen. */
public class InstallResult extends BroadcastReceiver {
    static volatile String last = "";
    @Override public void onReceive(Context c, Intent i) {
        int st = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (st == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = i.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) { confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); c.startActivity(confirm); }
            last = "Tap Install on Android's prompt…"; return;
        }
        last = st == PackageInstaller.STATUS_SUCCESS ? "ok" : "Install failed: " + i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
    }
}
