# Deploying ScanReady

ScanReady keeps the whole demo in memory, in one Node process. There is no database. That gives three rules for any deployment:

- **Run exactly one instance.** No autoscaling, no second replica, no serverless or edge functions. Two instances would each have their own copy of the day, and visitors would see different states.
- **Keep it awake.** Turn off scale-to-zero and sleep-on-idle. If your host slows the CPU between requests, turn that off too: the sim clock ticks in the background every 500 ms.
- **A restart resets the demo.** Every restart or redeploy starts again from `data/seed.json`, the same as pressing **Reset day**. Nothing typed into the app is kept.

The repo has a `Dockerfile` that builds a production image: Node 24, `npm ci`, `npm run build`, then one `next start` process as a non-root user, on `$PORT` (default 3000), with `AI_PROVIDER=mock`. No secrets go into the image.

## 1. Run the container on your laptop

Needs Docker.

```bash
docker build -t scanready .
docker run --rm -p 3000:3000 scanready
```

Open http://localhost:3000. Stop it with Ctrl+C.

Quick check from a second terminal:

```bash
curl http://localhost:3000/api/fhir/metadata     # small JSON, status 200
```

Other port: `docker run --rm -e PORT=8080 -p 8080:8080 scanready`.

Building on an Apple Silicon Mac for an x86 host: add `--platform linux/amd64` to `docker build`.

## 2. Settings

| Setting | When it is read | How to set it | Default |
|---|---|---|---|
| `NEXT_PUBLIC_APP_NAME` | **build time** (written into the page code) | `docker build --build-arg NEXT_PUBLIC_APP_NAME=... .` | `ScanReady` |
| `PORT` | start | env var; most hosts set it for you | `3000` |
| `AI_PROVIDER` | runtime | env var: `mock` or `anthropic` | `mock` |
| `ANTHROPIC_API_KEY` | runtime | **secret**, only if `AI_PROVIDER=anthropic` | empty |
| `AI_MODEL_FAST`, `AI_MODEL_SMART` | runtime | env var | `claude-haiku-5-5`, `claude-sonnet-5-5` |
| `ELECTRICITY_USD_PER_KWH`, `GRID_KG_CO2_PER_KWH` | when the day is seeded | env var | `0.13`, `0.394` |
| `SLOT_VALUE_USD` | runtime | env var; leave empty unless you have a sourced number | empty |

- `NEXT_PUBLIC_APP_NAME` is baked in when the image is built. Changing it on the host after the build does nothing; rebuild instead.
- `.env` and `.env.local` are never copied into the image (see `.dockerignore`). Give the API key to the host's secret store, or locally with `docker run --env-file .env.local ...`.
- **Mock is the safe default for a public demo.** It needs no network and no key. If `data/ai-cache.json` exists when you build (from `npm run bake-ai`), the image includes it and the scripted scenario shows the baked AI results with no key.
- With `AI_PROVIDER=anthropic`, every new message a visitor types is sent to the API and uses credits. Each call has a timeout and an offline fallback, so a bad key or no network only means `offline rules` results.

## 3. Deploy to a host

Any host that runs one container with a long-lived process works: a container platform, a platform that builds straight from a `Dockerfile`, or a small virtual machine with Docker. A paid plan is not required by the app, but free tiers that sleep when idle will reset the demo each time they wake.

1. Point the host at this repo (it builds the `Dockerfile`), or build the image yourself and push it to a registry the host can pull from.
2. Set the instance count to exactly 1 (minimum 1, maximum 1). Turn off autoscaling and scale-to-zero.
3. Container port: 3000, or let the host set `PORT`.
4. Add the settings from section 2. Add `NEXT_PUBLIC_APP_NAME` as a build argument only if you change it.
5. Health check path, if the host asks for one: `/api/fhir/metadata` (small JSON, status 200). `/` works too.
6. Use the HTTPS address the host gives you.

On a virtual machine with Docker:

```bash
docker build -t scanready .
docker run -d --name scanready --restart unless-stopped -p 80:3000 scanready
```

`--restart unless-stopped` brings the app back after a crash or reboot (with the demo reset to the seed). For HTTPS on a virtual machine, put a reverse proxy in front of it.

## 4. Patient QR codes for judges' phones

The hub draws its QR codes from the address it is opened at. Open the hub on the public address (`https://<your-app>/`) and the QR codes point to `https://<your-app>/p/<token>`. Nothing else to configure.

If you open the hub on `localhost`, the QR codes point to `localhost` and phones cannot reach them.

## 5. Before and during judging

- **There is no login** (by design, `CLAUDE.md` §17). Anyone with the address can open the staff views, change the sim speed or press Reset. Give judges the patient QR code or link, not the hub link, and press **Reset day** right before you present.
- **Public actions are rate-limited:** sending a concern, opening the patient page and leaving feedback. The limit is 20 per minute per client and 120 per minute in total. Behind the host's proxy, "client" means the first address in the `X-Forwarded-For` header. A visitor over the limit sees "Too many requests. Please wait a moment."
- Messages from visitors appear on the board as plain text. To clear them, press **Reset day** or restart the container.

## 6. Security scan (ArgosX), after the final deploy

Placeholder for Ege. The team has 3 Pro scans and the code expires Dec 4, so scan once, after the last deploy.

1. Deploy, open the public address and check that the hub, `/board` and a patient page load.
2. Run the ArgosX scan against the public address. *TODO (Ege): add the exact steps from the ArgosX instructions handed out at the hackathon.*
3. Expect the scanner to send requests to `POST /api/actions`. Answers of 429 (rate limit), 400 (invalid action), 403 (server-only action) and 413 (body too large) are the app refusing bad input, as designed.
4. The scan may change the demo (send concerns, change the clock). Restart the container or press **Reset day** afterwards.
5. Note the result and any fixes in `docs/DECISIONS.md`.

## Without Docker

On any machine with Node 24:

```bash
npm ci
npm run build
npx next start -H 0.0.0.0 -p 8080
```

`npm start` and `npm run demo` always use port 3000. The same rules apply: one process, kept awake, and a restart resets the demo.
