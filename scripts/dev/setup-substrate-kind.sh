#!/usr/bin/env bash
# Bootstraps a local kind cluster running Agent Substrate (agent-substrate/substrate)
# and builds the MJ harness workload image (mj-exec-daemon) for Track B/C testing.
#
# Prerequisites: docker, kind, kubectl, helm, go
# Usage: ./scripts/dev/setup-substrate-kind.sh [substrate-checkout-dir]

set -euo pipefail

SUBSTRATE_DIR="${1:-${HOME}/.cache/mj-agent-substrate}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
WORKLOAD_DIR="${REPO_ROOT}/packages/AI/AgentHarness/docker/substrate-harness-workload"

for bin in docker kind kubectl go; do
  if ! command -v "${bin}" >/dev/null 2>&1; then
    echo "ERROR: required tool '${bin}' not found in PATH." >&2
    exit 1
  fi
done

echo "==> 1. Ensuring agent-substrate/substrate checkout at ${SUBSTRATE_DIR}"
if [ ! -d "${SUBSTRATE_DIR}/.git" ]; then
  mkdir -p "$(dirname "${SUBSTRATE_DIR}")"
  git clone --depth 1 https://github.com/agent-substrate/substrate.git "${SUBSTRATE_DIR}"
else
  git -C "${SUBSTRATE_DIR}" pull --ff-only || true
fi

echo "==> 2. Creating local kind cluster + registry via Substrate's hack/create-kind-cluster.sh"
pushd "${SUBSTRATE_DIR}" >/dev/null
export ATE_INSTALL_KIND=true
./hack/create-kind-cluster.sh

echo "==> 3. Deploying ate-system (control plane, rustfs snapshots, atenet-router, atenet-egress, ate-idp-server)"
go run ./cmd/ate-setup deploy ate-system \
  --credential-provider='{"name":"k8s.io"}' \
  --ingress-allowed-spiffe-ids=spiffe://cluster.local/ns/ate-system/sa/atenet-client

echo "==> 4. Installing kubectl-ate plugin"
go install ./cmd/kubectl-ate
popd >/dev/null

echo "==> 5. Building mj-exec-daemon workload image"
docker build -t localhost:5001/mj-harness-sandbox:dev "${WORKLOAD_DIR}"
docker push localhost:5001/mj-harness-sandbox:dev || kind load docker-image localhost:5001/mj-harness-sandbox:dev

echo ""
echo "Agent Substrate kind cluster is ready!"
echo "Export these variables to connect MJ's SubstrateSandboxProvider:"
echo "  export SUBSTRATE_ATESPACE=mj-default"
echo "  export SUBSTRATE_ACTOR_TEMPLATE=mj-harness-sandbox"
echo "  export SUBSTRATE_ATE_API_URL=http://127.0.0.1:8080"
echo "  export SUBSTRATE_ATE_ROUTER_URL=http://127.0.0.1:8000"
