# AirBridge

**English** | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md)

Send text, images and small files between two devices straight from the browser. No app, no account, and your files never touch a server.

AirBridge pairs two browsers with a 6-digit room code and then moves everything over a direct WebRTC DataChannel. A tiny Cloudflare Worker only helps the two sides find each other.

> **Status: early MVP.** The core flow works and is deployed. It has been tested in a desktop Chromium browser and, per a manual test by the owner, between an iPhone (Safari, cellular) and a computer (Wi-Fi). There are known bugs. See [docs/ROADMAP.md](docs/ROADMAP.md) before using it for anything real.
>
> The UI is available in English, Traditional Chinese and Japanese. It follows your browser language and can be switched in the header.

## Features

- Create a temporary room and get a 6-digit numeric code plus a share link
- Join by typing the code, opening the link (`?room=123456`) or scanning the QR code shown to the creator
- Scanning the creator's QR code connects right away (it carries a one-time invite token); joining by code or link requires the creator to approve after checking a short device code
- Send plain text, images (with preview) and files up to 100 MB
- Files are sent in 64 KB chunks with back-pressure on the DataChannel buffer
- Per-transfer progress and a live connection status
- Minimal, mobile-first interface with automatic light and dark mode
- Leave a room with one click; clear finished transfers to free memory
- Nothing is stored: refresh the page and everything is gone

## How it works

```mermaid
flowchart LR
  A["Browser A<br/>(creator)"] <-->|"WebSocket: room control,<br/>SDP, ICE candidates"| S["Cloudflare Worker<br/>+ Durable Object per room"]
  B["Browser B<br/>(joiner)"] <-->|WebSocket| S
  A <==>|"WebRTC DataChannel<br/>text and files (P2P, DTLS)"| B
```

1. A creates a room. B asks to join with the same code.
2. A sees B's device code and clicks **Allow**.
3. The Worker relays the WebRTC offer, answer and ICE candidates.
4. Once the DataChannel opens, all content flows directly between the two browsers.

There is no TURN server, so connections across strict NATs or corporate networks may fail.

## Project layout

```text
apps/web/          Next.js front end
apps/signaling/    Cloudflare Worker + Durable Object signaling server
packages/shared/   Types, constants and message schemas shared by both apps
docs/              Detailed documentation (Traditional Chinese)
```

## Quick start

Requires Node.js and npm. Tested with Node.js 24 and npm 11; the minimum version has not been verified.

```bash
npm install
```

Start the signaling server (http://127.0.0.1:8787):

```bash
npm run dev:signaling
```

In a second terminal, start the web app (http://localhost:3000):

```bash
npm run dev:web
```

Open http://localhost:3000 in two browser tabs: create a room in one, open the share link in the other, then approve the request.

The web app reads the signaling URL from `NEXT_PUBLIC_SIGNALING_URL` (default `ws://127.0.0.1:8787/ws`). Put it in `apps/web/.env.local`.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev:web` | Next.js dev server |
| `npm run dev:signaling` | `wrangler dev` for the signaling Worker |
| `npm run typecheck` | `tsc --noEmit` for the web app and the Worker |
| `npm run build:web` | Production build of the web app |
| `npm run build:signaling` | `wrangler deploy --dry-run` (bundles, does not deploy) |
| `npm run lint` | ESLint for the web app (no warnings allowed) |
| `npm test` | Vitest: shared helpers, the DataChannel protocol, and signaling integration tests (starts a local Worker) |

GitHub Actions runs typecheck, lint, tests and both builds on every push and pull request. There are no browser end-to-end tests; WebRTC and phones are still tested by hand.

## Deployment

- **Signaling:** `cd apps/signaling`, then `npx wrangler login` and `npx wrangler deploy`. Point `NEXT_PUBLIC_SIGNALING_URL` at `wss://<your-worker>/ws`.
- **Web app:** deployed on Vercel (https://airbridge-jade.vercel.app) with the Vercel CLI from the repo root: `npx vercel@latest deploy --prod`. The Vercel project uses Root Directory `apps/web` and installs from the repo root. Settings are listed in the docs.

Details and current limitations are in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Known limitations

- Two devices per room only
- Files up to 100 MB, held fully in memory on the receiving side
- No TURN fallback
- The signaling server only accepts browsers from the origins listed in `apps/signaling/wrangler.toml` (`ALLOWED_ORIGINS`) and rate-limits connections per IP; update the list if you host the web app elsewhere

## Documentation

| Document | Contents |
| --- | --- |
| [docs/PROJECT_OVERVIEW.md](docs/PROJECT_OVERVIEW.md) | Goals, features and what is verified |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Architecture, protocols and data flow |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | Setup, testing, building and deployment |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Known bugs, risks and priorities |
| [docs/CHANGELOG.md](docs/CHANGELOG.md) | History from the Git log |
| [AGENTS.md](AGENTS.md) | Rules for AI coding agents working on this repo |

The detailed docs are written in Traditional Chinese with technical terms in English.

## License

[MIT](LICENSE)
