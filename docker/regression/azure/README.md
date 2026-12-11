# Azure regression runner

These files provision and run one Azure VM for the two-lane regression suite (`docker/regression/lanes/run-target.sh`). The GitHub Actions workflow `.github/workflows/regression-targets.yml` starts the VM, runs one job on a one-time self-hosted runner, uploads the results, and deallocates the VM. You can also control the VM from your machine with `manual.sh`.

| File | What it does |
|---|---|
| `main.bicep` | The resources in one resource group: VM, data disk, network, Key Vault, auto-shutdown, budget, OIDC managed identity, and custom VM role |
| `setup-vm.sh` | Sets up the VM. cloud-init runs it when the VM is made; `manual.sh setup` runs it again |
| `write-env.sh` | On the VM (`/usr/local/sbin/mj-write-env`): writes `.env.test` from the Key Vault |
| `start-runner.sh` | On the VM (`/usr/local/bin/start-runner.sh`): installs security updates, updates the Actions runner, writes `.env.test` to `/run/mj-regression/env.test`, and starts the one-time runner |
| `run-suite.sh` | On the VM: runs the targets one after the other and keeps the results and measurements |
| `vm-commands.sh` | On the VM: the commands that `manual.sh` sends through Run Command |
| `manual.sh` | On your machine: deploy, load secrets, start a run, read its status, start and stop the VM |

## Before you start

- Azure CLI with Bicep (`az bicep install`), and `az login`.
- Owner on the subscription `MJ_Regression_Test_Runner` (needed to create the custom VM role and role assignment; set `MJ_REGRESSION_DEPLOY_WORKFLOW_IDENTITY=false` on Contributor-only subscriptions).
- Regular-price quota for the VM size in East US. The default is `Standard_D8as_v7` (8 vCPU). Set `MJ_REGRESSION_VM_SIZE` to use another size.
- A filled `docker/regression/.env.test` (see `.env.test.example`).

Each `az` call of `manual.sh` names the subscription. Your default subscription does not change. Run `bash docker/regression/azure/manual.sh --help` for all commands and settings.

## 1. Make the resources

```bash
bash docker/regression/azure/manual.sh what-if    # optional: show the changes
bash docker/regression/azure/manual.sh deploy
```

The first deploy makes the VM. Its setup runs for 10 to 20 minutes after the deploy ends. It mounts the data disk at `/data`, installs Docker, Node.js 24 and the host tools, clones the repository to `/data/repo` and unpacks the GitHub Actions runner (not registered).

The VM is in availability zone 1, because its Premium SSD v2 data disk attaches only to a VM in a zone. A VM cannot move to another zone: to change the zone, delete the VM (its disks go with it) and deploy again.

Deploy again to change the VM size or the disk size. Stop the VM first: a Premium SSD v2 disk changes size only while the VM is deallocated. Azure does not let a template change the custom data of a VM, so a second deploy does not send the scripts again. To put changed scripts on the VM, run:

```bash
bash docker/regression/azure/manual.sh setup
```

## 2. Load the secrets

```bash
bash docker/regression/azure/manual.sh secrets                      # docker/regression/.env.test
bash docker/regression/azure/manual.sh secrets path/to/.env.test --with-github-token
```

Each `NAME=value` line becomes the secret `NAME` with `-` for `_`, with the tag `env=NAME`. Empty values are not loaded. `GITHUB_TOKEN` is loaded only with `--with-github-token`. The script prints names, never values. A secret that you remove from the file stays in the vault until you delete it.

## 3. Start a run

```bash
bash docker/regression/azure/manual.sh run --ref next
bash docker/regression/azure/manual.sh run --ref CB-my-branch --targets next --source-is-repo
bash docker/regression/azure/manual.sh run --ref next --targets "next edge lts" --lanes script
```

`run` starts the VM when it is off, waits for the setup, moves `/data/repo` to the ref, writes `.env.test` from the Key Vault and starts the suite in the systemd unit `mj-regression-<stamp>`. It returns at once and prints the stamp.

- `--ref` is a branch of `origin`, a tag or a commit. `run-target.sh` and `run-target.mjs` come from this ref.
- `--source-is-repo` uses `/data/repo` as the source of each target. Use it for a branch that is not in `next` yet: without it, each target uses its own source (`next`, the newest edge tag, the newest `lts` branch), which must have the lane tools.
- One run at a time. The auto-shutdown at 04:00 UTC stops a run that is still active.

## 4. Read the result

```bash
bash docker/regression/azure/manual.sh status            # the newest run
bash docker/regression/azure/manual.sh status 20261208-140000
bash docker/regression/azure/manual.sh ssh-free-shell 'cat /data/results/20261208-140000/summary.md'
```

The results are in `/data/results/<stamp>/` on the VM:

| Path | Content |
|---|---|
| `<target>/` | The collected results of the target (`run-target.mjs collect`): run record, lane folders with the failure packages, run folders with `report.md` and `report.html`, `apps-status.json`, and `run-target.log` |
| `summary.md` | `run-target.mjs summary`: counts, tests that failed two times, tests not run by app, app gaps |
| `run.log` | All output of the run |
| `times.tsv` | Start, end, seconds and exit code of each target |
| `memory.tsv`, `peak-memory.txt` | Used memory each 60 seconds, and the highest value |
| `disk-before.txt`, `disk-after.txt` | `df` of `/data` and `docker system df` |
| `run-info.txt` | Ref, commit, targets, lanes, VM size |
| `exit-code` | 0 no test failed two times, 1 at least one did, 2 a target could not run |

Run Command returns only about 4 KB of output, so `status` shows the start of `summary.md`. Use `ssh-free-shell` to read more.

## 5. Measure and stop

```bash
bash docker/regression/azure/manual.sh measure-disk     # fio test of /data, about 60 seconds
bash docker/regression/azure/manual.sh stop             # deallocate the VM
```

Stop the VM after each run. The disks stay, so the next image build uses the Docker cache.

## Security

- The VM has no inbound port. Administration is through Run Command only.
- The workflow logs in to Azure with OIDC through a user-assigned managed identity whose custom role allows only `read`, `start`, `deallocate`, and `runCommand` on this VM. Only the Prepare and Stop jobs request an OIDC token.
- The secrets are in the Key Vault. The VM identity can read them; only root on the VM can get its token, because the metadata service is blocked for other users and for containers.
- `.env.test` on the VM is owned by `runner`, mode 600, and deleted at the end of a workflow run. `mj-write-env` deletes old copies in the target worktrees before writing a new file.

## Notes

- The Key Vault keeps a deleted vault for 7 days. To make the resource group again in that time, purge the vault first: `az keyvault purge --name <vault> --subscription MJ_Regression_Test_Runner`.
- The budget sends its alerts to the Owners of the resource group.
- `manual.sh deploy` prints `azureClientId`, which goes into the GitHub `regression` environment variable `AZURE_CLIENT_ID`.
