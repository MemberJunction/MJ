#!/usr/bin/env bash
# Bootstraps a local kind cluster running Agent Substrate (agent-substrate/substrate)
# and builds the MJ harness workload image (mj-exec-daemon) for Track B/C testing.
#
# Architecture baseline:
# - Day-1 baseline uses `DISK` fidelity (portable disk/workspace + browser-profile persistence
#   across GKE/EKS/AKS/kind/arm64) with a 5-10 min warm idle TTL (`warmIdleTtlSeconds: 300`).
# - `MEMORY` (RAM snapshot/restore) is an optional turbo fast-path when supported by the
#   underlying runtime (e.g., KVM-enabled Linux hosts with Kata/gVisor checkpointing).
#
# Prerequisites: docker, kind, kubectl, helm, go
# Usage: KIND_CLUSTER_NAME=mj-substrate-test ./scripts/dev/setup-substrate-kind.sh [substrate-checkout-dir]

set -euo pipefail

SUBSTRATE_DIR="${1:-${HOME}/.cache/mj-agent-substrate}"
KIND_CLUSTER_NAME="${KIND_CLUSTER_NAME:-mj-substrate-test}"
KUBE_CONTEXT="kind-${KIND_CLUSTER_NAME}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
WORKLOAD_DIR="${REPO_ROOT}/packages/AI/AgentHarness/docker/substrate-harness-workload"

for bin in docker kind kubectl go; do
  if ! command -v "${bin}" >/dev/null 2>&1; then
    echo "ERROR: required tool '${bin}' not found in PATH." >&2
    exit 1
  fi
done

SANDBOX_CLASSES_FLAG=""
if docker run --rm --entrypoint /bin/sh alpine:3.20 -c 'test -e /dev/kvm' >/dev/null 2>&1; then
  echo "==> Detected /dev/kvm inside Docker; using default Substrate sandbox classes."
else
  echo "==> /dev/kvm not available inside Docker (e.g., macOS arm64 Docker Desktop); passing --sandbox-classes=gvisor."
  SANDBOX_CLASSES_FLAG="--sandbox-classes=gvisor"
fi

echo "==> 1. Ensuring agent-substrate/substrate checkout at ${SUBSTRATE_DIR}"
if [ ! -d "${SUBSTRATE_DIR}/.git" ]; then
  mkdir -p "$(dirname "${SUBSTRATE_DIR}")"
  git clone --depth 1 https://github.com/agent-substrate/substrate.git "${SUBSTRATE_DIR}"
else
  git -C "${SUBSTRATE_DIR}" pull --ff-only || true
fi

echo "==> 2. Creating local kind cluster (${KIND_CLUSTER_NAME}) + registry via Substrate's hack/create-kind-cluster.sh"
pushd "${SUBSTRATE_DIR}" >/dev/null
export ATE_INSTALL_KIND=true
export KIND_CLUSTER_NAME
./hack/create-kind-cluster.sh

echo "==> 3. Deploying ate-system (control plane, rustfs snapshots, atenet-router, atenet-egress, ate-idp-server)"
# shellcheck disable=SC2086
go run ./cmd/ate-setup deploy ate-system \
  --context "${KUBE_CONTEXT}" \
  ${SANDBOX_CLASSES_FLAG} \
  --credential-provider='{"name":"k8s.io"}' \
  --ingress-allowed-spiffe-ids=spiffe://cluster.local/ns/ate-system/sa/atenet-client

echo "==> 4. Installing kubectl-ate plugin"
go install ./cmd/kubectl-ate
popd >/dev/null

echo "==> 5. Building mj-exec-daemon workload image"
docker build -t localhost:5001/mj-harness-sandbox:dev "${WORKLOAD_DIR}"
docker push localhost:5001/mj-harness-sandbox:dev || kind load docker-image --name "${KIND_CLUSTER_NAME}" localhost:5001/mj-harness-sandbox:dev

echo ""
echo "Agent Substrate kind cluster (${KUBE_CONTEXT}) is ready!"
kubectl --context "${KUBE_CONTEXT}" get pods -n ate-system || true
echo ""
echo "Export these variables to connect MJ's SubstrateSandboxProvider:"
echo "  export SUBSTRATE_ATESPACE=mj-default"
echo "  export SUBSTRATE_ACTOR_TEMPLATE=mj-harness-sandbox"
echo "  export SUBSTRATE_ATE_API_URL=http://127.0.0.1:8080"
echo "  export SUBSTRATE_ATE_ROUTER_URL=http://127.0.0.1:8000"
