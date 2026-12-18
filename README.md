# OwnKern portal

The public website, documentation and hosted-demo gateway for the OwnKern product suite:
**DevFlow** (build software from a brief with local-model agents), **AgentCanvas** (visual
agent builder that compiles to ten frameworks) and **Matura** (identity and multi-tenancy that make
any app enterprise-ready). Everything runs in Docker on hardware you own.

Brand assets: the logo masters are `public/brand/ownkern-logo-bright.png` (for dark
backgrounds) and `public/brand/ownkern-logo-dark.png` (for light backgrounds); the site draws
the mark as vector in `src/ui/Logo.tsx`.

- **How to run it (laptop, full local stack, production): [`docs/GETTING-STARTED.md`](docs/GETTING-STARTED.md)**
- Company vision, product positioning and the reasoning behind the architecture:
  [`docs/PLAN.md`](docs/PLAN.md)
- Hosting runbook (DNS, TLS, demos, backups, nightly reset): [`docs/OPERATIONS.md`](docs/OPERATIONS.md)
- Choices made on your behalf during unattended hardening, with reasons and how to undo them:
  [`decisions.md`](decisions.md)
- Market research behind the vision (October 2026): [`docs/research/`](docs/research/)

## What is in here

```
src/pages/          one module per page (server-rendered React)
src/ui/             nav, footer, the rack hero, docs shell, forms; islands hydrate in the browser
src/api/            demo sessions, support tickets, sitemap and robots; sign-in with Matura (auth-*)
src/lib/            products catalogue, markdown loader, demo-session signing, JSONL store;
                    matura.ts and session.ts for the signed-in page /apps
src/server/         router, document shell, node:http server, client entry
content/            Markdown: docs/<product>/*.md, help/*.md, legal/*.md, changelog/*.md
gateway/Caddyfile   hostname routing + demo gate (forward_auth) + TLS
scripts/            build.mjs (esbuild), products.sh (run the three products), nightly reset
site.config.ts      company name, domains, emails, plans, demo limits (edit this first)
Dockerfile          two-stage build, four runtime dependencies, non-root
docker-compose.yml  portal + gateway
docker-compose.matura.yml  optional: joins the portal to a local Matura's network (for /apps)
```

## Run it locally in five minutes

```bash
cp .env.example .env
# set DEMO_SESSION_SECRET (openssl rand -hex 32); the other defaults are for localhost
docker compose up -d --build
open http://www.localhost        # portal
```

Browsers resolve `*.localhost` to 127.0.0.1, so the demo hosts work with no DNS changes:
`http://devflow.demo.localhost`, `http://canvas.demo.localhost`, `http://matura.demo.localhost`.
They route to the products on the Docker host's ports 8000, 7777 and 6001; start those with:

```bash
scripts/products.sh up           # clones the three repos and runs their compose bundles
scripts/products.sh status
```

`npm test` builds and runs the regression suite (routes, links, content, security, demo lifecycle and gate). With the stack up and the products running, `npm run e2e` drives a real Chrome through the gate, every demo, each product's sign-in and every page at phone and desktop widths; `npm run drift` checks the website against the product repositories on this machine (versions, ports, documented variables). `npm run tickets` lists support tickets from the running portal. GitHub Actions (`.github/workflows/ci.yml`) runs typecheck, tests and an image build on every push. `node scripts/e2e-gate.mjs` drives a real Chrome through the demo gate (setup in the script header).

To develop the portal itself without Docker: `npm install`, then `npm run build && npm start`
(Node 22; `npm run dev` rebuilds on change). The stack is deliberately small: React rendered
on the server, a handful of interactive islands bundled by esbuild, and a `node:http` server.
There is no web framework to upgrade.

## Signed-in page for a Matura organisation

Optionally the site is a Matura organisation's own portal: `/apps` signs people in with Matura
(on the server; tokens never reach the browser) and shows the apps they may open. It is off until
`MATURA_PORTAL_CLIENT_ID` is set, and off the site is exactly as before. Connecting it (register
the site in the organisation's Settings → Portal, copy the client id and secret into `.env`):
`docs/OPERATIONS.md` section 15.

## Deploy it

1. Point DNS: `www.<domain>`, `<domain>`, and `*.demo.<domain>` (or the four names
   `devflow`, `canvas`, `matura`, `id` under `demo.<domain>`) at the host.
2. In `.env`: `PUBLIC_DOMAIN=<domain>`, `DEMO_ZONE=demo.<domain>`, `SITE_ADDRESS_PREFIX=`
   (empty, for automatic HTTPS), `DEMO_SCHEME=https`, `ACME_EMAIL=you@<domain>`, a fresh
   `DEMO_SESSION_SECRET`, and `DEVFLOW_DEMO_PASSWORD`.
3. `docker compose up -d --build` then `scripts/products.sh up`.
4. Install the nightly reset: `sudo cp scripts/reset-demo.cron /etc/cron.d/ownkern-demo-reset`
   (edit the path and user inside).

Full details, including wildcard certificates, running the products on another machine,
backing up leads and tickets, and self-hosting the fonts, are in `docs/OPERATIONS.md`.

## Editing content

- **Company facts, domains, emails, prices, demo limits:** `site.config.ts`.
- **Product copy** (taglines, features, FAQ, demo rules): `src/lib/products.ts`.
- **Documentation:** Markdown under `content/docs/<product>/`. Front matter `title`,
  `description`, `section`, `order`. New files appear in the sidebar automatically.
- **Help centre / legal / changelog:** Markdown under the matching `content/` folder.
- **Screenshots:** `E2E_DOMAIN=localhost node scripts/capture-screens.mjs` (stack and products running)
  signs in to each demo and writes `public/screens/<product>.webp`; product pages show them in place of the
  schematic sketch. Look at the images before committing: they show whatever the attached instance shows.

## How the demo gate works

The portal issues a signed, time-limited cookie on the parent domain when a visitor starts a
session (`POST /api/demo/start`). Caddy's `forward_auth` asks `GET /api/demo/verify` on every
request to a demo host; the portal checks the cookie against that host's product and answers
200, or 302 back to the launch page. Where a parent-domain cookie is impossible (`*.localhost`),
the launch page's Open button goes through `GET /api/demo/open`, which mints a one-minute token
bound to the demo host; the gateway routes `/__ownkern/enter` on that host to the portal, which
swaps the token for a host-only cookie. Ending a session invalidates every copy of the cookie. Concurrency is counted from an append-only
`/data/sessions.jsonl`; leads and support tickets land in `/data/leads.jsonl` and
`/data/tickets.jsonl`. No database is required.

## Licence

The portal source belongs to the company. The products it describes are source-available:
DevFlow and AgentCanvas under the Business Source License 1.1 (free for developers,
individuals and non-profits; every company needs a commercial licence for production use),
converting to Apache-2.0 four years after each release; Matura's core, SDKs and conformance CLI under
Apache-2.0, with a commercial enterprise pack. See `/legal/eula` on the running site.
