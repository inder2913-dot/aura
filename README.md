# Hexaware Aura

One place for end users to get IT help: ticket status, new tickets, their
Intune devices, an app store, self-heal fixes, device health, remote support,
tech bar check-in and chat.

| Feature | Powered by |
|---|---|
| Sign-in, user profile | Microsoft Entra ID + Graph |
| My devices, App store, Self-heal fixes | Microsoft Intune (Graph) |
| My tickets, New ticket | ServiceNow ITSM (Table API) |
| Tech bar visit | ServiceNow Walk-up Experience |
| Chat with us | ServiceNow Virtual Agent |
| Device health, Quick fixes | Nexthink Infinity (NQL + Remote Actions API) |
| Remote support (screen share / control) | GoTo (LogMeIn) Rescue |

## Run it (Windows, macOS or Linux)

Needs Node.js 20 or newer.

```bash
npm install
```

```bash
copy .env.example .env
```

(`cp .env.example .env` on macOS/Linux.)

```bash
npm run dev
```

Open http://localhost:5173. With an empty `.env` nothing is connected: the
"Connected systems" panel in the sidebar shows **not connected** and each
feature says it is coming soon. Aura never shows sample data. Fill in one
system at a time in `.env` and restart. Aura then makes a real API call to
that system and shows **live** only if it succeeds. If the call fails it shows
**error** (hover for the reason; the full message is in the API console).
The check re-runs when you reload the page (at most every 30 seconds).

Production: `npm run build` then `npm start` serves everything from port 3001.

Setup for each lab: [docs/INTEGRATION-GUIDE.md](docs/INTEGRATION-GUIDE.md).

## How it is built

```
Browser (React SPA)  --Entra token-->  Aura API (Node/Express)  --> Graph / Intune
                                                                  --> ServiceNow
                                                                  --> Nexthink
                                                                  --> GoTo Rescue
```

All secrets stay in the API. The browser only holds the user's own Entra
token, and the API checks every request against that user (their tickets,
their devices).

- `server/connectors/*` - one file per system
- `src/pages/*` - one file per screen
