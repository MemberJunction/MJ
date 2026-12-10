# Azure Regression Runner

- **Status:** Draft for review
- **Date:** December 4, 2026
- **Depends on:** the two-lane regression suite (`docker/regression/lanes`, with `run-target.sh`). Build step 0 puts it into the sources of each target.
- **Repos:** MJ (workflow, Azure templates, VM scripts). Azure and GitHub organization settings are outside the repo.

The GitHub Actions of `MemberJunction/MJ` run the two-lane regression suite on one Azure VM. The workflow starts the VM, gives it a one-time runner for one job, keeps the results with the workflow run and stops the VM.

| Item | Value |
|---|---|
| Starts from | A schedule on `next`, or a manual start |
| Runs on | One Linux VM, deallocated between runs |
| Azure secret in GitHub | None. The login uses OIDC |
| Azure cost | About $88 a month with the disks, or about $32 on Spot |

## 1. How it fits together

The suite needs Docker, about 16 GB of memory for the stack and Chromium, and about 40 GB of images for each target. A standard GitHub-hosted runner does not have that disk, and no hosted runner keeps a Docker cache between runs. So the suite runs on a VM that keeps its disk, and the hosted runner only starts and stops it.

```mermaid
flowchart LR
  subgraph GH["GitHub · MemberJunction/MJ"]
    WF["Workflow<br/>regression-targets.yml"]
    HR["Hosted runner<br/>Job 1 Prepare, Job 3 Stop<br/>a few minutes each, no Docker"]
    API["Actions API<br/>one-time runner config, job queue"]
    RES["Run results<br/>artifact, kept 30 days<br/>job summary on the run page"]
  end
  ENTRA["Entra ID<br/>federated credential<br/>role on one VM"]
  subgraph AZ["Azure · rg-mj-regression"]
    VM["Regression VM<br/>Ubuntu 24.04 · D8as_v7 · 8 vCPU, 32 GB<br/>Job 2 Run, on a one-time runner<br/>Docker: the six-container stack<br/>data disk: images and build cache<br/>deallocated between runs"]
    NET["Network<br/>no inbound ports; all traffic goes out"]
    SAFE["Safety net<br/>auto-shutdown each day<br/>budget alert on the group"]
  end
  WF -->|starts| HR
  HR -->|OIDC token| ENTRA
  ENTRA -->|"start, stop, run command"| VM
  VM -->|"runner fetches its job (outbound)"| API
  VM -->|results upload| RES
```

The hosted runner only starts and stops the VM. The suite runs on the VM under a one-time runner that takes one job and then removes itself. All traffic of the VM goes out; nothing connects in.

## 2. One run, step by step

| Step | Job | Where | What happens |
|---|---|---|---|
| 1 | Prepare | hosted | Picks the targets. On a night start, it drops `next` when the last successful night run tested the same commit. With no target left, the workflow ends here and the VM stays off. |
| 2 | Prepare | hosted | Logs in to Azure with OIDC and starts the VM. |
| 3 | Prepare | hosted | Asks GitHub for a one-time runner config in the runner group `mj-regression`, with the label `mj-regression-<run id>-<attempt>`, and runs `start-runner.sh` on the VM with Run Command. The script installs the security updates, updates the runner program and starts the runner. |
| 4 | Prepare | hosted | Waits until the runner is online, for at most 20 minutes. If it does not come online, the job fails and step 8 still stops the VM. |
| 5 | Run | VM | Moves the permanent clone `/data/repo` to the head of `next`, deletes each old settings file and writes `docker/regression/.env.test` from the environment secrets, readable by the runner user only. |
| 6 | Run | VM | Runs `run-target.sh --target <target> --down` for each target in turn, and copies the results of each target to `/data/results/<run id>` when the target ends. `run-target.sh` comes from `next`; the lane scripts and the product come from the target. The image build uses the Docker cache on the data disk. |
| 7 | Run | VM | Writes the job summary, uploads the results, deletes each settings file and removes old Docker data and old result folders. The one-time runner then removes itself. |
| 8 | Stop | hosted | Always runs. Deallocates the VM. The disks stay, so the next build is incremental. When the Run job did not finish, it writes "infrastructure failure" in the summary. |

## 3. Azure resources

All resources are in one resource group, made from one Bicep file, `docker/regression/azure/main.bicep`.

| Resource | Setting | Why |
|---|---|---|
| Resource group | `rg-mj-regression` | One budget, one place to see the cost, one thing to delete |
| VM | Ubuntu 24.04 LTS, `Standard_D8as_v7` (8 vCPU, 32 GB), availability zone 1 | The stack and Chromium use about 16 GB; the image build uses all cores and up to 22 GB. The Dasv5 family has no quota in East US. The zone is necessary for the Premium SSD v2 data disk. Size is confirmed by measurement (build step 4) |
| OS disk | 64 GB Standard SSD | System only |
| Data disk | 128 GiB Premium SSD v2, mounted at `/data`. 3,000 IOPS and 125 MB/s are included at any size | Docker data root, the images and build cache of each target, the permanent clone, the target worktrees and the results. The image build reads and writes many small files: on a Standard SSD (about 500 IOPS) the disk was at its limit and the build did not finish in time. A disk can become larger but not smaller, so the size starts low and grows when `edge` and `lts` run (256 GiB). Build step 4 measures the use |
| Network | Virtual network, one subnet, a network security group with no inbound rule | Nothing connects in. Administration uses Run Command |
| Outbound path | A Standard public IP with no inbound rule, or a NAT gateway | The runner, npm, Docker Hub and the model APIs. Do not depend on Azure default outbound access, which Azure is retiring |
| Auto-shutdown | Each day at 04:00 UTC | Deallocates a VM that the Stop job did not reach, before the next night run |
| Budget | Monthly budget on the group, alerts at 80% and 100% | A VM that stays on shows up in days |

## 4. VM setup

One script, `docker/regression/azure/setup-vm.sh`, runs through cloud-init when the VM is made. It does not register a runner; each run brings its own.

- Mounts the data disk at `/data` by its Azure LUN link and sets the Docker `data-root` to `/data/docker`.
- Turns off the overlay option `redirect_dir` before Docker starts, so Docker uses the native overlay diff. With the naive diff, the build cache cleanup reads each cached file tree into memory and Docker runs out of memory.
- Installs Docker Engine with the compose plugin, Node.js 24, git and jq.
- Makes the user `runner`, in the `docker` group, and unpacks the GitHub Actions runner in `/opt/actions-runner`, owned by that user.
- Clones `MemberJunction/MJ` to `/data/repo`, owned by `runner`. This permanent clone is the repository of each run, and the target worktrees in `/data/targets` belong to it.
- Turns off the timers of the automatic updates, so no update runs during the suite.
- Installs `/usr/local/bin/start-runner.sh`. Run Command runs it with root rights before each run. It installs the security updates, replaces the runner program when GitHub has a newer release, and starts the runner as the user `runner` with the one-time config.
- Cleanup is not a timer on the VM. It is the last step of the Run job: `docker builder prune --filter until=168h`, removal of images that no target uses and removal of result folders older than 14 days, so the data disk stays under 80%.

## 5. Access and secrets

| From → to | How | Scope |
|---|---|---|
| Workflow → Azure | OIDC. An Entra app registration has a federated credential for the subject `repo:MemberJunction/MJ:environment:regression`. No Azure secret is stored in GitHub. Only the Prepare and Stop jobs can get the token. | A custom role on the VM only: `virtualMachines/read`, `start/action`, `deallocate/action`, `runCommand/action` |
| Workflow → GitHub runner API | A GitHub App, "MJ Regression Runner", installed on the organization. The token comes from `actions/create-github-app-token` for each run. | Organization permission Self-hosted runners: read and write. No repository permission. The runner goes into the runner group `mj-regression`, which only `MemberJunction/MJ` and only this workflow on `next` can use |
| Stack → Open App repositories | The stack setting `GITHUB_TOKEN`, from the secret `OPEN_APPS_TOKEN` | Read only, contents of the app repositories |
| Stack → model APIs | `AI_VENDOR_API_KEY__AnthropicLLM`, `AI_VENDOR_API_KEY__GeminiLLM` | Keys with a monthly spend limit at the vendor |

### The `regression` environment

All jobs use the GitHub environment `regression`. Only the branch `next` can use it.

| Kind | Names |
|---|---|
| Variables | `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_RG`, `AZURE_VM`, `RUNNER_APP_ID`, `RUNNER_GROUP_ID` |
| Secrets for access | `RUNNER_APP_KEY`, `OPEN_APPS_TOKEN`, `AI_VENDOR_API_KEY__AnthropicLLM`, `AI_VENDOR_API_KEY__GeminiLLM` |
| Secrets for the stack | `TEST_SA_PASSWORD`, `MJ_BASE_ENCRYPTION_KEY`, `AUTH0_DOMAIN`, `AUTH0_CLIENTID`, `AUTH0_CLIENT_SECRET`, `TEST_UID`, `TEST_PWD`, `MORECHEESE_SHARED_KEY`, `MJ_INSTALL_USER_EMAIL` |

## 6. Workflow

`.github/workflows/regression-targets.yml`. The two `run-target.mjs` subcommands `collect` and `summary` are new; the rest uses what the suite has. `collect` reads the results from the worktree of the target, `/data/targets/<target>/docker/regression/test-results`, where the lanes write them. In the real file, each action is pinned to a commit SHA.

```yaml
name: Regression targets
on:
  schedule:
    - cron: '0 6 * * 1-6'   # next, Monday to Saturday
    - cron: '0 6 * * 0'     # next, edge and lts, Sunday
  workflow_dispatch:
    inputs:
      targets: { description: 'next, edge or lts, separated by spaces', default: 'next', required: true }
      lanes:   { description: 'script,llm or script or llm', default: 'script,llm', required: true }

permissions:
  contents: read
  # id-token: write is set only on the Prepare and Stop jobs
  actions: read      # read earlier runs for the skip check

concurrency:
  group: mj-regression-vm
  cancel-in-progress: false

env:
  RUNNER_NAME: mj-regression-${{ github.run_id }}-${{ github.run_attempt }}

jobs:
  prepare:
    runs-on: ubuntu-latest
    environment: regression
    outputs:
      targets: ${{ steps.plan.outputs.targets }}
    permissions: { id-token: write, contents: read, actions: read }
    steps:
      - id: plan
        env: { GH_TOKEN: '${{ github.token }}', TARGETS: '${{ inputs.targets }}' }
        run: |
          targets="$TARGETS"
          if [ "${{ github.event_name }}" = schedule ]; then
            targets=next
            [ "${{ github.event.schedule }}" = '0 6 * * 0' ] && targets="next edge lts"
            last=$(gh run list -R "$GITHUB_REPOSITORY" -w regression-targets.yml -e schedule \
                     -s success -L 1 --json headSha -q '.[0].headSha')
            [ "$last" = "$GITHUB_SHA" ] && targets="${targets/next/}"
          fi
          for t in $targets; do
            case "$t" in next|edge|lts) ;; *) echo "::error::Unknown target: $t"; exit 1 ;; esac
          done
          echo "targets=$(echo $targets)" >> "$GITHUB_OUTPUT"
      - if: steps.plan.outputs.targets != ''
        uses: azure/login@v2
        with:
          client-id: ${{ vars.AZURE_CLIENT_ID }}
          tenant-id: ${{ vars.AZURE_TENANT_ID }}
          subscription-id: ${{ vars.AZURE_SUBSCRIPTION_ID }}
      - if: steps.plan.outputs.targets != ''
        run: az vm start -g "${{ vars.AZURE_RG }}" -n "${{ vars.AZURE_VM }}"
      - if: steps.plan.outputs.targets != ''
        id: app
        uses: actions/create-github-app-token@v1
        with:
          app-id: ${{ vars.RUNNER_APP_ID }}
          private-key: ${{ secrets.RUNNER_APP_KEY }}
          owner: ${{ github.repository_owner }}
      - if: steps.plan.outputs.targets != ''
        name: Start a one-time runner on the VM
        env: { GH_TOKEN: '${{ steps.app.outputs.token }}' }
        run: |
          jit=$(gh api -X POST "orgs/$GITHUB_REPOSITORY_OWNER/actions/runners/generate-jitconfig" \
                  -f name="$RUNNER_NAME" -F runner_group_id=${{ vars.RUNNER_GROUP_ID }} -f "labels[]=$RUNNER_NAME" \
                  --jq .encoded_jit_config)
          for i in 1 2 3 4 5; do   # the VM agent answers some seconds after the start
            az vm run-command invoke -g "${{ vars.AZURE_RG }}" -n "${{ vars.AZURE_VM }}" \
              --command-id RunShellScript --scripts \
              "/usr/local/bin/start-runner.sh '$jit'" \
              && break
            sleep 20
          done
          for i in $(seq 120); do
            status=$(gh api "orgs/$GITHUB_REPOSITORY_OWNER/actions/runners" \
                       --jq ".runners[] | select(.name == \"$RUNNER_NAME\") | .status")
            [ "$status" = online ] && exit 0
            sleep 10
          done
          echo "::error::The runner $RUNNER_NAME did not come online in 20 minutes"; exit 1

  run:
    needs: prepare
    if: needs.prepare.outputs.targets != ''
    runs-on:
      group: mj-regression
      labels: mj-regression-${{ github.run_id }}-${{ github.run_attempt }}
    environment: regression
    timeout-minutes: 1200
    outputs:
      finished: ${{ steps.done.outputs.finished }}
    env:
      REGRESSION_TARGETS_DIR: /data/targets
      RESULTS: /data/results/${{ github.run_id }}
      LANES: ${{ inputs.lanes || 'script,llm' }}
    steps:
      - name: Move the clone to next
        run: |
          git -C /data/repo fetch --quiet origin next
          git -C /data/repo checkout --quiet --force --detach origin/next
      - name: Write the stack settings
        env:
          TEST_SA_PASSWORD: ${{ secrets.TEST_SA_PASSWORD }}
          MJ_BASE_ENCRYPTION_KEY: ${{ secrets.MJ_BASE_ENCRYPTION_KEY }}
          OPEN_APPS_TOKEN: ${{ secrets.OPEN_APPS_TOKEN }}
          # and the other stack secrets of section 5, one line each
        run: |
          umask 077
          cd /data/repo
          rm -f docker/regression/.env.test "$REGRESSION_TARGETS_DIR"/*/docker/regression/.env.test
          for name in TEST_SA_PASSWORD MJ_BASE_ENCRYPTION_KEY AUTH0_DOMAIN AUTH0_CLIENTID AUTH0_CLIENT_SECRET \
                      TEST_UID TEST_PWD MORECHEESE_SHARED_KEY MJ_INSTALL_USER_EMAIL; do
            printf '%s=%s\n' "$name" "${!name}"
          done > docker/regression/.env.test
          printf 'GITHUB_TOKEN=%s\nMAX_PARALLEL_WORKERS=4\n' "$OPEN_APPS_TOKEN" >> docker/regression/.env.test
      - name: Run the targets
        run: |
          code=0
          cd /data/repo
          for target in $TARGETS; do
            bash docker/regression/lanes/run-target.sh --target "$target" \
              --lanes "$LANES" --down || code=$?
            node docker/regression/lanes/run-target.mjs collect --target "$target" --out "$RESULTS"
          done
          exit $code
        env:
          TARGETS: ${{ needs.prepare.outputs.targets }}
          AI_VENDOR_API_KEY__AnthropicLLM: ${{ secrets.AI_VENDOR_API_KEY__AnthropicLLM }}
          AI_VENDOR_API_KEY__GeminiLLM: ${{ secrets.AI_VENDOR_API_KEY__GeminiLLM }}
      - if: always()
        name: Write the summary
        run: |
          cd /data/repo
          node docker/regression/lanes/run-target.mjs summary --dir "$RESULTS" >> "$GITHUB_STEP_SUMMARY"
      - if: always()
        id: upload
        uses: actions/upload-artifact@v4
        with: { name: 'regression-${{ github.run_id }}', path: /data/results, retention-days: 30 }
      - if: always()
        name: Clean up
        run: |
          rm -f /data/repo/docker/regression/.env.test "$REGRESSION_TARGETS_DIR"/*/docker/regression/.env.test
          [ "${{ steps.upload.outcome }}" = success ] && rm -rf /data/results/*
          find "$REGRESSION_TARGETS_DIR"/*/docker/regression/test-results/{run-*,lanes/*} \
            -maxdepth 0 -mtime +14 -exec rm -rf {} + 2>/dev/null || true
          docker builder prune --force --filter until=168h
          docker image prune --force
      - id: done
        if: always()
        run: echo "finished=true" >> "$GITHUB_OUTPUT"

  stop:
    needs: [prepare, run]
    if: always() && needs.prepare.outputs.targets != ''
    permissions: { id-token: write }
    runs-on: ubuntu-latest
    environment: regression
    steps:
      - uses: azure/login@v2
        with:
          client-id: ${{ vars.AZURE_CLIENT_ID }}
          tenant-id: ${{ vars.AZURE_TENANT_ID }}
          subscription-id: ${{ vars.AZURE_SUBSCRIPTION_ID }}
      - run: az vm deallocate -g "${{ vars.AZURE_RG }}" -n "${{ vars.AZURE_VM }}"
      - if: always() && needs.run.outputs.finished != 'true'
        run: echo "**Infrastructure failure.** The Run job did not finish: the runner did not start or the VM was lost. This is not a test failure." >> "$GITHUB_STEP_SUMMARY"
```

## 7. Schedule and triggers

| Trigger | Targets | When |
|---|---|---|
| Schedule `0 6 * * 1-6` | `next`, skipped when `next` did not change since the last successful night run | Monday to Saturday, 06:00 UTC |
| Schedule `0 6 * * 0` | `next`, then `edge`, then `lts` | Sunday, 06:00 UTC |
| Manual start | Any of `next`, `edge`, `lts`; lanes `script`, `llm` or both | From the Actions page, or `gh workflow run regression-targets.yml -f targets=lts` |
| Release workflow (optional) | `lts` after an LTS patch release; `edge` after the apps of an edge release are published | The release workflow calls `gh workflow run` one time, with all its targets |

A schedule runs on the default branch, `next`. The concurrency group lets one run use the VM at a time; a second start waits for it. GitHub keeps only one waiting run: a third start cancels the run that waits.

The Sunday run of three targets takes about 15 hours, so the Run job has a limit of 20 hours and ends before the auto-shutdown at 04:00 UTC. Do not start a manual run that is still active at 04:00 UTC.

## 8. Results

- **Artifact** `regression-<run id>`, kept 30 days. It has one folder for each run id: the folder of this run, and the folder of an earlier run that lost its VM before the upload. For each target it holds the run record (`targets/<target>/<stamp>.json`), `script-lane.json`, `llm-lane.json`, `report.md` and `report.html`, `apps-status.json`, the gap report (`gaps.json`, `gaps.md`), and the failure package of each failed test with its screenshots.
- **Job summary** on the run page: for each target, the counts of passed, passed on retry, failed two times and not run (by app), and the count of app gaps.
- **Run job result**: red when a test failed two times (`run-target.sh` exit 1) or a target could not run (exit 2). The summary says which.
- **Fix agent and verify run**: these stay local steps. A developer starts them from the failure package in the artifact.

## 9. Cost

Compute cost assumes about 5 hours for each target run on 8 vCPU. The script lane alone takes about 3.5 hours on a developer machine; the image build and the LLM lane come on top. Build step 4 measures the real time. 26 night runs of `next` and 4 Sundays with three targets make about 190 hours a month. The skip rule lowers this.

| Item | Price | Per month |
|---|---|---|
| VM, regular price, East US | about $0.36 an hour | about $69 |
| VM, Spot price, East US | about $0.07 an hour | about $13 |
| OS disk, data disk, public IP | fixed, also while the VM is off | about $19: data disk $10 (128 GiB; $21 at 256 GiB), OS disk $5, IP $4 |
| **Azure total** | regular price, or Spot | about $88, or about $32 |
| Model APIs | per call | a separate budget at each vendor |
| For comparison: GitHub-hosted 16-core Linux runner | about $2.52 an hour | about $480, and no cache between runs |

### What keeps the cost low

- The VM is deallocated except during a run, so compute is paid only for run hours.
- The disks stay, so the Docker cache makes each build incremental.
- A night with no change on `next` does not start the VM.
- `edge` and `lts` run once a week, not each night.
- The script lane uses the model only for checkpoint judges. The LLM lane runs only the tests that failed in the script lane or have no script.
- Spot lowers the VM price by about 80%. The disks cost the same. A night that loses the VM to eviction runs again the next night.
- The VM size comes from measurement, starting with `D8as_v7`.
- The data disk is Premium SSD v2. It costs about the same for each GiB as a Standard SSD, and its included IOPS do not depend on the size, so the disk is only as large as the data.

## 10. Security

- The VM has no inbound port. Administration uses Run Command.
- The workflow does not run on pull requests. Its jobs use the `regression` environment, which only `next` can use, so a branch or a fork cannot read its secrets.
- The VM has a runner only during a run. The one-time runner has a label that only this run asks for, takes one job and removes itself.
- The runner is in the organization runner group `mj-regression`. Only the repository `MemberJunction/MJ` and only this workflow file on `next` can use the group. A job from a pull request or from a different workflow cannot take the runner, also when it asks for the same label.
- No Azure secret is stored in GitHub. The Azure role covers one VM and four actions; Run Command gives root rights on that VM. Only the Prepare and Stop jobs can ask for the OIDC token. The Run job, which builds and runs product code, cannot.
- The settings file, and the copy that `run-target.sh` makes in each target worktree, are written for the run, readable by the runner user only, and deleted after it. When a run loses the VM, the files stay on the disk until the next run, which deletes them before it writes new ones. `--down` removes each stack and its database volume.
- The Run Command call carries the one-time runner config. That config is good for one runner only.
- The model API keys are set only on the step that runs the targets.
- The GitHub App has no repository permission. It can only add and remove runners of the organization.
- Each action will be pinned to a commit SHA in the real file.

## 11. When something fails

| What fails | What happens |
|---|---|
| The VM does not start (no Spot capacity, quota) | Prepare fails with the Azure error. Stop deallocates. The next night runs again. |
| The runner is not online in 20 minutes | Prepare fails, Run is skipped, Stop deallocates. |
| Spot eviction or a VM crash during Run | Run fails because GitHub loses the runner. Stop deallocates and writes "infrastructure failure" in the summary. The results of the targets that ended are on the data disk, and the next run uploads them. |
| A target cannot run (`run-target.sh` exit 2) | The other targets still run. The summary names the target and the reason. |
| A test fails two times (exit 1) | Run is red. The summary lists the tests; their failure packages are in the artifact. |
| The source of a target does not have the lane tools | `run-target.sh` exits with code 2 for that target and names the missing file. The other targets still run. |
| A run is active at 04:00 UTC | The auto-shutdown deallocates the VM. The result is the same as a VM crash during Run. |
| A third start comes while one run waits | GitHub cancels the run that waits. Start it again. |
| The Stop job does not run | The auto-shutdown at 04:00 UTC deallocates the VM, and the budget alert shows the cost. |

## 12. Build order

| Step | Work | Done when |
|---|---|---|
| 0 | Lane tools in the sources: merge the two-lane suite into `next`, and put `docker/regression/lanes` and the scripts it uses into the newest `lts` branch and the next edge release | `run-target.sh` on a developer machine does not exit with code 2 for `next`, `edge` and `lts` |
| 1 | Azure resources as code: `main.bicep`, `setup-vm.sh` and `start-runner.sh` (new) | A VM made from the template runs `run-target.sh --target next` by hand, and the run passes |
| 2 | Access: the Entra app with its federated credential, the custom role, the GitHub App, the runner group, and the `regression` environment with its variables and secrets | A manual workflow logs in to Azure, starts the VM and deallocates it |
| 3 | The workflow, and the `collect` and `summary` subcommands of `run-target.mjs` (new) | A manual run on `next` ends with the artifact and the job summary, and the VM is deallocated |
| 4 | Measurement: three manual runs | Time for each target, peak memory, disk use and disk speed are known; the VM size, the disk size and the price model are chosen |
| 5 | Schedule and budget | A night run on `next` writes a report with no person in the loop |

## 13. Decisions for review

1. **Subscription, resource group and region.** The VM talks only to the internet, so the region can be the cheapest one; East US is the price basis here.
2. **Spot or regular price.** Spot lowers the VM price by about 80%, about $52 a month here. A night can be lost to eviction or to no capacity, and the Spot choice is fixed when the VM is made.
3. **VM size.** Start with `D8as_v7`; change it after build step 4.
4. **Who is told about a failed night.** The run page and the GitHub notice to the workflow owner, or also a message to a team channel.
5. **Where secrets live.** Proposed: the GitHub environment. The other choice is Azure Key Vault, read by a managed identity of the VM.
6. **Runner group.** Proposed: an organization runner group that only this workflow can use. This needs a GitHub plan that can limit a runner group to a workflow. Without it, the runner is registered on the repository by a GitHub App with the Administration permission, and the repository must require approval for the workflows of all outside contributors.
7. **A commit that failed.** The skip rule looks at the last successful night run, so a commit with a failed test runs again each night until `next` changes. The other choice is to run each commit one time.

### Not in this design

- Runs on pull requests.
- More than one VM, or targets that run in parallel.
- The fix agent and the verify run in CI.

## Price sources

- [Azure Retail Prices API](https://prices.azure.com/api/retail/prices): `Standard_D8as_v7` and Premium SSD v2, East US
- [Managed disks pricing (Microsoft)](https://azure.microsoft.com/pricing/details/managed-disks/)
- [Deploy a Premium SSD v2 (Microsoft Learn)](https://learn.microsoft.com/azure/virtual-machines/disks-deploy-premium-v2): a zonal VM is necessary in a region with zones
- [GitHub Actions runner pricing (GitHub Docs)](https://docs.github.com/en/billing/reference/actions-runner-pricing)

VM, disk and runner prices are list prices from these pages. The IP price is an approximate East US list price. Spot prices change often; confirm them in the Azure pricing calculator before you budget.
