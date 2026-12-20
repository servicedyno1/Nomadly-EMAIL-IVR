# Nomadly Gateway (Android)
Separate app that turns a phone into a BulkSMS sender for the Nomadly server (Spenza backup). No login: the phone registers
itself with a fixed ID (GW-<MODEL>-<6 chars from Android ID>) and waits until an admin runs `/bulkphones approve GW-…`.

Build (aarch64 host needs the static aapt2 from lzhiyong/android-sdk-tools):
```
cd gateway-app && echo "sdk.dir=/opt/android/sdk" > local.properties
ANDROID_HOME=/opt/android/sdk /opt/gradle-8.7/bin/gradle assembleRelease -Pandroid.aapt2FromMavenOverride=/opt/android/arm/build-tools/aapt2 [-PgatewayServer=https://…]
cp app/build/outputs/apk/release/app-release.apk ../static/nomadly-gateway.apk
```
Download link: `<SELF_URL>/sms-app/gateway.apk` (admin: `/bulkphones app`). Bump `versionCode` for updates; signed with gateway.keystore (keep it — updates must use the same key).

After each build also update `static/nomadly-gateway.json` (`versionCode`, `versionName`, `certChecksum` = URL-safe base64 SHA-256 of the signing cert):
phones that were set up with the QR code (managed) update themselves silently on their next heartbeat.
