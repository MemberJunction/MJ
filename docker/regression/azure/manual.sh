#!/usr/bin/env bash
# Manual control of the Azure regression runner from a developer machine, with your own `az login`.
# Each az call names the subscription; the default subscription of az does not change.
#
# Usage: bash docker/regression/azure/manual.sh <command> [options]
#
#   deploy                      make or update the resources of main.bicep
#   what-if                     show what deploy would change
#   setup                       send setup-vm.sh, write-env.sh, and start-runner.sh to the VM and run setup again
#   secrets [path] [--with-github-token]
#                               put each NAME=value line of a .env.test into the Key Vault
#                               (default docker/regression/.env.test; GITHUB_TOKEN only with the flag)
#   run --ref <git ref> [--targets "next edge lts"] [--lanes script,llm] [--source-is-repo]
#                               start a suite run on the VM (it starts the VM when it is off) and
#                               print its stamp. --source-is-repo tests the ref itself as each target.
#   status [stamp]              state, last log lines and summary of a run (default: the newest)
#   measure-disk                a fio test of the data disk, about 60 seconds
#   start                       start the VM
#   stop                        deallocate the VM
#   ssh-free-shell <command>    run one command as root on the VM and print its output
#
# Environment (default):
#   MJ_REGRESSION_SUBSCRIPTION          MJ_Regression_Test_Runner
#   MJ_REGRESSION_RG                    rg-mj-regression-test
#   MJ_REGRESSION_LOCATION              eastus
#   MJ_REGRESSION_VM                    vm-mj-regression-test
#   MJ_REGRESSION_VM_SIZE               the default of main.bicep
#   MJ_REGRESSION_DEPLOYER_OBJECT_ID    the object ID of the signed-in user in the tenant of the subscription
#   MJ_REGRESSION_KEY_VAULT             the Key Vault of the resource group
#   MJ_REGRESSION_DEPLOY_WORKFLOW_IDENTITY
#                                       true (set false on Contributor-only subscriptions)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$HERE/../../.." && pwd)"
SUBSCRIPTION="${MJ_REGRESSION_SUBSCRIPTION:-MJ_Regression_Test_Runner}"
RG="${MJ_REGRESSION_RG:-rg-mj-regression-test}"
LOCATION="${MJ_REGRESSION_LOCATION:-eastus}"
VM="${MJ_REGRESSION_VM:-vm-mj-regression-test}"
WORK=""
NAME_PATTERN='^[A-Za-z0-9][A-Za-z0-9_.-]*$'
OBJECT_ID_PATTERN='^[0-9a-fA-F-]{36}$'
SSH_KEY_PATTERN='^[A-Za-z0-9@./+=: -]+$'
REF_PATTERN='^[A-Za-z0-9][A-Za-z0-9._/-]*$'
STAMP_PATTERN='^[0-9]{8}-[0-9]{6}$'
COMMENT_LINE_PATTERN='^[[:space:]]*(#|$)'
ENV_LINE_PATTERN='^([A-Za-z_][A-Za-z0-9_]*)=(.*)$'

usage() {
    awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
}

die() {
    echo "ERROR: $*" >&2
    exit 1
}

cleanup() {
    [ -z "$WORK" ] || rm -rf "$WORK"
}
trap cleanup EXIT

# A private temporary folder, removed at exit.
work_dir() {
    if [ -z "$WORK" ]; then
        WORK="$(mktemp -d)"
        chmod 700 "$WORK"
    fi
}

# Runs az with the subscription of the runner.
azs() {
    az "$@" --subscription "$SUBSCRIPTION"
}

need_az() {
    command -v az > /dev/null || die "the Azure CLI (az) is not installed"
}

b64_file() {
    base64 < "$1" | tr -d '\n'
}

b64_text() {
    printf '%s' "$1" | base64 | tr -d '\n'
}

# The object ID of the signed-in user in the tenant of the subscription, from the oid claim of an
# access token for that tenant. `az ad signed-in-user show` reads the tenant of the default
# subscription, and a guest user has another object ID in each tenant. The token is not printed.
signed_in_object_id() {
    azs account get-access-token --query accessToken -o tsv \
        | node -e 'let t = ""; process.stdin.on("data", (c) => { t += c; }).on("end", () => {
            const part = t.trim().split(".")[1] || "";
            process.stdout.write(String(JSON.parse(Buffer.from(part, "base64url").toString("utf8")).oid || ""));
        });'
}

power_state() {
    azs vm get-instance-view -g "$RG" -n "$VM" --query "instanceView.statuses[?starts_with(code, 'PowerState/')].code | [0]" -o tsv
}

wait_for_agent() {
    local status="" i
    for i in $(seq 1 40); do
        status="$(azs vm get-instance-view -g "$RG" -n "$VM" --query 'instanceView.vmAgent.statuses[0].displayStatus' -o tsv 2> /dev/null || true)"
        [ "$status" = Ready ] && return 0
        [ "$i" -eq 1 ] && echo "Waiting for the VM agent..."
        sleep 15
    done
    die "the VM agent is not ready after 10 minutes (status: ${status:-none})"
}

# Starts the VM when it is not running, then waits for its agent.
ensure_running() {
    local state
    state="$(power_state)"
    if [ "$state" != PowerState/running ]; then
        echo "Starting the VM $VM (${state:-no power state})..."
        azs vm start -g "$RG" -n "$VM" -o none
    fi
    wait_for_agent
}

# Fails when the VM is not running; waits for its agent.
require_running() {
    local state
    state="$(power_state)"
    [ "$state" = PowerState/running ] || die "the VM $VM is not running (${state:-no power state}). Start it with: manual.sh start"
    wait_for_agent
}

# Runs vm-commands.sh on the VM as root with the given arguments and prints the output. Fails
# when the command did not print MJ_OK. Run Command runs one command at a time, for at most 90
# minutes, and returns about the last 4 KB of the output.
vm_command() {
    local line arg out
    for arg in "$@"; do
        case "$arg" in *\'*) die "an argument holds a single quote" ;; esac
    done
    line="f=\$(mktemp) && printf '%s' '$(b64_file "$HERE/vm-commands.sh")' | base64 -d > \"\$f\" && bash \"\$f\""
    for arg in "$@"; do
        line="$line '$arg'"
    done
    line="$line; rc=\$?; rm -f \"\$f\"; exit \$rc"
    out="$(azs vm run-command invoke -g "$RG" -n "$VM" --command-id RunShellScript --scripts "$line" --query 'value[0].message' -o tsv)" || return 1
    printf '%s\n' "$out" | grep -v '^MJ_OK$' || true
    grep -qx 'MJ_OK' <<< "$out"
}

deployment_parameters_file() {
    local key="$1" exists="$2" oid="$3" file="$WORK/parameters.json"
    {
        printf '{\n  "contentVersion": "1.0.0.0",\n  "parameters": {\n'
        printf '    "vmName": { "value": "%s" },\n' "$VM"
        printf '    "adminSshPublicKey": { "value": "%s" },\n' "$key"
        printf '    "deployerObjectId": { "value": "%s" },\n' "$oid"
        if [ -n "${MJ_REGRESSION_VM_SIZE:-}" ]; then
            printf '    "vmSize": { "value": "%s" },\n' "$MJ_REGRESSION_VM_SIZE"
        fi
        if [ -n "${MJ_REGRESSION_DEPLOY_WORKFLOW_IDENTITY:-}" ]; then
            printf '    "deployWorkflowIdentity": { "value": %s },\n' "$MJ_REGRESSION_DEPLOY_WORKFLOW_IDENTITY"
        fi
        printf '    "vmExists": { "value": %s }\n  }\n}\n' "$exists"
    } > "$file"
    echo "$file"
}

# deploy and what-if. An existing VM keeps its SSH key and custom data: Azure does not let a
# template change them.
cmd_deploy() {
    local mode="$1" oid key exists=false name params
    need_az
    if ! azs group show -n "$RG" -o none 2> /dev/null; then
        echo "Making the resource group $RG in $LOCATION"
        azs group create -n "$RG" -l "$LOCATION" -o none
    fi
    oid="${MJ_REGRESSION_DEPLOYER_OBJECT_ID:-$(signed_in_object_id)}"
    [[ "$oid" =~ $OBJECT_ID_PATTERN ]] || die "no object ID for the signed-in user: '$oid'"
    work_dir
    key="$(azs vm show -g "$RG" -n "$VM" --query 'osProfile.linuxConfiguration.ssh.publicKeys[0].keyData' -o tsv 2> /dev/null || true)"
    if [ -n "$key" ]; then
        exists=true
        echo "The VM $VM exists; its SSH key and custom data do not change."
    else
        ssh-keygen -q -t rsa -b 3072 -N '' -C mj-regression-unused -f "$WORK/admin-key"
        key="$(cat "$WORK/admin-key.pub")"
        rm -f "$WORK/admin-key" "$WORK/admin-key.pub"
    fi
    [[ "$key" =~ $SSH_KEY_PATTERN ]] || die "the SSH public key has an unexpected character"
    params="$(deployment_parameters_file "$key" "$exists" "$oid")"
    name="mj-regression-$(date -u +%Y%m%d-%H%M%S)"
    if [ "$mode" = deploy ]; then
        azs deployment group create -g "$RG" -n "$name" --template-file "$HERE/main.bicep" --parameters "@$params" \
            --query 'properties.outputs.{vm: vmName.value, keyVault: keyVaultName.value, publicIp: publicIp.value, azureClientId: workflowIdentityClientId.value}' -o table
        $exists || echo "The VM runs its setup now (10 to 20 minutes). 'manual.sh run' waits for it."
    else
        azs deployment group what-if -g "$RG" -n "$name" --template-file "$HERE/main.bicep" --parameters "@$params"
    fi
}

key_vault() {
    local name="${MJ_REGRESSION_KEY_VAULT:-}"
    [ -n "$name" ] || name="$(azs keyvault list -g "$RG" --query '[0].name' -o tsv)"
    [ -n "$name" ] || die "no Key Vault in $RG. Run: manual.sh deploy"
    echo "$name"
}

# Puts each non-empty NAME=value line of a .env.test into the Key Vault: the secret name is NAME
# with - for _, and the tag env holds NAME. A value goes through a mode-600 file, never an argument.
cmd_secrets() {
    local file="" with_token=false vault line name value count=0
    while [ $# -gt 0 ]; do
        case "$1" in
            --with-github-token) with_token=true; shift ;;
            -*) die "unknown option: $1" ;;
            *) [ -z "$file" ] || die "give one file only"; file="$1"; shift ;;
        esac
    done
    file="${file:-$REPO_ROOT/docker/regression/.env.test}"
    [ -f "$file" ] || die "no file $file"
    need_az
    vault="$(key_vault)"
    work_dir
    umask 077
    while IFS= read -r line || [ -n "$line" ]; do
        line="${line%$'\r'}"
        [[ "$line" =~ $COMMENT_LINE_PATTERN ]] && continue
        if [[ ! "$line" =~ $ENV_LINE_PATTERN ]]; then
            echo "Skipped a line that is not NAME=value."
            continue
        fi
        name="${BASH_REMATCH[1]}"
        value="${BASH_REMATCH[2]}"
        [ -n "$value" ] || continue
        if [ "$name" = GITHUB_TOKEN ] && ! $with_token; then
            echo "Skipped GITHUB_TOKEN (give --with-github-token to load it)."
            continue
        fi
        printf '%s' "$value" > "$WORK/value"
        azs keyvault secret set --vault-name "$vault" --name "${name//_/-}" --file "$WORK/value" --encoding utf-8 \
            --tags "env=$name" -o none < /dev/null
        rm -f "$WORK/value"
        echo "Set $name"
        count=$((count + 1))
    done < "$file"
    echo "Put $count secrets into the Key Vault $vault."
}

cmd_run() {
    local ref="" targets="next" lanes="script,llm" source_is_repo=false stamp target
    while [ $# -gt 0 ]; do
        case "$1" in
            --ref) [ $# -ge 2 ] || die "--ref needs a value"; ref="$2"; shift 2 ;;
            --targets) [ $# -ge 2 ] || die "--targets needs a value"; targets="$2"; shift 2 ;;
            --lanes) [ $# -ge 2 ] || die "--lanes needs a value"; lanes="$2"; shift 2 ;;
            --source-is-repo) source_is_repo=true; shift ;;
            *) die "unknown option: $1" ;;
        esac
    done
    [ -n "$ref" ] || die "give --ref <git ref>"
    [[ "$ref" =~ $REF_PATTERN ]] || die "not a git ref: $ref"
    targets="$(echo "$targets" | tr ',' ' ' | tr -s ' ' | sed 's/^ //; s/ $//')"
    [ -n "$targets" ] || die "give at least one target"
    for target in $targets; do
        case "$target" in next | edge | lts) ;; *) die "unknown target: $target (next, edge or lts)" ;; esac
    done
    case "$lanes" in script | llm | script,llm | llm,script | none) ;; *) die "--lanes is script, llm, script,llm or none" ;; esac
    need_az
    ensure_running
    stamp="$(date -u +%Y%m%d-%H%M%S)"
    echo "Starting run $stamp: $ref, targets $targets, lanes $lanes, clone as source: $source_is_repo"
    vm_command run "$stamp" "$ref" "$targets" "$lanes" "$source_is_repo" "$(b64_file "$HERE/run-suite.sh")" \
        || die "the run did not start"
    echo
    echo "Run $stamp started. Check it with: bash docker/regression/azure/manual.sh status $stamp"
    echo "Results on the VM: /data/results/$stamp"
}

cmd_status() {
    local stamp="${1:-}"
    [ -z "$stamp" ] || [[ "$stamp" =~ $STAMP_PATTERN ]] || die "not a stamp: $stamp"
    need_az
    require_running
    if [ -n "$stamp" ]; then vm_command status "$stamp"; else vm_command status; fi
}

cmd_shell() {
    [ $# -eq 1 ] || die "give the command as one argument, for example: manual.sh ssh-free-shell 'df -h /data'"
    need_az
    require_running
    vm_command shell "$(b64_text "$1")"
}

# Checks the names that go into the deployment parameters and the az calls.
check_settings() {
    [[ "$VM" =~ $NAME_PATTERN ]] || die "not a VM name: $VM"
    [[ "$RG" =~ $NAME_PATTERN ]] || die "not a resource group name: $RG"
    [ -z "${MJ_REGRESSION_VM_SIZE:-}" ] || [[ "$MJ_REGRESSION_VM_SIZE" =~ $NAME_PATTERN ]] || die "not a VM size: $MJ_REGRESSION_VM_SIZE"
    case "${MJ_REGRESSION_DEPLOY_WORKFLOW_IDENTITY:-}" in
        "" | true | false) ;;
        *) die "MJ_REGRESSION_DEPLOY_WORKFLOW_IDENTITY must be true or false" ;;
    esac
}

main() {
    local command="${1:-}"
    check_settings
    [ $# -gt 0 ] && shift
    case "$command" in
        deploy) cmd_deploy deploy ;;
        what-if) cmd_deploy what-if ;;
        setup)
            need_az
            require_running
            vm_command setup "$(b64_file "$HERE/setup-vm.sh")" "$(b64_file "$HERE/write-env.sh")" "$(b64_file "$HERE/start-runner.sh")"
            ;;
        secrets) cmd_secrets "$@" ;;
        run) cmd_run "$@" ;;
        status) cmd_status "$@" ;;
        measure-disk)
            need_az
            require_running
            vm_command measure-disk
            ;;
        start)
            need_az
            azs vm start -g "$RG" -n "$VM" -o none
            echo "The VM $VM is running."
            ;;
        stop)
            need_az
            azs vm deallocate -g "$RG" -n "$VM" -o none
            echo "The VM $VM is deallocated."
            ;;
        ssh-free-shell) cmd_shell "$@" ;;
        -h | --help | help | "") usage ;;
        *) usage >&2; die "unknown command: $command" ;;
    esac
}

main "$@"
