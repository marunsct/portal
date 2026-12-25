# Operations runbook

How to host the portal and the hosted demos on one Linux machine, keep them healthy, and
change the things that will change.

## 1. Machine

- Ubuntu 22.04/24.04 or Debian 12, Docker Engine 24+ with Compose v2, 16 cores, 32 GB RAM,
  200 GB SSD. The model server can be on the same machine (GPU) or on a second box.
- Open TCP 80 and 443 to the internet. Nothing else needs to be public; the products' own
  ports (8000, 7777, 6001, 6002) must be reachable only from this host (bind them to the
  Docker bridge or firewall them; `scripts/products.sh` binds AgentCanvas to 0.0.0.0 so the
  gateway container can reach it — restrict it with `ufw` to the `docker0` interface).
- Clone this repository to `/opt/ownkern/portal` and run as a user in the `docker` group.

## 2. DNS

| Record | Points to |
|---|---|
| `www.<domain>` A/AAAA | the host |
| `<domain>` A/AAAA | the host (redirects to www) |
| `*.demo.<domain>` A/AAAA | the host (or four records: `devflow`, `canvas`, `matura`, `id` under `demo.<domain>`) |

## 3. TLS

Caddy gets a certificate per hostname from Let's Encrypt automatically (HTTP-01). Nothing
to configure beyond `ACME_EMAIL` and leaving `SITE_ADDRESS_PREFIX` empty.

For a wildcard certificate (`*.demo.<domain>`) use the DNS challenge: build a Caddy image with
your DNS provider's module and add a `tls { dns <provider> {env.API_TOKEN} }` block to the
demo sites. See Caddy's documentation for the module name of your provider. Per-host
certificates are fine for four demo hosts; wildcard only matters if you add many.

## 4. Configuration

`.env` is the single place. The important ones:

| Variable | Production value |
|---|---|
| `PUBLIC_DOMAIN` | `ownkern.example` |
| `DEMO_ZONE` | `demo.ownkern.example` |
| `SITE_ADDRESS_PREFIX` | empty |
| `DEMO_SCHEME` | `https` |
| `DEMO_SESSION_SECRET` | `openssl rand -hex 32`; rotating it ends every live session |
| `DEMO_SESSION_MINUTES` / `DEMO_MAX_CONCURRENT` | 45 / 5 to start; watch `/api/demo/status` |
| `DEMO_EXTEND_MINUTES` | 15; one extension per session, offered in the last five minutes, refused while the product is full. `0` turns it off |
| `DEMO_REQUIRE_EMAIL` | `false` until you want leads; `true` adds the form to launch pages |
| `DEVFLOW_DEMO_PASSWORD` | the demo operator's password; `scripts/products.sh up` creates the user |
| `*_UPSTREAM` | where the products listen, as seen from the gateway container |
| `SUPPORT_WEBHOOK_URL` | optional; a Slack incoming webhook is the quickest way to see tickets. A failed delivery is logged with the ticket id and the ticket stays in `tickets.jsonl`; list them with `npm run tickets` |
| `MATURA_PORTAL_CLIENT_ID` and the rest | empty (off) until the site is connected to Matura as an organisation's portal; section 15 |

Company name, emails, prices, plan text and demo-host labels live in `site.config.ts`
(rebuild the image after changing it).

## 5. Start, stop, update

```bash
cd /opt/ownkern/portal
docker compose up -d --build          # portal + gateway
scripts/products.sh up                # the three products with demo settings
scripts/products.sh status

git pull && docker compose up -d --build   # update the portal
scripts/products.sh up                     # update the products (re-fetches branches)
```

## 6. The demo products

`scripts/products.sh` checks the three repositories out under `scripts/products/` and runs
each product's own compose bundle with demo-appropriate settings:

- **DevFlow**: production mode, generated secrets, `LLM_PROVIDER=local`,
  `OPENAI_BASE_URL=$MODEL_BASE_URL` (default LM Studio on the host, port 1234),
  command execution on, in-container sandbox, settings read-only, one concurrent run.
  Set `MODEL_NAME` and `MODEL_CONTEXT_WINDOW` when running `up` the first time to match
  your server. A demo operator account `demo` is created with `DEVFLOW_DEMO_PASSWORD`.
  Admin password is generated into `scripts/products/devflow/.env` (`ADMIN_PASSWORD`).
- **AgentCanvas**: development auth (no sign-in), LangGraph-only image by default
  (`AGENTCANVAS_FRAMEWORKS=all` in `.env` for every framework; the image is several GB),
  local models via `host.docker.internal`. Visitors are the seeded local admin.
- **Matura**: development auth (identity from a dev sign-in page), Keycloak, Mailpit and
  OpenFGA as in its compose file, one demo tenant created on start.

**Preloading a finished DevFlow run** (so visitors see a result without waiting an hour):
start a run from `benchmarks/web-todo/brief.md` once after `up`; it survives until the next
`reset`. A future improvement is to restore a saved run from a database dump in `reset`.

**Nightly reset** wipes volumes and brings everything back: install `scripts/reset-demo.cron`
in `/etc/cron.d/`. The reset takes a few minutes; the rack lights on the home page show the
demos as offline during that time.

## 7. Monitoring

- Portal health: `GET /api/demo/status` returns each product's reachability and seat count;
  Docker's healthcheck uses it.
- Gateway: `docker compose logs gateway`; Caddy logs certificate renewals and upstream errors.
- Products: `scripts/products.sh logs <name>`; each product exposes Prometheus metrics
  (DevFlow `/metrics`, AgentCanvas `/metrics` on the API, Matura port 9090).

## 8. Data on the portal volume

`/data` inside the portal container (`portal-data` volume):

| File | Contents |
|---|---|
| `sessions.jsonl` | demo sessions started/ended; safe to truncate |
| `leads.jsonl` | launch-form submissions (name, email, company, consent, IP) |
| `tickets.jsonl` | support requests |

Back them up with `docker compose cp portal:/data ./backup-$(date +%F)`. Import into a CRM
or helpdesk at your leisure; the format is one JSON object per line. When volume justifies
it, replace `src/lib/store.ts` with a Postgres table; nothing else depends on the file format.

## 9. Fonts

Bricolage Grotesque, IBM Plex Sans and IBM Plex Mono are already self-hosted: the woff2 files
live in `public/fonts/` and the `@font-face` rules are at the top of `src/styles/globals.css`.
No request leaves the site for a font CDN, and the Content-Security-Policy header
(`src/server/http.ts`) would block one. To change typefaces, replace the files and the rules.

## 10. Running the products on a different machine

Set the `*_UPSTREAM` variables to that machine's address (for example
`http://10.0.0.5:8000`). The gateway container must be able to reach it; the products must
trust the gateway's address in their `TRUSTED_PROXIES` settings so rate limits see the
visitor's IP rather than the gateway's. Keep those ports closed to the internet.

## 11. Changing the demo hosts or adding a product

- Host labels: `site.config.ts` → `demo.hosts`, plus a matching site block in
  `gateway/Caddyfile` and an `*_UPSTREAM` variable in `docker-compose.yml`.
- A new product: add it to `src/lib/products.ts` (everything on the site derives from that
  entry), add `content/docs/<id>/` pages, and extend `src/api/demo-status.ts`
  with its health path.

## 12. Dedicated demo instances

The hosted demos must run on copies that exist only for visitors, never on the instances you
develop against. Visitors can create data, and the nightly reset deletes it, and Matura's demo
runs with development authentication (anyone can act as any user).

- `scripts/products.sh` already does this: it clones the repositories under `scripts/products/`
  and runs them as the compose projects `ownkern-demo-devflow`, `-agentcanvas` and `-matura`
  (`-p` overrides the `name:` the product compose files declare, which would otherwise be the
  same as a development stack's). `reset` refuses to run without `CONFIRM_RESET=yes`.
- The product compose files publish fixed host ports (8000, 7777, 6001-6006). Run the demo
  copies on a separate host (the intended setup), or stop the development stacks first. If a
  port is taken the demo copy fails to start; it does not replace the other stack.
- The DevFlow `demo` operator and the Matura "Demo Tenant" are created by the script on those
  copies. On a machine with a development DevFlow, creating that account there is a choice, not
  a requirement: see `decisions.md`.
- Before pointing a public gateway at any Matura, check that it holds nothing real.

## 13. Before the site goes public

- [ ] Tag and push the product releases the site documents (`npm run drift` compares the
      portal against the repositories; the AgentCanvas version and docs follow its CHANGELOG).
- [ ] Make the repositories public, or keep the "available on request" wording in
      `content/help/source-access.md`, `src/pages/pricing.tsx` and `content/legal/eula.md`.
      Set `repo.public` in `src/lib/products.ts` for each repository that is published.
- [ ] Demo copies on their own host or project names, with `CONFIRM_RESET=yes` in the cron file.
- [ ] `DEMO_SESSION_SECRET`, `ACME_EMAIL`, real emails in `site.config.ts`, `DEMO_SCHEME=https`.
- [ ] `SUPPORT_WEBHOOK_URL` set and tested with one real ticket (`npm run tickets` lists them).
- [ ] If `/apps` is on: https addresses registered in Matura, `PORTAL_SESSION_SECRET` set, and
      a Matura for real accounts that is not behind the demo gate (section 15.2).
- [ ] `npm test`, `npm run drift` and `npm run e2e` pass on the release commit.

## 14. Known rough edges

- The products do not yet verify licence files; the portal's licensing pages describe the
  intended mechanism and the changelog will mark the release that enables it.
- Matura's compose sets `MATURA_PUBLIC_URL` to `localhost`, so invitation links in the demo
  mailbox point at localhost. Harmless for a demo; set it to the demo host if you want the
  links to work.
- AgentCanvas and Matura send `frame-ancestors` headers; the launch pages open the products
  in a new tab for that reason. Do not try to iframe them.
- The concurrency counter is per portal process and file-based. Fine for one replica; move
  to a shared store before running several portal replicas.
- Local testing with `*.localhost`: Chromium refuses cookies scoped to `localhost`, so there
  the demo cookie is host-only. The launch page's Open button (`/api/demo/open`) therefore
  hands the session to the demo host with a one-minute token, and the gateway exchanges it for
  that host's own cookie at `/__ownkern/enter`. The gate stays on; `DEMO_GATE_DISABLED=true`
  is only an escape hatch. To rehearse the production cookie, use a made-up domain
  (`PUBLIC_DOMAIN=ownkern.test`, `DEMO_ZONE=demo.ownkern.test`; the e2e scripts need no
  hosts-file edits, see docs/GETTING-STARTED.md §3.6).

## 15. Signing in with Matura: the page `/apps`

The site can be a Matura organisation's own portal: `/apps` lets that organisation's people sign
in with their Matura account and open the apps they have access to. It is **off** unless
`MATURA_PORTAL_CLIENT_ID` is set; off, `/apps` and `/auth/*` do not exist and every other page is
byte for byte what it was. On, the navigation gets "My apps" (for everyone, so cached pages stay
right); `/apps` itself is never cached and never indexed.

How it works: the portal's server is a confidential OpenID Connect client of Matura's Keycloak
(authorisation code with PKCE S256, `state` and `nonce`, client secret sent with HTTP Basic). The
ID token is checked here (signature against the realm's keys, issuer, audience, expiry, nonce).
Tokens stay in the server's memory; the browser holds only a random session id in an `HttpOnly`,
`SameSite=Lax`, host-only cookie (`__Host-` and `Secure` on https). Tiles come from Matura's
Portal API (`GET /v1/portal/demo` and `/apps`), called from the server. Sign-out is a same-origin
post with a per-session token; the server ends the Matura session itself with the refresh token.
A restart of the portal ends every session; the next visit to `/apps` signs in again, silently
while the Matura session lasts. Code: `src/lib/matura.ts`, `src/lib/session.ts`,
`src/api/auth-*.tsx`, `src/pages/apps.tsx`; tests: `tests/matura-portal.test.mjs`.

### 15.1 Connect it on this machine (organisation `demo`)

Needs: Matura from its repository (`Platform`, `deploy/compose`, compose project `matura`) on
ports 6001 and 6002, **with real sign-in**. In development sign-in mode there is no identity
provider to sign in with and this cannot work.

1. Matura in real sign-in mode, if it is not already (in the Platform repository): in
   `deploy/compose/.env`, set `MATURA_COMPOSE_AUTH=oidc` (change that line if the file has one, add it
   otherwise; do not replace the file, which holds your other settings), then
   `docker compose -f deploy/compose/compose.yaml up -d` (Matura's getting-started guide).
2. Sign in to Matura's portal (`http://localhost:6001/portal/`) as an **owner** of `demo`. Open
   the organisation `demo`, then **Settings → Portal**.
3. Under **Members use**, choose **Our own portal** and fill in:
   - **Portal address**: `http://www.localhost/apps`
   - **Addresses the sign-in may return to**: `http://www.localhost/auth/callback`
   - **Addresses sign-out may return to**: `http://www.localhost/`
   - **It signs in from**: **Its server**

   Save. Matura shows a dialog **once** with the client id and the client secret (and a block of
   `MATURA_...` lines). Keep that dialog open until step 4 is done; if it is lost, use
   **Rotate secret** on the same page for a new one.
4. In this repository's `.env` (copy any missing lines from `.env.example`):
   ```
   MATURA_PORTAL_CLIENT_ID=<Client ID from the dialog: matura-portal-...>
   MATURA_PORTAL_CLIENT_SECRET=<Client secret from the dialog>
   MATURA_ORGANISATION=demo
   MATURA_ISSUER=http://localhost:6002/realms/matura
   MATURA_ISSUER_INTERNAL=
   MATURA_API_URL=
   PORTAL_SESSION_SECRET=<openssl rand -hex 32, not the DEMO_SESSION_SECRET>
   PORTAL_PUBLIC_URL=
   ```
   Leave `MATURA_ISSUER_INTERNAL`, `MATURA_API_URL` and `PORTAL_PUBLIC_URL` empty: the dialog's
   `MATURA_API_URL` (`http://localhost:6001`) is the browser's address, which the portal's
   container cannot use, and the public address defaults to `http://www.localhost` (with
   `DEMO_SCHEME=http`, `PUBLIC_DOMAIN=localhost`).
5. Start the portal joined to Matura's network (Matura publishes its ports on 127.0.0.1 only,
   which a container cannot reach through `host.docker.internal`):
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.matura.yml up -d --build
   ```
   The portal's log says `matura portal: off, because ...` naming any setting that is missing or
   wrong (never its value).
6. Open `http://www.localhost/apps` → **Sign in** → Matura's sign-in page → back on `/apps` with
   `demo`'s name and logo and your tiles (AgentCanvas, if you hold a role in it). Someone who is
   not a member of `demo` is told so; Matura issues no token for them.
7. When it works: back in **Settings → Portal**, turn on **Send members to this portal**. Members of
   `demo` who open Matura's portal are then sent to `http://www.localhost/apps`. Organisation
   `test` stays on Matura's built-in portal.

To turn it off: empty `MATURA_PORTAL_CLIENT_ID` and restart the portal; in Matura, **Disconnect**
on the same page (members land on Matura's portal again).

### 15.2 On a public host

- Every address above becomes `https://www.<your domain>/...`, registered the same way, and
  `MATURA_ISSUER` the https address of that Matura's Keycloak. `PORTAL_PUBLIC_URL` must equal the
  origin you registered. Cookies are then `Secure` and `__Host-` prefixed.
- **The identity provider `/apps` signs in with must be reachable without a demo session.** The
  hosted Matura demo (`matura.demo.<domain>`, `id.demo.<domain>`) sits behind the demo gate and
  runs in development sign-in mode; it cannot be this provider. Use a Matura for real accounts,
  apart from the demo one (see `decisions.md`, "Needs your call").
- An organisation's IP allow-list in Matura applies to the portal's calls: they come from the
  portal's server, so its address must be on the list.
- Tokens live in one process's memory: run one portal replica, or move sessions to a shared
  store first (as for the demo counter in section 14).

### 15.3 Demos that need an account (AgentCanvas)

AgentCanvas works only for people signed in through Matura. With a sign-up link set, its demo
sends visitors to create an account first and then takes them straight into the demo:

1. Section 15.1 done, with **Send members to this portal** on, so that `demo`'s members land on
   `http://www.localhost/apps`.
2. In Matura, as an owner or admin of `demo`: **Sign-up links** → new link that gives the
   AgentCanvas role a demo visitor should have (for example builder), with the expiry and number of
   uses you want. Copy its address (`http://localhost:6001/portal/join?code=...`).
3. In this repository's `.env`: `DEMO_SIGNUP_URL_AGENTCANVAS=<that address>`, then restart the
   portal as in 15.1 step 5.

The visitor's way: **Create a free account and start** on `/demo/agentcanvas` takes a seat and
opens the link → Matura's **Create an account** → confirms the email address → joins `demo` →
Matura sends the new member to `/apps` → `/apps` sees the live AgentCanvas session and signs in
at once → the sign-in opens the demo (`/api/demo/open`). **I already have a demo account** takes
the seat without the link. Other demos are unchanged. Empty the setting to turn it off.

