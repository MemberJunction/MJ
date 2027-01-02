---
name: test-agent
description: Executes tests for MemberJunction agents, queries database run traces, and diagnoses issues.
---

# Skill: `test-agent` (Testing & Run Trace Diagnostics)

Use this skill whenever the user wants to test an agent, reports an error, or asks why an agent produced unexpected output.

## Method A: Headless Execution (Automated Verification)
You can invoke the agent directly via the CLI to test basic functionality and input handling:

```bash
docker compose exec -T mj mj ai agents run -a "<Agent Name>" -p "<Test Prompt or Input>" --format json
# Or pass a multi-line prompt file to avoid shell escaping issues:
docker compose exec -T mj mj ai agents run -a "<Agent Name>" -f /work/prompt.txt --format json
```

A `Flow` agent takes its inputs as a JSON payload instead of a prompt:
```bash
docker compose exec -T mj mj ai agents run -a "<Flow Name>" --payload '{"region":"West"}' --format json
# Or from a file:
docker compose exec -T mj mj ai agents run -a "<Flow Name>" --payload-file /work/payload.json --format json
```

Options:
- `--format json`: Machine-readable structured JSON result.
- `-f` / `--prompt-file`: Path to a file containing the prompt text.
- `--payload` / `--payload-file`: JSON object the run starts with. Use it to test a `Flow`; no prompt is needed.
- `-v` / `--verbose`: Detailed diagnostic logging.

## Method B: User Interactive Testing (Explorer UI)
Check `EXPLORER_PORT` in `.env` (defaults to `4202`, or `4203+` if `4202` was busy during `mj agent init`) and instruct the user to open their browser at `http://localhost:<EXPLORER_PORT>` to test interactively (Zero-Config Local Dev Auth is enabled by default on localhost). A `Loop` agent is in the chat agent picker; a `Flow` is run from the Workflows page.

---

## Diagnosing Failures: Execution Trace Auditing

If a run reports that no model or credentials are available, or `cli_not_authenticated` / `cli_not_installed`, it is the AI access, not the agent: check `AI_CLI_SUBSCRIPTIONS` and the API keys in `.env`, then the subscription login (`AGENTS.md`, Step 3).

When an execution fails, stalls, or behaves unexpectedly, **do not ask the user for console logs**. Audit the run trace via CLI:

```bash
# List recent runs for the agent
./scripts/query-run-history.sh "<Agent Name>"

# Audit a specific run with full JSON trace
./scripts/query-run-history.sh <RunID> --format json

# Or inspect individual step details or errors
./scripts/query-run-history.sh <RunID> --step 1 --detail full
./scripts/query-run-history.sh <RunID> --errors
```

### Trace Verification Assertions:
1. **Action Verification**:
   - Confirm `actionsUsed` matches expected actions for the flow/loop.
   - Confirm `actionsNotUsed` contains any restricted or sensitive actions.
2. **Step Inspection**:
   - Check input and output snippets for prompt drift or malformed arguments.
   - Check error messages on individual failed steps.
3. **Resource Consumption**:
   - Check token consumption and duration to prevent runaway loops.

---

## Iterating and Refining
1. If the LLM misunderstood instructions, edit `metadata/prompts/templates/<slug>.template.md` to clarify formatting, edge cases, or instructions.
2. If parameter mapping failed, update `ActionInputMapping` / `ActionOutputMapping` in `metadata/agents/.<slug>-agent.json`.
3. Push changes:
   ```bash
   ./scripts/sync-metadata.sh
   ```
4. Re-run or ask the user to re-test.
