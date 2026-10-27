---
title: AgentCanvas 0.32.3
description: "A real sandbox service for workspace code, runs that survive replicas and restarts on every framework, parallel branches, framing allow-lists for share links and keyboard access to the canvas."
order: 2
updated: 2026-10-28
---

Versions follow semver. Dates are UTC. Image tags: `registry.ownstack.example/agentcanvas/api:<version>` and `registry.ownstack.example/agentcanvas/web:<version>`.

## 0.32.3 — 2026-10-20

- Changed (web): the signed-in user, organisation and role are state, so components that use them redraw when they change.
- Added: a test that the framework versions written in the export lists, the interop module, the CrewAI code generator and the CI matrix agree, so a version bump in one place fails until the others follow.

## 0.32.2 — 2026-10-19

- Added (web): the canvas can be used from the keyboard. Palette items add on Enter or Space; every port on a block is a focusable button that opens the "what can connect here?" menu, so blocks can be wired without a mouse. Blocks announce their name and type to screen readers.

## 0.32.1 — 2026-10-19

- Fixed (web): while an agent streams its answer the canvas no longer rebuilds every node for each token. Streamed text reaches the canvas at most about eight times a second and always ends on the full text; the Run panel still shows every token.

## 0.32.0 — 2026-10-19

- Changed: parallel branches now run in parallel on Pydantic AI, Agno, the Microsoft Agent Framework, Strands, LlamaIndex, CrewAI, Google ADK, the OpenAI Agents SDK and Echo. They used to run one after another, so a slow branch delayed the others and a later branch could see an earlier branch's update. Each step in a round now gets the values the round started with, and the round's updates merge afterwards through each field's reducer.
- Changed: a step that asks a person no longer loses the work of its siblings that finished.
- Fixed: Strands workers failed to start because a default was passed twice; a worker's extra environment now overrides the defaults.

## 0.31.1 — 2026-10-19

- Changed: the local Docker app (`make docker-up`) runs workspace code in the sandbox service too: same image, none of the API's keys or database access, read-only root, no route out. Nothing to configure (`AGENTCANVAS_SANDBOX_TOKEN` has a local default).

## 0.31.0 — 2026-10-19

- **Security:** a real sandbox. Workspace code runs in a service of its own (`AGENTCANVAS_SCRIPT_EXECUTION=remote`). For each call the API sends the project's files, the function and its input; the service unpacks them into a fresh temporary directory, runs the call with the usual limits and no network, returns the result and deletes the directory. It has no database credentials, keys or other projects' files, refuses unsafe archives, and checks a bearer token (`AGENTCANVAS_SANDBOX_TOKEN`).
- Changed: production defaults to it. `compose.prod.yml` runs a `sandbox` service (read-only root, all capabilities dropped, process and memory limits, an internal network only the API shares) and the Helm chart a sandbox Deployment, Service and NetworkPolicy. **Set `AGENTCANVAS_SANDBOX_TOKEN`** (32+ random characters) in `.env.prod` or the Helm secret. The hosted edition accepts `remote`.
- `docker`, `subprocess`, `inprocess` and `langsmith` work as before; egress allow-lists in `sandbox.json` still need `langsmith`.

## 0.30.1 — 2026-10-19

- Changed: in staging and production, an API running workspace code in-process or as a child process logs a `sandbox.not_isolated` warning at start-up.

## 0.30.0 — 2026-10-19

- Added: share links choose which sites may frame their chat page. Builders list the sites (`https://example.com`, `https://*.example.com`) under **Share as an app or a chat widget**; nginx asks the API per link and sets `frame-ancestors` to those sites. Nothing listed keeps today's behaviour (any site), so embedded widgets keep working until their owner narrows it. Migration `c9e1a7d3f5b2` adds `deployment_share.frame_origins`.

## 0.29.1 — 2026-10-19

- Fixed: Echo keeps paused runs with their conversation like every other framework, so a resume on another replica or after a restart works.
- Fixed: a run uses its own project's workspace even when the process has no entry for it (a replica that never loaded the workflow, or a restart).

## 0.29.0 — 2026-10-18

The second round of fixes from the deep review (0.28.1 has the first). Several of these are the "does not scale out" limits earlier versions documented.

- Fixed: **paused runs live with their conversation.** CrewAI, Google ADK, the flow-engine frameworks, Mastra and the OpenAI Agents SDK kept a paused run in the memory of the API process that paused it, so a resume on another replica or after a restart failed. Migration `b8d2f6a0c4e7` adds `thread.paused_state`; several API replicas now work for every framework.
- Fixed: **one run per conversation across replicas.** A run claims its thread in the database; a second replica's run on the same conversation gets 409.
- Fixed: row-level security covers every database session of a Matura request, including those the runner, Copilot, gates, audit log and knowledge search open.
- Fixed: the OpenAI Agents SDK and Echo engines had superstep bugs (a join inside a loop firing early, a join after a route not taken ending the run at the recursion limit, a resumed round running the next round's steps twice).
- Fixed: workspace saves run git and ruff in a worker thread, one at a time per workspace, instead of stalling every stream; a slow user regex no longer fails the other searches it shared the pool with.
- **Security:** framework workers get an allowlisted environment (no database URL, keys or cloud credentials), a run whose worker is silent for 10 minutes ends with a timeout, and with `subprocess` sandboxes the API process is made non-dumpable on Linux so a same-user script cannot read the server's memory or environment through `/proc`.
- Added: check **P007** (a warning that the workflow's framework does not apply node policies) and **E999** (a validation check that fails is reported instead of turning every edit into a 500); a workflow written by a newer AgentCanvas gets a plain message; request bodies over 20 MB get 413 from the API itself.
- Changed: `compose.prod.yml` requires `LANGGRAPH_AES_KEY` (checkpoints encrypted at rest) and no longer asks for one API replica.

## 0.28.1 — 2026-10-18

Fixes from a whole-codebase review; the critical and high-severity findings that needed no new design.

- **Security:** all workspace code now runs in the sandbox. With `AGENTCANVAS_SCRIPT_EXECUTION` other than `inprocess`, Python tools used to be imported into the API process (where they could read every project's decrypted secrets), and Script steps under `tools.`, `nodes.` or `events.` skipped the sandbox. Every tool call is now one sandbox run and the server never imports the module.
- **Security:** every run passes the security rules first (E041, E042, E043, E080), including runs started by cron, webhooks, event handlers and hand-over, which previously ran the draft unvalidated.
- **Security:** the API connects as an ordinary database role. `compose.prod.yml` runs `python -m agentcanvas.db.app_role` after migrations and connects as `agentcanvas_app` (new required `POSTGRES_APP_PASSWORD`), so Postgres row-level security applies; the Helm migrate Job does the same with `MIGRATE_DATABASE_URL`, `APP_DB_USER`, `APP_DB_PASSWORD`. Matura mode refuses to start in `staging`/`prod` on a role that bypasses RLS.
- **Security:** `compose.local.yml` (no sign-in) binds to `127.0.0.1` only; `WEB_BIND=0.0.0.0` opens it deliberately.
- Fixed: pauses on CrewAI, Google ADK, the flow-engine frameworks and Mastra reused a decided inbox item at a second pause on the same block; pause ids are now unique per run.
- Fixed: hand-over after a redeploy restarted runs of frameworks without saved state from the beginning; they now end with an error that says to start again.
- Fixed (web): queued edits survive opening another workflow and 409 conflicts; closing a tab with unsaved edits asks first; run and Copilot streams stop when the editor is left and a stale run's events cannot land in a fresh panel.
- Changed: `pyproject.toml`, `package.json` and the Helm chart's `appVersion` follow the API version; `compose.prod.yml` documents that `subprocess` is limits only and that non-LangGraph flows need `API_REPLICAS=1`.

## 0.28.0 — Matura workspaces, database isolation, portal links, audit sink

- Added: Matura **workspaces** group projects (`project.workspace_id`, `GET /v1/workspaces`, `GET /v1/projects?workspace_id=`, `PUT /v1/projects/{id}/workspace`); a workspace picker on Home. Matura mode only.
- Added: **row-level security on Postgres**. Forced `agentcanvas_tenant` policies on the 35 organisation-owned tables; in Matura mode every signed-in transaction sets `matura.tenant_id`; API connections start with `agentcanvas.all_tenants=on` so background work and the `dev`/`oidc` modes behave as before. `db/rls.py` lists every table as covered or exempt and a test fails when a new table is neither.
- Added: links to Matura's customer portal (`AGENTCANVAS_MATURA_PUBLIC_URL`, `AGENTCANVAS_MATURA_PORTAL_URL`); `GET /v1/me` returns `portal_url`.
- Added: an audit sink for security-relevant entries; `AGENTCANVAS_MATURA_AUDIT_URL` sends each as a signed CloudEvent (placeholder until Matura has an audit ingest API).
- Changed: shared data mode only; a token whose `pmode` is `schema` or `database` is refused with 503.

## 0.27.0 — Sign-in through Matura

- Added: `AGENTCANVAS_AUTH_MODE=matura`. The token names the organisation (`tid`) and its permissions (`perms`); the highest role whose permissions the token carries in full applies. People in several organisations switch with a picker.
- Added: Matura webhooks (`POST /v1/matura/events`, HMAC-signed) and the change feed keep organisations, people and roles current; `matura_*` contract tables on every install (empty unless used); `matura/manifest.json` with four permissions and four starter roles; passes Matura's 19-check conformance suite.
- Changed: in Matura mode the member and invitation endpoints answer 409 and Members is read-only with a link to the portal.

## 0.26.3 — Every framework in the Docker app by default

- Changed: the API image built for the Docker app includes every framework runtime (CrewAI, Google ADK, Pydantic AI, Agno, Microsoft Agent Framework, Strands, LlamaIndex, Mastra) so their workflows run without extra steps. The image is several GB; `FRAMEWORKS=none` or a list builds a smaller one. Production images still opt in per framework.
- 0.26.2 before it: "Runtime not available" in Docker fixed by building frameworks into the image; the Framework setting says what is not set up and `GET /v1/frameworks` returns `ready` and `setup`; **Download code** can package a workflow for any installed framework (`export.zip?framework=`); Full mode fits a 1,280 px window.
- 0.26.1 before it, **security:** a workflow's name, description or block ids can no longer become code in generated Pydantic AI, Agno, Microsoft Agent Framework, Strands, LlamaIndex, OpenAI Agents SDK, CrewAI, Google ADK or Mastra modules; Mastra prompt templates refuse `constructor`, `prototype` and `__proto__`; share-page visitors no longer see internal step tokens or pre-redaction text, cannot approve, and have a per-address rate limit (`AGENTCANVAS_RATE_LIMIT_PER_SHARE_CLIENT`); knowledge uploads are linear-time on pathological Markdown and refuse Word files that unpack past 100 MB; importers no longer take exponential time on many-branch files.
