# KittyTracker for iPhone

The SwiftUI app targets iOS 17 and later. It uses MapKit, Charts, Vision, PhotosPicker, Keychain, App Intents and optional APNs. It has no Apple account sign-in, background location collection or Find My polling.

## Getting started

Use the **/owner** page on your server to change the initial password. For immediate mobile use, save that page to your iPhone Home Screen. The web app can receive web push independently of the native app.

For a native build, open KittyTracker.xcodeproj in Xcode. Choose the KittyTracker target, a signing team and a unique bundle ID. Build and run on your own device. A CI check builds for a generic iPhone and packages an **unsigned** IPA as a short-lived GitHub Actions artifact. You cannot install that artifact directly on a stock phone. It includes no signing identity, provisioning profile, server credentials or real location records.

The checked-in project enables Push Notifications. Use a matching Apple App ID and signing profile with this capability. To run without native push on a team that lacks the entitlement, remove the capability and its aps-environment entry in your local signing configuration. In-app status and the web app remain available.

Enter just the HTTPS origin of your own server plus the owner password. The app stores a device-only session in Keychain. Logging out invalidates that session, including push registration. Native sessions expire in 180 days. Changing the dashboard password revokes all owner sessions.

## Use

- **Manage** edits the public profile and photo, contact details, finder instructions, home circle, lost status and alert rules.
- **Trail → Log** accepts a pin, decimal coordinate pair, destination link with coordinates, or a screenshot. Check the map against Find My. Set the original time under the item’s name, adjust the uncertainty radius and confirm before saving. Use a wider radius for an estimated address. A repeated timestamp is ignored.
- **Shortcuts** can pass an image to **Review a KittyTracker screenshot**. Combine it with Take Screenshot or use a shared image. Vision extracts text on the phone. The app presents a review and does not log automatically. Choosing an address for lookup sends the typed search to Apple Maps. The screenshot itself is never uploaded to the server by this flow.
- **Inbox** shows active alerts and finder messages. **Diary** lets you compose, manage the website feed and connect the cat’s dedicated X account. Web and X automation require separate opt-in.

## Native push setup

Use an APNs signing key on the server. Keep the .p8 file outside the repository and make it readable by the container’s node user. The sample Compose file expects it at /data/apns.p8. Set APNS_TEAM_ID, APNS_KEY_ID, APNS_BUNDLE_ID and APNS_KEY_FILE in the service environment, and recreate the same service with its existing volume. Set APNS_PRODUCTION=1 for distribution builds with a production push entitlement. The default is the development sandbox.

Open **Manage → Alerts & notifications** on the signed device and grant permission. Validate on a real phone before relying on notifications. Test both the foreground and locked-screen experience. The server never includes finder message text, private contact details or coordinates in a push notification.

## Reproduce the compile check

```sh
xcodebuild -project KittyTracker.xcodeproj -scheme KittyTracker \
  -destination 'generic/platform=iOS' -configuration Release \
  CODE_SIGNING_ALLOWED=NO build
```

An unsigned build checks compilation. It does not test signing, push delivery, OCR accuracy, App Shortcuts registration, X authorization or interactions on a real phone.
