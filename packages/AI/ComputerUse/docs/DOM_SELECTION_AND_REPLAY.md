# DOM Selection and Replay

How a Computer Use test stops paying a vision model to rediscover the same clicks every run.

---

## The idea in one paragraph

A Computer Use test drives a real browser with a model in the loop, which is what makes it worth having and also what makes it expensive. But a test that passed yesterday against a build that changed nothing it touches will pay full model price to derive the same steps again today. So: **the first run compiles, later runs execute.** A passing run is distilled into a *replay script* — an ordered list of concrete actions — that later runs play back through the same browser adapter with no screenshots and no model calls. The model comes back only when replay stops working, which is exactly when something changed and re-deriving is worth paying for.

Two halves make that possible. **DOM selection** is what lets a run be recorded at all. **Replay** is what executes the recording.

---

## Part 1 — DOM selection (element grounding)

Without grounding, the model looks at a screenshot and emits coordinates: *click (412, 260)*. You cannot record that. A pixel is not a thing; it's where a thing happened to be on one render at one viewport size.

With grounding, the adapter walks the live DOM before each step and hands the model an **indexed list of interactive elements**:

```
[0] button  "Switch application — current: Home"
[1] link    "Data Explorer"
[2] textbox "Search entities..."
...
```

The model then acts by index — *click element 1* — and the recorder can write down the element it actually chose: its role, its accessible name, and a selector. That's a durable identity, and it's what makes a script a script.

The probe (`browser/element-extraction.ts`) is deliberately app-agnostic: standard interactive tags, WAI-ARIA widget roles (including `treeitem`, `tab`, `option`, `menuitem*`, `searchbox`, `spinbutton`, and `slider`), and click affordances only. No app-specific selectors. It skips hidden and zero-size elements and stays within (or near) the viewport.

If the controller still emits a raw coordinate click, the engine probes the live DOM at `(x, y)` right before clicking (`ExtractElementAtPoint`) to capture the underlying interactive/clickable element's selector, role, name, and scope — so valid clicks on real UI controls still record deterministically while clicks on empty background remain unrecordable.

Grounding is **on by default** (`elementGrounding`, default `true`). It is the precondition for everything below: without an element list a recorded click has no durable identity, so `isRecordableRun` refuses the trace and the test never leaves the `llm` tier. Set it `false` only to fall back to coordinate/vision mode deliberately.

> **It never throws.** A probe failure, an absent page, or a renderer that stops answering all yield an empty list, and grounding degrades to coordinates. The call is bounded by a timeout because `page.evaluate()` is the one Playwright call that ignores `setDefaultTimeout()` — a silent renderer would otherwise hang the run forever.

---

## Part 2 — What a recorded step looks like

Each step in a script is an action plus the conditions that make it safe to replay:

```jsonc
{
  "Instruction": "Open the application switcher",   // why, for humans reading the diff
  "UrlBefore": "http://localhost:4200/",
  "Action": {
    "Method": "click",
    "Target": {
      "Role": "button",                             // heal fallback
      "Name": "Switch application — current: Home", // heal fallback
      "Selector": "xpath=/html/body[1]/...",        // primary
      "Scope": "group:All applications",            // disambiguates twins
      "BoundingBox": { "XMin": 876, ... }           // weakest signal
    }
  },
  "Precondition":  { "WaitForTarget": true, "UrlPattern": "http://localhost:4200/" },
  "Postcondition": { "UrlPattern": "https://…/u/login" }
}
```

- **Precondition** — fail fast. If the target never becomes attached and visible within the bound, the step diverges rather than clicking into the void.
- **Postcondition** — confirm the step actually advanced the page the way it did when recorded. A click that silently does nothing is a divergence, not a success.
- **GoalPostconditions** (on the script, not the step) — deterministic end-state assertions distilled from the passing run. **This is what keeps the tier free**: a replayed run is scored against these, not against a model verdict.

### What is not recorded, and what does not replay

A passing run is saved as a script only when each action can be done again from the page alone.

**The run is refused** (log line `Not recording trace: …`):

- A click on a position that matches no extracted element. The recorder first looks for an element with the same box. If there is none, it uses the smallest element under the click point, but not one that scrolls and not one with more than 4 times the area of the click box. Before a position click the adapter reads the topmost DOM element at the point, and a listed element is a match only if it is that element or holds it, so an element that a popover covers is not a match. Row checkboxes with no role, expand arrows and clickable `div` cards are the usual cases.
- A `Drag` action.
- A `Type` action with no selector when the focus is not known. The focus is known after a click or a type on an element, and stays known through keypresses, waits and scrolls. Such a step is stored as a `type` step with no `Target`, and replay types with the keyboard.
- A `KeyDown` of a key that is not a modifier, or an action other than a click or a key press while a modifier key is held.
- A tool call.

**Modifier keys.** A click stores the keys held during it in `Modifiers` (Shift, Control, Alt, Meta, ControlOrMeta), with its button and click count, and replay holds the same keys. The keys come from the click's own `Modifiers` and from a `KeyDown` that has no `KeyUp` yet, also from an earlier step. A `KeyDown` / `KeyUp` makes no step of its own. A `Keypress` stores its modifiers and the held keys as one chord.

**The run is recorded, but the script can diverge:**

- **Actions of one step share one element list.** The list is read at the start of the step. If the first action changes the page, the role, name and selector stored for a later action describe the page before the change.
- **The entry URL of a step is a precondition.** When the app goes to a new page after a delay, the recorded URL can be the old page, and replay then sees the new one.
- **Role and name are the repair signal.** A target whose name is its content (a code editor) or that has no stable name (a diagram node) cannot be found again after it changes.

A browser-native `<select>` is recorded as a `select` step: the option label is in `Text`, and replay chooses the option with that label. The element list shows the selected option and up to 25 options.

**Hover.** The element list leaves out elements that cannot be seen, so a button that shows only while the mouse is over its row is not in the list. The model uses `HoverElement` on the row to show it. This is recorded as a `hover` step with the row as its target, and replay moves the mouse over the same row. The mouse goes to the point that a click on the element uses.

**Click point.** A click on a listed element and a replayed click go to the same point: the center of the element, or, when the center is on a link, button or field inside the element, the nearest free point. So a click on a list row does the same thing when it is recorded and when it is replayed.

Test authors: see "What makes a test hard to script" in `metadata-optional/regression-test/README.md` for how to write a goal inside these limits.

---

## Part 3 — The three tiers

Which tier a run takes is decided per test, from the script it already has (`engine/trace.ts`):

| Tier | When | Cost |
|---|---|---|
| `replay` | recorded build hash **equals** the live build hash — nothing could have moved | zero model calls |
| `replay-with-heal` | build identity differs, or is unavailable (**the common default**) | zero model calls unless a step diverges |
| `llm` | no script yet, or the heal rate crossed its threshold — the UI has drifted past the cache | full price |

If a replay diverges, the run **falls back to the model within the same attempt**. Three deliberate details:

1. The fallback **restarts clean** rather than inheriting the failed replay's memo. Priming a fresh run with another run's partial progress made the agent behave as though work had been done that its context never performed.
2. A replay is **never re-recorded** — that would launder healed selectors into storage without re-deriving them. The fallback run is not recorded either: the failed replay already changed saved settings and data, so the model did not start from the state a replay starts from. To record a new script, run the test with `CU_FORCE_TIER=llm` (or `forceTier: 'llm'`) on a clean database; the regression LLM lane does this in its second run.
3. A test can refuse the fallback with `AllowLLMFallback: false`, taking the divergence as the result. Default is `true`. Turn it off wherever a silent re-derivation would paper over the very regression the test exists to catch. That governs re-deriving the *whole goal*; to stop a *single step* being repaired during replay, see `replayHeal` in Part 4. With the fallback off (for the test, or for the run with `CU_REPLAY_ALLOW_LLM_FALLBACK=false`), a script that cannot be used — for example, the goal changed after it was recorded — fails the test with that reason; the model does not run.

### How a replayed tour is judged

A test with checkpoints walks several sections, and each section is on screen for only part of the run. Replay captures a frame before each step, and the script stores the step where the recording run confirmed each checkpoint (`CheckpointsSeen`), or `EndCheckpoints` for the ones it confirmed after the last step. After the last step, each checkpoint that a URL or element assertion did not settle is judged with its own judge call:

1. **On its own frame** — the frame of its recorded step, or else the last frame whose URL matches its URL assertion.
2. **On the frames between its neighbors** — when its own frame does not show it, or when it has no own frame. A tour walks its checkpoints in order, so the section is on screen between the frame that confirmed the checkpoint before it and the frame that confirmed the checkpoint after it. The frames are judged oldest first, at most 8, and only those whose URL matches the checkpoint's URL assertion. The first frame that confirms it bounds the window of the next checkpoint.
3. **At the end state** — a fresh capture after the last step.

A checkpoint whose own frame did not confirm it takes the order 1, 2, 3. A checkpoint with no own frame takes 3, then 2, because the end state is the real frame of the last section and needs no extra call. So a recorded frame that is one step off, or a section the recording confirmed only at the end, does not fail a replay whose frames show every section.

The judge reads the screenshots and what replay did at each step (for example `[replay] DONE: clicked button "Save"`). It does not read the reasoning of the recording run, which often claims a checkpoint ("verifying checkpoint (4) …"). So a checkpoint passes only when a screenshot shows it, and a criterion that no screenshot can show (a part below the fold that the script never scrolls to, or two states at once) fails until its criterion or its script changes.

---

## Part 4 — When a selector goes stale: the heal ladder

SPAs re-render, so an absolute XPath recorded yesterday may match nothing today. Rather than fail immediately, replay re-resolves the target by role + name against a fresh element list (`engine/replay.ts`, `reresolveTarget`):

| Confidence | Situation |
|---|---|
| `0.9` | exactly one element matches role + name |
| `0.75` | several match, but the recorded position picks one out |
| `0.6` | one element matches by name *substring* |
| `0.3` | several match and nothing separates them — **ambiguous** |
| `0` | nothing matches |

A heal is accepted at **≥ 0.6** (`DEFAULT_HEAL_CONFIDENCE_THRESHOLD`). Below that, replay **declines and diverges on purpose** — a confidently wrong click is far worse than a slow re-derivation, because it takes the run somewhere plausible and fails later for a reason that looks unrelated.

### Why `Scope` exists

Role + name is not always a unique identity. The app launcher lists each application **twice** — once in a usage-ordered "Recent applications" grid and once in an alphabetical "All applications" grid. Two elements, same role, same name. The recorded XPath points at whichever grid the app was in that day, and the healer correctly refuses to guess between them.

`Scope` records the nearest labelled ancestor region (`group:All applications`), which tells the twins apart. It's absent on recordings made before regions were captured, so it degrades rather than breaks — and a script has to be re-recorded to gain one.

### Turning the ladder down, or off

> Named `replayHeal` on a test's `Configuration` (the driver layer) and `ReplayHeal` on `RunComputerUseParams` (the engine layer). The driver reads the first and sets the second; calling `Replay()` directly, you set `ReplayHeal` yourself.

Healing is what makes a script survive ordinary UI churn. It is also, for a script you have decided to trust, exactly the wrong behaviour: a repaired step passes, so the UI change that moved it never shows up as a failure. `replayHeal` chooses which of those you want.

| `replayHeal` | Deterministic re-resolution | Model call | A drifted selector… |
|---|---|---|---|
| `'llm'` *(default)* | yes | on an ambiguous or failed match | is repaired, and the step reports `healed` |
| `'deterministic'` | yes | never | is repaired only when role + name pick out exactly one element |
| `'off'` | no | never | diverges; the step fails |

Healing runs on **two legs**, and `'off'` disables both:

- **Proactive** (`repointDriftedSelector`) — before the precondition runs, the recorded selector is checked against the live element list and silently re-pointed if its identity no longer holds.
- **Reactive** (`healReplayStep`) — after a guard fails, the target is re-resolved and the corrected action executed.

The proactive leg is the surprising one: it repairs drift *before anything has failed*, so a script with `'off'` unset can pass without the selector it recorded ever matching.

#### The fully pinned test

```jsonc
{
  "replayHeal": "off",        // no step-level repair
  "AllowLLMFallback": false   // no goal-level re-derivation
}
```

The two flags govern different scopes and compose:

| | Scope | When it acts |
|---|---|---|
| `replayHeal` | one step | during replay, on drift |
| `AllowLLMFallback` | the whole goal | after replay has given up |

With both off, a replayed run contains no model call anywhere. It passes by executing exactly what was recorded, or it fails naming the step that diverged — which is the point of pinning a generated script in the first place.

---

## Part 5 — Where scripts live

A script lives **in the test row**, at `Configuration.ReplayScript` on `MJ: Tests`. There's no migration and no second store: `Configuration` is already `NVARCHAR(MAX)`, this registers JSONType metadata on it, and the TestingEngine already caches `MJ: Tests` — so by the time a driver runs, the script is in memory.

Writes land in one of **two slots**, and the difference matters:

| Slot | When | Effect |
|---|---|---|
| `ReplayScript` | the test's **first** script | takes effect immediately — there's no baseline to diff against, and the run that produced it already passed the judge and every gating oracle |
| `PendingReplayScript` | a script that would **replace** an existing one | waits for a human to review the diff and promote it (`mj test scripts`) |

**Replay only ever executes the promoted slot**, so a UI change can never quietly rewrite a test's definition of correct.

In the repo, a script is externalised to its own file — each test carries `"ReplayScript": "@file:regression/scripts/t042-….json"` — because a 700-line trace inlined into `Configuration` makes the test unreadable and every re-record a giant one-line diff. The database still stores it in the test row; only the repo representation is split.

> `mj sync push` resets both slots. That's deliberate — a script is a regenerable cache — but it does mean the run right after a metadata push pays full model price across the suite.

**Recording can be turned off per test** with `recordReplayScript: false`. The run executes exactly as it would otherwise; it simply never writes a script back. That's the setting for a test still being authored, or one whose trajectory should not become the baseline other runs replay.

---

## Part 6 — Variables: scripts hold no credentials

Recording **tokenizes** variable values rather than storing them. A typed password becomes `%authPassword%` in the script, and replay substitutes a fresh value at execution time — including `%baseUrl%` inside step URL preconditions, postconditions, and goal postconditions so a script recorded on one port or host replays cleanly on another.

The placeholder goes into every text of the script, not only typed text: a checkbox named "Select cu-t076@regression.test" is stored as "Select %authUsername%", and a URL guard can hold one too. Replay puts the values back into target names, URLs and guards before it compares them with the live page. Step instructions keep the placeholder, so a value never goes into a heal prompt.

Two consequences, both good: a script is safe to commit, and it stays valid when the value changes.

---

## Part 7 — Local Execution & the Integration-World-Model UI Pattern

You do not need Docker or custom `NODE_OPTIONS` bootstrap shims to run Computer Use / DOM Replay tests locally:

1. **Zero-boilerplate driver loading:** `mj test run`, `mj test suite`, and `mj test scripts` statically register `ComputerUseTestDriver` out of the box.
2. **Environment resolution:**
   - **MJAPI healthcheck:** resolved in order from `Configuration.healthcheckUrl` → `MJAPI_HEALTHCHECK_URL` → `--var apiUrl=...` / `MJ_TEST_VAR_apiUrl` → `MJAPI_URL` → `GRAPHQL_URL` → `http://localhost:${GRAPHQL_PORT || PORT || 4000}/healthcheck` (or `http://mjapi:4000/healthcheck` inside Docker). Set `MJAPI_HEALTHCHECK_URL=off` to skip for non-MJ targets.
   - **Credentials:** `MJ_TEST_VAR_authUsername` / `MJ_TEST_VAR_authPassword` fall back cleanly to `HEADLESS_AUTH0_TEST_UID` / `HEADLESS_AUTH0_TEST_PWD`, then `TEST_UID` / `TEST_PWD`.
   - **Alternate ports/hosts:** pass `--var baseUrl=http://localhost:4201` (or `MJ_TEST_VAR_baseUrl`) — rewrites both `{{baseUrl}}` placeholders and legacy hardcoded `http://localhost:4200` origins in `startUrl`, `finalUrlPattern`, `url-match` oracles, and loaded replay traces.
   - **Single-login session seeding:** set `MJ_TEST_AUTH_STATE_FILE=/tmp/mj-auth-state.json` (or `--var authStateFile=...` / `Configuration.authStateFile`). If the file exists, every worker seeds from it; if it does not exist yet, the first **passing** authenticated run writes it atomically so remaining tests and subsequent runs skip login (set `MJ_TEST_REFRESH_AUTH_STATE=1` to force re-capture and overwrite an expired or corrupted state file).

### Integration-World-Model UI Regression Pattern

For any MJ application or biz-app repository (e.g., MoreCheese, AssociationDB, or a customer OpenApp), keep app-specific UI tests **inside that owning repository** and layer them directly atop the repo's deterministic integration-test world model:

```bash
# 1. Run deterministic integration tests first, leaving known fixture rows in the local DB.
pnpm test:integration

# 2. Run the repo's own UI DOM-replay suite against local MJAPI + MJExplorer on that world model.
MJ_TEST_AUTH_STATE_FILE=/tmp/mj-auth-state.json \
  mj test suite --name "My App UI Regression Suite" \
    --var baseUrl=http://localhost:4201 \
    --format json

# 3. Review/promote any updated ReplayScript diffs and commit them in the owning repo.
mj test scripts
mj test scripts --promote --yes
```

First runs on a new or modified screen compile deterministic `ReplayScript` JSONs; subsequent PR runs execute on the deterministic replay tier at Playwright speed with zero (or minimal) LLM cost.

---

## Reading a run log

These are the lines worth knowing:

| Log line | Meaning |
|---|---|
| `Tier: replay-with-heal — build identity unavailable` | normal default |
| `Replay Completed: all steps hit (N steps, 0 healed, 0 diverged)` | the good case — zero model calls |
| `re-pointed (unique role+name match)` | a selector went stale and the heal ladder fixed it |
| `was NOT re-pointed: 2 elements match role+name — ambiguous (confidence 0.3)` | declined on purpose; likely wants `Scope` |
| `Replay Failed: diverged at step N: postcondition — …` | the step didn't advance the page as recorded |
| `the stored script is stale for this build; restarting clean on the LLM tier` | the fallback, working as designed |
| `checkpoint "X" judged at its own frame (step N, …): Done=true` | the section was on screen at its recorded step |
| `checkpoint "X" judged on a frame between its neighbors (step N, …)` | its own frame or the end state did not show it; frame N is tried instead |
| `Script not used (goal text changed …) and the model is off` | the script must be recorded again; the test fails without a model run |

A rising **heal count** across runs is the signal to watch: it means the UI is drifting and the script is being held together by re-resolution. Past a threshold the tier demotes itself to `llm` and re-derives.

---

## Part 8 — Deterministic Grounding Enhancements, Logprob Self-Heal & Veto-Only Safety Gate

`ComputerUseTestDriver` enables the deterministic grounding and self-heal enhancements **by default** (`grounding.deterministicGrounding: true`):

- **UI control synonym matching** (`0.60` confidence, below exact and substring tiers, after the grace window) — heals common label renames (`Delete` ↔ `Remove`, `Settings` ↔ `Preferences`, `Sign In` ↔ `Log In`, etc.).
- **Geometric row-proximity twin disambiguation** (`0.78` confidence, `SettleTwinByRowProximity`) — resolves identical table row controls (`Edit`/`Delete`) via an exact full-token sibling row-anchor proximity match even after row reordering invalidates recorded bounding boxes.
- **Task-ranked `SerializeInteractiveElements`** — when dense pages exceed the character budget, prioritizes goal-relevant controls (giving newly-appeared `*` elements a strong relevance boost) while preserving DOM order.

### Environment Variable Switches

Every knob can be set per-test / suite-wide under `Configuration.grounding` or overridden run-wide via environment variables (also forwarded through `docker/regression/docker-compose.test.yml`):

| Variable | Default | Purpose |
|---|---|---|
| `MJ_COMPUTER_USE_DETERMINISTIC_GROUNDING` | `true` | Toggle deterministic synonym/row-proximity/task-ranking enhancements (`0`/`false` reverts to baseline for A/B testing) |
| `MJ_COMPUTER_USE_LOGPROB_HEAL` | `false` | Opt into single-token logprob softmax + shuffled-list order-invariance self-healing on replay drift |
| `MJ_COMPUTER_USE_LOGPROB_ENDPOINT` | *(auto)* | Local OpenAI-compatible `llama-server` (`http://127.0.0.1:8080/v1`) or Ollama (`http://127.0.0.1:11434`) endpoint |
| `MJ_COMPUTER_USE_LOGPROB_MODEL` | *(auto)* | Local model ID (e.g. `gemma-4-E2B-it-Q4_K_M`, `gemma4:e2b`) or any configured MJ `AI Model` name |
| `MJ_COMPUTER_USE_LOGPROB_PROVIDER` | *(auto)* | Optional override: `llamacpp`, `ollama`, `openai`, or `mj-model` |
| `MJ_COMPUTER_USE_LOGPROB_MIN_CONFIDENCE` | `0.75` | Minimum calibrated softmax probability to accept a logprob heal |
| `MJ_COMPUTER_USE_LOGPROB_MIN_MARGIN` | `0.15` | Minimum `P(top1) - P(top2)` margin to accept a logprob heal |
| `MJ_COMPUTER_USE_LOGPROB_VERIFY_ORDER` | `true` | Run deterministic shuffled-list pass to veto positional bias (`order_inconsistent`) |
| `MJ_COMPUTER_USE_VETO_SAFETY` | `false` | Opt into `VetoOnlySafetyGate` pre-action screening (strictly veto-only: never overrides blocks) |
| `MJ_COMPUTER_USE_VETO_THRESHOLD` | `-1.5` | Optional `log P(yes) - log P(no)` threshold when a local safety model is configured |
| `MJ_COMPUTER_USE_VETO_FAIL_CLOSED` | `false` | Veto actions if the configured safety LLM call errors or times out instead of degrading to allow |

### Running the Full Regression Suite

**1. Deterministic grounding enhancements (ON by default, `$0.00` extra cost):**

```bash
mj test suite --name "MJ Explorer Regression Suite" --parallel
# Or via Docker:
mj test regression up
```

**2. Full hybrid cascade with local Gemma 4 E2B logprob self-heal (`llama-server`, `$0.00` cloud cost):**

```bash
llama-server -m /path/to/gemma-4-E2B-it-Q4_K_M.gguf --port 8080 -ngl 99 -c 4096 --parallel 4 &
MJ_COMPUTER_USE_LOGPROB_HEAL=1 MJ_COMPUTER_USE_LOGPROB_ENDPOINT=http://127.0.0.1:8080/v1 MJ_COMPUTER_USE_LOGPROB_MODEL=gemma-4-E2B-it-Q4_K_M mj test suite --name "MJ Explorer Regression Suite" --parallel
```

> **Docker note:** When targeting a host-side `llama-server` from inside `mj test regression up`, use `http://host.docker.internal:8080/v1` for `MJ_COMPUTER_USE_LOGPROB_ENDPOINT` (and set `CU_REPLAY_HEAL=llm` / `SCRIPT_LANE_HEAL=llm` if running a lane script that otherwise defaults `CU_REPLAY_HEAL=deterministic`). Non-loopback endpoints require an operator allowlist via `MJ_COMPUTER_USE_LOGPROB_ALLOW_REMOTE_HOSTS`.

> **Attribution:** The single-token logprob selection (`LogprobElementSelector`), geometric row-proximity twin disambiguation (`SettleTwinByRowProximity`), and veto-only `SecondOpinion` safety gate (`VetoOnlySafetyGate`) techniques were inspired by Kamil Pyć's [`PycKamil/skyfall`](https://github.com/PycKamil/skyfall) (`KamilPyc/gemma-4-E2B-skyfall-coreai`).

---

## Where the code is

| File | Role |
|---|---|
| `browser/element-extraction.ts` | the in-page probe; indexed element list; index-resolved click/type |
| `engine/replay.ts` | `reresolveTarget`, the heal ladder, confidence gating |
| `engine/trace.ts` | recording a passing run; tier decision |
| `engine/verdict.ts` | goal postconditions and checkpoint scoring |
| `test-driver/script-store.ts` | reading/writing the two script slots |

Design rationale and open questions: [`plans/regression-testing/dom-selection-and-replay-design.md`](../../../../plans/regression-testing/dom-selection-and-replay-design.md).
