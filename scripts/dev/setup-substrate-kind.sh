#!/usr/bin/env bash
# Bootstraps a local kind cluster running Agent Substrate (agent-substrate/substrate),
# builds the MJ harness workload image (mj-exec-daemon), registers the default atespace
# and ActorTemplate, and verifies cluster/template readiness for Track B/C testing.
#
# Architecture baseline:
# - Day-1 baseline uses `DISK` (`SNAPSHOT_FIDELITY_ROOTFS`) fidelity (portable disk/workspace +
#   browser-profile persistence across GKE/EKS/AKS/kind/arm64) with a 5-10 min warm idle TTL.
# - `MEMORY` (`SNAPSHOT_FIDELITY_MEMORY`) is an optional turbo fast-path when supported by the
#   underlying runtime (e.g., KVM-enabled Linux hosts with Kata/gVisor checkpointing).
#
# Prerequisites: docker, kind, kubectl, go, curl
# Usage: KIND_CLUSTER_NAME=mj-substrate-test ./scripts/dev/setup-substrate-kind.sh [substrate-checkout-dir]

set -euo pipefail

SUBSTRATE_DIR="${1:-${HOME}/.cache/mj-agent-substrate}"
SUBSTRATE_REV="${SUBSTRATE_REV:-6a1ae7c539e9280124dd001422422a39f1132a7a}"
KIND_CLUSTER_NAME="${KIND_CLUSTER_NAME:-mj-substrate-test}"
KUBE_CONTEXT="kind-${KIND_CLUSTER_NAME}"
ATESPACE="${SUBSTRATE_ATESPACE:-mj-default}"
ACTOR_TEMPLATE="${SUBSTRATE_ACTOR_TEMPLATE:-mj-harness-sandbox}"
ATE_API_URL="${SUBSTRATE_ATE_API_URL:-http://127.0.0.1:8080}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
WORKLOAD_DIR="${REPO_ROOT}/packages/AI/AgentHarness/docker/substrate-harness-workload"

for bin in docker kind kubectl go curl; do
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

echo "==> 1. Ensuring agent-substrate/substrate checkout pinned to ${SUBSTRATE_REV} at ${SUBSTRATE_DIR}"
if [ ! -d "${SUBSTRATE_DIR}/.git" ]; then
  mkdir -p "$(dirname "${SUBSTRATE_DIR}")"
  git init "${SUBSTRATE_DIR}"
  git -C "${SUBSTRATE_DIR}" remote add origin https://github.com/agent-substrate/substrate.git
fi
git -C "${SUBSTRATE_DIR}" fetch --depth 1 origin "${SUBSTRATE_REV}"
git -C "${SUBSTRATE_DIR}" checkout --detach "${SUBSTRATE_REV}"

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

echo "==> 5. Waiting for ate-system deployments to become ready"
kubectl --context "${KUBE_CONTEXT}" wait --for=condition=Available --timeout=180s deployment --all -n ate-system

echo "==> 6. Building & publishing mj-exec-daemon workload image"
IMAGE_TAG="localhost:5001/${ACTOR_TEMPLATE}:dev"
docker build -t "${IMAGE_TAG}" "${WORKLOAD_DIR}"
docker push "${IMAGE_TAG}"
IMAGE_DIGEST="$(docker inspect --format='{{index .RepoDigests 0}}' "${IMAGE_TAG}")"
if [ -z "${IMAGE_DIGEST}" ]; then
  echo "ERROR: could not resolve pushed image digest for ${IMAGE_TAG}." >&2
  exit 1
fi
echo "    Published digest-pinned workload image: ${IMAGE_DIGEST}"

echo "==> 7. Registering atespace '${ATESPACE}' and ActorTemplate '${ACTOR_TEMPLATE}' (SNAPSHOT_FIDELITY_ROOTFS)"
PF_PID=""
cleanup_pf() {
  if [ -n "${PF_PID}" ]; then
    kill "${PF_PID}" >/dev/null 2>&1 || true
  fi
}
trap cleanup_pf EXIT

if ! curl -sf "${ATE_API_URL}/healthz" >/dev/null 2>&1; then
  kubectl --context "${KUBE_CONTEXT}" -n ate-system port-forward svc/ate-api-server 8080:8080 >/dev/null 2>&1 &
  PF_PID=$!
  for _ in $(seq 1 30); do
    if curl -sf "${ATE_API_URL}/healthz" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
fi

curl -sS -X POST "${ATE_API_URL}/substrate.ateapi.v1.Control/CreateAtespace" \
  -H "Content-Type: application/json" \
  -d "{\"atespace\":{\"metadata\":{\"name\":\"${ATESPACE}\"}}}" >/dev/null || true

curl -sS -X POST "${ATE_API_URL}/substrate.ateapi.v1.Control/CreateActorTemplate" \
  -H "Content-Type: application/json" \
  -d "{\"actorTemplate\":{\"metadata\":{\"atespace\":\"${ATESPACE}\",\"name\":\"${ACTOR_TEMPLATE}\"},\"containers\":[{\"name\":\"harness\",\"image\":\"${IMAGE_DIGEST}\"}],\"snapshotConfig\":{\"preferredFidelity\":\"SNAPSHOT_FIDELITY_ROOTFS\"},\"resources\":{\"limits\":{\"cpuMillicores\":1000,\"memoryBytes\":1073741824}}}}" >/dev/null || true

echo "==> 8. Verifying ActorTemplate '${ATESPACE}/${ACTOR_TEMPLATE}' readiness"
curl -sf -X POST "${ATE_API_URL}/substrate.ateapi.v1.Control/GetActorTemplate" \
  -H "Content-Type: application/json" \
  -d "{\"actorTemplate\":{\"atespace\":\"${ATESPACE}\",\"name\":\"${ACTOR_TEMPLATE}\"}}" >/dev/null

echo ""
echo "Agent Substrate kind cluster (${KUBE_CONTEXT}) is ready with template ${ATESPACE}/${ACTOR_TEMPLATE}!"
kubectl --context "${KUBE_CONTEXT}" get pods -n ate-system
echo ""
echo "Export these variables to connect MJ's SubstrateSandboxProvider:"
echo "  export SUBSTRATE_ATESPACE=${ATESPACE}"
echo "  export SUBSTRATE_ACTOR_TEMPLATE=${ACTOR_TEMPLATE}"
echo "  export SUBSTRATE_ATE_API_URL=${ATE_API_URL}"
echo "  export SUBSTRATE_ATE_ROUTER_URL=http://127.0.0.1:8000"
