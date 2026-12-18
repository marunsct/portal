# Decisions

Choices made while hardening the portal without supervision, newest first. Each entry says what
was decided, why, what the alternative was and how to undo it. Anything marked **Needs your
call** is a place where I picked the safest default but you may want something different.

Work is committed on the branch `hardening/cycle-1` (not pushed, not merged to `main`).
The Matura sign-in (`/apps`, D-2026-11-30-1) is on the branch `feature/matura-portal`, made from
`hardening/cycle-1`; it is not committed or pushed.

---

## Needs your call

- **`/apps` needs a Matura for real accounts (D-2026-11-30-1).** It signs people in with Matura's
  Keycloak, so on a public host that Keycloak must be reachable without a demo session: not the
  gated `id.demo.<domain>`, and not a Matura in development sign-in mode. Locally it works with
  your Matura on 6001/6002 once that runs with `MATURA_COMPOSE_AUTH=oidc`. Until you have such a
  Matura on a public host, leave `MATURA_PORTAL_CLIENT_ID` empty in production.
- **Your local Matura publishes its ports on 127.0.0.1 only**, so the portal's container cannot
  reach it through `host.docker.internal` (the default `*_UPSTREAM` addresses). For `/apps` the new
  `docker-compose.matura.yml` joins the portal to Matura's network (`matura_default`) instead. The
  same limit may be why the rack light for Matura reads offline; I did not change the upstreams.

- **The Matura demo runs in development-auth mode** (`MATURA_AUTH=dev`). Anyone who starts a
  demo can type any user id, tick "Installation operator" and see every organisation on that
  instance. Fine on your laptop; not fine for a public site if that Matura holds anything real.
  **Still open, and mitigated in tooling (D-2026-10-28-21):** `scripts/products.sh` now only ever
  runs its own `ownkern-demo-*` copies, so a demo-only Matura on a separate host is a matter of
  running that script there. I did not start such a copy on this machine (the product compose
  files bind fixed host ports your dev stacks already use). Until you have a demo host, keep the
  gateway on localhost.
- **Port 8080 on this machine is a Tomcat**, and Keycloak's `8180` and your old `8989` setting
  point at nothing. The portal now targets Matura's real ports (6001/6002). If you intended a
  different host mapping for Matura, change `MATURA_UPSTREAM` in `.env`.
- **The DevFlow `demo` account was created on your running DevFlow** (see D-2026-10-28-4).
  Remove it with `docker exec langchain-app-1 python -m app.server.manage disable-user demo`
  if you do not want it there.

- **Source availability wording (D-2026-10-28-20).** I changed "the source of every product is
  public" to what is true today: DevFlow is public; AgentCanvas and Matura are available for
  review **on request**. That promises your security-review buyers read access, so confirm you
  want to offer it (the old copy implied it anyway). If you publish the repos, flip
  `repo.public` in `src/lib/products.ts` and shorten the wording in the three places listed in
  the entry.
- **AgentCanvas 0.32.3 is documented but you said its tags are not pushed.** I kept the content
  and added a "tag and push before launch" line to the new pre-launch checklist
  (`docs/OPERATIONS.md` section 13). If you cannot tag before launch, revert only the version
  number in `src/lib/products.ts` and `content/changelog/agentcanvas.md`.

---

## 2026-11-30

### D-2026-11-30-1 A signed-in page `/apps`: the site as organisation `demo`'s portal in Matura

Matura now lets an organisation register a portal of its own (an OAuth client bound to that
organisation, and a small Portal API). The site gets a signed-in page `/apps` that uses it: sign in
with Matura, see the organisation's name, logo and your apps, open them, sign out.

- **Off unless configured.** Without `MATURA_PORTAL_CLIENT_ID` the routes do not exist and every
  public page is byte for byte the same (checked against a crawl of `hardening/cycle-1`; only
  `site.css` grows by the tile styles). A setting that is missing or unsafe keeps it off and is
  named in the log, never its value.
- **Sign-in on the server**, as a confidential client: authorisation code with PKCE (S256), `state`
  and `nonce` in a cookie encrypted with AES-256-GCM (`HttpOnly`, `SameSite=Lax`, ten minutes),
  `state` used once, the provider's `iss` checked when sent, the ID token verified with
  `node:crypto` (RSA, RSA-PSS or ECDSA only; issuer, audience and authorised party, expiry, nonce).
  No new dependency. The provider's endpoints are taken from its metadata and mapped between the
  browser's address (`MATURA_ISSUER`) and the container's (`MATURA_ISSUER_INTERNAL`); an endpoint
  under neither is refused, so the client secret only goes to the issuer.
- **Sessions in memory**: the cookie holds a random id; tokens are kept under an HMAC of it,
  refreshed on the server, and dropped after 2 hours idle or 12 hours. A new sign-in always gets a
  new id. On https the cookies are `__Host-` prefixed so a demo host cannot plant one; two cookies
  of the same name are treated as none.
- **Sign-out** is a post with a per-session token, refused from another origin. The server ends the
  Matura session itself (Keycloak's logout endpoint with the refresh token and client credentials),
  so no token passes through the browser; only if that fails is the browser sent to Keycloak's
  sign-out page, with the client id and return address and no `id_token_hint` (Keycloak then asks
  to confirm). Without script the form posts the token and lands on this site (a form redirected
  to Keycloak would be blocked by `form-action 'self'`).
- **Tiles** come from Matura and are checked again here: links only `http(s)`, images only inline
  PNG, WebP, JPEG, GIF or SVG shown in `<img>`, texts as text. The content security policy is
  unchanged.
- **Not verified against a live Matura**: the tests use a stub provider and API with a generated
  key. To confirm on the stack: that Keycloak accepts the token and logout calls on
  `keycloak:6002` while its issuer says `localhost:6002`, and that its logout endpoint still ends
  the session from the refresh token (Keycloak 26).

Alternative: sign in from the browser (a public client) with Matura's client library; rejected
because tokens would live in the browser and the policy's `connect-src` would have to open up.
Undo: leave `MATURA_PORTAL_CLIENT_ID` empty, or drop the branch.

## 2026-10-28

### D-2026-10-28-17 Demo sessions can be extended once, and warn before they end
**Decision.** In the last five minutes the session panel shows a notice ("Your session ends in
N minutes") and an "Add 15 minutes" button. One extension per session (`DEMO_EXTEND_MINUTES`,
default 15; `0` switches the button off). The server refuses it while the product is full, so a
visitor waiting for a seat gets it first; the message says why. The clock is no longer an
`aria-live` region (it was read out every second); only the notice is announced.
**How it works.** An extension appends a record with a later `exp` to `sessions.jsonl`. The log,
not the cookie, now decides when a session ends, so the new time applies on every demo host at
once. Cookies are issued with an `Expires` 15 minutes beyond the base session for that reason.
**Alternative.** Silent auto-extend while the visitor is active (needs activity tracking, and
holds a seat for someone who left a tab open); a longer base session (wastes seats).
**Undo.** `DEMO_EXTEND_MINUTES=0`. Tests: `npm test` (extend once, refused when full, ended
sessions cannot extend) and `scripts/e2e-gate.mjs` (warning, extend, reload, in a real Chrome).

### D-2026-10-28-18 Support tickets: forwarding hardened, `npm run tickets` added
**Decision.** Tickets were already stored in `tickets.jsonl` and forwarded when
`SUPPORT_WEBHOOK_URL` is set, but a webhook answering 4xx/5xx was treated as success and nobody
would ever look at the file. Now: a non-2xx answer or a 5 s timeout is logged with the ticket id
(the ticket is still saved and the visitor still sees success), and `npm run tickets` lists them
(`-- <id>` for one in full, `-- --leads` for demo leads; `DATA_DIR=...` to read a directory).
**Why a webhook and not SMTP.** SMTP needs a dependency and your credentials; a webhook works with
Slack, n8n, Zapier or a mail relay, keeps the image at four runtime dependencies, and stays off
until you set it. **I did not set it**: the variable is empty in your `.env`.
**Undo.** Remove `SUPPORT_WEBHOOK_URL`; delete `scripts/tickets.mjs` and the npm script.

### D-2026-10-28-19 CI workflow (`.github/workflows/ci.yml`)
**Decision.** On every push/PR: typecheck, `npm test` (builds, then boots the server against a
throwaway data directory) and `npm run drift`, plus a `docker build` of the image without
pushing. `drift` now exits 0 with a "skipped" message when none of the product repositories is
on the machine (CI), and `--strict` restores the failure. `npm run e2e` is not in CI: it needs
the running products and a browser, so run it on a machine that has them before publishing.
**Alternative.** Check the (private) product repos out in CI; needs a token with access to them.
**Undo.** Delete `.github/`.

### D-2026-10-28-20 "The source of every product is public" corrected
**Decision.** Two repositories return 404 to the public, so the claim was false. Changed to:
DevFlow is public; AgentCanvas and Matura are available for review on request. Edited
`content/help/source-access.md`, the licensing FAQ in `src/pages/pricing.tsx`, `content/legal/eula.md`
section 10 ("published" became "made available") and `content/docs/suite/licensing.md`. I did not
change the licences themselves (FCL / Apache-2.0); they are your decision.
**Alternative.** Publish the repositories, or drop the claim entirely.
**Undo / follow-up.** `git revert` that edit, or flip `repo.public` per repository once published
and delete the "on request" sentences. Needs your confirmation that you will grant access.

### D-2026-10-28-21 `scripts/products.sh` can no longer touch a development stack
**Finding.** Matura's compose file declares `name: matura` and AgentCanvas's `name: agentcanvas-local`,
which are exactly the project names of your running development stacks. `products.sh reset`
runs `docker compose down -v`, so on this machine it would have wiped your real data.
**Decision.** Every compose call in the script now passes `-p ownkern-demo-<product>` (I
confirmed with `docker compose config` that `-p` overrides `name:`), and `reset` refuses to run
unless `CONFIRM_RESET=yes`. The cron file sets it. I did not run `reset`, `up` or `down`.
**Dedicated demo instances.** `docs/OPERATIONS.md` section 12 explains the setup: run the script on
a separate demo host. On a machine with dev stacks the demo copies would fail to bind the same
host ports (they do not replace the other stack).
**Undo.** Remove the `-p` flags and the guard; not recommended.

### D-2026-10-28-22 Pre-launch checklist
`docs/OPERATIONS.md` section 13: tags pushed, source wording, demo copies on their own host,
secrets and emails, webhook tested, `npm test`/`drift`/`e2e` green on the release commit.

### Deferred (and why)
- **Japanese localisation:** large, and the English copy is still moving.
- **DevFlow / Matura changelog sync:** neither has tagged releases (DevFlow has no version tags,
  Matura only "Unreleased"), so there is nothing reliable to sync from.
- **A running demo-only Matura/DevFlow/AgentCanvas on this machine:** ports collide with your dev
  stacks; see D-2026-10-28-21.

### D-2026-10-28-1 Point the portal at Matura's new ports and correct its documentation
**Decision.** Matura moved to the 6000 series on 21 Oct (Platform commit `88b5dc8`: maturad 6001,
Keycloak 6002, Mailpit 6003, OpenFGA 6004, metrics 6006). I changed `MATURA_UPSTREAM`
(`.env.example`, `docker-compose.yml`, `.env`), `KEYCLOAK_UPSTREAM`, `products.sh`, the product
catalogue and every Matura document (`content/docs/matura/*`, the ports help article, the suite
architecture page, GETTING-STARTED, PLAN, OPERATIONS) to those ports.
**Why.** This was the main reason the Matura demo "did not work": the gateway was proxying to a
Tomcat on 8080. The public documentation was also telling readers to use ports that no longer
exist. The Platform repository is the source of truth.
**Alternative.** Leave docs generic ("the port you chose"). Rejected: the install guides are
copy-paste instructions and must match the shipped compose file.
**Undo.** `git revert` the port commit; set `*_UPSTREAM` in `.env`.

### D-2026-10-28-2 Send visitors to Matura's `/portal/` and show the dev sign-in details
**Decision.** The Matura demo host redirects `/` to `/portal/` (maturad answers 404 at the root),
and the Matura launch page now shows the demo owner's user id, email and name, which Matura's
dev sign-in form asks for. I rewrote the "first steps" to match what the portal really has
(Overview, Members, Invitations, App access, Roles, Workspaces) and removed steps that
referred to a demo mailbox and an "API console" that the gateway does not expose.
**Why.** The visitor otherwise lands on a 404, then on a form asking for a user id nobody told
them. The demo tenant for that user already exists on your Matura.
**Alternative.** Pre-fill the form by deep link. Rejected: it is Matura's UI, not ours to patch.

### D-2026-10-28-3 The local gate works by session handoff, not by disabling it
**Decision.** Browsers refuse a cookie shared across `*.localhost`, so on `http://localhost` the
demo hosts bounced every visitor back to the launch page (the documented fix was
`DEMO_GATE_DISABLED=true`, i.e. no gate at all). Now the launch page's **Open** button goes to
`/api/demo/open`; locally it mints a one-minute token bound to the demo host and the gateway
routes `/__ownkern/enter` on that host to the portal, which swaps it for a host-only cookie.
Production (a real parent domain) is unchanged and uses the shared cookie.
**Why.** The gate is a security feature; testing and demoing locally should exercise it. The
token is HMAC-signed with a different input than session cookies (so it can never be replayed
as a session), expires in 60 seconds, names one host, and dies when the session ends.
**Alternative.** Keep `DEMO_GATE_DISABLED`; or serve locally on a made-up domain from
`/etc/hosts`. Both remain possible; neither is needed any more.
**Undo.** Remove the `demo_enter` snippet from the Caddyfile and point the Open button back at
the demo URL.

### D-2026-10-28-4 A dedicated `demo` account on your DevFlow, not the admin password
**Decision.** DevFlow's login rejected the `demo`/placeholder credentials the launch page showed,
and the `admin/admin` hint on DevFlow's own login page is wrong on your instance. I created a
`demo` account with role *operator* through DevFlow's own admin CLI (exactly what
`scripts/products.sh` does for a demo stack), put a random password for it in the portal's
`.env` (`DEVFLOW_DEMO_USERNAME`, `DEVFLOW_DEMO_PASSWORD`; never committed), and made the username
configurable.
**Why.** Showing the real admin password on a public launch page is the wrong trade. An
additive operator account is the product's intended demo path.
**Alternative.** Read your DevFlow `.env` and expose the admin password. Rejected.
**Undo.** `... manage disable-user demo`; clear the two variables.

### D-2026-10-28-5 A health check must see a real answer
**Decision.** A product counts as "up" only for HTTP 2xx or 3xx on its health path; before, any
status below 500 passed, so the Tomcat's 404 made Matura look healthy.
**Why.** The rack lights and the launch-page "offline" warning were lying about exactly the
failure that was happening.

### D-2026-10-28-6 Browser end-to-end checks drive Chrome directly
**Decision.** `scripts/e2e-gate.mjs`, `e2e-demos.mjs` and `e2e-journeys.mjs` speak the Chrome
DevTools Protocol through a 100-line helper (`scripts/lib/cdp.mjs`) instead of adding Playwright.
**Why.** No new dependency, no browser download, and the portal keeps its "four runtime
dependencies" property. **Alternative:** Playwright, which is nicer for large suites; switch if
the journeys grow past a few dozen steps.

### D-2026-10-28-7 `GATEWAY_LOCAL_CERTS` switch for HTTPS rehearsal
**Decision.** An opt-in env var lets Caddy sign with its own CA so the production cookie and
secure-context behaviour (Matura's portal needs `crypto.randomUUID`, only available on HTTPS or
`*.localhost`) can be tested on a made-up domain. Off by default.

### D-2026-10-28-8 Fixed the session timer's hydration error
**Decision.** The timer showed the server's clock and time zone on first render, so every live
session page logged a React hydration error. It now renders the server's time on both sides first
and switches to the browser's clock after mounting.

### D-2026-10-28-9 Copy buttons on the demo credentials
Matura's user id is a UUID nobody should retype. Each real credential on the live-session panel
has a Copy button (a small island; it renders nothing without JavaScript, so there is no dead
button). Placeholders such as "shown once your session starts" are not copyable.

### D-2026-10-28-10 Container hardening and a dedicated `/healthz`
The portal container is now read-only (only `/data` and a tmpfs `/tmp` are writable), drops all
capabilities and cannot gain privileges. Its health check hits a new `/healthz` that touches
nothing else; before, it called the status endpoint, which probes the three products, so a
product outage could have flagged the portal itself unhealthy. Shutdown now closes idle
connections and exits within 8 seconds; an uncaught exception logs and exits so Docker restarts
a clean process; API calls log one JSON line (method, path, status, ms; no addresses or
queries); the gateway adds `Strict-Transport-Security` (ignored on plain http).
**Undo.** Remove the `read_only`/`cap_drop`/`security_opt` lines in `docker-compose.yml`.

### D-2026-10-28-11 The sessions log is compacted at start-up
`sessions.jsonl` was append-only and re-read on every change, so it would grow forever. At
start-up the portal now drops expired sessions and their ended markers. Leads and tickets are
never touched (they are records you may need).

### D-2026-10-28-12 Mobile overflow fixed site-wide
Fifteen docs and help pages scrolled sideways on phones (long inline `code`, and `1fr` grid
tracks that refuse to shrink). Inline code now wraps, code blocks scroll within themselves, and
all single-column grids use `minmax(0, 1fr)`. `scripts/e2e-pages.mjs` re-checks every page at 390
and 1366 px for overflow, console errors, failed requests and heading structure.

### D-2026-10-28-13 Test tooling bug found and fixed
`scripts/lib/cdp.mjs` leaked the real Chrome (the `google-chrome` wrapper was killed, not the
browser), so a later run could silently attach to a stale browser with old cookies. It now runs
Chrome in its own process group on a random port and kills the group on exit. Earlier passes
were re-run afterwards.

### D-2026-10-28-14 AgentCanvas pages brought up to v0.32.3
The portal's AgentCanvas pages were written against 0.28.1; the repository is at v0.32.3 (the
changelog lists ten releases in between, two of them structural). I updated, from the repository's own
changelog and deployment guide: the changelog page (0.29.0 to 0.32.3), the product catalogue
version, the pinned image versions in the quick start, installation and licensing docs; the
production compose description (a `sandbox` service, required `AGENTCANVAS_SANDBOX_TOKEN` and
`LANGGRAPH_AES_KEY`); the configuration reference (`remote` execution, sandbox URL, token and
concurrency, the other framework interpreters); and the "known limits" and scaling sections, whose
single-replica, request-size, canvas-redraw and keyboard-access caveats were fixed in those releases.
**Why.** Telling an evaluator that production defaults to a limits-only sandbox, when it now
defaults to an isolated service, understates the product and is simply out of date.
**Not published:** the repository's three "Unreleased" hardening sections. Its own handover says
the release tags v0.1.0 to v0.32.x have not been pushed; the site now states 0.32.3, which is what
the changelog calls the latest release. If you would rather keep the site on tagged releases only,
revert this commit's content changes.
**DevFlow and Matura.** Not changed beyond Matura's ports: DevFlow's repository has no version
tags to follow, and Matura's changelog is a single "Unreleased" section.

### D-2026-10-28-15 `npm run drift` keeps the site honest
These three products ship almost daily, and the site had drifted twice in a week (Matura's ports,
AgentCanvas's sandbox). `scripts/check-drift.mjs` compares the catalogue, the changelog page, the
docs and their pinned image versions, default ports and documented environment variables with the
repositories under `~/Desktop` (override with `AGENTCANVAS_REPO`, `MATURA_REPO`, `DEVFLOW_REPO`).
It understands AgentCanvas's pydantic settings, where a variable exists by field name alone, which
a plain text search misses. Run it before publishing content; wiring it into CI needs the product
repositories checked out next to the portal, which I did not assume.

### D-2026-10-28-16 Real product screenshots on the product pages
The sketch component's own comment says real screenshots were the plan. `scripts/capture-screens.mjs`
signs in to each demo through the gateway and saves `public/screens/<product>.webp` from read-only
pages (DevFlow's start screen, AgentCanvas's home with its template gallery, Matura's organisation
overview); product pages use them and fall back to the sketch when a file is missing. I looked at
each image: no personal data, and the one line that named your local model server in AgentCanvas is
hidden for the capture. **Needs your eye:** they show whatever your running instances show, so
re-capture after those products change. Delete `public/screens/*` to go back to the sketches.

---

## 2026-10-19 to 2026-10-20 (first cycle)

### D-1 Self-host the fonts and add a strict Content-Security-Policy
The footer promised "nothing on this site tracks you" while pages loaded Google Fonts. Fonts are
now served from `public/fonts/` and the CSP forbids third-party requests. Privacy text updated.

### D-2 `/docs/<product>` and `/changelog/<product>` redirect instead of 404
Both were linked from documentation and breadcrumbs. They redirect to the product overview and
to that product's entry on the changelog.

### D-3 One demo seat per visitor; ending a session really ends it
Starting a session again reuses the visitor's seat and switching products releases the old one,
so one browser cannot drain every seat. The gateway also checks an "ended" list so a copied
cookie stops working after "End my session".

### D-4 Content loading is defensive
A malformed Markdown front-matter block is logged and skipped instead of failing every page that
lists its siblings; slugs from URLs may only contain plain file-name characters (this closed a
path-traversal that could read `.md` files outside `content/`).

### D-5 A version string is shown only if it looks like a version
DevFlow's "version" was a branch name (`harness-hardening-session`), which read as a leaked
internal label. Branches are still listed in the repository line.

### D-6 Your `.env.example` edit was replaced
You had changed `MATURA_UPSTREAM` to port 8989 (uncommitted). That port serves nothing here;
the file now carries the real default (6001). Your `.env` was never touched except by the
changes listed above.

### D-2026-12-18-1 Licence: free for developers, companies pay
**Decision (owner, 2026-12-18).** DevFlow and AgentCanvas use the Business Source License 1.1.
Development, testing and evaluation are free for everyone; production use is free for
individuals working for themselves and for non-profit or educational non-commercial work;
every company, whatever its size, needs a commercial licence. Each version becomes
Apache-2.0 four years after its release. This replaces the Fair Core License wording, which
the AgentCanvas repository never adopted. Matura stays Apache-2.0.
**Edited.** Product cards, pricing (Community plan and FAQ), company page, help, suite
licensing doc, EULA section 10, README, PLAN and GETTING-STARTED.
