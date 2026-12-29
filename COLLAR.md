# Private collar history

This experimental adapter reads observations already saved in an owner-authorized [Find My Tracker database](https://github.com/najm101/find-my-tracker). It cannot get locations from Apple by itself. It runs separately from the website, starts only on explicit invocation and does not require another container. The default image starts only KittyTracker.

## What it trusts

The source must already have a local SQLite history with the upstream [beacons](https://github.com/najm101/find-my-tracker/blob/main/server/src/find_my_tracker/features/beacons/models.py) and [locations](https://github.com/najm101/find-my-tracker/blob/main/server/src/find_my_tracker/features/locations/models.py) schema. For tests, use synthetic records. The adapter reads tag identity and raw sightings only. It never requests a refresh, accepts an Apple login, or opens a new network listener.

The private worker needs file access to that source. A process with access to the full file could read other data in it. Keep the file, parent directory, key and receipts inaccessible to the website user. Use a separate restricted identity on the source side. Never mount Apple account data where the public service can read it. If using the host, restrict the KittyTracker port to loopback. Use a trusted direct connection within the same network namespace. No Cloudflare route is needed.

This adapter does not make an unofficial upstream Apple login safe. The source can miss reports, especially near the owner. A stale location cannot establish that a cat stopped moving.

## Local preview

Use Node 24. Choose a private working directory outside the repository with mode 0700. Put a file named `collar.json` in it with mode 0600. These values are examples.

```json
{
  "database": "/private/example.sqlite",
  "label": "Collar",
  "since": "2026-12-27T18:00:00.000Z"
}
```

Set the exact displayed label and earliest wanted UTC observation time. The window is capped at seven days. Choose a time after the tag was assigned to the cat. Run the preview before enabling writes.

```sh
node collar.mjs preview /private/kitty-bridge
```

Preview returns counts and a local item fingerprint. It makes no network requests. Verify the selected label in the source and add the returned fingerprint to the configuration as `pin`. The fingerprint changes if the underlying identifier or pairing time changes. A missing, disabled, ambiguous, renamed or replaced item stops the worker. Only the upstream type `airtag` qualifies. Some accessories may be classified as AirTags by the source, so verify the item yourself.

## Copying observations

When ready, store the existing KittyTracker write-only input key in `input.key` with mode 0600 in the same private directory. Leave automatic posts, public statistics and push alerts off while testing. A real import invokes the normal dashboard rules.

```sh
node collar.mjs once /private/kitty-bridge
```

The worker sends only latitude, longitude, reported accuracy and original observation time to the existing loopback intake. Use the local KittyTracker port in `PORT` if different from 8080. Confirm the observations in private History. The source's map paths, guessed stays, labels and device identifiers are never forwarded. Raw sightings may still include outliers. Check the map before enabling automation.

To keep the local copy current, run the same command with `watch` in place of `once`. It checks the saved history every minute. Only one worker should use a directory at a time. Stop with Ctrl-C. Errors stop the worker. Review the cause before restarting. Rotate the input key to revoke access.

`receipt.json` contains a fingerprint and acknowledged timestamps. Keep it private and preserve it across restarts. It suppresses replay after a local deletion and still admits late reports. A lost receipt can cause deleted observations to return. The server ignores duplicate timestamps. An initial batch over 1,000 entries stops before sending. Shorten the window and preview again. Rows missing accuracy or containing invalid coordinates are skipped. The private website and X settings remain under owner control.

## Verification

`node test/collar.test.mjs` exercises a disposable database with synthetic AirTags and a phone, and sends test requests through the KittyTracker handler in memory. It requires no Apple Account, real tracking data or live website.
