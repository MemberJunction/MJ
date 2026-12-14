#!/usr/bin/env bash
# Commands that manual.sh runs on the VM as root, through Run Command. Each command prints MJ_OK
# as its last line when it worked. Run Command returns only about the last 4 KB of the output,
# so each command prints little.
#
#   run <stamp> <ref> "<targets>" <lanes> <true|false> <base64 of run-suite.sh>
#       Moves /data/repo to the ref, writes the stack settings from the Key Vault, and starts
#       run-suite.sh as runner in the transient unit mj-regression-<stamp>. Returns at once.
#   status [stamp]                 the state of a run (default: the newest)
#   measure-disk                   a short fio test of /data
#   setup <base64 of setup-vm.sh> <base64 of write-env.sh> <base64 of start-runner.sh>
#                                  installs the scripts and runs the setup again
#   shell <base64 of a command>    runs the command with bash and prints its output
set -uo pipefail
cd /

RESULTS=/data/results
REPO=/data/repo
SCRIPTS_DIR=/usr/local/lib/mj-regression
SETUP_DONE=/var/lib/mj-regression/setup-done
SETUP_LOG=/var/log/mj-regression-setup.log
STAMP_PATTERN='^[0-9]{8}-[0-9]{6}$'

step() { echo "== $(date -u +%H:%M:%S) $*"; }
fail() { echo "ERROR: $*" >&2; exit 1; }
as_runner() { runuser -u runner -- "$@"; }

# Waits for cloud-init and checks that the setup of the VM ended.
setup_ended() {
    cloud-init status --wait > /dev/null 2>&1 || true
    [ -f "$SETUP_DONE" ] || fail "the VM setup did not end. See $SETUP_LOG: manual.sh ssh-free-shell 'tail -n 40 $SETUP_LOG'"
}

# Prints the units of runs that are active.
active_runs() {
    systemctl list-units --type=service --state=active,activating --no-legend --plain 'mj-regression-*' | awk '{ print $1 }'
}

# Moves the clone to a branch of origin, a tag or a commit, as runner. Prints the commit.
move_clone() {
    local ref="$1" rev
    as_runner git -C "$REPO" fetch --quiet --prune --tags origin || fail "git fetch failed"
    if as_runner git -C "$REPO" rev-parse -q --verify "refs/remotes/origin/$ref^{commit}" > /dev/null; then
        rev="origin/$ref"
    elif as_runner git -C "$REPO" rev-parse -q --verify "$ref^{commit}" > /dev/null; then
        rev="$ref"
    else
        as_runner git -C "$REPO" fetch --quiet origin "$ref" || fail "no branch, tag or commit $ref in origin"
        rev=FETCH_HEAD
    fi
    as_runner git -C "$REPO" checkout --quiet --force --detach "$rev" || fail "git checkout of $rev failed"
    as_runner git -C "$REPO" rev-parse HEAD
}

cmd_run() {
    local stamp="$1" ref="$2" targets="$3" lanes="$4" source_is_repo="$5" suite="$6" out commit vm_size active
    [[ "$stamp" =~ $STAMP_PATTERN ]] || fail "not a stamp: $stamp"
    setup_ended
    active="$(active_runs)"
    [ -z "$active" ] || fail "a run is active: $active. See manual.sh status."
    step "Moving $REPO to $ref"
    commit="$(move_clone "$ref")" || exit 1
    step "Writing the stack settings"
    /usr/local/sbin/mj-write-env "$REPO/docker/regression/.env.test" || fail "the stack settings were not written"
    out="$RESULTS/$stamp"
    install -d -o runner -g runner -m 0755 "$out"
    printf '%s' "$suite" | base64 -d > "$out/run-suite.sh"
    chown runner:runner "$out/run-suite.sh"
    chmod 0755 "$out/run-suite.sh"
    vm_size="$(curl -fsS -m 5 -H Metadata:true 'http://169.254.169.254/metadata/instance/compute/vmSize?api-version=2021-02-01&format=text' || echo unknown)"
    cat > "$out/run-info.txt" <<EOF
stamp=$stamp
ref=$ref
commit=$commit
targets=$targets
lanes=$lanes
source_is_repo=$source_is_repo
vm_size=$vm_size
cpus=$(nproc)
memory_mib=$(awk '/^MemTotal:/ { printf "%d", $2 / 1024 }' /proc/meminfo)
EOF
    chown runner:runner "$out/run-info.txt"
    systemd-run --quiet --unit "mj-regression-$stamp" --uid runner --gid runner \
        --property WorkingDirectory="$REPO" \
        --property "StandardOutput=append:$out/run.log" --property "StandardError=append:$out/run.log" \
        /bin/bash "$out/run-suite.sh" "$out" "$targets" "$lanes" "$source_is_repo" || fail "systemd-run failed"
    step "Started the unit mj-regression-$stamp: $ref at ${commit:0:10}, targets $targets, lanes $lanes"
    echo "MJ_STAMP=$stamp"
    echo MJ_OK
}

cmd_status() {
    local stamp="${1:-}" dir out unit state
    if [ -z "$stamp" ]; then
        for dir in "$RESULTS"/[0-9]*-[0-9]*; do
            [ -d "$dir" ] && stamp="${dir##*/}"
        done
    fi
    [ -n "$stamp" ] || { echo "No run in $RESULTS."; echo MJ_OK; return; }
    [[ "$stamp" =~ $STAMP_PATTERN ]] || fail "not a stamp: $stamp"
    out="$RESULTS/$stamp"
    [ -d "$out" ] || fail "no run $stamp in $RESULTS"
    unit="mj-regression-$stamp"
    state="$(systemctl show -p ActiveState --value "$unit" 2> /dev/null || true)"
    echo "Run $stamp: $(grep -E '^(ref|commit|targets|lanes|vm_size)=' "$out/run-info.txt" 2> /dev/null | tr '\n' ' ')"
    echo "Unit $unit: ${state:-unknown}"
    [ -f "$out/times.tsv" ] && tail -n +2 "$out/times.tsv"
    if [ -f "$out/exit-code" ]; then
        echo "--- ended with exit code $(cat "$out/exit-code")"
        cat "$out/peak-memory.txt" 2> /dev/null
        echo "--- last lines of run.log"
        tail -n 4 "$out/run.log" 2> /dev/null | cut -c1-150
        echo "--- summary.md (all of it: manual.sh ssh-free-shell 'cat $out/summary.md')"
        if [ -s "$out/summary.md" ]; then
            head -c 2400 "$out/summary.md"
        else
            as_runner node "$REPO/docker/regression/lanes/run-target.mjs" summary --dir "$out" 2>&1 | head -c 2400
        fi
        echo
    else
        if [ "$state" != active ] && [ "$state" != activating ]; then
            echo "The unit is not active and the run wrote no exit code: it stopped early (VM stop, auto-shutdown or a crash)."
        fi
        echo "--- last lines of run.log"
        tail -n 15 "$out/run.log" 2> /dev/null | cut -c1-160
    fi
    echo MJ_OK
}

# Prints one fio result line: name, read and write speed and IOPS.
fio_line() {
    local name="$1" rw="$2" block="$3" depth="$4" file="$5"
    fio --name="$name" --filename="$file" --size=1G --rw="$rw" --bs="$block" --direct=1 --ioengine=libaio \
        --iodepth="$depth" --runtime=12 --time_based --output-format=json \
        | jq -r --arg name "$name" '.jobs[0] | "\($name): read \(.read.bw_bytes / 1048576 | floor) MiB/s, \(.read.iops | floor) IOPS; write \(.write.bw_bytes / 1048576 | floor) MiB/s, \(.write.iops | floor) IOPS"'
}

cmd_measure_disk() {
    local file=/data/fio-test.bin
    command -v fio > /dev/null || fail "fio is not installed"
    mountpoint -q /data || fail "/data is not mounted"
    trap 'rm -f /data/fio-test.bin' EXIT
    echo "Data disk: $(df -h --output=source,size,used,avail /data | tail -n 1 | tr -s ' ')"
    fio_line seq-write write 1M 16 "$file" || fail "fio failed"
    fio_line seq-read read 1M 16 "$file" || fail "fio failed"
    fio_line rand-write randwrite 4k 32 "$file" || fail "fio failed"
    fio_line rand-read randread 4k 32 "$file" || fail "fio failed"
    echo MJ_OK
}

cmd_setup() {
    local setup="$1" write_env="$2" start_runner="$3" code=0
    cloud-init status --wait > /dev/null 2>&1 || code=$?
    [ "$code" -eq 0 ] || echo "Note: cloud-init ended with code $code; the setup runs again."
    install -d -m 0700 "$SCRIPTS_DIR"
    printf '%s' "$setup" | base64 -d > "$SCRIPTS_DIR/setup-vm.sh"
    printf '%s' "$write_env" | base64 -d > "$SCRIPTS_DIR/write-env.sh"
    printf '%s' "$start_runner" | base64 -d > "$SCRIPTS_DIR/start-runner.sh"
    chmod 0700 "$SCRIPTS_DIR/setup-vm.sh" "$SCRIPTS_DIR/write-env.sh" "$SCRIPTS_DIR/start-runner.sh"
    bash "$SCRIPTS_DIR/setup-vm.sh" > /tmp/mj-setup.out 2>&1
    code=$?
    tail -n 30 /tmp/mj-setup.out | cut -c1-160
    rm -f /tmp/mj-setup.out
    [ "$code" -eq 0 ] || fail "setup-vm.sh ended with code $code. All of it: $SETUP_LOG"
    echo MJ_OK
}

cmd_shell() {
    local command code
    command="$(printf '%s' "$1" | base64 -d)"
    bash -c "$command" > /tmp/mj-shell.out 2>&1
    code=$?
    tail -c 3800 /tmp/mj-shell.out
    rm -f /tmp/mj-shell.out
    echo
    echo "exit code: $code"
    echo MJ_OK
}

command="${1:-}"
[ $# -gt 0 ] && shift
case "$command" in
    run) [ $# -eq 6 ] || fail "run needs 6 arguments"; cmd_run "$@" ;;
    status) cmd_status "$@" ;;
    measure-disk) cmd_measure_disk ;;
    setup) [ $# -eq 3 ] || fail "setup needs 3 arguments"; cmd_setup "$@" ;;
    shell) [ $# -eq 1 ] || fail "shell needs 1 argument"; cmd_shell "$@" ;;
    *) fail "unknown command: $command" ;;
esac
