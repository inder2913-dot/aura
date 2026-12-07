# Hosting Aura on Render

Aura runs as one Render **Web Service** (Node). The Express API serves the built React app.

| Setting | Value |
|---|---|
| Runtime | Node |
| Build command | `npm ci --include=dev && npm run build` |
| Start command | `npm start` |
| Health check path | `/healthz` |
| Region | Singapore (closest to India) |
| Instance type | Free (sleeps after 15 min idle; history resets on restart) |

## Environment variables

Paste the contents of your local `.env` into **Environment > Add from .env** in the Render
dashboard. Never commit `.env`. Render sets `PORT` itself.

For history that survives restarts: move to a paid instance, attach a disk (for example at
`/var/data`) and set `AURA_DATA_DIR=/var/data`.

## After the first deploy

- Add `https://<service>.onrender.com` as a **Single-page application** redirect URI on the
  Aura app registration in Entra ID.
- Add the same origin to ServiceNow's `com.glide.cs.embed.csp_frame_ancestors` so chat loads.

## What doesn't work when hosted

Digital well-being and opening the installed GoTo Rescue Calling Card read or start things on
the machine Aura runs on, so they only work in a local run. Hosted, the Digital well-being tab
is hidden and Remote support uses the one-time support app.
