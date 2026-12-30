# Workflows for Business Users

Claire Dubois at the fictional International Coffee Federation (ICF) wants a shortlist of grant
proposals every weekday morning. The workflow should score each proposal, ask Claire to review
priority candidates and post the approved summary to `#icf-grants`.

Follow Claire through **Workflow Artifact Studio** to build and test that process. The draft is a
**Workflow artifact** you can reopen in Workflows or Chat. Saving it leaves the published workflow
running as before.

> **Choose Preview to test a draft.** A Test Run simulates messages and changes in memory.
> **Run live** uses the published version and can send a real message or update records.

## 1. Browse workflows by folder or create a new one

Open **Workflows** in the app switcher. Use the resizable **Folders** sidebar on the left to filter
by status (**All Workflows**, **Active**, **Drafts**, **Disabled**) or **Categories**
(from `MJ: AI Agent Categories`), or switch between **Blueprints** and **Ops Table**. Open **ICF
Morning Grant Triage** to edit it, or choose **Preview** to test it. A published version and an
open draft can exist at the same time.

![ICF Workflows catalog with folder and category sidebar, clean blueprint cards, and sort controls](images/workflow-studio/01-workflows-catalog-and-recipes.png)

To start your own draft, choose **Create Workflow**. Inside **Create Workflow**, pick a starter
workflow template, describe your goal for Agent Manager, start from a blank canvas, or promote a
finished run. Claire can add the weekday schedule in Studio.

Use a workflow when a decision, a handoff or a wait connects several steps. For one bulk update,
such as marking a list of ICF proposals for review, consider a
[Record Process](RECORD_SET_PROCESSING_GUIDE.md).

## 2. Follow the steps in Basic Mode

**Basic Mode** (also called **Simple Mode**) shows the steps and obstacle-avoiding orthogonal
connectors between them. Switch connector routing between **Orthogonal** (default) and **Curved**
in the canvas toolbar — your preference persists across sessions. Start at **Load New Proposals**
and follow the arrows. Switch to **Playbook** for a written sequence or **Split** to keep the
canvas in view while reading.

![Basic Mode showing the priority branch, Claire’s review and the input settings for the ICF grants post](images/workflow-studio/02-existing-workflow-basic-mode.png)

Select a step to inspect its **Input**, **Configure** and **Output** settings. Claire checks three
things before testing the final post.

- **Destination** should be the ICF workspace and `#icf-grants`. If the account needs a connection,
  check the requested permissions before connecting it.
- **Summary** should use the scoring step’s output. The field `payload.scoreSummary` means the
  summary travels with the proposal as it moves through the workflow.
- **Approval** should come before the post. Follow the incoming arrow back to Claire’s review.
  Verify that there is no second path that could skip approval and still send the post.

## 3. Switch between Basic Mode and Pro Mode

Select **Pro Mode** to see more detail. Switching back to **Basic Mode** keeps the same draft,
including settings you can see only in Pro Mode.

![Pro Mode with the same selected ICF post, its retry and rollback settings, and the review tabs](images/workflow-studio/03-existing-workflow-pro-mode.png)

Claire uses **Diagnostics** to look for an unconnected step, then **Version Diff** to see what
changed since she opened the draft. **Governance** shows execution settings and limits. The
inspector also lets her review retries and what to do if a later step fails. Before retrying a
post, check whether a repeated attempt could send it twice.

## 4. Co-edit with the pinned Agent Manager slide-in

Choose **Ask Agent Manager** to open the slide-in beside the canvas. It stays pinned to Agent
Manager and the current workflow. For a new workflow, you can also start with **Describe with
Agent Manager**. Give the agent the timing, decision rule and intended result in one request.

> Every weekday at 8 AM Eastern, score new ICF grant proposals. Send only Priority proposals
> scoring 80 or higher to Claire Dubois for review. After approval, prepare a summary for
> #icf-grants. Use sample data for the preview and leave the workflow paused.

![Pinned Agent Manager beside the new ICF draft, showing edits and a request to connect the ICF account](images/workflow-studio/04-new-workflow-agent-manager-slidein.png)

Watch the steps appear and check the condition on the arrow. Ask for a specific correction if
needed. Agent Manager can edit, validate and preview the draft. You decide whether to connect an
account, approve AI spending or publish. **Save draft** keeps this version for later.

## 5. Preview a Test Run safely

Select **Preview** to open the right-docked **Test Run** panel while keeping the canvas full-height
and auto-fitted, or select a step and choose **Test this step**. The calm status pill
(`Simulated · 0 external sends · $0.00`) confirms zero real sends, with a `?` button for full
simulation details. On the draft toolbar, **Step through** and **Next step** advance the
simulation. A preview creates no production tasks and sends no workflow messages, notifications or
external updates.

1. **Start with sample data.** A fixture is a saved example of what a step would return. Use
   synthetic or redacted values. Pin the sample output on the step so you can test the same
   proposal repeatedly. Keep real applicant details out of the sample.
2. **Choose how to handle AI.** By default, no paid AI call runs. If a step needs an AI result,
   choose **Use Sample Fixtures**, enter the sample and select **Pin and continue**. For a real
   model response, review the unpinned steps and estimate, set a total **Budget (USD)** and choose
   **Run with AI Budget** once up front for that preview. The server enforces its limit. If the
   price is unknown, use fixtures. Approved AI calls and data reads can contact external services
   and incur costs.
3. **Answer the review in the preview.** Choose **Submit simulated answer** to try Claire’s
   decision. No live approval request goes out. Wait steps advance a simulated clock.
4. **Inspect the result.** Open the final step’s resolved inputs. Check the channel, summary and
   approval. **Pinned** means the step reused a sample. **Simulated** shows what would happen.
   **Skipped** means the run took a different path. **Pin Output** lets you reuse a result
   during this session without repeating a paid call.

![Visual Test Run with a pinned proposal fixture, one budgeted AI result, simulated review and zero posts sent](images/workflow-studio/05-visual-preview-test-run.png)

In Claire’s example the score is 94, the tier is Priority and the review is approved. The trace
shows a proposed post, **0 sent** and an AI cost of **$0.004** against the **$0.25** limit she chose.
Those amounts apply to this preview. Try the boundary cases before publishing.

| Sample proposal | What Claire should see |
|---|---|
| Priority, score 80, approved | Review required, then a simulated post |
| Priority, score 79 | The priority path is skipped |
| Standard, score 94 | A high score alone does not qualify |
| Priority, score 94, declined | No post. If the post still appears, fix the approval condition and test again |

## 6. Choose when it starts, then publish

Open **Triggers**. Studio currently publishes two ways to start a workflow.

| Choice | What to do |
|---|---|
| **On Demand** | Leave the trigger list empty. Start the active, published workflow with **Run live** when needed. |
| **Schedule** | Enter a schedule and choose **Add schedule**. For weekdays at 8 AM, the schedule is `0 8 * * 1-5`. Verify the job’s time zone before activating it. |

**Record-change events are preview only.** You can describe what should happen when an ICF
proposal becomes Approved, but Studio cannot publish that trigger yet. Remove the event and
choose a schedule or leave the workflow on demand.

1. Select **Save draft**. In **Triggers**, check **Activate this workflow** only if it should
   run after publication. Leave it unchecked to publish a paused version.
2. Choose **Publish**. Review the changes, the active or paused status, and any missing actions,
   accounts or permissions. Correct the draft and repeat the preview if needed.
3. If the published workflow changed while you were editing, choose **Rebase onto Live**. Review
   the differences. For conflicts, choose whether to keep the draft values or take the live
   values. Otherwise select **Confirm Rebase**. Rebase saves a new draft. Preview it and open
   **Publish** again.
4. Choose **Confirm Publish** when the review matches what you intend. The next live run uses
   the published definition. Open **Runs** to inspect what actually happened.

## 7. Continue the same workflow in Chat

In **Chat**, ask Agent Manager to create or open a workflow. Choose **Open in Panel** on the
Workflow artifact card. The panel opens in **Clean Flow View** by default — hiding the step
palette, minimap, and multi-row toolbar so the diagram fills the pane at readable zoom — with
1-click **Preview**, **Show Controls** (to expand the full studio controls), and **Open in
Workflows** buttons. Your viewing preferences persist in your user settings.

![ICF Workflow artifact open beside Chat in Clean Flow View with compact header and orthogonal diagram](images/workflow-studio/06-chat-workflow-artifact-panel.png)

Claire asks to raise the threshold from 75 to 80. She checks the updated arrow in the panel,
previews scores of 79 and 80, and reviews the change before publishing. If the panel is read-only,
open the current draft with edit access. A chat reply alone never publishes the change.

## 8. Filter and inspect live runs

Open the **Runs** tab in the Workflows app to track every scheduled, event-driven, agent-launched,
or on-demand execution. Filter runs by **Status**, **Workflow**, **Trigger type**, **Date range**,
and search text — all filter and layout preferences persist in your user settings.

![Workflows Runs tab with Workflow, Trigger, Date Range, and Status filters](images/workflow-studio/07-workflow-runs-filtered.png)

## 9. Organize visually with phase zones, callouts, and one-click export

Workflow Studio is powered by the unified **MJ Diagrams** authoring canvas (`@memberjunction/diagram-core`
and `@memberjunction/workflow-studio-core`). Every Flow draft defaults to a clean **top-to-bottom (`TB`)**
vertical layout (with one-click **TB / LR** toggle and persisted direction in `TypeConfiguration.diagram`),
while keeping executable steps and paths strictly separated from visual presentation:

- **Non-functional decorative palette (0 execution impact)**: Drag shaded **Phase / Section** zones,
  **Swimlanes**, **Sticky Notes**, **Callout Boxes**, and **Floating Text Labels** from the palette to
  explain business ownership, SLA thresholds, or compliance guardrails without changing a single compiled step.
- **Crisp connector pills with full hover tooltips**: Connector pills display concise 2–5 word branch
  labels (such as *High Confidence*, *Escalate to LLM*, or *Urgent / VIP*) capped at 32 characters,
  while hovering reveals the full condition expression and path description.
- **Visual review & one-click export**: Propose visual layout/annotation suggestions in **Visual Review**,
  and export any workflow diagram in one click to **`.vsdx`**, **`.lucid`**, **`.drawio`**, **Mermaid**,
  **SVG**, or **PNG** (vector/visual copy; live execution stays governed by published Flow metadata).

## Shipped Workflow Visual Quality SOP

Every shipped MJ Core or Open App Flow workflow (`metadata/agents/` or `config/agents/`) MUST meet
this visual quality standard before merging:

1. **Top-to-bottom (`TB`) vertical spine**: Author `TypeConfiguration.diagram` with `"SchemaVersion": 1`
   and `"Direction": "TB"`, mirrored to each step's `PositionX`, `PositionY`, `Width`, and `Height`.
2. **Generous collision-free spacing**: Keep at least `120px` vertical rank clearance between consecutive
   step cards and `100px` horizontal separation between sibling branches so orthogonal connectors and
   pills sit in clean whitespace with zero node/edge/zone overlaps.
3. **Shaded numbered phase zones (`GroupsByID`)**: Group workflow stages into labeled shaded phase boxes
   (for example, on *Inbox: Message Triage Workflow*: **1. Load & Policy Rules**, **2. Tiered AI Triage**,
   **3. Persist Outcomes & VIP Escalation**) tinted exclusively with MemberJunction semantic design tokens
   (`var(--mj-brand-primary)`, `var(--mj-status-info)`, `var(--mj-status-warning)`, `var(--mj-status-success)`,
   `var(--mj-status-error)`). Never hardcode raw hex or RGB colors.
4. **Semantic shapes & callout annotations (`AnnotationsByID`)**: Mark entry/terminal steps as `start-end`
   pills, branching gates as `decision` diamonds, loops/AI pipelines as `subprocess`, and human/steward
   gates as `manual-operation`. Place concise `callout` or `sticky` annotations in a dedicated side column
   (`>= 60px` clear of all zones and nodes) explaining guardrails, cost caps, or escalation rules.
5. **Crisp 2–5 word connector labels (`EdgesByPathID[*].Label`)**: Always set a short 2–5 word label
   (`<= 32` characters, e.g., `High Confidence`, `Escalate to LLM`, `Urgent / VIP`, `Fallback`) on every
   connector — **never** paragraph prose on edge pills. Keep full technical rationale in `Path.Description`
   for hover tooltips. Authors can edit or clear a connector's pill label directly in the Workflow Studio
   Path inspector (`Connector label`), and changing a path's condition automatically clears any stale
   override so pills never contradict live rules (Agent Manager `set_visual_edge` `Label` parameter support
   is tracked as a follow-up in `@memberjunction/ai-agents`).
6. **Zero semantic drift & live screenshot verification**: All UUID keys in `NodesByStepID`,
   `EdgesByPathID`, and `Anchor.ElementID` MUST be lowercase and pass `ValidateWorkflowDiagramOverlay`
   in strict mode plus `CompileFlowToTaskGraph` equivalence checks (`diagram-flow-equivalence.test.ts`).
   Inspect live `@2x` MJExplorer screenshots in light and dark modes before sign-off.

## Troubleshooting

| What you see | What to check |
|---|---|
| The preview worked but no message arrived | This is expected. Inspect the simulated post. Only a live run can deliver it. |
| The scheduled run never started | Check the published status, schedule and time zone. Changes saved only in a draft have no effect on the schedule. |
| The post is empty | Inspect the scoring step’s output, then the summary field on the post. Pin a sample containing that output and test again. |
| Studio asks for another review | Refresh the draft and check the latest changes. Rebase if the published version also changed. |

For more help, see [working with agents](AGENT_END_USER_GUIDE.md),
[recurring agent routines](USER_ROUTINES_GUIDE.md) and the
[technical guide to workflows and task graphs](WORKFLOW_AND_TASK_GRAPH_GUIDE.md).
