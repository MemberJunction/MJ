#!/usr/bin/env bash
# Sets up the regression VM. Runs as root: from cloud-init when the VM is made, and again from
# `manual.sh setup`. Each step checks what is there first, so a second run is safe.
#
# Reads /etc/mj-regression/settings.env (KEY_VAULT_NAME, REPO_URL, INITIAL_REF) and expects
# write-env.sh and start-runner.sh in the folder of this script. Writes
# /var/lib/mj-regression/setup-done at the end.
#
#   /data                 the data disk (LUN 0), ext4, label mjdata
#   /data/docker          the Docker data root
#   /data/repo            the clone of the repository, owned by runner
#   /data/targets         the target worktrees (REGRESSION_TARGETS_DIR), owned by runner
#   /data/results         the results of each run, owned by runner
#   /opt/actions-runner   the GitHub Actions runner, not registered
set -euo pipefail

SETTINGS=/etc/mj-regression/settings.env
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOG=/var/log/mj-regression-setup.log
DONE=/var/lib/mj-regression/setup-done
DATA=/data
DATA_LABEL=mjdata
RUNNER_USER=runner
RUNNER_DIR=/opt/actions-runner
NODE_MAJOR=24
APT=(apt-get -y -q -o DPkg::Lock::Timeout=900 -o Dpkg::Options::=--force-confold)
export DEBIAN_FRONTEND=noninteractive

[ "$(id -u)" -eq 0 ] || { echo "ERROR: setup-vm.sh runs as root" >&2; exit 1; }
exec > >(tee -a "$LOG") 2>&1
cd /

step() { echo "== $(date -u +%H:%M:%S) $*"; }

# The value of one setting of the settings file. The file is read, not sourced.
setting() {
    sed -n "s/^$1=//p" "$SETTINGS" | head -n 1
}

as_runner() {
    runuser -u "$RUNNER_USER" -- "$@"
}

# Writes stdin to a file when the content differs. Returns 0 when the file changed.
write_if_changed() {
    local file="$1" tmp
    tmp="$(mktemp)"
    cat > "$tmp"
    if [ -f "$file" ] && cmp -s "$tmp" "$file"; then
        rm -f "$tmp"
        return 1
    fi
    install -m 0644 "$tmp" "$file"
    rm -f "$tmp"
    return 0
}

turn_off_automatic_updates() {
    step "Turning off the automatic updates"
    systemctl disable --now apt-daily.timer apt-daily-upgrade.timer unattended-upgrades.service 2> /dev/null || true
    write_if_changed /etc/apt/apt.conf.d/20auto-upgrades <<'EOF' || true
APT::Periodic::Update-Package-Lists "0";
APT::Periodic::Unattended-Upgrade "0";
EOF
}

install_base_packages() {
    step "Installing the base packages"
    "${APT[@]}" update
    "${APT[@]}" install ca-certificates curl gnupg git jq fio acl iptables python3
    # azure-vm-utils makes /dev/disk/azure/data/by-lun/* for NVMe disks. Older images do not have it.
    "${APT[@]}" install azure-vm-utils || echo "Note: azure-vm-utils is not available; the SCSI link /dev/disk/azure/scsi1/lun0 is used."
    udevadm trigger --subsystem-match=block || true
    udevadm settle --timeout=30 || true
}

# Prints the Azure link of the data disk at LUN 0. Waits up to two minutes for the link.
data_disk_link() {
    local link
    for _ in $(seq 1 60); do
        for link in /dev/disk/azure/data/by-lun/0 /dev/disk/azure/scsi1/lun0; do
            if [ -e "$link" ]; then
                echo "$link"
                return 0
            fi
        done
        sleep 2
    done
    echo "ERROR: no data disk at LUN 0. Neither /dev/disk/azure/data/by-lun/0 nor /dev/disk/azure/scsi1/lun0 exists." >&2
    echo "       Check that the VM has a data disk at LUN 0 (az vm show ... --query storageProfile.dataDisks)." >&2
    return 1
}

# Mounts the data disk at /data. The fstab line names the disk by its Azure LUN link: udev does
# not always make the by-uuid link of an NVMe data disk, and then a mount by UUID fails at boot.
mount_data_disk() {
    local link dev fs_type
    link="$(data_disk_link)"
    dev="$(readlink -f "$link")"
    if mountpoint -q "$DATA"; then
        step "$DATA is mounted from $(findmnt -n -o SOURCE "$DATA")"
    else
        step "Data disk: $link ($dev)"
        if ! blkid -p "$dev" > /dev/null 2>&1; then
            step "Formatting $dev as ext4"
            mkfs.ext4 -q -L "$DATA_LABEL" "$dev"
        fi
        fs_type="$(blkid -s TYPE -o value "$dev" || true)"
        [ "$fs_type" = ext4 ] || { echo "ERROR: $dev holds '${fs_type:-no file system}', not ext4. It is not formatted again." >&2; exit 1; }
        mkdir -p "$DATA"
    fi
    { grep -v -E "^[^#[:space:]]+[[:space:]]+$DATA[[:space:]]" /etc/fstab || true
      echo "$link $DATA ext4 defaults,nofail,x-systemd.device-timeout=60s 0 2"; } | write_if_changed /etc/fstab || true
    systemctl daemon-reload
    mountpoint -q "$DATA" || mount "$DATA"
    # Grows the file system after the disk was made larger. Does nothing otherwise.
    resize2fs "$dev" > /dev/null 2>&1 || true
    mountpoint -q "$DATA" || { echo "ERROR: $DATA is not mounted" >&2; exit 1; }
}

install_docker() {
    local codename changed=false
    step "Configuring Docker: data root $DATA/docker"
    mkdir -p /etc/docker /etc/systemd/system/docker.service.d
    # The classic image store keeps images and the build cache under data-root. The containerd
    # image store would put them in /var/lib/containerd on the OS disk.
    write_if_changed /etc/docker/daemon.json <<EOF && changed=true
{
  "data-root": "$DATA/docker",
  "features": { "containerd-snapshotter": false }
}
EOF
    write_if_changed /etc/systemd/system/docker.service.d/10-data-disk.conf <<EOF && changed=true
[Unit]
RequiresMountsFor=$DATA
EOF
    # With the overlay option redirect_dir on (the Ubuntu default), Docker uses the naive diff for
    # overlay2. The build cache cleanup then reads each cached file tree into memory, and dockerd
    # runs out of memory. With redirect_dir off, Docker uses the native diff.
    write_if_changed /etc/systemd/system/docker.service.d/20-overlay-native-diff.conf <<'EOF' && changed=true
[Service]
ExecStartPre=/bin/sh -c 'modprobe overlay && echo N > /sys/module/overlay/parameters/redirect_dir'
EOF
    systemctl daemon-reload

    if ! command -v docker > /dev/null || ! docker compose version > /dev/null 2>&1 || ! docker buildx version > /dev/null 2>&1; then
        step "Installing Docker Engine, the compose plugin and buildx"
        install -m 0755 -d /etc/apt/keyrings
        curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
        chmod a+r /etc/apt/keyrings/docker.asc
        codename="$(sed -n 's/^UBUNTU_CODENAME=//p' /etc/os-release)"
        echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $codename stable" \
            > /etc/apt/sources.list.d/docker.list
        "${APT[@]}" update
        "${APT[@]}" install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
        changed=true
    fi
    systemctl enable docker.service containerd.service
    if $changed; then systemctl restart docker.service; else systemctl start docker.service; fi

    local root driver
    root="$(docker info --format '{{.DockerRootDir}}')"
    driver="$(docker info --format '{{.Driver}}')"
    step "Docker $(docker version --format '{{.Server.Version}}'), root $root, storage driver $driver"
    [ "$root" = "$DATA/docker" ] || { echo "ERROR: the Docker data root is $root, not $DATA/docker" >&2; exit 1; }
    [ "$driver" = overlay2 ] || { echo "ERROR: Docker uses the storage driver $driver; images would not be on the data disk" >&2; exit 1; }
    docker info --format '{{json .DriverStatus}}' | grep -q '"Native Overlay Diff","true"' \
        || { echo "ERROR: Docker does not use the native overlay diff; its build cache cleanup can run out of memory" >&2; exit 1; }
}

install_node() {
    if [[ "$(node --version 2> /dev/null)" == "v$NODE_MAJOR."* ]]; then
        step "Node.js $(node --version) is installed"
        return
    fi
    step "Installing Node.js $NODE_MAJOR from NodeSource"
    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
    echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_$NODE_MAJOR.x nodistro main" \
        > /etc/apt/sources.list.d/nodesource.list
    "${APT[@]}" update
    "${APT[@]}" install nodejs
    [[ "$(node --version)" == "v$NODE_MAJOR."* ]] || { echo "ERROR: node is $(node --version), not $NODE_MAJOR" >&2; exit 1; }
}

make_runner_user() {
    step "User $RUNNER_USER in the docker group"
    id "$RUNNER_USER" > /dev/null 2>&1 || useradd --create-home --shell /bin/bash "$RUNNER_USER"
    usermod -aG docker "$RUNNER_USER"
}

clone_repo() {
    local repo_url ref
    repo_url="$(setting REPO_URL)"
    ref="$(setting INITIAL_REF)"
    install -d -o "$RUNNER_USER" -g "$RUNNER_USER" -m 0755 "$DATA/repo" "$DATA/targets" "$DATA/results"
    if [ -d "$DATA/repo/.git" ]; then
        step "The clone $DATA/repo exists"
    else
        [ -z "$(ls -A "$DATA/repo")" ] || { echo "ERROR: $DATA/repo is not empty and is not a git clone" >&2; exit 1; }
        step "Cloning $repo_url to $DATA/repo"
        as_runner git clone --quiet "$repo_url" "$DATA/repo"
        if as_runner git -C "$DATA/repo" rev-parse -q --verify "refs/remotes/origin/$ref^{commit}" > /dev/null; then
            as_runner git -C "$DATA/repo" checkout --quiet --force --detach "origin/$ref"
        else
            as_runner git -C "$DATA/repo" checkout --quiet --force --detach "$ref"
        fi
    fi
    # The containers of the stack run as root and write into the source tree (test results,
    # metadata). The default ACL gives runner access to the files and folders they make.
    step "Giving $RUNNER_USER access to the files that the containers make"
    setfacl -R -m "u:$RUNNER_USER:rwX" -m "d:u:$RUNNER_USER:rwX" "$DATA/repo" "$DATA/targets" "$DATA/results"
}

install_actions_runner() {
    local arch version sha url tmp current=""
    case "$(dpkg --print-architecture)" in
        amd64) arch=x64 ;;
        arm64) arch=arm64 ;;
        *) echo "ERROR: no GitHub Actions runner for $(dpkg --print-architecture)" >&2; exit 1 ;;
    esac
    tmp="$(mktemp -d)"
    curl -fsSL https://api.github.com/repos/actions/runner/releases/latest -o "$tmp/release.json"
    version="$(jq -r '.tag_name' "$tmp/release.json")"
    version="${version#v}"
    [ -x "$RUNNER_DIR/bin/Runner.Listener" ] && current="$(as_runner "$RUNNER_DIR/bin/Runner.Listener" --version 2> /dev/null || true)"
    if [ "$current" = "$version" ]; then
        chown -R "$RUNNER_USER:$RUNNER_USER" "$RUNNER_DIR"
        step "GitHub Actions runner $version is in $RUNNER_DIR"
        rm -rf "$tmp"
        return
    fi
    if [ -f "$RUNNER_DIR/.runner" ]; then
        step "The runner in $RUNNER_DIR is registered; it is not replaced"
        rm -rf "$tmp"
        return
    fi
    step "Unpacking GitHub Actions runner $version to $RUNNER_DIR"
    # The release notes hold the SHA-256 of each package between BEGIN SHA and END SHA comments.
    sha="$(jq -r '.body' "$tmp/release.json" | sed -n "s/.*<!-- BEGIN SHA linux-$arch -->\([0-9a-f]\{64\}\)<!-- END SHA linux-$arch -->.*/\1/p" | head -n 1)"
    [ -n "$sha" ] || { echo "ERROR: no SHA-256 for linux-$arch in the notes of runner release $version" >&2; exit 1; }
    url="https://github.com/actions/runner/releases/download/v$version/actions-runner-linux-$arch-$version.tar.gz"
    curl -fsSL "$url" -o "$tmp/runner.tar.gz"
    echo "$sha  $tmp/runner.tar.gz" | sha256sum -c --quiet - || { echo "ERROR: the runner package does not match its SHA-256" >&2; exit 1; }
    rm -rf "$RUNNER_DIR"
    install -d -o "$RUNNER_USER" -g "$RUNNER_USER" -m 0755 "$RUNNER_DIR"
    tar -xzf "$tmp/runner.tar.gz" -C "$RUNNER_DIR"
    chown -R "$RUNNER_USER:$RUNNER_USER" "$RUNNER_DIR"
    "$RUNNER_DIR/bin/installdependencies.sh"
    rm -rf "$tmp"
}

# Blocks non-root host processes and bridged Docker container traffic from reaching the instance
# metadata service. A systemd unit applies the rules at each boot, after Docker.
block_metadata_service() {
    step "Blocking the instance metadata service for non-root processes and bridged containers"
    write_if_changed /usr/local/sbin/mj-block-imds <<'EOF' || true
#!/bin/sh
# Blocks non-root host processes and bridged Docker traffic from the instance metadata service.
set -e
IMDS=169.254.169.254/32
iptables -w -C OUTPUT -d "$IMDS" -m owner ! --uid-owner 0 -j REJECT 2> /dev/null \
    || iptables -w -I OUTPUT 1 -d "$IMDS" -m owner ! --uid-owner 0 -j REJECT
iptables -w -N DOCKER-USER 2> /dev/null || true
iptables -w -C DOCKER-USER -d "$IMDS" -j REJECT 2> /dev/null \
    || iptables -w -I DOCKER-USER 1 -d "$IMDS" -j REJECT
EOF
    chmod 0755 /usr/local/sbin/mj-block-imds
    write_if_changed /etc/systemd/system/mj-block-imds.service <<'EOF' || true
[Unit]
Description=Block the instance metadata service for non-root processes and bridged containers
After=docker.service
Wants=docker.service
PartOf=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/mj-block-imds

[Install]
WantedBy=multi-user.target docker.service
EOF
    systemctl daemon-reload
    systemctl enable mj-block-imds.service
    systemctl restart mj-block-imds.service
    runuser -u "$RUNNER_USER" -- curl -s -m 5 -o /dev/null -H Metadata:true \
        "http://169.254.169.254/metadata/instance?api-version=2021-02-01" \
        && { echo "ERROR: the user $RUNNER_USER can still reach the instance metadata service" >&2; exit 1; }
    step "The user $RUNNER_USER cannot reach the instance metadata service"
}

install_write_env() {
    step "Installing /usr/local/sbin/mj-write-env"
    [ -f "$HERE/write-env.sh" ] || { echo "ERROR: no write-env.sh in $HERE" >&2; exit 1; }
    install -o root -g root -m 0700 "$HERE/write-env.sh" /usr/local/sbin/mj-write-env
}

install_start_runner() {
    step "Installing /usr/local/bin/start-runner.sh"
    [ -f "$HERE/start-runner.sh" ] || { echo "ERROR: no start-runner.sh in $HERE" >&2; exit 1; }
    install -o root -g root -m 0700 "$HERE/start-runner.sh" /usr/local/bin/start-runner.sh
}

[ -f "$SETTINGS" ] || { echo "ERROR: no $SETTINGS" >&2; exit 1; }
step "Setup of the regression VM (key vault $(setting KEY_VAULT_NAME))"
rm -f "$DONE"
turn_off_automatic_updates
install_base_packages
mount_data_disk
install_docker
install_node
make_runner_user
clone_repo
install_actions_runner
block_metadata_service
install_write_env
install_start_runner
mkdir -p "$(dirname "$DONE")"
date -u +%Y-%m-%dT%H:%M:%SZ > "$DONE"
step "Setup done: $(df -h --output=used,size "$DATA" | tail -n 1 | tr -s ' ') used on $DATA"
