# Decisions

Choices made while hardening the portal without supervision, newest first. Each entry says what
was decided, why, what the alternative was and how to undo it. Anything marked **Needs your
call** is a place where I picked the safest default but you may want something different.

Work is committed on the branch `hardening/cycle-1` (not pushed, not merged to `main`).

---

## Needs your call

- **The Matura demo runs in development-auth mode** (`MATURA_AUTH=dev`). Anyone who starts a
  demo can type any user id, tick "Installation operator" and see every organisation on that
  instance. That is fine for your laptop and for a throwaway demo stack; it is not fine for a
  public site if the same Matura holds anything real. Recommendation: run a separate,
  demo-only Matura stack (own database) behind the gateway, wiped nightly by
  `scripts/products.sh reset`. The launch page already tells visitors to leave "operator"
  unticked, but that is advice, not enforcement.
- **Port 8080 on this machine is a Tomcat**, and Keycloak's `8180` and your old `8989` setting
  point at nothing. The portal now targets Matura's real ports (6001/6002). If you intended a
  different host mapping for Matura, change `MATURA_UPSTREAM` in `.env`.
- **The DevFlow `demo` account was created on your running DevFlow** (see D-2026-10-28-4).
  Remove it with `docker exec langchain-app-1 python -m app.server.manage disable-user demo`
  if you do not want it there.

- **Two of the three source repositories are private, but the site says "the source of every
  product is public".** `marunsct/DevFlow` is public; `marunsct/AgentCanvas` and
  `marunsct/Platform` return 404 to visitors. I changed the product pages so private repos no
  longer render a dead link (they point to the source-access help article instead), but I did
  not change the claim in `content/help/source-access.md`, `pricing` and the licensing docs,
  because that is your licensing position. Either publish the repos before launch or soften
  those sentences. Flip `repo.public` in `src/lib/products.ts` once a repo is public.

---

## 2026-10-28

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
routes `/__ownstack/enter` on that host to the portal, which swaps it for a host-only cookie.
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
