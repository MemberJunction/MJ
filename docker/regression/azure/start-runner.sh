#!/usr/bin/env bash
# Prepares the regression VM for one GitHub Actions job and starts a one-time runner.
# Installed as /usr/local/bin/start-runner.sh. Runs as root via Azure Run Command from the
# workflow's Prepare job.
#
# Usage: start-runner.sh <encoded_jit_config>
#
# Steps:
#   1. Verifies VM setup finished, /data is mounted, and no other run is active.
#   2. Installs package updates with apt-get (bounded timeout; never runs unattended-upgrade,
#      which can deadlock on Python 3.12 fork in Ubuntu 24.04) and confirms Docker and IMDS
#      blocking are active.
#   3. Updates /opt/actions-runner when GitHub has a newer release (verified by SHA-256).
#   4. Writes the stack settings from Key Vault into /run/mj-regression/env.test (tmpfs, mode 600,
#      owned by runner).
#   5. Starts /opt/actions-runner/run.sh --jitconfig as user runner in a transient systemd unit
#      so Azure Run Command returns immediately. Prints MJ_OK as its last line on success.
set -euo pipefail
umask 077

LOG=/var/log/mj-regression-start-runner.log
RUNNER_LOG=/var/log/mj-regression-runner.log
DONE=/var/lib/mj-regression/setup-done
RUNNER_USER=runner
RUNNER_DIR=/opt/actions-runner
STAGE_DIR=/run/mj-regression
DATA=/data
REPO=/data/repo
APT=(apt-get -y -q -o DPkg::Lock::Timeout=120 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)
export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=l

step() {
    local msg="== $(date -u +%H:%M:%S) $*"
    echo "$msg"
    echo "$msg" >> "$LOG"
}

fail() {
    local msg="ERROR: $*"
    echo "$msg" >&2
    echo "$msg" >> "$LOG"
    exit 1
}

[ "$(id -u)" -eq 0 ] || fail "start-runner.sh runs as root only"
[ $# -eq 1 ] || fail "Usage: start-runner.sh <encoded_jit_config>"
JIT="$1"
[[ "$JIT" =~ ^[A-Za-z0-9+/=]+$ ]] || fail "encoded JIT config is not valid base64"

cd /

check_ready() {
    cloud-init status --wait > /dev/null 2>&1 || true
    [ -f "$DONE" ] || fail "VM setup did not finish (missing $DONE)"
    mountpoint -q "$DATA" || fail "$DATA is not mounted"
    # Grow ext4 automatically after a data disk resize in Bicep (no-op when already full size).
    local dev
    dev="$(findmnt -n -o SOURCE "$DATA" || true)"
    [ -n "$dev" ] && resize2fs "$dev" >> "$LOG" 2>&1 || true
    local active
    active="$(systemctl list-units --type=service --state=active,activating --no-legend --plain \
        'mj-actions-runner-*' 'mj-regression-*' | awk '{ print $1 }')"
    [ -z "$active" ] || fail "another run is active: $active"
}

install_security_updates() {
    step "Installing security and package updates"
    # Hold walinuxagent so apt-get upgrade cannot restart the Azure VM agent during Run Command.
    apt-mark hold walinuxagent >> "$LOG" 2>&1 || true
    if ! timeout 120 "${APT[@]}" update < /dev/null >> "$LOG" 2>&1; then
        step "Note: apt-get update failed or timed out; continuing"
    elif ! timeout 300 "${APT[@]}" upgrade < /dev/null >> "$LOG" 2>&1; then
        step "Note: apt-get upgrade failed or timed out; continuing"
    fi
    systemctl is-active --quiet docker.service || systemctl start docker.service
    systemctl is-active --quiet mj-block-imds.service || systemctl start mj-block-imds.service
}

update_actions_runner() {
    local arch version sha url tmp current=""
    case "$(dpkg --print-architecture)" in
        amd64) arch=x64 ;;
        arm64) arch=arm64 ;;
        *) fail "no GitHub Actions runner for $(dpkg --print-architecture)" ;;
    esac
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' RETURN

    if ! curl -fsSL --connect-timeout 10 --max-time 30 --retry 3 \
        https://api.github.com/repos/actions/runner/releases/latest -o "$tmp/release.json"; then
        [ -x "$RUNNER_DIR/run.sh" ] || fail "could not download runner release and $RUNNER_DIR/run.sh is missing"
        step "Note: could not query latest runner release; keeping installed runner"
        return 0
    fi

    version="$(jq -r '.tag_name // empty' "$tmp/release.json")"
    version="${version#v}"
    if [ -z "$version" ]; then
        [ -x "$RUNNER_DIR/run.sh" ] || fail "empty runner release version and $RUNNER_DIR/run.sh is missing"
        step "Note: empty runner release version; keeping installed runner"
        return 0
    fi

    [ -x "$RUNNER_DIR/bin/Runner.Listener" ] && current="$(runuser -u "$RUNNER_USER" -- "$RUNNER_DIR/bin/Runner.Listener" --version 2> /dev/null || true)"
    if [ "$current" = "$version" ]; then
        chown -R "$RUNNER_USER:$RUNNER_USER" "$RUNNER_DIR"
        step "GitHub Actions runner $version is current"
        return 0
    fi
    if [ -f "$RUNNER_DIR/.runner" ]; then
        step "Runner in $RUNNER_DIR is registered; skipping update"
        return 0
    fi

    step "Updating GitHub Actions runner from ${current:-none} to $version"
    sha="$(jq -r '.body // empty' "$tmp/release.json" | sed -n "s/.*<!-- BEGIN SHA linux-$arch -->\([0-9a-f]\{64\}\)<!-- END SHA linux-$arch -->.*/\1/p" | head -n 1)"
    [ -n "$sha" ] || fail "no SHA-256 for linux-$arch in runner release $version"
    url="https://github.com/actions/runner/releases/download/v$version/actions-runner-linux-$arch-$version.tar.gz"
    curl -fsSL --connect-timeout 15 --max-time 180 --retry 3 "$url" -o "$tmp/runner.tar.gz"
    echo "$sha  $tmp/runner.tar.gz" | sha256sum -c --quiet - || fail "runner package does not match its SHA-256"

    install -d -o "$RUNNER_USER" -g "$RUNNER_USER" -m 0755 "$tmp/unpacked"
    tar -xzf "$tmp/runner.tar.gz" -C "$tmp/unpacked"
    chown -R "$RUNNER_USER:$RUNNER_USER" "$tmp/unpacked"
    rm -rf "$RUNNER_DIR"
    mv "$tmp/unpacked" "$RUNNER_DIR"
    "$RUNNER_DIR/bin/installdependencies.sh" >> "$LOG" 2>&1
    step "Updated GitHub Actions runner to $version"
}

stage_env_file() {
    step "Writing stack settings from Key Vault to $STAGE_DIR/env.test"
    rm -f "$REPO/docker/regression/.env.test"
    install -d -o "$RUNNER_USER" -g "$RUNNER_USER" -m 0700 "$STAGE_DIR"
    /usr/local/sbin/mj-write-env "$STAGE_DIR/env.test" >> "$LOG" 2>&1 || fail "mj-write-env failed"
}

launch_runner() {
    local stamp unit jit_file
    stamp="$(date -u +%Y%m%d-%H%M%S)"
    unit="mj-actions-runner-$stamp"
    jit_file="$STAGE_DIR/jit.config"

    printf '%s' "$JIT" > "$jit_file"
    chown "$RUNNER_USER:$RUNNER_USER" "$jit_file"
    chmod 600 "$jit_file"

    chown -R "$RUNNER_USER:$RUNNER_USER" "$RUNNER_DIR"
    touch "$RUNNER_LOG"
    chown "$RUNNER_USER:$RUNNER_USER" "$RUNNER_LOG"
    chmod 640 "$RUNNER_LOG"

    step "Starting one-time runner unit $unit"
    systemd-run --quiet --unit "$unit" --uid "$RUNNER_USER" --gid "$RUNNER_USER" \
        --property "WorkingDirectory=$RUNNER_DIR" \
        --property "StandardOutput=append:$RUNNER_LOG" \
        --property "StandardError=append:$RUNNER_LOG" \
        /bin/bash -c "set -euo pipefail; jit=\"\$(cat '$jit_file')\"; rm -f '$jit_file'; exec '$RUNNER_DIR/run.sh' --jitconfig \"\$jit\"" \
        >> "$LOG" 2>&1 \
        || { rm -f "$jit_file"; fail "systemd-run failed"; }

    sleep 3
    if ! systemctl is-active --quiet "$unit"; then
        rm -f "$jit_file"
        tail -n 20 "$RUNNER_LOG" >&2 || true
        fail "runner unit $unit is not active (see $RUNNER_LOG)"
    fi
    step "Runner unit $unit started"
    find /var/lib/waagent/run-command/download -maxdepth 2 -name 'script.sh' -mmin +5 -delete 2> /dev/null || true
}

check_ready
install_security_updates
update_actions_runner
stage_env_file
launch_runner
echo MJ_OK
