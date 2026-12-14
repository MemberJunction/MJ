# Azure Regression Runner

- **Status:** Ready for merge
- **Date:** December 12, 2026
- **Depends on:** the two-lane regression suite (`docker/regression/lanes`, with `run-target.sh`). Build step 0 puts it into the sources of each target.
- **Repos:** MJ (workflow, Azure templates, VM scripts). Azure and GitHub organization settings are outside the repo.

The GitHub Actions of `MemberJunction/MJ` run the two-lane regression suite on one Azure VM. The workflow starts the VM, gives it a one-time runner for one job, keeps the results with the workflow run and stops the VM.

| Item | Value |
|---|---|
| Starts from | A schedule on `next`, or a manual start |
| Runs on | One Linux VM, deallocated between runs |
| Azure secret in GitHub | None. The login uses OIDC |
| Azure cost | About $70–$95 a month with 256 GiB Premium SSD v2 at regular price |

## 1. How it fits together

The suite needs Docker, about 16 GB of memory for the stack and Chromium, and about 40 GB of images for each target. A standard GitHub-hosted runner does not have that disk, and no hosted runner keeps a Docker cache between runs. So the suite runs on a VM that keeps its disk, and the hosted runner only starts and stops it.

```mermaid
flowchart LR
  subgraph GH["GitHub · MemberJunction/MJ"]
    WF["Workflow<br/>regression-targets.yml"]
    HR["Hosted runner<br/>Prepare, Stop, Propose Scripts<br/>a few minutes each, no Docker"]
    API["Actions API<br/>one-time runner config, job queue"]
    RES["Run results<br/>artifact, kept 30 days<br/>job summary &amp; script PR"]
  end
  ENTRA["Azure Managed Identity<br/>OIDC federated credential<br/>custom role on one VM"]
  subgraph AZ["Azure · MJ_Regression_Test_Runner / rg-mj-regression-test"]
    VM["Regression VM (vm-mj-regression-test)<br/>Ubuntu 24.04 · D8as_v7 · 8 vCPU, 32 GB<br/>Job 2 Run, on a one-time runner<br/>Docker: the six-container stack<br/>data disk: images and build cache<br/>deallocated between runs"]
    KV["Azure Key Vault<br/>stack secrets (VM identity)"]
    NET["Network<br/>no inbound ports; all traffic goes out"]
    SAFE["Safety net<br/>auto-shutdown each day<br/>budget alert on the group"]
  end
  WF -->|starts| HR
  HR -->|OIDC token| ENTRA
  ENTRA -->|"start, stop, run command"| VM
  VM -->|reads secrets as root| KV
  VM -->|"runner fetches its job (outbound)"| API
  VM -->|results upload| RES
```

The hosted runner only starts and stops the VM. The suite runs on the VM under a one-time runner that takes one job and then removes itself. All traffic of the VM goes out; nothing connects in.

## 2. One run, step by step

| Step | Job | Where | What happens |
|---|---|---|---|
| 1 | Prepare | hosted | Picks the targets. On a scheduled start, it drops `next` when the last successful scheduled run tested the same commit. With no target left, the workflow ends here and the VM stays off. |
| 2 | Prepare | hosted | Logs in to Azure with OIDC and starts the VM. |
| 3 | Prepare | hosted | Asks GitHub for a one-time runner config in the runner group `mj-regression-test`, with the label `mj-regression-<run id>-<attempt>`, and runs `start-runner.sh` on the VM with Run Command. The script installs security updates, updates the runner program, writes the stack settings from Key Vault into `/run/mj-regression/env.test`, and starts the runner in a transient systemd unit. |
| 4 | Prepare | hosted | Waits until the runner is online, for at most 20 minutes. If it does not come online, the job fails and step 8 still stops the VM. |
| 5 | Run | VM | Moves the permanent clone `/data/repo` to the head of `next` and moves `/run/mj-regression/env.test` to `/data/repo/docker/regression/.env.test`, readable by the `runner` user only. |
| 6 | Run | VM | Runs `run-suite.sh`, which runs `run-target.sh --target <target> --down` for each target in turn, records timings, peak memory, and disk use, and collects results into `/data/results/<run id>`. The image build uses the Docker cache on the data disk. |
| 7 | Run | VM | Writes the job summary, uploads `/data/results/<run id>` (excluding `server.log`), deletes each settings file, removes the uploaded `/data/results/<run id>` folder, prunes older run and target result folders older than 14 days, and prunes Docker build cache and unused images so `/data` stays under 80%. The one-time runner then removes itself. |
| 8 | Stop | hosted | Always runs. Deallocates the VM. The disks stay, so the next build is incremental. When the Run job did not finish, it writes "infrastructure failure" in the summary. |
| 9 | Propose Scripts | hosted | Runs on `next` in parallel with Stop when Run finished. Downloads the artifact, runs `run-target.mjs apply-scripts` against `next`, verifies only `metadata-optional/regression-test/` changed, pushes to the bot branch `chore/regression-scripts-update`, and opens or updates a pull request into `next`. |

## 3. Azure resources

All resources live in one resource group (`rg-mj-regression-test`) in the dedicated subscription `MJ_Regression_Test_Runner` (East US), created from one Bicep file, `docker/regression/azure/main.bicep`.

| Resource | Setting | Why |
|---|---|---|
| Subscription & resource group | `MJ_Regression_Test_Runner` / `rg-mj-regression-test` | Dedicated billing, Owner scope for custom RBAC, one budget, one group to manage |
| VM | `vm-mj-regression-test`, Ubuntu 24.04 LTS, `Standard_D8as_v7` (8 vCPU, 32 GB), availability zone 1 | Confirmed by measurement: peak RAM is 14.1–14.7 GiB of 32 GB, and the deduplicated build + stack start + script lane completes in ~152 minutes. The zone is necessary for the Premium SSD v2 data disk |
| OS disk | 64 GB Standard SSD | System only |
| Data disk | 256 GiB Premium SSD v2, mounted at `/data`. 3,000 IOPS and 125 MB/s are included at any size | Docker data root, the images and build cache of each target (`next`, `edge`, `lts`), the permanent clone, the target worktrees and the results |
| Key Vault | `kv-mjreg-<unique>` (access policies) | Dedicated to stack secrets (`env=<NAME>` tags; no other secrets). Read by the VM system-assigned identity; `mj-block-imds.service` blocks non-root host processes and bridged container traffic from IMDS |
| Managed identity & custom role | User-assigned managed identity (`id-vm-mj-regression-test`) with OIDC federated credential for `repo:MemberJunction/MJ:environment:regression` and a custom role scoped to the VM | Lets GitHub Actions Prepare and Stop jobs read, start, deallocate, and run commands on the VM with no stored Azure secret and no Entra app registration |
| Network | Virtual network, one subnet, a network security group with no inbound rule | Nothing connects in. Administration uses Run Command |
| Outbound path | A Standard public IP with no inbound rule | The runner, npm, Docker Hub and the model APIs, without relying on Azure default outbound access |
| Auto-shutdown | Each day at 04:00 UTC | Deallocates a VM that the Stop job did not reach, before the next scheduled run |
| Budget | Monthly budget on the group, alerts at 80% and 100% | A VM that stays on shows up in days |

## 4. VM setup

One script, `docker/regression/azure/setup-vm.sh`, runs through cloud-init when the VM is made. It does not register a runner; each run brings its own.

- Mounts the data disk at `/data` by its Azure LUN link and sets the Docker `data-root` to `/data/docker`.
- Turns off the overlay option `redirect_dir` before Docker starts, so Docker uses the native overlay diff. With the naive diff, the build cache cleanup reads each cached file tree into memory and Docker runs out of memory.
- Installs Docker Engine with the compose plugin, Node.js 24, git and jq.
- Makes the user `runner`, in the `docker` group, and unpacks the GitHub Actions runner in `/opt/actions-runner`, owned by that user.
- Clones `MemberJunction/MJ` to `/data/repo`, owned by `runner`. This permanent clone is the repository of each run, and the target worktrees in `/data/targets` belong to it.
- Turns off the timers of the automatic updates, so no update runs during the suite.
- Installs `/usr/local/sbin/mj-write-env` and `/usr/local/bin/start-runner.sh`. Run Command runs `start-runner.sh` with root rights before each run. It installs security updates, replaces the runner program when GitHub has a newer release, writes `.env.test` from Key Vault into `/run/mj-regression/env.test` (tmpfs, mode 600, owned by `runner`), and starts the runner as user `runner` in a transient systemd unit with the one-time config.
- Blocks the Azure instance metadata service (`169.254.169.254`) for non-root host processes and bridged container traffic via iptables (`mj-block-imds.service`). The dedicated Key Vault stores only the `env`-tagged stack secrets.
- Cleanup is the last step of the Run job: deletes `.env.test` files, removes the uploaded `/data/results/<run id>` folder, prunes older `/data/results/<id>` and target result folders older than 14 days, runs `docker builder prune --filter until=168h` and `docker image prune --force`, and performs a tighter prune if `/data` is at or above 80%.

## 5. Access and secrets

| From → to | How | Scope |
|---|---|---|
| Workflow → Azure | OIDC. A user-assigned managed identity (`id-vm-mj-regression-test`) in `main.bicep` has a federated credential for the subject `repo:MemberJunction/MJ:environment:regression`. No Azure secret is stored in GitHub. Only the Prepare and Stop jobs can get the token. | A custom role on the VM only: `virtualMachines/read`, `start/action`, `deallocate/action`, `runCommand/action` |
| Workflow → GitHub runner API | Organization GitHub App "MJ Regression Test Runner", installed on `MemberJunction` for `MemberJunction/MJ` only. The token comes from `actions/create-github-app-token` for each run. | Organization permission Self-hosted runners: read and write. No repository permission. The runner goes into the runner group `mj-regression-test`, restricted to `MemberJunction/MJ` and this workflow |
| Propose Scripts → GitHub repo | Repository GitHub App (`APP_CLIENT_ID` / `APP_PRIVATE_KEY`), minted only on `ubuntu-latest` when `apply-scripts` changes files under `metadata-optional/regression-test/` | `contents: write` and `pull-requests: write` only. Never merges pull requests (enforced by `check-app-token-no-merge.mjs`) |
| VM → Stack secrets | Azure Key Vault, read as root by `/usr/local/sbin/mj-write-env` using the VM system-assigned identity | Key Vault access policy (`get`, `list`) for the VM identity; vault holds only stack secrets, and IMDS is blocked for non-root host processes and bridged container traffic |
| Stack → Open App repositories | Optional `GITHUB_TOKEN` stored in Key Vault (`env=GITHUB_TOKEN`) | Read only, public Open App repositories (never a personal `gh` token) |
| Stack → model APIs | `AI_VENDOR_API_KEY__AnthropicLLM`, `AI_VENDOR_API_KEY__GeminiLLM` stored in Key Vault | Keys with a monthly spend limit at the vendor |

### The `regression` environment

The `prepare`, `run`, and `stop` jobs use the GitHub environment `regression`. Deployment branches are restricted to `next` (plus `CB-azure-regression-runner` during pre-merge testing) with required reviewers turned off. The `propose-scripts` job runs outside `regression` on `ubuntu-latest` using the repository-level App credentials (`APP_CLIENT_ID` / `APP_PRIVATE_KEY`), so it cannot access Azure OIDC or `RUNNER_APP_KEY`.

| Kind | Names |
|---|---|
| Variables | `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_RG`, `AZURE_VM`, `RUNNER_APP_ID`, `RUNNER_GROUP_ID` |
| Secrets | `RUNNER_APP_KEY` (all stack and model API secrets live in Azure Key Vault, not GitHub) |

## 6. Workflow

`.github/workflows/regression-targets.yml` implements four jobs (`prepare`, `run`, `stop`, `propose-scripts`) with every action pinned to a commit SHA:

- **Prepare (`ubuntu-latest`, `id-token: write`):** resolves targets and lanes (including the skip check when `next` has not changed since the last successful scheduled run), signs in to Azure with OIDC, starts `vm-mj-regression-test`, mints an org runner token via `actions/create-github-app-token`, generates a one-time JIT config in runner group `mj-regression-test`, runs `/usr/local/bin/start-runner.sh` via Azure Run Command, and waits up to 20 minutes for the runner to come online.
- **Run (`group: mj-regression-test`, unique per-run label, no `id-token`):** updates `/data/repo`, moves `/run/mj-regression/env.test` into `/data/repo/docker/regression/.env.test`, runs `docker/regression/azure/run-suite.sh` (which runs `run-target.sh --down`, collects results, records memory/disk/timings, and writes `summary.md`), publishes `$GITHUB_STEP_SUMMARY`, uploads `/data/results/<run_id>` (excluding `server.log`) as a 30-day artifact, and runs cleanup.
- **Stop (`ubuntu-latest`, `if: always()`, `id-token: write`):** signs in to Azure with OIDC, deallocates the VM, and writes an infrastructure failure notice to `$GITHUB_STEP_SUMMARY` if the Run job did not finish.
- **Propose Scripts (`ubuntu-latest`, `next` only, no `environment: regression`, no `id-token`):** downloads `regression-<run id>`, runs `node docker/regression/lanes/run-target.mjs apply-scripts` against `next` using the collected `next` target results, verifies only `metadata-optional/regression-test/` changed, mints a repo App token (`contents: write`, `pull-requests: write`), force-pushes the rolling bot branch `chore/regression-scripts-update`, and opens or updates a pull request into `next`.

## 7. Schedule and triggers

| Trigger | Targets | When |
|---|---|---|
| Schedule `0 6 * * 1,4` | `next`, skipped when `next` did not change since the last successful scheduled run | Monday and Thursday, 06:00 UTC (twice a week) |
| Manual start (`workflow_dispatch`) | Any of `next`, `edge`, `lts` (space- or comma-separated); lanes `script`, `llm`, or both | On demand from the Actions page, or `gh workflow run regression-targets.yml -f targets=lts` / `-f targets=edge` |
| Release workflow (optional) | `lts` after an LTS patch release; `edge` after the apps of an edge release are published | The release workflow calls `gh workflow run` one time, with all its targets |

A schedule runs on the default branch, `next`. The concurrency group lets one run use the VM at a time; a second start waits for it. GitHub keeps only one waiting run: a third start cancels the run that waits.

A manual multi-target run (`next edge lts`) fits comfortably inside the 20-hour Run job timeout. Do not start a manual run that will still be active at the daily 04:00 UTC auto-shutdown.

## 8. Results

- **Artifact** `regression-<run id>`, kept 30 days. It holds this run's folder (`/data/results/<run id>`, excluding raw `server.log` files so public artifacts never carry raw MJAPI logs). For each target it holds the run record (`targets/<target>/<stamp>.json`), `script-lane.json`, `llm-lane.json`, `report.md` and `report.html`, `apps-status.json`, the gap report (`gaps.json`, `gaps.md`), and the failure package of each failed test with its screenshots and scrubbed diagnostics.
- **Job summary** on the run page: for each target, the counts of passed, passed on retry, failed two times and not run (by app), and the count of app gaps.
- **Run job result**: red when a test failed two times (`run-target.sh` exit 1) or a target could not run (exit 2). The summary says which.
- **Replay script pull request**: when the LLM lane on `next` records new or renewed scripts, removes stale scripts, or updates `not-scriptable.json`, the hosted `propose-scripts` job pushes those files under `metadata-optional/regression-test/` to `chore/regression-scripts-update` and opens or updates a pull request into `next` for human review.
- **Fix agent and verify run**: these stay local steps. A developer starts them from the failure package in the artifact.

## 9. Cost

Compute cost is measured at about 2.5 to 3 hours per target run on `Standard_D8as_v7` (8 vCPU, 32 GB) with deduplicated Dockerfiles and BuildKit pnpm cache mounts. Twice-weekly scheduled runs on `next` (about 9 runs a month) plus on-demand `edge` and `lts` release runs total roughly 30 to 45 compute hours a month. The skip rule lowers this further when `next` has no new commits.

| Item | Price | Per month |
|---|---|---|
| VM, regular price, East US | about $0.36 an hour | about $11 to $16 |
| OS disk, data disk (256 GiB Premium SSD v2), public IP | fixed, also while the VM is off | about $30: data disk $21, OS disk $5, IP $4 |
| **Azure total** | regular price | about $41 to $46 |
| Model APIs | per call | a separate budget at each vendor |
| For comparison: GitHub-hosted 16-core Linux runner | about $2.52 an hour | about $75 to $115, and no cache between runs |

### What keeps the cost low

- The VM is deallocated except during a run, so compute is paid only for run hours.
- The disks stay, so the Docker cache makes each build incremental.
- Scheduled runs happen twice a week on `next` (Monday and Thursday at 06:00 UTC), and a scheduled slot with no new commits on `next` does not start the VM.
- `edge` and `lts` run on demand via `workflow_dispatch` for releases rather than on a fixed schedule.
- The script lane uses the model only for checkpoint judges. The LLM lane runs only the tests that failed in the script lane or have no script.
- The VM size comes from measurement (`D8as_v7`, regular pricing, no Spot eviction risk).
- The data disk is Premium SSD v2. It costs about the same for each GiB as a Standard SSD, and its included IOPS do not depend on the size, so the disk is only as large as the data.

## 10. Security

- The VM has no inbound port. Administration uses Run Command.
- The workflow does not run on pull requests. Its jobs use the `regression` environment, which only `next` can use, so a branch or a fork cannot read its secrets.
- The VM has a runner only during a run. The one-time runner has a label that only this run asks for, takes one job and removes itself.
- The runner is in the organization runner group `mj-regression-test`. Only the repository `MemberJunction/MJ` and only this workflow file can use the group. A job from a pull request or from a different workflow cannot take the runner, even when it asks for the same label.
- No Azure secret is stored in GitHub. The user-assigned managed identity holds a custom role covering one VM and four actions; Run Command gives root rights on that VM. Only the Prepare and Stop jobs can ask for the OIDC token. The Run job, which builds and runs product code, cannot.
- All stack and model API secrets live in a dedicated Azure Key Vault (no untagged secrets), read by `/usr/local/sbin/mj-write-env` via the VM identity (with `mj-block-imds.service` blocking non-root host processes and bridged container traffic from IMDS). `start-runner.sh` stages `.env.test` in `/run/mj-regression/env.test` (tmpfs, mode 600, owned by `runner`), the Run job moves it into `/data/repo/docker/regression/.env.test`, and the cleanup step deletes every copy. `--down` removes each stack and its database volume.
- The Run Command call carries the one-time runner config. That config is good for one runner only, is staged in `/run/mj-regression/jit.config` (tmpfs, mode 600), and is deleted as soon as the runner process reads it.
- The runner GitHub App has no repository permission. It can only add and remove runners of the organization.
- Replay script pull requests are created only by the hosted `propose-scripts` job on `next` (never on the VM), strictly restricted to files under `metadata-optional/regression-test/`, and never merged by automation.
- Every action in `.github/workflows/regression-targets.yml` is pinned to a commit SHA.

## 11. When something fails

| What fails | What happens |
|---|---|
| The VM does not start (no capacity, quota) | Prepare fails with the Azure error. Stop deallocates. The next scheduled run tries again. |
| The runner is not online in 20 minutes | Prepare fails, Run is skipped, Stop deallocates. |
| A VM crash during Run | Run fails because GitHub loses the runner. Stop deallocates and writes "infrastructure failure" in the summary. Results from any finished targets stay on the data disk for 14 days for inspection. |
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
| 2 | Access: the user-assigned managed identity with its federated credential and custom VM role (in `main.bicep`), the GitHub App `MJ Regression Test Runner`, the runner group `mj-regression-test`, and the `regression` environment | A manual workflow logs in to Azure with OIDC, starts the VM and deallocates it |
| 3 | The workflow, and the `collect` and `summary` subcommands of `run-target.mjs` (new) | A manual run on `next` ends with the artifact and the job summary, and the VM is deallocated |
| 4 | Measurement: three manual runs | Time for each target, peak memory, disk use and disk speed are known; the VM size, the disk size and the price model are chosen |
| 5 | Schedule and budget | A scheduled Monday/Thursday run on `next` writes a report with no person in the loop, and manual `edge`/`lts` runs work on demand |

## 13. Decisions and open choices

### Decided

1. **Subscription, resource group, VM, and region:** Dedicated subscription `MJ_Regression_Test_Runner`, resource group `rg-mj-regression-test`, VM `vm-mj-regression-test`, East US.
2. **Azure authentication:** User-assigned managed identity in `main.bicep` with OIDC federated credential (`repo:MemberJunction/MJ:environment:regression`) and a VM-scoped custom role.
3. **Where secrets live:** Stack and model API secrets stay in Azure Key Vault. GitHub environment `regression` stores only `RUNNER_APP_KEY`.
4. **Runner group:** Organization runner group `mj-regression-test` scoped to `MemberJunction/MJ` and `.github/workflows/regression-targets.yml`.
5. **VM size, disk size, and pricing model:** `Standard_D8as_v7` (8 vCPU, 32 GB), 256 GiB Premium SSD v2 (55% used after deduplicated build), and regular pricing (no eviction risk, well within the $150/month budget).
6. **Automated script PRs:** A hosted `propose-scripts` job applies LLM lane script updates from the `next` artifact to `metadata-optional/regression-test/`, pushes the rolling bot branch `chore/regression-scripts-update`, and opens or updates a pull request into `next` using the repository App (`APP_CLIENT_ID` / `APP_PRIVATE_KEY`).

### Open follow-ups

1. **Who is told about a failed night.** Currently the workflow run page and GitHub notice to the workflow owner; optional team channel notification can be added later.
2. **A commit that failed.** The skip rule checks the last successful scheduled run, so a commit with a failed test runs again on the next scheduled slot until `next` changes.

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
