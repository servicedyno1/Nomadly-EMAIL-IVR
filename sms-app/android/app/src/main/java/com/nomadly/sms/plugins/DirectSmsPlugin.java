package com.nomadly.sms.plugins;

import android.Manifest;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.telephony.SmsManager;
import android.telephony.SubscriptionInfo;
import android.telephony.SubscriptionManager;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.nomadly.sms.services.SmsBackgroundService;
import com.nomadly.sms.services.GatewayService;

import org.json.JSONArray;
import org.json.JSONException;

import java.util.List;

@CapacitorPlugin(
    name = "DirectSms",
    permissions = {
        @Permission(
            strings = { Manifest.permission.SEND_SMS },
            alias = "sms"
        ),
        @Permission(
            strings = { Manifest.permission.READ_SMS },
            alias = "readSms"
        ),
        @Permission(
            strings = { Manifest.permission.READ_PHONE_STATE },
            alias = "phone"
        ),
        @Permission(
            strings = { Manifest.permission.RECEIVE_SMS },
            alias = "receiveSms"
        ),
        @Permission(
            strings = { "android.permission.READ_PHONE_NUMBERS" },
            alias = "phoneNumbers"
        )
    }
)
public class DirectSmsPlugin extends Plugin {
    private static final String SMS_SENT = "SMS_SENT_";
    private static final int SEND_TIMEOUT_MS = 8000; // 8s (was 30s) — on IMS/Wi-Fi Calling the sentIntent often never fires
    private static final long SMS_SENT_DB_LOOKBACK_MS = 60_000L; // window for sent-DB fallback check
    private int requestCounter = 0;
    private boolean permissionRequestInFlight = false;

    /**
     * Fallback: after sentIntent timeout, query content://sms/sent to see if Android
     * actually persisted the outgoing SMS. On IMS/Wi-Fi Calling (T-Mobile etc.) the
     * sentIntent broadcast sometimes never fires even though the message WAS sent.
     * Requires READ_SMS permission (already declared in manifest).
     *
     * @return true if a matching sent row was found in the last SMS_SENT_DB_LOOKBACK_MS
     */
    private boolean wasSmsActuallySent(Context ctx, String phoneNumber, String messageBody, long sendStartMs) {
        try {
            // Check READ_SMS permission — if user hasn't granted it, we can't verify, so fail closed.
            if (androidx.core.content.ContextCompat.checkSelfPermission(
                    ctx, Manifest.permission.READ_SMS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                android.util.Log.d("DirectSms", "wasSmsActuallySent: READ_SMS not granted, cannot verify");
                return false;
            }

            // content://sms/sent — rows where type=2 (MESSAGE_TYPE_SENT) OR type=6 (MESSAGE_TYPE_QUEUED→SENT)
            android.net.Uri sentUri = android.net.Uri.parse("content://sms/sent");
            String[] projection = { "address", "body", "date", "type" };
            long sinceMs = sendStartMs - 5_000L; // allow 5s clock skew buffer
            String selection = "date >= ?";
            String[] args = { String.valueOf(sinceMs) };
            android.database.Cursor c = null;
            try {
                c = ctx.getContentResolver().query(sentUri, projection, selection, args, "date DESC");
                if (c == null) return false;
                int addrIdx = c.getColumnIndex("address");
                int bodyIdx = c.getColumnIndex("body");
                int dateIdx = c.getColumnIndex("date");
                int typeIdx = c.getColumnIndex("type");
                int checked = 0;
                while (c.moveToNext() && checked < 25) { // cap scan to 25 rows for perf
                    checked++;
                    long rowDate = dateIdx >= 0 ? c.getLong(dateIdx) : 0L;
                    // Stop scanning if we've gone past the window
                    if (rowDate < sinceMs) break;
                    int rowType = typeIdx >= 0 ? c.getInt(typeIdx) : 0;
                    // type 2 = SENT, type 6 = QUEUED (Android pre-sent state — also counts as "handed to OS")
                    if (rowType != 2 && rowType != 6) continue;
                    String rowAddr = addrIdx >= 0 ? c.getString(addrIdx) : null;
                    String rowBody = bodyIdx >= 0 ? c.getString(bodyIdx) : null;
                    if (rowAddr == null || rowBody == null) continue;
                    // Loose match on address (last 7 digits) to handle +1 prefix variations
                    String dstNorm = phoneNumber.replaceAll("[^0-9]", "");
                    String rowNorm = rowAddr.replaceAll("[^0-9]", "");
                    String dstTail = dstNorm.length() >= 7 ? dstNorm.substring(dstNorm.length() - 7) : dstNorm;
                    String rowTail = rowNorm.length() >= 7 ? rowNorm.substring(rowNorm.length() - 7) : rowNorm;
                    if (!dstTail.equals(rowTail)) continue;
                    // For multipart, body may be partial — check body starts-with OR full match OR body contains-row-body
                    if (rowBody.equals(messageBody)
                        || messageBody.startsWith(rowBody)
                        || rowBody.startsWith(messageBody.substring(0, Math.min(40, messageBody.length())))) {
                        android.util.Log.d("DirectSms", "wasSmsActuallySent: MATCH found in sms/sent (type=" + rowType + ", lag=" + (System.currentTimeMillis() - rowDate) + "ms)");
                        return true;
                    }
                }
            } finally {
                if (c != null) try { c.close(); } catch (Exception ignored) {}
            }
        } catch (Exception e) {
            android.util.Log.w("DirectSms", "wasSmsActuallySent error", e);
        }
        return false;
    }

    @PluginMethod
    public void send(PluginCall call) {
        String phoneNumber = call.getString("phoneNumber");
        String message = call.getString("message");
        // Optional: user-selected SIM (subscriptionId). -1 or null = use system default SIM.
        Integer subscriptionId = call.getInt("subscriptionId", -1);

        if (phoneNumber == null || phoneNumber.isEmpty()) {
            call.reject("Phone number is required");
            return;
        }
        if (message == null || message.isEmpty()) {
            call.reject("Message is required");
            return;
        }

        // Check permission using direct Android API (not Capacitor's hasPermission which can be stale)
        boolean hasSmsPermission = androidx.core.content.ContextCompat.checkSelfPermission(
            getContext(), Manifest.permission.SEND_SMS
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED;
        
        android.util.Log.d("DirectSms", "send: SEND_SMS permission=" + hasSmsPermission + 
            " (Capacitor=" + hasPermission("sms") + ")");
        
        if (!hasSmsPermission) {
            android.util.Log.w("DirectSms", "SMS permission not granted — returning permission_needed");
            // Don't request permission from send() — let JS side handle it
            // This avoids the call.reject() issue when permission is denied
            JSObject result = new JSObject();
            result.put("success", false);
            result.put("status", "permission_needed");
            result.put("errorCode", -20);
            result.put("errorReason", "permission_needed");
            result.put("error", "SMS permission not granted. Please grant permission in app settings.");
            call.resolve(result);
            return;
        }

        sendSmsDirectly(call, phoneNumber, message, subscriptionId);
    }

    /**
     * List active SIM cards available on the device.
     * Requires READ_PHONE_STATE permission (dangerous). If not granted,
     * returns an empty array and `granted: false` so JS can prompt.
     */
    @PluginMethod
    public void listSims(PluginCall call) {
        JSObject result = new JSObject();
        JSArray sims = new JSArray();

        boolean hasPhoneState = androidx.core.content.ContextCompat.checkSelfPermission(
            getContext(), Manifest.permission.READ_PHONE_STATE
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED;

        result.put("granted", hasPhoneState);

        if (!hasPhoneState) {
            result.put("sims", sims);
            call.resolve(result);
            return;
        }

        try {
            SubscriptionManager sm = (SubscriptionManager) getContext()
                .getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE);
            if (sm != null) {
                List<SubscriptionInfo> subs = sm.getActiveSubscriptionInfoList();
                if (subs != null) {
                    for (SubscriptionInfo s : subs) {
                        JSObject simObj = new JSObject();
                        simObj.put("subscriptionId", s.getSubscriptionId());
                        simObj.put("slotIndex", s.getSimSlotIndex());
                        CharSequence carrier = s.getCarrierName();
                        CharSequence display = s.getDisplayName();
                        simObj.put("carrierName", carrier != null ? carrier.toString() : "");
                        simObj.put("displayName", display != null ? display.toString() : "");
                        // Phone number may be blank on newer Android builds (privacy)
                        String phone = null;
                        try { phone = s.getNumber(); } catch (Exception ignore) {}
                        simObj.put("phoneNumber", phone != null ? phone : "");
                        simObj.put("mcc", s.getMcc());
                        simObj.put("mnc", s.getMnc());
                        sims.put(simObj);
                    }
                }
            }
            // Also report the system default SMS subscriptionId so JS can highlight it
            int defaultSmsSub = -1;
            try {
                defaultSmsSub = SubscriptionManager.getDefaultSmsSubscriptionId();
            } catch (Exception ignore) {}
            result.put("defaultSmsSubscriptionId", defaultSmsSub);
        } catch (SecurityException e) {
            android.util.Log.w("DirectSms", "listSims: permission revoked mid-call", e);
            result.put("granted", false);
        } catch (Exception e) {
            android.util.Log.e("DirectSms", "listSims failed", e);
        }

        result.put("sims", sims);
        call.resolve(result);
    }

    /**
     * Request READ_PHONE_STATE permission (required to enumerate SIMs).
     */
    @PluginMethod
    public void requestPhonePermission(PluginCall call) {
        boolean granted = androidx.core.content.ContextCompat.checkSelfPermission(
            getContext(), Manifest.permission.READ_PHONE_STATE
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED;

        if (granted) {
            JSObject result = new JSObject();
            result.put("granted", true);
            call.resolve(result);
        } else {
            requestPermissionForAlias("phone", call, "phonePermissionCallback");
        }
    }

    @com.getcapacitor.annotation.PermissionCallback
    private void phonePermissionCallback(PluginCall call) {
        boolean granted = androidx.core.content.ContextCompat.checkSelfPermission(
            getContext(), Manifest.permission.READ_PHONE_STATE
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED;
        JSObject result = new JSObject();
        result.put("granted", granted);
        if (!granted && getActivity() != null) {
            result.put("permanentlyDenied", !getActivity().shouldShowRequestPermissionRationale(Manifest.permission.READ_PHONE_STATE));
        }
        call.resolve(result);
    }

    @PluginMethod
    public void checkPermission(PluginCall call) {
        JSObject result = new JSObject();
        // Use direct Android API instead of Capacitor's hasPermission() which can be unreliable
        boolean granted = androidx.core.content.ContextCompat.checkSelfPermission(
            getContext(), Manifest.permission.SEND_SMS
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED;
        
        android.util.Log.d("DirectSms", "checkPermission: SEND_SMS granted=" + granted + 
            " (Capacitor hasPermission=" + hasPermission("sms") + ")");
        
        result.put("granted", granted);
        if (!granted && getActivity() != null) {
            result.put("canRequest", getActivity().shouldShowRequestPermissionRationale(Manifest.permission.SEND_SMS));
        }
        call.resolve(result);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        boolean granted = androidx.core.content.ContextCompat.checkSelfPermission(
            getContext(), Manifest.permission.SEND_SMS
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED;
        
        if (granted) {
            JSObject result = new JSObject();
            result.put("granted", true);
            call.resolve(result);
        } else {
            permissionRequestInFlight = true;
            requestAllPermissions(call, "smsPermissionCallback");
        }
    }

    /**
     * Opens the app's Android Settings page where the user can manually enable permissions.
     * Essential for when the user has permanently denied SMS permission ("Don't ask again").
     */
    @PluginMethod
    public void openSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            Uri uri = Uri.fromParts("package", getContext().getPackageName(), null);
            intent.setData(uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject result = new JSObject();
            result.put("opened", true);
            call.resolve(result);
        } catch (Exception e) {
            call.reject("Failed to open settings: " + e.getMessage());
        }
    }

    @com.getcapacitor.annotation.PermissionCallback
    private void smsPermissionCallback(PluginCall call) {
        permissionRequestInFlight = false;
        // Use direct Android API for permission check (more reliable than Capacitor's)
        boolean granted = androidx.core.content.ContextCompat.checkSelfPermission(
            getContext(), Manifest.permission.SEND_SMS
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED;
        
        android.util.Log.d("DirectSms", "smsPermissionCallback: granted=" + granted);
        
        JSObject result = new JSObject();
        if (granted) {
            // Permission was granted — if this was a send() call, proceed with sending
            String phoneNumber = call.getString("phoneNumber");
            String message = call.getString("message");
            if (phoneNumber != null && message != null) {
                Integer subId = call.getInt("subscriptionId", -1);
                sendSmsDirectly(call, phoneNumber, message, subId);
                return;
            }
            result.put("granted", true);
        } else {
            // Permission denied — resolve (don't reject) so JS can handle gracefully
            result.put("granted", false);
            result.put("permanentlyDenied", !getActivity().shouldShowRequestPermissionRationale(Manifest.permission.SEND_SMS));
        }
        call.resolve(result);
    }

    /**
     * Resolve an SmsManager honoring an optional user-selected subscriptionId.
     * subId < 0 means "use system default".
     */
    private static SmsManager getSmsManagerForSub(Context context, Integer subId) {
        if (subId != null && subId >= 0) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    SmsManager base = context.getSystemService(SmsManager.class);
                    if (base != null) return base.createForSubscriptionId(subId);
                }
                return SmsManager.getSmsManagerForSubscriptionId(subId);
            } catch (Exception e) {
                android.util.Log.w("DirectSms", "getSmsManagerForSub failed for subId=" + subId + ", falling back to default", e);
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            SmsManager base = context.getSystemService(SmsManager.class);
            if (base != null) return base;
        }
        return SmsManager.getDefault();
    }

    private String getErrorReason(int resultCode) {
        switch (resultCode) {
            case android.app.Activity.RESULT_OK:
                return "sent";
            case SmsManager.RESULT_ERROR_GENERIC_FAILURE:
                return "generic_failure";
            case SmsManager.RESULT_ERROR_NO_SERVICE:
                return "no_service";
            case SmsManager.RESULT_ERROR_NULL_PDU:
                return "null_pdu";
            case SmsManager.RESULT_ERROR_RADIO_OFF:
                return "radio_off";
            default:
                return "unknown_error_" + resultCode;
        }
    }

    private void sendSmsDirectly(PluginCall call, String phoneNumber, String message, Integer subscriptionId) {
        try {
            Context context = getContext();
            SmsManager smsManager = getSmsManagerForSub(context, subscriptionId);

            // Always use divideMessage for proper SMS segmentation
            // Handles GSM-7 (160 chars) vs UCS-2/Unicode (70 chars) automatically
            java.util.ArrayList<String> parts = smsManager.divideMessage(message);
            final int totalParts = parts.size();

            android.util.Log.d("DirectSms", "Sending SMS: " + totalParts + " part(s), total length: " + message.length() + " chars");

            // Record when we submitted — used by the sent-DB fallback query if sentIntent never fires.
            final long sendStartMs = System.currentTimeMillis();
            // Unique intent action base per send to avoid receiver collisions
            final int reqId = ++requestCounter;
            final boolean[] resolved = { false };

            if (totalParts > 1) {
                // ── MULTIPART: Track ALL parts, only resolve when all are confirmed ──
                final int[] partResults = new int[totalParts]; // 0=pending, 1=ok, -1=fail
                final String[] partErrors = new String[totalParts];

                java.util.ArrayList<PendingIntent> sentIntents = new java.util.ArrayList<>();
                for (int i = 0; i < totalParts; i++) {
                    final int partIndex = i;
                    String action = SMS_SENT + reqId + "_part" + i;
                    Intent intent = new Intent(action);
                    PendingIntent pi = PendingIntent.getBroadcast(
                        context, reqId * 100 + i, intent,
                        PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
                    );
                    sentIntents.add(pi);

                    BroadcastReceiver partReceiver = new BroadcastReceiver() {
                        @Override
                        public void onReceive(Context ctx, Intent intent) {
                            int code = getResultCode();
                            if (code == android.app.Activity.RESULT_OK) {
                                partResults[partIndex] = 1;
                                android.util.Log.d("DirectSms", "Part " + (partIndex+1) + "/" + totalParts + " sent OK");
                            } else {
                                partResults[partIndex] = -1;
                                partErrors[partIndex] = getErrorReason(code);
                                android.util.Log.w("DirectSms", "Part " + (partIndex+1) + "/" + totalParts + " FAILED: " + getErrorReason(code));
                            }
                            try { ctx.unregisterReceiver(this); } catch (Exception e) { /* ignore */ }

                            // Check if all parts are resolved
                            boolean allDone = true;
                            int okCount = 0, failCount = 0;
                            for (int r : partResults) {
                                if (r == 0) { allDone = false; break; }
                                if (r == 1) okCount++;
                                if (r == -1) failCount++;
                            }

                            if (allDone && !resolved[0]) {
                                resolved[0] = true;
                                JSObject result = new JSObject();
                                if (failCount == 0) {
                                    result.put("success", true);
                                    result.put("status", "sent");
                                    result.put("parts", totalParts);
                                } else {
                                    // Some parts failed — report partial failure
                                    result.put("success", false);
                                    result.put("status", "partial_failure");
                                    result.put("parts", totalParts);
                                    result.put("partsSent", okCount);
                                    result.put("partsFailed", failCount);
                                    result.put("errorCode", -2);
                                    result.put("errorReason", "multipart_partial_failure");
                                    // Collect first error detail
                                    for (String err : partErrors) {
                                        if (err != null) { result.put("error", err); break; }
                                    }
                                }
                                call.resolve(result);
                            }
                        }
                    };

                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        context.registerReceiver(partReceiver, new IntentFilter(action), Context.RECEIVER_NOT_EXPORTED);
                    } else {
                        context.registerReceiver(partReceiver, new IntentFilter(action));
                    }
                }

                // Timeout for multipart — shorter timeout with sent-DB fallback
                int multipartTimeout = SEND_TIMEOUT_MS + (totalParts * 2000);
                new Handler(Looper.getMainLooper()).postDelayed(() -> {
                    if (!resolved[0]) {
                        resolved[0] = true;
                        int okCount = 0, pendingCount = 0;
                        for (int r : partResults) {
                            if (r == 1) okCount++;
                            if (r == 0) pendingCount++;
                        }
                        JSObject result = new JSObject();
                        if (okCount > 0 && okCount == totalParts) {
                            result.put("success", true);
                            result.put("status", "sent");
                        } else if (pendingCount > 0 && wasSmsActuallySent(context, phoneNumber, message, sendStartMs)) {
                            // IMS / Wi-Fi Calling quirk fallback — sentIntent didn't fire but SMS is in sent DB
                            result.put("success", true);
                            result.put("status", "sent_ims_verified");
                            result.put("imsQuirkFallback", true);
                            android.util.Log.d("DirectSms", "Multipart send_timeout but verified via sms/sent DB — treating as success");
                        } else {
                            result.put("success", false);
                            result.put("status", "timeout");
                            result.put("errorCode", -1);
                            result.put("errorReason", "multipart_timeout");
                            result.put("error", okCount + "/" + totalParts + " parts confirmed, " + pendingCount + " timed out");
                        }
                        result.put("parts", totalParts);
                        result.put("partsSent", okCount);
                        call.resolve(result);
                    }
                }, multipartTimeout);

                android.util.Log.d("DirectSms", "Sending multipart SMS: " + totalParts + " parts, tracking ALL parts");
                smsManager.sendMultipartTextMessage(phoneNumber, null, parts, sentIntents, null);

            } else {
                // ── SINGLE PART: Simple tracking ──
                String intentAction = SMS_SENT + reqId;
                Intent sentIntent = new Intent(intentAction);
                PendingIntent sentPI = PendingIntent.getBroadcast(
                    context, reqId, sentIntent,
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
                );

                BroadcastReceiver sentReceiver = new BroadcastReceiver() {
                    @Override
                    public void onReceive(Context ctx, Intent intent) {
                        if (resolved[0]) return;
                        resolved[0] = true;
                        JSObject result = new JSObject();
                        int code = getResultCode();
                        if (code == android.app.Activity.RESULT_OK) {
                            result.put("success", true);
                            result.put("status", "sent");
                        } else {
                            result.put("success", false);
                            result.put("status", "failed");
                            result.put("errorCode", code);
                            result.put("errorReason", getErrorReason(code));
                        }
                        result.put("parts", 1);
                        call.resolve(result);
                        try { ctx.unregisterReceiver(this); } catch (Exception e) { /* ignore */ }
                    }
                };

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    context.registerReceiver(sentReceiver, new IntentFilter(intentAction), Context.RECEIVER_NOT_EXPORTED);
                } else {
                    context.registerReceiver(sentReceiver, new IntentFilter(intentAction));
                }

                new Handler(Looper.getMainLooper()).postDelayed(() -> {
                    if (!resolved[0]) {
                        resolved[0] = true;
                        JSObject result = new JSObject();
                        // ── IMS / Wi-Fi Calling fallback ──
                        // On some carriers (notably T-Mobile Wi-Fi Calling) the sentIntent broadcast
                        // never fires even though the SMS was successfully sent via IMS. Before
                        // declaring a timeout, verify via the system SMS sent log.
                        if (wasSmsActuallySent(context, phoneNumber, message, sendStartMs)) {
                            result.put("success", true);
                            result.put("status", "sent_ims_verified");
                            result.put("imsQuirkFallback", true);
                            android.util.Log.d("DirectSms", "Single-part send_timeout but verified via sms/sent DB — treating as success");
                        } else {
                            result.put("success", false);
                            result.put("status", "timeout");
                            result.put("errorCode", -1);
                            result.put("errorReason", "send_timeout");
                        }
                        result.put("parts", 1);
                        call.resolve(result);
                        try { context.unregisterReceiver(sentReceiver); } catch (Exception e) { /* ignore */ }
                    }
                }, SEND_TIMEOUT_MS);

                smsManager.sendTextMessage(phoneNumber, null, message, sentPI, null);
            }

        } catch (SecurityException e) {
            // Permission was revoked or never granted
            JSObject result = new JSObject();
            result.put("success", false);
            result.put("status", "exception");
            result.put("errorCode", -10);
            result.put("error", "SMS permission denied by Android. Go to Settings > Apps > Nomadly SMS > Permissions > enable SMS.");
            result.put("errorReason", "permission_denied");
            call.resolve(result);
        } catch (IllegalArgumentException e) {
            // Invalid phone number or message format
            JSObject result = new JSObject();
            result.put("success", false);
            result.put("status", "exception");
            result.put("errorCode", -11);
            result.put("error", "Invalid input: " + e.getMessage());
            result.put("errorReason", "invalid_input");
            call.resolve(result);
        } catch (Exception e) {
            // Generic exception - return full details
            JSObject result = new JSObject();
            result.put("success", false);
            result.put("status", "exception");
            result.put("errorCode", -12);
            String errMsg = e.getMessage();
            if (errMsg == null || errMsg.isEmpty()) {
                errMsg = e.getClass().getName() + " (no message)";
            }
            result.put("error", errMsg);
            result.put("errorReason", "send_exception");
            result.put("exceptionType", e.getClass().getSimpleName());
            call.resolve(result);
        }
    }

    /**
     * Start background SMS sending service (replicates React Native MyTaskService)
     * @param call - expects: campaignId, campaignName, contacts (JSONArray), content (JSONArray), gapTimeMs
     */
    @PluginMethod
    public void startBackgroundSending(PluginCall call) {
        try {
            String campaignId = call.getString("campaignId", "");
            String campaignName = call.getString("campaignName", "SMS Campaign");
            String contactsJson = call.getString("contacts", "[]");
            String contentJson = call.getString("content", "[]");
            int gapTimeMs = call.getInt("gapTimeMs", 5000);
            int startIndex = call.getInt("startIndex", 0);
            // Optional: SIM selection. Either a single subscriptionId, or an array
            // `subscriptionIds` to rotate across (auto-rotate mode).
            String subscriptionIdsJson = call.getString("subscriptionIds", "[]");
            int singleSubscriptionId = call.getInt("subscriptionId", -1);
            
            // Validate inputs
            JSONArray contacts = new JSONArray(contactsJson);
            JSONArray content = new JSONArray(contentJson);
            
            if (contacts.length() == 0 || content.length() == 0) {
                call.reject("Contacts and content are required");
                return;
            }
            
            // Save campaign data to SharedPreferences for service to read
            SharedPreferences prefs = getContext().getSharedPreferences("nomadly_sms_queue", Context.MODE_PRIVATE);
            prefs.edit()
                .putString("campaignId", campaignId)
                .putString("campaignName", campaignName)
                .putString("contacts", contactsJson)
                .putString("content", contentJson)
                .putString("subscriptionIds", subscriptionIdsJson)
                .putInt("subscriptionId", singleSubscriptionId)
                .putInt("gapTimeMs", gapTimeMs)
                .putInt("currentIndex", startIndex)
                .putInt("totalContacts", contacts.length())
                .putInt("sentCount", 0)
                .putInt("failedCount", 0)
                .putString("status", "sending")
                .apply();
            
            // Start foreground service
            Intent serviceIntent = new Intent(getContext(), SmsBackgroundService.class);
            serviceIntent.setAction("START");
            
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                getContext().startForegroundService(serviceIntent);
            } else {
                getContext().startService(serviceIntent);
            }
            
            android.util.Log.d("DirectSms", "Background service started for campaign: " + campaignName);
            
            JSObject result = new JSObject();
            result.put("success", true);
            result.put("message", "Background sending started");
            call.resolve(result);
            
        } catch (JSONException e) {
            call.reject("Invalid JSON data: " + e.getMessage());
        } catch (Exception e) {
            call.reject("Failed to start background service: " + e.getMessage());
        }
    }

    /**
     * Stop background SMS sending service
     */
    @PluginMethod
    public void stopBackgroundSending(PluginCall call) {
        try {
            Intent serviceIntent = new Intent(getContext(), SmsBackgroundService.class);
            serviceIntent.setAction("STOP");
            getContext().startService(serviceIntent);
            
            JSObject result = new JSObject();
            result.put("success", true);
            result.put("message", "Background sending stopped");
            call.resolve(result);
        } catch (Exception e) {
            call.reject("Failed to stop service: " + e.getMessage());
        }
    }

    /**
     * Pause background SMS sending
     */
    @PluginMethod
    public void pauseBackgroundSending(PluginCall call) {
        try {
            Intent serviceIntent = new Intent(getContext(), SmsBackgroundService.class);
            serviceIntent.setAction("PAUSE");
            getContext().startService(serviceIntent);
            
            JSObject result = new JSObject();
            result.put("success", true);
            result.put("message", "Background sending paused");
            call.resolve(result);
        } catch (Exception e) {
            call.reject("Failed to pause service: " + e.getMessage());
        }
    }

    /**
     * Get current background sending status
     */
    @PluginMethod
    public void getBackgroundStatus(PluginCall call) {
        try {
            SharedPreferences prefs = getContext().getSharedPreferences("nomadly_sms_queue", Context.MODE_PRIVATE);
            
            JSObject result = new JSObject();
            result.put("status", prefs.getString("status", "idle"));
            result.put("currentIndex", prefs.getInt("currentIndex", 0));
            result.put("sentCount", prefs.getInt("sentCount", 0));
            result.put("failedCount", prefs.getInt("failedCount", 0));
            result.put("totalContacts", prefs.getInt("totalContacts", 0));
            result.put("campaignId", prefs.getString("campaignId", ""));
            result.put("campaignName", prefs.getString("campaignName", ""));
            
            call.resolve(result);
        } catch (Exception e) {
            call.reject("Failed to get status: " + e.getMessage());
        }
    }

    // ---------- Phone gateway (BulkSMS backup) ----------
    /** Pairs this phone with the server using the admin's one-time code (/bulkphones pair). */
    @PluginMethod
    public void gatewayPair(PluginCall call) {
        String url = call.getString("url", ""), code = call.getString("code", ""), name = call.getString("name", "");
        new Thread(() -> {
            try {
                SharedPreferences p = GatewayService.prefs(getContext());
                p.edit().putString("url", url).remove("token").apply();
                org.json.JSONObject r = GatewayService.http(getContext(), "POST", "/api/bulk-gateway/register", new org.json.JSONObject().put("code", code).put("name", name), 20_000);
                p.edit().putString("token", r.getString("token")).putString("deviceId", r.getString("deviceId")).apply();
                JSObject out = new JSObject(); out.put("deviceId", r.getString("deviceId")); call.resolve(out);
            } catch (Exception e) { call.reject(String.valueOf(e.getMessage())); }
        }).start();
    }

    /** Saves the number of each SIM (Android often can't read eSIM numbers): { numbers: { "<subId>": "+1..." } }. */
    @PluginMethod
    public void gatewaySetNumbers(PluginCall call) {
        JSObject nums = call.getObject("numbers", new JSObject());
        GatewayService.prefs(getContext()).edit().putString("numbers", nums.toString()).apply();
        new Thread(() -> { try { GatewayService.heartbeat(getContext()); } catch (Exception ignore) {} }).start();
        call.resolve();
    }

    private boolean has(String perm) {
        return androidx.core.content.ContextCompat.checkSelfPermission(getContext(), perm) == android.content.pm.PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void gatewayStart(PluginCall call) {
        SharedPreferences p = GatewayService.prefs(getContext());
        if (p.getString("token", "").isEmpty()) { call.reject("Pair this phone first"); return; }
        if (!has(Manifest.permission.SEND_SMS) || !has(Manifest.permission.RECEIVE_SMS) || !has(Manifest.permission.READ_PHONE_STATE)) { requestAllPermissions(call, "gatewayPermCallback"); return; }
        startGateway(call);
    }

    @com.getcapacitor.annotation.PermissionCallback
    private void gatewayPermCallback(PluginCall call) {
        if (!has(Manifest.permission.SEND_SMS) || !has(Manifest.permission.RECEIVE_SMS) || !has(Manifest.permission.READ_PHONE_STATE)) { call.reject("SMS and phone permissions are needed for the gateway"); return; }
        startGateway(call);
    }

    private void startGateway(PluginCall call) {
        SharedPreferences p = GatewayService.prefs(getContext());
        p.edit().putBoolean("enabled", true).apply();
        GatewayService.start(getContext());
        call.resolve();
    }

    @PluginMethod
    public void gatewayStop(PluginCall call) {
        GatewayService.prefs(getContext()).edit().putBoolean("enabled", false).apply();
        getContext().stopService(new Intent(getContext(), GatewayService.class));
        call.resolve();
    }

    @PluginMethod
    public void gatewayStatus(PluginCall call) {
        SharedPreferences p = GatewayService.prefs(getContext());
        JSObject out = new JSObject();
        out.put("paired", !p.getString("token", "").isEmpty());
        out.put("deviceId", p.getString("deviceId", ""));
        out.put("url", p.getString("url", ""));
        out.put("enabled", p.getBoolean("enabled", false));
        out.put("running", GatewayService.isRunning());
        out.put("lastPollAt", GatewayService.lastPollAt());
        out.put("lastError", GatewayService.lastError());
        out.put("sent", GatewayService.sent());
        out.put("failed", GatewayService.failed());
        out.put("smsLimit", Settings.Global.getInt(getContext().getContentResolver(), "sms_outgoing_check_max_count", 30));
        android.os.PowerManager pm = (android.os.PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        out.put("batteryUnrestricted", Build.VERSION.SDK_INT < 23 || (pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName())));
        try { out.put("lines", new JSArray(GatewayService.lines(getContext()).toString())); } catch (Exception e) { out.put("lines", new JSArray()); }
        out.put("numbers", p.getString("numbers", "{}"));
        call.resolve(out);
    }

    /** Opens Android's "allow unrestricted battery" prompt so the gateway isn't frozen. */
    @PluginMethod
    public void gatewayBatteryPrompt(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 23) {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        }
        call.resolve();
    }
}
