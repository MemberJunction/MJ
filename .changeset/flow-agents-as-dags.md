---
"@memberjunction/ai-agent-manager": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ai-cli": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/ai-prompts": minor
"@memberjunction/cli": minor
"@memberjunction/core": minor
"@memberjunction/integration-test-suite": minor
"@memberjunction/ng-agents": minor
"@memberjunction/ng-ai-test-harness": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/server": minor
"@memberjunction/task-graph": minor
---

Flow agents are treated as graphs that run with data, not as agents people chat with.

- New Flow agents default to `InvocationMode: 'Sub-Agent'`, and the Flow agents MJ ships are set to it, so they are no longer offered in the chat agent picker, @mentions or agent discovery. The Workflows page, schedules, record triggers, parent agents and the CLI still run them, and an author's explicit `Any` is kept.
- A Flow that runs on the task-graph dispatcher now receives the payload it was started with. It used to be dropped, so a scheduled Flow's starting payload reached none of its steps. The Workflows page's Run dialog now sends its starting payload as the run's payload (and still as its data).
- A dispatched prompt step can read the run's data by name (`{{ email }}`), as an in-run one could, so the first prompt of a record-triggered Flow can see the record.
- A Flow's prompts read the same data whether the Flow runs inside an agent run or on the task-graph dispatcher: `payload` and `_CURRENT_PAYLOAD` can both be read by field and print as JSON, and a prompt-bodied `ForEach` or `While` receives its item as a value rather than as text.
- `mj ai agents run` takes `--payload '<json>'` or `--payload-file <path>`, so a Flow can be run with its inputs and no prompt.
- Agent Manager and the citizen-builder template now put a Loop agent in front of a Flow when people should start it from chat.
