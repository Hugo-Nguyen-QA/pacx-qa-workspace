# PROJECT DISCOVERY REPORT — PACX AUTONOMOUS WORKFORCE & 3D AI OFFICE

**Generated At:** `2026-11-11T12:00:00+07:00`  
**Primary Workspace:** `S:\pacx-qa-workspace`  
** Ecosystem Roots Discovered:**
1. `S:\pacx-qa-workspace` — Multi-Session Sub-Agent Orchestrator & 3D Operations Dashboard (`:3900`)
2. `S:\JOB\PACX\PACX` — Authoritative PACX QA Rulebook, Playbooks, Skills, Scheduled Scripts & Artifacts *(Strictly Read-Only)*
3. `S:\pacx-auth-bot` — 24/7 Authentication, 2FA Cloud Vault, Payment Card & Smoke Matrix Bot (`:3888`)
4. `S:\trello-claude-bot` — Trello Webhook/Poller, Card Brief Parser, Commit Watcher & UAT/Debounce Coordinator (`:3000`)
5. `S:\dev-watch-bot` — Multi-Project Dependency & CVE Security Monitor (`pacx`, `pi-bms`)

---

## 1. Discovered Components

### 1.1 Directory & Service Architecture
| Component ID | Path | Stack / Runtime | Entry Point / Port | Role in Ecosystem |
| :--- | :--- | :--- | :--- | :--- |
| `pacx-qa-workspace` | `S:\pacx-qa-workspace` | Node.js ESM (Zero npm deps), Three.js WebGL | `bot.mjs`, `lib/dashboard.mjs` (`127.0.0.1:3900`) | Core pipeline orchestrator, file-semaphore manager, multi-AI router (`claude`/`gemini`), live dashboard |
| `pacx-rulebook` | `S:\JOB\PACX\PACX` | Claude Code Workspace, PowerShell, Node.js scripts | `CLAUDE.md`, `playbooks/*.md`, `rules/*.md`, `tools/**` | Canonical QA rulebook, task artifacts (`outputs/reports/<ID>/`), workspace lock (`LOCK`), scheduled health/morning jobs |
| `pacx-auth-bot` | `S:\pacx-auth-bot` | TypeScript, Express, Playwright, Chrome MV3 Extension, Firebase RTDB | `src/server.ts` (`127.0.0.1:3888`), `dist/cli.js` | TOTP 2FA engine (`fa-job-2283d`), Stripe/Xendit test card injector, Playwright login/smoke matrix runner |
| `trello-claude-bot` | `S:\trello-claude-bot` | Node.js ESM, Express, Git bare mirror | `src/server.js` (`127.0.0.1:3000`) | Trello board webhook/poller, card brief extractor, `staging` branch commit watcher, 45m UAT delay & failure debounce |
| `dev-watch-bot` | `S:\dev-watch-bot` | Python 3 (`.venv`), GitHub Actions | `bot.py` (`projects/pacx`, `projects/pi-bms`) | Automated CVE/advisory and EOL scanner for `phat-phan-hs/pi-ecom-system` and `pi-bms` |

### 1.2 Rules, Skills, Playbooks, Prompts & Hooks Discovered
- **Master Instructions:**
  - `S:\JOB\PACX\PACX\CLAUDE.md` & `AGENTS.md` & `CONTEXT.md` (5 operating modes: `LEAD`, `TESTCASE`, `EXEC`, `DOC`, `AUDIT`; 7 uncollapsed states; Gates 1, 2, 4, 5).
- **Rule Modules (`S:\JOB\PACX\PACX\rules\`):**
  - `04-operations-access.md`, `05-analysis.md`, `06-test-cases.md`, `07-execution-evidence.md`, `08-bugs-retest.md`, `09-documentation.md`, `10-audit-release.md`, `11-report-closeout.md`, `12-workspace-links.md`, `15-knowledge-upkeep.md`.
- **Playbooks (`S:\JOB\PACX\PACX\playbooks\`):**
  - `00-session-start.md`, `01-triage.md`, `02-analyze.md`, `03-testcases.md`, `04-execute.md`, `05-bug.md`, `06-retest-regression.md`, `07-doc.md`, `08-report.md`, `09-status.md`, `10-feedback-upkeep.md`, `11-run.md`, `12-health.md`, `14-evidence-upload.md`.
- **Orchestrator Prompt Templates (`S:\pacx-qa-workspace\prompts\`):**
  - `_common.md`, `_auth.md`, `scan.md`, `plan.md`, `analyze-worker.md`, `analyze-merge.md`, `cases-worker.md`, `cases-merge.md`, `review-cases.md`, `sheet.md`, `sheet-gap.md`, `execute.md`, `execute-sf.md`, `execute-publish.md`, `retest-plan.md`, `retest-execute.md`, `review-results.md`, `bug.md`, `audit.md`, `state-merge.md`, `doc.md`, `close.md`.
- **Claude Slash Commands (`S:\JOB\PACX\PACX\.claude\commands\`):**
  - `qa-analyze`, `qa-bug`, `qa-close`, `qa-doc`, `qa-execute`, `qa-health`, `qa-help`, `qa-report`, `qa-retest`, `qa-run`, `qa-session`, `qa-status`, `qa-testcases`, `qa-triage`, `qa-upkeep`.
- **Claude Skills (`S:\JOB\PACX\PACX\.claude\skills\`):**
  - `diagnosing-bugs`, `graphify`, `grill-me`, `grilling`, `handoff`, `research`, `setup-matt-pocock-skills`, `to-questionnaire`, `wait-what`, `writing-for-agents`.
- **Claude Code Hooks (`S:\JOB\PACX\PACX\.claude\settings.json`):**
  - `PreToolUse` on `Bash|Grep` → `graphify hook-guard search` (timeout 10s).
  - `PreToolUse` on `Read|Glob` → `graphify hook-guard read` (timeout 10s).
- **MCP Tools Permitted (`S:\JOB\PACX\PACX\.claude\settings.json`):**
  - `mcp__claude-in-chrome__*` (`tabs_context_mcp`, `read_page`, `get_page_text`, `find`, `read_console_messages`, `read_network_requests`, `navigate`, `tabs_create_mcp`, `tabs_close_mcp`, `javascript_tool`, `computer`)
  - `mcp__claude_ai_Google_Drive__*` (`search_files`, `read_file_content`, `get_file_metadata`)
  - `mcp__claude_ai_Gmail__send_message`
- **Scheduled Tasks & Background Jobs:**
  - Windows Task Scheduler `\PACX-Morning` (`Ready`) → `S:\JOB\PACX\PACX\tools\scheduled\morning-launcher.ps1` (`preflight.ps1`, `site-crawl.ps1`, `render-check.js`, `run-email-fallback.ps1`).
  - Windows Task Scheduler `\PACX-WeeklyCleanup` (`Ready`) → `S:\JOB\PACX\PACX\tools\scheduled\weekly-cleanup.ps1`.
  - `S:\pacx-qa-workspace\watch.cmd` (`node bot.mjs watch`) → 30-min interval Mon–Fri 08:00–18:00 ICT (`state/watch.lock`).
  - `S:\pacx-auth-bot` continuous QA scheduler (`src/qa-engine/runner.ts`) & daily gateway-intel check.
  - `S:\dev-watch-bot\.github\workflows\check.yml` & `check-pi-bms.yml` (Mon/Wed/Fri 08:00 & 08:30 ICT).

---

## 2. Actual Agent Identities & 3. Roles and Responsibilities

Rather than fixed fictional avatars, the project consists of **5 classes of real autonomous entities** discovered from configuration and runtime telemetry:

### A. Human Authority (Gatekeeper)
1. **`human:hugo` (Human QA Lead — Hugo)**
   - **Responsibilities:** Final authority on Gate 1 (moving Trello card to `Internal QA`), Gate 2 (`gate2.approved` / `gap-rN.approved` on Google Sheet), Review Failure override (`review.accepted`), Documentation review, Gate 5 (`gate5.approved` release decision), and final deletion of `_to_delete/<ID>/`.

### B. Persistent Orchestrator & Scheduled Agents
2. **`orchestrator:bot` (`pacx-qa-workspace` Core Engine — `bot.mjs`)**
   - **Responsibilities:** Manages parallel task sessions (`state/task-<ID>.lock`), shared file semaphores (`session-0..N`, `browser-0`, `playwright-0`, `writer-0`), `PACX LOCK` acquisition, AI fallback chain resolution (`lib/ai.mjs`), and spawning/monitoring ephemeral job subagents.
3. **`scheduler:watch` (`bot.mjs watch` / `autoOnce`)**
   - **Responsibilities:** Periodic 30-minute scanner spawning `_scan` (`scan-<timestamp>`) subagents to resume unfinished tasks and trigger Playbook 06 retest rounds.
4. **`scheduler:morning` (`\PACX-Morning` — `morning-launcher.ps1` + Claude Morning Agent)**
   - **Responsibilities:** Pre-VPN PROD-SG probe, site crawls (`site-crawl.ps1`), headless render checks (`render-check.js`), Playbook 12 health check (`_health/health-YYYYMMDD.md`), Playbook 01 triage (`_triage/triage-YYYYMMDD.md`), unattended pipeline run (`pipeline-YYYYMMDD.md`), and daily email fallback (`email-YYYYMMDD.html`).
5. **`scheduler:weekly-cleanup` (`\PACX-WeeklyCleanup` — `weekly-cleanup.ps1`)**
   - **Responsibilities:** Weekly workspace hygiene and closed-task verification (`weekly-cleanup.txt`).

### C. Ephemeral Task Subagents (Dynamically Spawned per Task & Stage by `bot.mjs`)
Each AI job in `bot.mjs` (`KIND_META` + `config/ai.json`) is spawned as an isolated OS process (`claude` or `gemini` CLI, or `pacx-auth-bot` CLI) with its own PID, slot lease, status file, and JSONL transcript:
- **`subagent:<taskId>:plan`** (`kind: plan`, browser, default `claude:opus`) — Verifies Gate 1, reads Trello card, decomposes into 2–6 modules (`plan.json`).
- **`subagent:<taskId>:analyze-<moduleKey>`** (`kind: analyzeWorker`, 2–6 parallel workers per task, `claude:opus` or `gemini:pro`) — Traces source code for module `<moduleKey>` (`analysis-<key>.md`).
- **`subagent:<taskId>:analyze-merge`** (`kind: analyzeMerge`, `claude:opus`) — Synthesizes worker analyses into `outputs/reports/<ID>/analysis.md`.
- **`subagent:<taskId>:cases-<partitionKey>`** (`kind: casesWorker`, 4 parallel workers: `valid`, `special`, `related`, `api`, `claude:opus` or `gemini:pro`) — Designs test cases per partition (`cases-<key>.csv`).
- **`subagent:<taskId>:cases-merge`** / **`cases-merge-fix`** (`kind: casesMerge`, `claude:opus`) — Merges, numbers, deduplicates cases into `project/test-cases/<ID>.csv` and splits Storefront/Admin lanes (`lanes.json`).
- **`subagent:<taskId>:review-cases`** / **`review-cases-2`** (`kind: reviewCases`, `claude:sonnet` or `gemini:pro`) — Independent Reviewer validating test cases against `reviewer-checklist.md` Section 2 (`review-cases.md`).
- **`subagent:<taskId>:sheet`** / **`r<N>-sheet-gap`** (`kind: sheet`, browser, `claude:sonnet`) — Writes test cases to canonical Google Sheet tab `#<ID>`.
- **`subagent:<taskId>:signin`** (`pacx-auth-bot CLI`, playwright slot) — Signs into persistent Playwright profile for Storefront lane.
- **`subagent:<taskId>:execute-sf`** (`kind: executeSf`, playwright slot, `claude:sonnet`) — Executes Storefront test cases via `playwright-cli`.
- **`subagent:<taskId>:execute`** (`kind: execute`, browser slot, `claude:sonnet`) — Executes Admin/Chrome test cases on staging via Claude in Chrome + `pacx-auth-bot` extension.
- **`subagent:<taskId>:execute-publish`** (`kind: execute`, browser slot, `claude:sonnet`) — Uploads Playwright Storefront evidence to Google Drive and populates Sheet chips.
- **`subagent:<taskId>:<prefix>review-results`** (`kind: reviewResults`, `claude:sonnet` or `gemini:pro`) — Independent Reviewer checking execution results and evidence (`review-results.md`).
- **`subagent:<taskId>:<prefix>auth-smoke`** (`pacx-auth-bot CLI`) — Runs automated smoke flows (`login`, `register-individual`, `register-corporate`, `purchase`) when `plan.touchesAuthPayment === true` (`auth-smoke.json`).
- **`subagent:<taskId>:<prefix>bug-<caseNo>`** (`kind: bug`, 1..N parallel workers per failed case, `claude:sonnet` or `gemini:flash`) — Drafts defect report `outputs/bugs/<ID>/bug-<caseNo>.md`.
- **`subagent:<taskId>:<prefix>audit`** (`kind: audit`, `claude:sonnet` or `gemini:pro`) — Produces coverage/evidence/defect audit and Release Gate proposal (`report.md`).
- **`subagent:<taskId>:<prefix>state`** / **`close-state-<stamp>`** (`kind: stateMerge`, `writer-0` + `PACX LOCK`, `claude:sonnet`) — Updates `task-index.md`, `activity-log.md`, `briefing.md`, `handoff.md`, and runs `node tools/check-workspace.js`.
- **`subagent:<taskId>:r<N>-retest-plan`** & **`r<N>-retest-execute`** & **`g<N>-gap-execute`** — Retest and Gap execution subagents (Playbook 06).
- **`subagent:<taskId>:doc-<stamp>`** (`kind: doc`, browser, `claude:opus`) — Updates official Google Doc (Playbook 07).
- **`subagent:<taskId>:close-<stamp>`** (`kind: close`, browser, `claude:sonnet`) — Verifies Drive proofs and writes `cleanup-manifest.txt` (Rules 11).

### D. Companion Autonomous Bots (Independent Daemons & CLI Services)
- **`bot:pacx-auth-bot`** (`S:\pacx-auth-bot`, `:3888`)
  - Sub-components discovered:
    - `authbot:daemon` (`src/server.ts`, HTTP `:3888`, SSE extension reload, Firebase sync `fa-job-2283d`, TOTP `/api/2fa`)
    - `authbot:cli` (`dist/cli.js` — `matrix`, `smoke`, `signin`, `gateway-intel`, `accounts-check`)
    - `authbot:extension` (`chrome-extension/` — DOM bridge `PACX_CMD_*`, 2FA auto-fill, Stripe/Xendit test card auto-fill)
- **`bot:trello-claude-bot`** (`S:\trello-claude-bot`, `:3000`)
  - Sub-components discovered:
    - `trellobot:poller` (`src/server.js`, HTTP `:3000/diag`, Trello webhook/poller, UAT 45m buffer, failure settling debounce)
    - `trellobot:commit-watch` (`src/commit-watch.js`, bare git mirror `data/source-mirror.git`, commit smoke runner)
    - `trellobot:card-brief` (`src/card-brief.js`, structured card description parser)
- **`bot:dev-watch-bot`** (`S:\dev-watch-bot`)
  - Sub-components discovered:
    - `devwatch:pacx` (`projects/pacx/config.yaml` & `state.json` — monitors `phat-phan-hs/pi-ecom-system` Backend, Storefront, Portal)
    - `devwatch:pi-bms` (`projects/pi-bms/config.yaml` & `state.json` — monitors `phat-phan-hs/pi-bms`)

---

## 4. Parent-Child & Delegation Relationships

1. **`scheduler:watch` (`bot.mjs watch`)** ➔ spawns **`subagent:_scan:scan-<stamp>`** ➔ delegates **`orchestrator:bot` (`runTask(<ID>)`)** for each task in `scan.resume` and `scan.retest`.
2. **`orchestrator:bot` (`session:<ID>`)** ➔ spawns and coordinates stage subagents:
   - Sequential stage progression: `plan` ➔ `analyze` ➔ `cases` ➔ `review-cases` ➔ `sheet` ➔ `gate2 (human:hugo)` ➔ `execute` ➔ `review-results` ➔ `bugs-audit` ➔ `state` ➔ `gate5 (human:hugo)`.
   - Fan-out / Fan-in parallel delegation:
     - `plan` outputs `plan.json` (`modules[]`) ➔ fans out to `N` parallel `analyze-<module>` subagents ➔ fans in to `analyze-merge`.
     - `analyze-merge` fans out to 4 parallel `cases-<partition>` subagents (`valid`, `special`, `related`, `api`) ➔ fans in to `cases-merge`.
     - `review-cases` (if `FAIL`) ➔ delegates fix round `cases-merge-fix` ➔ re-verifies with `review-cases-2`.
     - `executeStage` runs `preflight` via **`bot:pacx-auth-bot`**, then fans out in parallel:
       - Playwright Lane: `signin` (`bot:pacx-auth-bot`) ➔ `execute-sf`
       - Chrome Lane: `execute` (assisted by `authbot:extension`)
       - Both lanes fan in to `execute-publish`.
     - `reviewResults` fans out in parallel: `review-results` || `auth-smoke` (`bot:pacx-auth-bot`).
     - `bugsAuditState` fans out in parallel: `bug-<caseNo>` (for each failed case in `fails.json`) || `audit` ➔ fans in to `state` (holding `writer-0` + `PACX LOCK`).
3. **`bot:trello-claude-bot`** ➔ triggers `orchestrator:bot` (`QA_RUNNER=bot`) or Claude CLI `/qa-run`, and invokes `bot:pacx-auth-bot` on new `staging` commits.

---

## 5. Workflow Definitions Discovered

1. **`wf:qa-main-pipeline` (Playbook 11 Main QA Pipeline)** — 11 stages (`plan`, `analyze`, `cases`, `review-cases`, `sheet`, `gate2`, `execute`, `review-results`, `bugs-audit`, `state`, `gate5`) with dynamic parallel worker branches.
2. **`wf:qa-retest-round` (Playbook 06 Retest & Gap Workflow)** — `retest-plan` ➔ `retest-execute` ➔ `review-results` (+ `auth-smoke`) ➔ `bugs-audit` ➔ `state` ➔ optional `sheet-gap` ➔ `WAITING_GATE2_GAP` ➔ `gap-execute`.
3. **`wf:qa-doc-update` (Playbook 07 Documentation Workflow)** — Guarded by `WAITING_GATE5`/`CLOSED` + `0 fails` ➔ `doc-<stamp>` (`claude:opus`).
4. **`wf:qa-closeout` (Rules 11 Close-out Workflow)** — `close-<stamp>` ➔ `tools\close-task.cmd <ID>` ➔ `close-state-<stamp>` under `PACX LOCK`.
5. **`wf:morning-health-triage` (Playbook 12 + 01 Scheduled Morning Workflow)** — `prod-sg-prevpn` ➔ `preflight.ps1` ➔ `site-crawl.ps1` ➔ `morning.prompt.md` (`_health` + `_triage`) ➔ `pipeline` ➔ `email-fallback`.
6. **`wf:auth-smoke-matrix` (`pacx-auth-bot` 4-Site Matrix Workflow)** — 4 sites (`SG`, `MY`, `TH`, `PH`) × flows (`login-storefront`, `login-corporate`, `login-portal`, `register-individual`, `register-corporate`, `purchase`, `cart`).
7. **`wf:dev-security-watch` (`dev-watch-bot` Security Advisory Workflow)** — GitHub manifest fetch ➔ npm bulk advisory scan ➔ OSV/EOL enrichment ➔ Discord alert.

---

## 6. Available Execution Telemetry

| Telemetry Source | Location | Data Provided | Granularity |
| :--- | :--- | :--- | :--- |
| Orchestrator Task State | `S:\pacx-qa-workspace\state\<ID>.json` | `stage`, `site`, `profile`, `retestRound`, `cost`, `history[]`, `jobs[key]` (`status`, `startedAt`, `endedAt`, `ai`, `pid`, `botPid`, `slot`) | Per-job & per-task |
| File Semaphores & Locks | `S:\pacx-qa-workspace\state\slots\*.lock`, `task-*.lock`, `watch.lock`, `S:\JOB\PACX\PACX\outputs\reports\_workspace\LOCK` | Holder PID, acquisition timestamp, lock string (`HELD \| Claude \| ...`) | Real-time |
| Subagent Stream Transcripts | `S:\pacx-qa-workspace\logs\<ID>\<job>.claude.jsonl`, `.gemini.jsonl`, `.err.txt` | Claude `stream-json` turns, `tool_use` calls (`Read`, `Write`, `Edit`, `Grep`, `Bash`, `mcp__claude-in-chrome__*`), cost/tokens, final `result` | Real-time streaming |
| Orchestrator Log | `S:\pacx-qa-workspace\logs\bot.log` | Timestamped session start/end/skip/halt/approve events | Line-by-line |
| Canonical PACX Task Index & Reports | `S:\JOB\PACX\PACX\project\knowledge\task-index.md`, `outputs/reports/<ID>/**`, `_to_delete/<ID>/` | All historical & open tasks (`#2`, `#346`, `#347`, `#349`, `#350`, `#351`, etc.), `plan.json`, `lanes.json`, `fails.json`, `report.md` | Artifact-level |
| Canonical PACX Activity Log & Transcripts | `S:\JOB\PACX\PACX\outputs\reports\_workspace\activity-log.md`, `morning-last-transcript.jsonl`, `pipeline-last-transcript.jsonl`, `email-fallback-last-transcript.jsonl` | Real execution history across CLI/Desktop/Scheduled runs | Event & turn-level |
| `pacx-auth-bot` Telemetry | `http://127.0.0.1:3888/api/status`, `S:\pacx-auth-bot\reports\matrix\*.json`, `reports\latest-matrix.json`, `reports\gateway-intel.json`, `data\site-gateways.json`, `data\accounts.json` | Daemon online/uptime, 2FA account count, 4-site matrix pass/fail/blocked cells, Stripe/Xendit doc drift | HTTP + JSON reports |
| `trello-claude-bot` Telemetry | `http://127.0.0.1:3000/diag`, `S:\trello-claude-bot\data\card-state.json`, `pending-failure-debounce.json`, `commit-smoke.json`, `card-briefs.json` | Poller status, in-flight cards, UAT buffer, failure debounce, git commit smoke runs | HTTP + JSON state |
| `dev-watch-bot` Telemetry | `S:\dev-watch-bot\projects\*\state.json` & `config.yaml` | Monitored components (`PacX Backend`, `Storefront`, `Portal`, `Pi-BMS`) and last advisory notification state | JSON state |

---

## 7. Missing Integration Points & Telemetry Gaps (Reported Transparently)

1. **Gemini CLI Step-by-Step Tool Telemetry (`PARTIAL / READ-ONLY STDOUT`):**
   - `gemini` CLI runs with `--approval-mode plan` and outputs only the final response body on stdout (`lib/ai.mjs`). Unlike Claude's `--output-format stream-json`, Gemini CLI does not emit intermediate `tool_use` JSONL events or token cost in `logs/<ID>/<job>.gemini.jsonl`.
   - *Mitigation:* Detect file mtime/size changes on `.gemini.jsonl` and OS process PID liveness (`pidAlive`), reporting state as `PROCESSING (Gemini Read-Only)` and transparently marking intermediate tool calls as `UNAVAILABLE (Gemini CLI stdout-only mode)`.
2. **Hardcoded 10-Role 3D Scene in Legacy `lib/dashboard.mjs`:**
   - Legacy `lib/dashboard.mjs` hardcoded `ROLES` (10 static avatars on a circle) and collapsed parallel subagents (e.g., 4 `analyze-*` workers or multiple concurrent tasks) into a single desk with `(×N)`.
   - *Mitigation:* Replace with the **Dynamic Organization Generator** (`lib/org-generator.mjs`) and **Dynamic 3D Office** (`lib/web/office3d.js`) so every discovered agent, companion bot, scheduled runner, and spawned task subagent receives its own dynamic 3D workstation in dynamically generated department/task rooms.
3. **Disconnected Historical/Attended PACX Tasks When `S:\pacx-qa-workspace\state\` Is Empty:**
   - Previously, `lib/dashboard.mjs` only read `S:\pacx-qa-workspace\state\*.json`, ignoring tasks recorded in `S:\JOB\PACX\PACX\project\knowledge\task-index.md` and `S:\JOB\PACX\PACX\outputs\reports\<ID>\` (such as `#346`, `#2`, `#350`, `#351`).
   - *Mitigation:* Implement the **PACX Workspace Read-Only Adapter** (`lib/adapters.mjs`) that merges live orchestrator `state/<ID>.json` with read-only task records and transcripts from `S:\JOB\PACX\PACX` (when running against the real PACX root, while keeping `PACX_BOT_HOME` isolated during self-tests).
4. **Polling-Only Dashboard Updates:**
   - Legacy dashboard relied solely on 3-second HTTP polling (`/api/state`).
   - *Mitigation:* Add a normalized **Event Ingestion Service** (`lib/events.mjs`) with **Server-Sent Events (`GET /api/events/stream`)** + REST snapshot (`GET /api/events`, `GET /api/discovery`) alongside `/api/state` for instant state transitions, deduplication, ordering, and automatic reconnection.

---

## 8. Recommended Visualization Architecture

```mermaid
flowchart LR
  subgraph Sources["Actual Project Sources (Read-Only Telemetry)"]
    S1["pacx-qa-workspace\nstate/, slots/, gates/, logs/"]
    S2["S:\\JOB\\PACX\\PACX\nCLAUDE.md, task-index.md,\noutputs/reports/, LOCK"]
    S3["pacx-auth-bot (:3888)\nreports/matrix, gateway-intel,\naccounts.json"]
    S4["trello-claude-bot (:3000)\ncard-state, commit-smoke,\ncard-briefs"]
    S5["dev-watch-bot & Task Scheduler\nprojects/*/state.json,\nPACX-Morning, WeeklyCleanup"]
  end

  subgraph Backend["Backend Source-of-Truth Layer (Node.js Zero-Dep ESM)"]
    AD["Integration Adapters\n(lib/adapters.mjs)"]
    DISC["Project Discovery & Agent Registry\n(lib/discovery.mjs)"]
    EV["Normalized Event Bus & SSE\n(lib/events.mjs)"]
    SE["Real-Time Agent State Engine\n11 States (lib/state-engine.mjs)"]
    WE["Workflow Reconstruction Engine\nDAG & Handover Graph (lib/workflow-engine.mjs)"]
    OG["3D Organization Layout Generator\nRooms, Desks, Pipes (lib/org-generator.mjs)"]
  end

  subgraph Frontend["3D Operations Interface (Three.js + Live Dashboard)"]
    SCENE["Dynamic 3D Isometric Office\n(lib/web/office3d.js)"]
    INSP["Agent & Connection 3D Inspector\nParent/Child/Workflow Nav"]
    TIMELINE["Live Operations Dashboard\nKPIs, Event Timeline & Filters"]
    DEMO["Isolated Demo Simulator\n(Strictly Separated from Live)"]
  end

  S1 & S2 & S3 & S4 & S5 --> AD
  AD --> DISC & EV
  DISC --> SE & WE
  EV --> SE & WE
  SE & WE --> OG
  OG --> SCENE & INSP & TIMELINE
  DEMO -. "Only when Demo Mode = ON" .-> SCENE
```
