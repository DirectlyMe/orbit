# Orbit Mobile updates

Pair with Orbit Home, then choose **Settings → Mobile → Enable controls** on the Mac. Confirm the native dialog to allow the paired phone to use [session controls](mobile-controls.md), [search and session details](mobile-explore.md) and background updates. Access is saved inside the encrypted pairing. Existing pairings and new pairings default to standard access. Single-session access stays limited to the original features.

On the iPhone, **Settings → Notifications & Live Activity** has two separate switches. Both start off.

* **Live Activity** shows working, needs input, and completed counts on the Lock Screen and Dynamic Island. A stopped or failed session shows a warning. Completed counts are sessions observed finishing since monitoring began and still idle. With local updates the activity reflects the last foreground refresh. After a minute without a refresh it asks the user to open Orbit. The system controls the lifetime of the activity.
* **Session alerts** ask the phone for notification permission. A newly observed request, failure or completion generates a generic alert. Tap it to unlock Orbit and open that card. If the card has since become unavailable, Orbit cannot open it. No title, folder, message, answer or command goes through Apple. Apple receives the destination token, an opaque card reference for an alert, and aggregate counts for Live Activity updates.

## Running a push-enabled build

The ordinary development build works without any push credentials. Apple Push Notification service (APNs) requires a push-enabled App ID for the iPhone target, a matching profile, and a separate APNs signing key. The Mac acts as the provider for this self-hosted setup. There is no Orbit account or shared provider service.

1. Build the staged iOS project with `ORBIT_PUSH_ENTITLEMENTS=Push.entitlements ORBIT_PUSH_FLAGS=ORBIT_APNS` and an appropriate signing team. The included entitlement is for development. Check the signed app's entitlements and match the provider environment to the signed build.
2. Configure the main Orbit process on the Mac with `ORBIT_APNS_KEY` pointing to a private, local P-256 APNs signing key file, `ORBIT_APNS_KEY_ID`, `ORBIT_APNS_TEAM`, and `ORBIT_APNS_ENV` set to `development` or `production`. Only use this with a key and Mac you control. Never bundle or distribute the provider key. Keep Orbit open and the Mac awake.
3. Open Orbit Home on the phone. Enable notifications or a Live Activity. The phone registers the corresponding token over the paired connection. After a Mac restart, reopen the phone app to register again.

The Mac samples eligible Home cards every five seconds while registered. The first sample establishes a baseline. Changes between samples can be missed. Background Live Activity counts refresh on changes and periodically, with a six-minute stale date. Apple can delay delivery. Registration is in memory and ends on unsubscribe, disabling controls, revocation, gateway exit or Mac app exit. Use **Revoke access** on the Mac if the phone is lost or forgotten offline. Already submitted notifications may still arrive.

## Verification

Check both the standard and push-enabled builds. Confirm no initial alert flood, no duplicate alerts for unchanged state, delivery after locking the phone, safe handling of a tap after archiving the session and no new updates after revocation. Test with an expired token, a different peer and an unavailable Mac. The host tests in `tests/main/mobile/alerts.test.ts` use a synthetic signing key and transport. A signed phone and live APNs credentials are required to verify background delivery.
