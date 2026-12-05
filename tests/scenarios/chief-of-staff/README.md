# Chief of Staff — Multi-Week Executive Scenario Suite

An **on-demand**, end-to-end scenario suite that exercises MemberJunction's Chief of Staff platform across a simulated **21-day (Days 1–21)** "Day in the Life of a CEO" arc with real LLMs, real database Row-Level Security (RLS), realistic multi-speaker meeting transcripts, mock external work-surface connectors, and an optional live MJ Explorer Playwright walkthrough.

> **On-Demand Execution & Database Safety:** This suite is intentionally excluded from default CI unit and deterministic integration runs because the live runner invokes real LLM providers and web research sub-agents. Run the live runner **only** against an isolated disposable scenario database: `--confirm-db <dbName>` (or `COS_SCENARIO_CONFIRM_DB=<dbName>`) is required and must match `DB_DATABASE`, and `--ceo-email` must reference an existing MemberJunction user in `MJ: Users`. By default, the runner deletes scenario-created domain rows (tasks, transcripts, meetings, notes, decisions, field suggestions, work activities, home-thread details, newly created home conversation, agent persona overrides, and newly created non-CEO persona users/roles), archives any newly instantiated Chief of Staff agent instance (`Status = 'Disabled'`, `IsPrimaryInstance = false`), and restores pre-existing org/user settings on exit unless `--keep-data` is explicitly passed for UI inspection; immutable MemberJunction audit, action-execution, and agent-run logs remain for traceability under the pre-existing CEO user, so always use a disposable database.

---

## What the Scenario Validates

### Executive Organization & Q2 Strategic Plan

- **CEO:** `Alex Mercer` (mapped to the configured authenticated MJ test user supplied via `--ceo-email` or `COS_SCENARIO_CEO_EMAIL`)
- **Personalized Chief of Staff Agent Instance (`InstantiationMode = 'Required'`):** `Morgan — Alex Mercer's Chief of Staff`, a dedicated user-owned `MJ: AI Agents` instance (`BaseAgentID = Chief of Staff`, `OwnerUserID = CEO`, `IsPrimaryInstance = true`, `InstantiationMode = 'None'`) configured with custom communication style (`MJ: AI Agent Personas` tone/speaking style: *bottom-line-up-front, concise, numbers-first, zero fluff, candid about risks*) and explicit CEO standing rules in `AdditionalInstructions` (3-bullet SMS briefing cap, `Draft Only` external email approval, \$0.50/run read-only proactive research bounds, immediate Q2 Priority 1 slip / >50% unaligned effort alerts). All Home Thread turns, governance policies, work surfaces, SMS wakes, proactive research delegations, Field Suggestions, and Strategic Divergence alerts bind to Morgan rather than the base template.
- **Direct Reports:** `Sarah Chen` (VP Engineering), `Marcus Vance` (VP Sales), `Priya Nair` (Head of Product), `David Morales` (VP Operations)
- **Non-CEO Isolation Verifier:** `Taylor Brooks` (standard UI role, non-Owner) used with CEO positive-control probes to prove native database RLS isolation
- **Q2 Strategic Priorities:**
  1. **Launch Enterprise Self-Serve Onboarding** (Target: Day 18, 45% target effort share)
  2. **Expand into the US Association Market Vertical** (Target: Day 21, 30% target effort share)
  3. **Cut Customer Onboarding Time-to-Value by 40%** (Target: Day 21, 25% target effort share)

### End-to-End Capabilities Verified Across Days 1–21

| Day | Capabilities Exercised | Key Invariants Verified |
|---|---|---|
| **Day 1** | Personalized Chief of Staff instance creation (`Morgan`), Work Surfaces sync (Mail, Calendar, Teams, Slack), user-scoped Attention Pass (`UserIDs: [ceoUser.ID]`), CEO mobile SMS wake-up, real LLM 3-bullet morning briefing, Executive Strategy Sync `.vtt` transcript ingestion, Proactive Research Delegation (`AutoWithinBounds` + `Propose`) | Personalized `MJ: AI Agents` instance (`Morgan`) is distinct from the `InstantiationMode = 'Required'` base template with active persona style and CEO standing rules; unfollowed channels and disabled DMs excluded fail-closed; `MJ: Work Activities` stores references and summaries only (zero raw body canary leakage across every persisted column, `IsObservedContent = 1`); SMS turn carries explicit `ConversationDetailSourceType` provenance; real `Research Agent` produces a cited brief on US association market size and headcount in the durable Home Thread; second question posts a 1-click proposal card at \$0 spend. |
| **Day 3** | Engineering 1:1 `.vtt` transcript ingestion, Private vs. Shared meeting notes, positive-control + non-CEO RLS isolation (`Taylor Brooks`), evidence-bound `MJ: Field Suggestions` (auto-apply policy evaluation, `Suggest`, `Accept`, and `Undo`) | Every `RunView` probe must succeed (`Success = true`); positive control confirms CEO sees every private resource while `Taylor Brooks` sees zero CEO Home Thread messages, zero `MJ: Work Activities`, zero private transcripts, and zero private meeting notes; `Undo Field Suggestion` restores the exact prior task field value. |
| **Day 7** | Inbound VP Sales email via `MJ: Communication Logs` (explicit Email provider message type), `Reply To Inbound Message` under `Draft Only` policy, Slack `IncludeDirectMessages` opt-in toggle, second CEO SMS wake-up, Sales Pipeline `.vtt` transcript | `Reply To Inbound Message` returns `Success = true`, exact `ResultCode = 'DRAFT_ONLY'`, `ResultJSON.sent = false`, and creates zero outbound `Sending` `MJ: Communication Logs`; enabling `IncludeDirectMessages` begins observing DMs while preserving zero raw body persistence; Day 7 SMS routes into the **same** durable Home Thread with a live LLM follow-up. |
| **Day 14** | Operations & Engineering Capacity Review `.vtt` transcript, unplanned legacy work accumulation (>70% effort), second Priority 1 slip recorded via `MJ: Field Suggestions` | Evidence-bound task slip updates link directly to Day 14 transcript segment timestamps without overwriting Field-Suggestion-managed fields. |
| **Day 21** | Executive Check-In `.vtt` transcript, `AnalyzeStrategicDivergence` over the deterministic 21-day signal arc (`BuildDay21StrategicSignals` bound to the seeded task IDs), Home Thread alert delivery, and real LLM executive recovery synthesis | Detects `High`-severity divergence (`unaligned_effort_drift`, `repeated_milestone_slips`, `unaddressed_blockers`) naming concrete tasks, owners, and due dates, then posts both the structured alert and synthesized recovery memo into the durable Home Thread. |

---

## Directory Layout

```text
tests/scenarios/chief-of-staff/
├── README.md
├── tsconfig.json
├── vitest.config.ts
├── __tests__/
│   └── scenario-suite.test.ts        # Fast deterministic unit tests (no DB or LLM required)
├── fixtures/
│   ├── world-model.ts                # Personas, Q2 Strategic Plan, initial tasks, meeting metadata
│   ├── mock-events.ts                # Inbound emails, calendar schedule, Teams/Slack/SMS fixtures
│   └── transcripts/                  # 5 multi-speaker WebVTT (.vtt) transcripts across Days 1-21
│       ├── day01-strategy-sync.vtt
│       ├── day03-eng-1on1.vtt
│       ├── day07-sales-pipeline.vtt
│       ├── day14-ops-review.vtt
│       └── day21-exec-checkin.vtt
└── src/
    ├── types.ts                      # Strongly-typed scenario models and report contracts
    ├── vtt-parser.ts                 # WebVTT diarized speaker/timestamp parser
    ├── mock-bridges.ts               # BaseWorkSurfaceSource mock drivers + LocalJsonCommunicationProvider seeder
    ├── tasks-adapter.ts              # Entity-layer adapter for MJ Core Tasks/Transcripts + optional BizApps Tasks
    ├── scenario-runner.ts            # Days 1-21 live orchestrator with real LLMs, RLS checks, and teardown
    ├── report-writer.ts              # Structured Markdown and JSON verification report generator
    ├── cli.ts                        # CLI entry point with explicit database confirmation guard
    └── playwright-walkthrough.ts     # Live MJ Explorer Playwright UI verification & screenshot capture
```

---

## Running the Suite

### 1. Deterministic Unit Checks (No Database or LLM Required)

```bash
pnpm run test:scenario:cos:unit
```

### 2. Full Live Days 1–21 Executive Scenario (Real Database + Real LLMs)

Prerequisites:
- A migrated **disposable** MemberJunction SQL Server database (configured via `DB_HOST`, `DB_PORT`, `DB_DATABASE`, `DB_USERNAME`, `DB_PASSWORD` in `.env`)
- At least one configured LLM provider key in `.env` (for example `OPENAI_API_KEY` or `GEMINI_API_KEY`, plus `GOOGLE_CUSTOM_SEARCH_API_KEY` / `GOOGLE_CUSTOM_SEARCH_CX` for web research)
- Optional: BizApps Tasks schema (`__mj_BizAppsTasks`) installed on the target database (automatically detected; falls back cleanly to MJ Core entities when absent)

```bash
pnpm run test:scenario:cos -- \
  --confirm-db MJ_COS_CEO_SCENARIO \
  --ceo-email ceo@example.com \
  --report /tmp/cos-ceo-report.md \
  --json-report /tmp/cos-ceo-report.json
```

Pass `--keep-data` only when keeping seeded scenario rows on a disposable database for a follow-up MJ Explorer Playwright walkthrough; omit it (or pass `--cleanup`) to automatically remove scenario-created records and restore pre-existing settings on exit.

### 3. Live MJ Explorer UI Walkthrough & Screenshot Capture

With `MJAPI` and `MJExplorer` running against a `--keep-data` scenario database (and test credentials `HEADLESS_AUTH0_TEST_UID` / `HEADLESS_AUTH0_TEST_PWD` in `.env`; optionally set `COS_SCENARIO_NON_CEO_EMAIL` / `COS_SCENARIO_NON_CEO_PWD` to also capture an isolated non-CEO browser session):

```bash
pnpm run test:scenario:cos:ui -- \
  --base-url http://localhost:4201 \
  --out-dir /tmp/cos-ceo-screenshots \
  --summary-json /tmp/cos-ceo-report.json
```
