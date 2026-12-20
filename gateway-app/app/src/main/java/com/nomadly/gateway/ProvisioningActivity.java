package com.nomadly.gateway;

import android.app.Activity;
import android.app.admin.DevicePolicyManager;
import android.content.Intent;
import android.os.Bundle;

/** Android 10+ QR setup asks the app which mode it wants (fully managed) and then lets it apply its policies. */
public class ProvisioningActivity extends Activity {
    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        Intent out = new Intent();
        if (DevicePolicyManager.ACTION_GET_PROVISIONING_MODE.equals(getIntent().getAction())) {
            out.putExtra(DevicePolicyManager.EXTRA_PROVISIONING_MODE, DevicePolicyManager.PROVISIONING_MODE_FULLY_MANAGED_DEVICE);
        } else {
            Managed.setup(this);
        }
        setResult(RESULT_OK, out);
        finish();
    }
}
