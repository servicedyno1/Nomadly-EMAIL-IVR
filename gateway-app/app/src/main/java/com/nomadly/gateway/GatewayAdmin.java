package com.nomadly.gateway;

import android.app.admin.DeviceAdminReceiver;
import android.content.Context;
import android.content.Intent;

/** Device owner receiver: set up by scanning the Nomadly QR code on a freshly reset phone. */
public class GatewayAdmin extends DeviceAdminReceiver {
    @Override public void onProfileProvisioningComplete(Context c, Intent i) { Managed.setup(c); }
    @Override public void onEnabled(Context c, Intent i) { Managed.setup(c); }
}
