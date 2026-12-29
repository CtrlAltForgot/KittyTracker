# KittyTracker

A private journal for one cat, a public finder page, and an optional diary written in his voice. One Docker container serves the website, owner dashboard, JSON API, SQLite storage and alert scheduler. The native iPhone app lives in [ios](ios/).

**An AirTag does not provide this server a live GPS feed.** [Find My shows the last location and timestamp](https://support.apple.com/guide/iphone/locate-an-item-ipha779f0c10/ios) when nearby devices report the tag. There is no supported polling connection here. Never provide your Apple password. The app cannot tell whether a collar is still on the cat, whether he moved between sightings or whether he is injured.

## For the owner

1. Read the random initial password in a private terminal on the Docker host. It is never printed in server logs.

   ```sh
   docker exec kittytracker cat /data/bootstrap.txt
   ```

2. Visit the site’s **/owner** page. In **Settings**, change the password first. This removes the bootstrap file and signs out all sessions. Sign back in with the new password. Enter a private home center, radius, time zone and alert thresholds.
3. Under **Public page**, supply the name, photo, identifying features and finder instructions. Phone and email are optional and public. Leave the contact field empty to use only the private form. Image uploads are resized and stripped of metadata. Check the background yourself.
4. To receive push alerts without a native build, open **/owner** in iPhone Safari, choose **Share → Add to Home Screen** and launch that icon. Sign in, open **Settings → Home Screen alerts**, allow notifications and send a test. Web push requires a supported browser and a secure origin. It works for the signed-in session, up to 14 days. Re-enable it after signing back in. [Apple’s Web Push documentation](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)
5. The **Inbox** has a downloadable QR that opens **/#found**. Test the printed code at its final size before putting it on a separate ID tag. Scanning an AirTag uses Apple’s own page. Finder messages are unverified, visible to the owner and removed after 30 days. A finder report never counts as a tracker fix.
6. Use **Map → Log sighting** for manual observations. Paste a coordinate pair or a full Apple Maps link containing the destination coordinates. Verify the pin and enter the observation time shown in Find My. A map center can differ from the tag. If only an approximate address is known, use a generous uncertainty radius. In the iOS app, choose **Trail → Log** for a map pin or screenshot review. The **History** tab in the web dashboard exports CSV.
7. **Lost mode** displays a finder notice and pauses publishing. Automatic entries must be deliberately re-enabled when he’s found. Use Find My directly to locate the AirTag. This journal is supplementary.

## How to read the map

- A point is inside or outside only if its entire estimated accuracy circle lies on that side of the home boundary. An overlap is uncertain.
- Time away starts at the first outside report and ends at the next inside report. An unobserved return is possible. On the web map, large gaps and implausible jumps break the dashed connectors.
- The default missing-update alert is 60 minutes after the latest observation. A 45-minute cluster alert needs at least three fresh readings outside, within 25 m of the cluster anchor and with accuracy of 40 m or better. A no-return alert needs a fresh outside report and defaults to 120 minutes. Missing reports suppress conclusions about movement.
- The scheduler checks every minute. It cannot request fresh AirTag readings. Re-submitting the same timestamp never extends an outing or resets the stale timer. See [engine.mjs](engine.mjs) for the rules.
- The dashboard analyzes up to 20,000 recent points. CSV includes all retained observations. Delete incorrect points in the web history. Street tiles are opt-in and send approximate map areas to OpenStreetMap. Apple Maps searches use Apple services.

## One-container setup

Use a current Docker engine and Compose. The default port is bound to the Docker host’s loopback interface. Set environment variables in a private local .env file when deploying to a tunnel. Do not commit it.

```sh
cp .env.example .env
docker compose up -d --build
docker compose ps
```

For a local smoke test, use [localhost](http://localhost:8080/). For an existing host-network Cloudflare connector, set PUBLIC_URL to the public HTTPS origin without a path and set HOST_PORT to an unused local port. Keep LISTEN_IP at 127.0.0.1. Only enable TRUST_CLOUDFLARE=1 if the origin is reachable through the trusted proxy. [Publish the hostname through the existing tunnel](https://developers.cloudflare.com/tunnel/get-started/) pointing to the matching loopback HTTP service. No separate tunnel container is required. Exclude private API traffic from any custom caching or request-body logging rules.

On Unraid a Compose Manager stack can use the supplied compose.yaml. For a remote build, replace the local build context with the full public Git HTTPS URL followed by a hash sign and the reviewed 40-character commit SHA. Preserve the project name and volume during upgrades. The service uses Docker’s built-in bridge, automatic restart policy and a non-root user. Health checks use /health.

The named volume mounted at /data stores the SQLite database, login material, provider tokens and notification keys. File permissions restrict access. They do not encrypt the volume. Keep backups encrypted and private. Stop the container before copying the whole volume for a consistent backup, then start it again. Never remove the data volume during an upgrade. To recover a forgotten password, run `docker exec kittytracker node server.mjs reset-password` on the host, then read the bootstrap file again. This revokes previously issued owner sessions.

## Optional location input

**Collar history adapter** · [Private setup and limitations](COLLAR.md). A separate local command can copy one AirTag's existing sightings from authorized Find My Tracker SQLite history. It defaults to off and needs no Apple credentials. It cannot retrieve sightings from Apple.

**Settings → Generate input key** creates a write-only secret. It can add arbitrary observations that affect alerts and publishing. Give it only to a trusted source, and rotate it if exposed. An iPhone Shortcut can accept a shared destination, extract its latitude and longitude, prompt for the original observation time and accuracy, and send JSON with **Get Contents of URL**. Verify that the shared pin represents the item. Do not use the phone’s current location as the cat’s position.

An authorized GPS tracker or adapter can use this same contract without another KittyTracker container. No particular vendor integration is assumed. POST to /api/ingest with Content-Type application/json and Authorization Bearer followed by the input key. Send one object or a points array of up to 1,000 objects. The time must be Unix milliseconds within the past year. These illustrative values are synthetic.

```json
{"lat": 0.01234, "lon": 0.05678, "accuracy": 35, "at": 1790000000000}
```

## Optional X account

Create a dedicated cat account and configure an X developer web app for OAuth 2.0 user authorization with read and write permission. Register your public HTTPS origin plus **/api/x/callback** exactly. In **Diary & X** enter the OAuth client ID and client secret, authorize the cat’s account, then confirm the connected username. Never enter your X password into KittyTracker. See [X OAuth](https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code), [automation labels](https://help.x.com/en/using-x/automated-account-labels) and [API charges](https://docs.x.com/x-api/getting-started/pricing).

Website automation and cross-posting are separate switches. Defaults are off. A qualifying outing needs home, at least two outside fixes, and home again without major gaps. Automatic jokes use fixed templates based on the pattern, omit coordinates and are held at least 30 minutes. Publication also requires a fresh home report, with a limit of three per rolling day at least an hour apart. A stale threshold shorter than the delay requires a later fresh home sighting. Previous outings are not backfilled when enabling automation.

The site refreshes its own diary every minute and links posts that were cross-posted successfully. It does not import unrelated tweets. Check X before retrying an uncertain delivery. Removing a site entry leaves the X copy alone. Disconnecting forgets local credentials. Revoke the grant in X as well to fully remove access.

## Development

Use Node 24 and run `npm ci`, `npm test`, then `npm start`. Tests use temporary storage and mocked X and push providers. GitHub Actions checks the server and compiles the iPhone target without an Apple signing identity. The unsigned archive must be signed for a real device. Do not upload Apple keys or production data to this repository.
