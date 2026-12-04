# Mottokar web

A browser version of Mottokar: a Flask backend that talks to Proton Link, and a React + TypeScript single-page app (Vite) in `frontend/`. The app is built into `static/`, which Flask serves. Python port of `src/providers/proton/*` and `src/providers/demo`.

## Deploy the frontend on Vercel

Set the Vercel project's **Root Directory** to `web/frontend` and use `npm run build` as the build command. Vite writes the Vercel build to `dist/`; regular builds continue writing to `web/static/` for Flask.

## Run

```bash
cd web
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
(cd frontend && npm install && npm run build)   # only after changing frontend/
.venv/bin/python app.py
```

Open http://127.0.0.1:5050. Choose **Demo car** to try a simulated S70 (demo PIN 1234), or **Proton Link 2.0** to sign in with your Proton Link mobile number and password. For frontend work, `npm run dev` in `frontend/` serves on :5173 and proxies `/api` to Flask. Set `BACKEND_SERVER` to change the Vite development proxy target; it defaults to `http://127.0.0.1:5050`.

On macOS's system Python, urllib3 prints a `NotOpenSSLWarning` about LibreSSL. It's harmless: TLS verification still works.

`MOTTOKAR_PORT` changes the port. The server binds to `127.0.0.1` only. Don't expose it to a network: whoever can reach it can unlock and start your car.

## Public access (Cloudflare quick tunnel)

```bash
MOTTOKAR_PUBLIC=1 .venv/bin/python app.py
cloudflared tunnel --no-autoupdate --protocol http2 --url http://127.0.0.1:5050
```

cloudflared prints a random `https://….trycloudflare.com` URL, which changes every time it restarts. `--protocol http2` is needed on networks that block QUIC (UDP).

- **Passcode gate:** in public mode, every API request to a tunnel host first needs the **access passcode**. The passcode screen appears automatically.
  - On first start the server generates a passcode and writes it to `instance/passcode.txt` (mode 0600). Set `MOTTOKAR_PASSCODE` to choose your own; changing it locks out every browser.
  - A browser that passes the gate gets a 30-day cookie that is Secure, HttpOnly and SameSite=Strict. "Lock this browser" in the account menu revokes it.
  - Five wrong passcodes per IP in 15 minutes, or 30 from all IPs, lock the gate. Proton sign-in attempts are limited the same way.
- **Unchanged on this computer:** requests to `127.0.0.1` or `localhost` skip the gate.
- **Other hosts:** only `*.trycloudflare.com` is accepted (`MOTTOKAR_PUBLIC_HOSTS` changes this), and POST requests must come from that same `https://` origin.
- **Cloudflare can read the traffic.** TLS ends at Cloudflare's edge, so Cloudflare can see it, including your Proton password when you sign in through the tunnel. For a stable hostname with Cloudflare's own login in front, use a named tunnel with Cloudflare Access.
- **The server is Flask's built-in one,** which is fine for personal use behind the tunnel.
- **State directory:** sessions, gate tokens and caches go in `instance/`. Set `MOTTOKAR_INSTANCE_DIR` to move them; on Vercel (`VERCEL` set) the default is `/tmp/mottokar`, because the deployment is read-only there. Files in `/tmp` are lost whenever the function restarts.
- **Serverless hosts (Vercel):** set `MOTTOKAR_SECRET_KEY` (e.g. `python3 -c "import secrets; print(secrets.token_urlsafe(32))"`) and `MOTTOKAR_PASSCODE`. With the secret set, nothing about sign-in lives on the server's disk:
  - The session record, Proton tokens included, is stored in the `mk_sid` cookie, encrypted with AES-256-GCM. When tokens are refreshed, the next response carries an updated cookie.
  - Gate cookies are signed with an expiry, and they're tied to the passcode.
  - Changing the secret signs out every browser. Changing the passcode locks every browser out of the gate.
  - Sign out and "Lock this browser" only delete the cookie in that browser. A copied cookie stays valid until it expires or the secret changes.

## Push notifications (FCM)

New inbox messages can be pushed to the installed app or a desktop browser, even while it's closed. The server checks the inbox only when `/cron/notify` is called, so an external scheduler has to call it every few minutes. Vercel's own cron can't run that often.

**Setup**

1. In a Firebase project:
   - Create a Firestore database (Native mode). Set its security rules to `allow read, write: if false;`, because only the server uses it.
   - Add a Web app.
   - Generate a Web Push key pair (Cloud Messaging → Web Push certificates).
   - Download a service account key (Service accounts → Generate new private key).
2. Set these on the backend:

   | Variable | Value |
   |---|---|
   | `FIREBASE_SERVICE_ACCOUNT` | The service account JSON, raw or base64-encoded |
   | `FIREBASE_WEB_CONFIG` | The web app config as JSON: `{"apiKey":…,"projectId":…,"messagingSenderId":…,"appId":…}` |
   | `FIREBASE_VAPID_KEY` | The Web Push public key |
   | `MOTTOKAR_CRON_SECRET` | A random string; the scheduler sends it |
   | `MOTTOKAR_SECRET_KEY` | Required: the stored Proton tokens are sealed with it |

3. Have a scheduler call the endpoint every 2–5 minutes. GET or POST both work:

   ```bash
   curl -fsS -H "Authorization: Bearer $MOTTOKAR_CRON_SECRET" https://<host>/cron/notify
   ```

   `?key=<secret>` works too, for schedulers that can't set headers. The host must be one the server answers to (see `MOTTOKAR_PUBLIC_HOSTS`); on Vercel, the frontend forwards `/cron/*` like `/api/*`. The reply counts what was checked, sent, deferred and expired.

4. To test, send a message of your own to every subscribed device. Test messages aren't recorded as sent, so you can send the same one again:

   ```bash
   curl -fsS -H "Authorization: Bearer $MOTTOKAR_CRON_SECRET" \
     "https://<host>/cron/send?title=Hello&body=Test%20from%20cron"
   ```

   A JSON body (`{"title": …, "body": …, "url": "/#/inbox"}`) works too. `url` is where tapping the notification opens, and must be a path in this app.

**How it works**

- **Turning it on:** in the account menu, choose "Turn on notifications". The browser's FCM token and a copy of the Proton session are stored in Firestore, under a hash of the account. The session copy is sealed with `MOTTOKAR_SECRET_KEY`, like the cookie.
- **Shared tokens:** the cron reads the inbox with that session. Whoever refreshes the Proton tokens, the cron or the browser's server, stores the result, and the other side adopts it when its own token stops working.
- **No repeats:**
  - Each message is claimed by creating `subscribers/<account>/sent/<id>` before it's pushed. That creation is atomic, so overlapping cron runs can't both send one message.
  - The first check after subscribing only records what's already in the inbox.
  - Messages that are already read, or older than the subscription, are never pushed.
  - A push that fails after its claim is not retried.
- **Expired session:** if the Proton session expires, the devices get one "notifications paused" message and polling stops. Signing in again in a browser that had notifications on subscribes again by itself.
- **Turning it off:** signing out, "Lock this browser", or "Turn off notifications" removes that browser's device. FCM tokens that FCM reports as gone are deleted.
- **Work per run:** each run stops starting new accounts after about 8 s. The rest go first on the next run.
- **iPhone:** web push needs iOS 16.4 or later, and only works in the app added to the Home Screen, not in Safari.
- **What Google sees:** the message title and text pass through Google's FCM servers.

## Install on iPhone (PWA)

1. Open the tunnel URL in **Safari**, enter the passcode and sign in.
2. Tap **Share**, then **Add to Home Screen**. Mottokar opens full screen with its own icon.
3. The installed app keeps its own cookies, separate from Safari's, so enter the passcode and sign in once more inside it.

- **Offline:** the service worker (`sw.js`) caches only the app's own files, so the app opens offline. Car data, sign-in and commands (`/api/*`) always go to the server.
- **Quick tunnel URLs change on every restart.** Each new URL is a new app as far as iOS is concerned, so you would reinstall it. A named tunnel on your own domain avoids this.
- **Icons:** they are generated by `tools/make_icons.py` (dev-only, needs Pillow).

## Deep links and Siri

- `#/do/unlock`, `#/do/lock`, `#/do/horn_lights` and `#/do/windows_close` open a page with a single button for that command. Opening a link sends nothing; the command goes out only after the usual hold.
- The links aren't shown in the app. Use your server's address followed by the path, e.g. `https://<your-tunnel>.trycloudflare.com/#/do/unlock` (or `http://127.0.0.1:5050/#/do/unlock` on this computer).
- **Siri:** make a Shortcut whose only action is **Open URLs**, pointing at the Unlock link, and name it "Unlock my car". Saying "Hey Siri, unlock my car" opens the page; you then hold the button.
- **Safari, not the installed app:** iOS opens Shortcut links in Safari, so sign in there too.
- **No hands-free unlock:** this app doesn't offer it; the hold is always required.

## The app

- **Tabs:** Overview, Controls, Climate, Health, Location. The inbox is behind the bell, and sign-out is in the account menu.
- **Commands:** every command needs a **3-second press-and-hold** (mouse, touch, or holding Space/Enter). Letting go early sends nothing.
- **Toggle buttons:** a single button switches between Lock/Unlock, Open/Close windows, Start/Stop engine and Climate on/off. Its wording and dot follow the car's state: green means secure, yellow means unlocked or open. After a command that was only queued (not confirmed by the car), the state shows as unknown until you refresh.
- **Only supported buttons are shown,** based on the car's capability list. For an S70, that means no Lock trunk, Sunroof, Flash lights only, Defrost or charging.
- **Timers:**
  - The engine runs for 3, 5, 8 or 10 minutes, and the car stops it itself; the app shows a countdown.
  - Climate auto-off is optional: the server sends "climate off" once when the time is up, unless the car is moving, and you can cancel it. Timers live in server memory, so restarting the server loses them.
- **No polling by default:** car data loads once and then only when you press Refresh. Trips, inbox and data plan load the first time you open them.
- **Live mode** (the "Live" switch in the header, off by default):
  - **When it can start:** only while the 12 V battery reads green (12.4 V or more), and not when the car's data plan is below 10%.
  - **What it reads:** it only repeats the status read (`getVehicleStatus`). It never asks the car for its position, sends no commands, and doesn't refresh trips, inbox or data plan.
  - **Measures first:** the first time, it checks whether status reads come from Proton's cloud copy or wake the car. It takes reads 60 s apart, compares the car's update time, and saves the result in `instance/live.json`.
  - **How often:**

    | Result | Driving | Parked |
    |---|---|---|
    | Cloud copy | 30 s | 2 min, backing off to 5 min while nothing changes |
    | Wakes the car, or not yet known | 60 s | 5 min |

  - **One poller per car:** all browsers share one poller on the server, and the server never reads one car more often than every 25 s.
  - **Pauses** while no browser tab is visible, because tabs send a heartbeat only while visible.
  - **Stops by itself** when the battery leaves green, after 30 minutes, after 3 failed reads in a row, or when the session expires. The app shows why.
- **Health:**
  - Fuel shows a bar and %, estimated from the tank size when the car reports litres.
  - Service km, 12 V battery voltage, tyres, data plan, and doors and windows each show a colour cue.
  - "All data from the car" lists every raw field the car sends.
  - A legend lists the colour thresholds.
- **Trips** (Location tab):
  - **What a trip is:** one outing, from leaving home until you're back. A school run, the commute and a weekend away are one row each, however many times the engine went off on the way. The car's own trips (one per engine on/off cycle) are the drives inside it.
  - **Home** is where the car most often spends the night: parked through 3 am, for 4 hours or more. Long days parked at work don't count. It needs at least 3 nights there and a quarter of all nights, so a few hotel nights don't win. Until then, a 6-hour park ends a trip instead.
  - **Where you went:** for a round trip, the stop furthest from where it began. When it never stopped away (a drop-off with the engine running), the furthest point of its route instead, read from the car's track once and kept in the browser. Otherwise the place you stayed longest, usually where it ended.
  - **Each row** shows where you went ("Bukit Chandan, Kuala Kangsar"), how ("Round trip from home · via Ipoh · 2 days"), the time of day, km, litres and RM. Rows sit under day headings: Today, Yesterday, then the date.
  - **Recent trips** on the Location tab shows the last three. **Trip activity** shows every trip in the range, with chips for the towns you went to (tap one to filter), and a search that looks through the last 12 months.
  - **Tapping a trip** opens its stops and drives: how long the car stayed at each stop, and each drive between them. Tap a drive for its route on the map.
  - **Place names** come from OpenStreetMap's Nominatim, looked up by the server (see "Place names" below).

## Place names

- **What is sent:** each trip's start and end point, rounded to 3 decimals (about 110 m), to `nominatim.openstreetmap.org/reverse`, from the server, with the User-Agent `Mottokar/1.0`. Nothing else about you or the car is sent.
- **Rate:** at most 1 lookup per second, as Nominatim's policy asks. Each spot is looked up once. Answers are cached in `instance/places.json` on the server and in the browser's localStorage, so the first look at a long range fills in over a minute or two, and after that it's instant.
- **Names:** `Seksyen 7, Shah Alam` is the local area (suburb, neighbourhood, quarter, village), then the city or town, else the district. Council titles like "Majlis Bandaraya" are dropped, and so are the state and country.
- **Settings:**

  | Variable | Default | What it does |
  |---|---|---|
  | `MOTTOKAR_PLACE_LANG` | `ms,en` | Name language. Malay first gives "Seksyen 7" but also "Tanah Tinggi Genting". Use `en` for "Section 7" and "Genting Highlands" |
  | `MOTTOKAR_GEOCODER_URL` | Nominatim's public server | Your own Nominatim's `/reverse` URL, or `off` to send nothing (trips then show without place names) |
  | `MOTTOKAR_GEOCODER_UA` | `Mottokar/1.0 (self-hosted car companion app)` | User-Agent sent to the geocoder |

## Trip routes

- **Why:** the car reports its position only now and then, so joining its points with straight lines cuts across corners and buildings.
- **What happens:** the server sends a trip's GPS points (at most 100, at least 25 m apart) to OSRM at `router.project-osrm.org`, which matches them to the roads driven (`/match`). If that fails, it asks for a road route through up to 25 of the points (`/route`). If the road path is under 0.6× or over 1.5× the distance the car reported, it's thrown away as a wrong turn.
- **Fallback:** when neither works, the map shows the car's own points joined up with the corners rounded, and says so under the map.
- **Rate and cache:** at most 1 request per second, as the public server asks. Results are kept in server memory (300 trips), not on disk.
- **Settings:** `MOTTOKAR_ROUTER_URL` points to your own OSRM, or `off` sends nothing.

## What it keeps, and where

| Data | Where | Notes |
|---|---|---|
| Password | Nowhere | MD5-hashed (Proton's scheme) and sent once to `app.acotech.my:8443/app/v1/member/login`, then dropped |
| Access/refresh tokens, device ids | `web/instance/sessions.json` (mode 0600), or the encrypted session cookie when `MOTTOKAR_SECRET_KEY` is set | File entries are keyed by SHA-256 of the session cookie |
| Session cookie | Browser | Random, HttpOnly, SameSite=Strict, 90 days |
| Vehicle PIN | Tab memory by default; browser localStorage (per car) if you tick "Remember on this device"; server memory only while a climate auto-off is pending | Never sent to the server's disk. A saved PIN is removed by "Forget saved PIN" in the account menu, or automatically when the car rejects it. Anyone who can open the app in that browser can send PIN commands |

| Place names for trip end points | `web/instance/places.json` and browser localStorage | Rounded coordinates and their names, shared by everyone using this server. Delete the file to clear it |

Sign out deletes the server-side session.

## Hardening

- Requests are refused unless the `Host` is `127.0.0.1:<port>` or `localhost:<port>` (DNS-rebinding protection).
- State-changing requests must be JSON and must come from the same origin (CSRF).
- The CSP allows only same-origin scripts, styles and connections (plus `*.googleapis.com` when push notifications are configured, for FCM registration). Images may load from `https:` only (Proton's car renders); `http:` image URLs are dropped.
- All server text is rendered with `textContent`.
- Proton HTTPS calls keep certificate verification on.
- The MQTT broker's certificate is pinned byte for byte, and checked before any byte is sent.
- There are no CDNs or analytics. Maps load Esri World Street Map tiles in the browser (full colour in both themes). Place names and road routes are looked up by the server from OpenStreetMap services (see "Place names" and "Trip routes"). Map buttons open Google or Apple Maps only when clicked.

## Endpoints this server calls (Proton prod)

- `https://app.acotech.my:8443/`:
  - `app/v1/member/login`
  - `app/v1/member/tokenRefresh`
  - `app/v1/vehicle/flow`
  - `app/v1/vehicle/capability/service/app` (decides which command buttons show; `basic/ability/vehicle/{vin}` is the fallback)
- `https://app-atlas.acotech.my:8443/`:
  - `basic/user/vehicle/list`
  - `basic/ability/vehicle/{vin}`
  - `basic/mat/model/bodyPictureList`
  - `basic/vehicle/checkPinCode`
  - `basic/vehicle/setVehicleName`
  - `iot/function/getVehicleStatus`
  - `iot/function/vehicleControl`
  - `bigdata/vehicle/trip/queryList/app/v1`
  - `bigdata/vehicle/trip/queryTrackList/app/v1`
  - `information/mobileLog/queryLabelList`
  - `information/mobileLog/queryPageList`
  - `information/mobileLog/markReadByLogId`
  - `information/mobileSync/generateDeviceId`
  - `information/mobileSync/integrated/replenish`
- `nominatim.openstreetmap.org/reverse`: trip place names (not a Proton endpoint; see "Place names").
- `router.project-osrm.org` `/match` and `/route`: trip routes on roads (see "Trip routes").
- `prodinfomq-atlas.acotech.my:55883` (MQTT over TLS): subscribes to `mobile/<deviceId>/message` and `mobile/<deviceId>/notify` to read command results.

## Not ported from the mobile app

- Layered 3D car scene (zip packs)
- Paint override
- Live inbox push over MQTT (the inbox refreshes when opened; new messages can still be pushed through FCM, see above)
- iOS widgets, Shortcuts and Control Center
- Engine-timer countdown
- The Honda provider (still "coming soon" upstream)

Like the original app, this client presents itself to Proton as Proton Link 2.1.0 on a Pixel 7. That breaks Proton's terms, and Proton could flag or block the account.
