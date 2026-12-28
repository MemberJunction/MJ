# Workflows for Business Users

Claire Dubois at the fictional International Coffee Federation (ICF) wants a shortlist of grant
proposals every weekday morning. The workflow should score each proposal, ask Claire to review
priority candidates and post the approved summary to `#icf-grants`.

Follow Claire through **Workflow Artifact Studio** to build and test that process. The draft is a
**Workflow artifact** you can reopen in Workflows or Chat. Saving it leaves the published workflow
running as before.

> **Choose Preview to test a draft.** A Test Run simulates messages and changes in memory.
> **Run live** uses the published version and can send a real message or update records.

## 1. Open a workflow or start from a recipe

Open **Workflows** in the app switcher. Look under **Your Workflows** for **ICF Morning Grant
Triage**. Open the card to edit it, or choose **Preview** to test it. A published version and an
open draft can exist at the same time.

![ICF Workflows catalog with a published morning triage workflow, a draft and three starter recipes](images/workflow-studio/01-workflows-catalog-and-recipes.png)

To start your own draft, choose **New Workflow** or **Create Workflow**. You can also pick a
**Quick-Start Recipe** and edit the suggested description. For ICF, **Approval Gate + Follow-Up**
already describes the review Claire needs. She can add the weekday schedule in Studio.

Use a workflow when a decision, a handoff or a wait connects several steps. For one bulk update,
such as marking a list of ICF proposals for review, consider a
[Record Process](RECORD_SET_PROCESSING_GUIDE.md).

## 2. Follow the steps in Basic Mode

**Basic Mode** (also called **Simple Mode**) shows the steps and the paths between them. Start
at **Load New Proposals** and follow the arrows. Switch to **Playbook** for a written sequence
or **Split** to keep the canvas in view while reading.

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

Select **Preview** to open **Test Run**, or select a step and choose **Test this step**. On the
draft toolbar, **Step through** and **Next step** advance the simulation. A preview creates no
production tasks and sends no workflow messages, notifications or external updates.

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
Workflow artifact card. The panel uses the same Studio and draft as Workflows. Open the artifact
in the Workflows app when you need more room.

![ICF Workflow artifact open beside Chat, where Claire asks Agent Manager to change the threshold from 75 to 80](images/workflow-studio/06-chat-workflow-artifact-panel.png)

Claire asks to raise the threshold from 75 to 80. She checks the updated arrow in the panel,
previews scores of 79 and 80, and reviews the change before publishing. If the panel is read-only,
open the current draft with edit access. A chat reply alone never publishes the change.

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
