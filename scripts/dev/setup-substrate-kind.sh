#!/usr/bin/env bash
# Bootstraps a local kind cluster running Agent Substrate (agent-substrate/substrate),
# builds the MJ harness workload image (mj-exec-daemon), registers the default atespace
# and ActorTemplate, and verifies cluster/template readiness for Track B/C testing.
#
# Prerequisites: docker, kind, kubectl, go, curl, jq
# Usage: KIND_CLUSTER_NAME=mj-substrate-test ./scripts/dev/setup-substrate-kind.sh [substrate-checkout-dir]

set -euo pipefail

SUBSTRATE_DIR="${1:-${HOME}/.cache/mj-agent-substrate}"
SUBSTRATE_REV="${SUBSTRATE_REV:-6a1ae7c539e9280124dd001422422a39f1132a7a}"
KIND_CLUSTER_NAME="${KIND_CLUSTER_NAME:-mj-substrate-test}"
KUBE_CONTEXT="kind-${KIND_CLUSTER_NAME}"
ATESPACE="${SUBSTRATE_ATESPACE:-mj-default}"
ACTOR_TEMPLATE="${SUBSTRATE_ACTOR_TEMPLATE:-mj-harness-sandbox}"
# Pinned upstream ate-api-server exposes native gRPC on svc/api:443 and atenet-router exposes
# HTTPS ingress (:443) + mTLS CONNECT (:8444). MJ's HttpSubstrateControlClient speaks Connect/gRPC-JSON
# over HTTP; point SUBSTRATE_ATE_API_URL at your local Connect/gRPC-JSON bridge fronting svc/api:443.
ATE_API_SERVICE="${SUBSTRATE_ATE_API_SERVICE:-api}"
ATE_API_SERVICE_PORT="${SUBSTRATE_ATE_API_SERVICE_PORT:-443}"
ATE_API_URL="${SUBSTRATE_ATE_API_URL:-http://127.0.0.1:8080}"
HARNESS_CLI_PACKAGES="${HARNESS_CLI_PACKAGES:-}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
WORKLOAD_DIR="${REPO_ROOT}/packages/AI/AgentHarness/docker/substrate-harness-workload"

for bin in docker kind kubectl go curl jq; do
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
docker build --build-arg "HARNESS_CLI_PACKAGES=${HARNESS_CLI_PACKAGES}" -t "${IMAGE_TAG}" "${WORKLOAD_DIR}"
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

# Verify pinned upstream Kubernetes services (`svc/api` gRPC :443 and `svc/atenet-router` :443/:8444) exist.
kubectl --context "${KUBE_CONTEXT}" -n ate-system get svc "${ATE_API_SERVICE}" atenet-router >/dev/null

if ! curl -sf "${ATE_API_URL}/healthz" >/dev/null 2>&1; then
  echo "ERROR: Connect/gRPC-JSON HTTP bridge is not reachable at ${ATE_API_URL}/healthz." >&2
  echo "Pinned upstream ate-api-server serves native gRPC on svc/${ATE_API_SERVICE}:${ATE_API_SERVICE_PORT} (ate-system)." >&2
  echo "Start a gRPC-to-Connect/JSON bridge (or port-forward an Envoy/gRPC-gateway bridge) to ${ATE_API_URL} and re-run." >&2
  exit 1
fi

post_expect_ok_or_exists() {
  local endpoint="$1"
  local payload="$2"
  local body_file
  body_file="$(mktemp)"
  local code
  code="$(curl -sS -o "${body_file}" -w '%{http_code}' -X POST "${ATE_API_URL}${endpoint}"     -H "Content-Type: application/json"     -d "${payload}")"
  if [ "${code}" = "200" ] || [ "${code}" = "409" ]; then
    rm -f "${body_file}"
    return 0
  fi
  echo "ERROR: ${endpoint} failed with HTTP ${code}: $(cat "${body_file}")" >&2
  rm -f "${body_file}"
  exit 1
}

CREATE_ATESPACE_BODY="$(jq -n --arg name "${ATESPACE}" '{atespace: {metadata: {name: $name}}}')"
post_expect_ok_or_exists "/substrate.ateapi.v1.Control/CreateAtespace" "${CREATE_ATESPACE_BODY}"

CREATE_TEMPLATE_BODY="$(jq -n \
  --arg atespace "${ATESPACE}" \
  --arg name "${ACTOR_TEMPLATE}" \
  --arg image "${IMAGE_DIGEST}" \
  '{actorTemplate: {metadata: {atespace: $atespace, name: $name}, containers: [{name: "harness", image: $image}], snapshotConfig: {preferredFidelity: "SNAPSHOT_FIDELITY_ROOTFS"}, resources: {limits: {cpuMillicores: 1000, memoryBytes: 1073741824}}}}')"
post_expect_ok_or_exists "/substrate.ateapi.v1.Control/CreateActorTemplate" "${CREATE_TEMPLATE_BODY}"

echo "==> 8. Verifying ActorTemplate '${ATESPACE}/${ACTOR_TEMPLATE}' image digest and fidelity"
GET_TEMPLATE_BODY="$(jq -n --arg atespace "${ATESPACE}" --arg name "${ACTOR_TEMPLATE}" '{actorTemplate: {atespace: $atespace, name: $name}}')"
TEMPLATE_JSON="$(curl -sf -X POST "${ATE_API_URL}/substrate.ateapi.v1.Control/GetActorTemplate" \
  -H "Content-Type: application/json" \
  -d "${GET_TEMPLATE_BODY}")"
ACTUAL_IMAGE="$(printf '%s' "${TEMPLATE_JSON}" | jq -r '.containers[0].image // .actorTemplate.containers[0].image // empty')"
ACTUAL_FIDELITY="$(printf '%s' "${TEMPLATE_JSON}" | jq -r '.snapshotConfig.preferredFidelity // .actorTemplate.snapshotConfig.preferredFidelity // empty')"
if [ "${ACTUAL_IMAGE}" != "${IMAGE_DIGEST}" ]; then
  echo "ERROR: ActorTemplate image mismatch (expected ${IMAGE_DIGEST}, got ${ACTUAL_IMAGE}). Delete stale template and rerun." >&2
  exit 1
fi
if [ "${ACTUAL_FIDELITY}" != "SNAPSHOT_FIDELITY_ROOTFS" ]; then
  echo "ERROR: ActorTemplate fidelity mismatch (expected SNAPSHOT_FIDELITY_ROOTFS, got ${ACTUAL_FIDELITY})." >&2
  exit 1
fi

echo ""
if [ "${ALLOW_NO_HARNESS_CLI:-0}" = "1" ]; then
  echo "==> 9. Skipping harness CLI verification (ALLOW_NO_HARNESS_CLI=1; daemon-only exec image)"
elif [ -n "${HARNESS_CLI:-}" ]; then
  echo "==> 9. Verifying harness CLI '${HARNESS_CLI}' is installed in image ${IMAGE_DIGEST}"
  if ! docker run --rm --entrypoint sh "${IMAGE_DIGEST}" -c "command -v '${HARNESS_CLI}' >/dev/null 2>&1"; then
    echo "ERROR: Harness CLI '${HARNESS_CLI}' is not installed in ${IMAGE_DIGEST}. Rebuild with --build-arg HARNESS_CLI_PACKAGES=<pkg>." >&2
    exit 1
  fi
else
  echo "==> 9. Verifying at least one harness CLI (claude, codex, agy) is installed in image ${IMAGE_DIGEST}"
  if ! docker run --rm --entrypoint sh "${IMAGE_DIGEST}" -c "command -v claude >/dev/null 2>&1 || command -v codex >/dev/null 2>&1 || command -v agy >/dev/null 2>&1"; then
    echo "ERROR: No harness CLI (claude, codex, or agy) is installed in ${IMAGE_DIGEST}. Pass HARNESS_CLI_PACKAGES=<pkg> (e.g. '@anthropic-ai/claude-code') or set ALLOW_NO_HARNESS_CLI=1 for a daemon-only test cluster." >&2
    exit 1
  fi
fi

echo "Agent Substrate kind cluster (${KUBE_CONTEXT}) is ready with verified template ${ATESPACE}/${ACTOR_TEMPLATE}!"
kubectl --context "${KUBE_CONTEXT}" get pods -n ate-system
echo ""
echo "Pinned upstream Substrate services in namespace 'ate-system':"
echo "  - Control plane gRPC:   svc/${ATE_API_SERVICE}:${ATE_API_SERVICE_PORT}"
echo "  - Router HTTPS ingress: svc/atenet-router:443"
echo "  - Router CONNECT mTLS:  svc/atenet-router:8444"
echo ""
echo "Start local port-forwards (plus your Connect/gRPC-JSON bridge on ${ATE_API_URL}) before running MJ:"
echo "  kubectl --context ${KUBE_CONTEXT} -n ate-system port-forward svc/${ATE_API_SERVICE} 8443:${ATE_API_SERVICE_PORT} &"
echo "  kubectl --context ${KUBE_CONTEXT} -n ate-system port-forward svc/atenet-router 8440:443 8444:8444 &"
echo ""
echo "Then export these variables to connect MJ's SubstrateSandboxProvider:"
echo "  export SUBSTRATE_ATESPACE=${ATESPACE}"
echo "  export SUBSTRATE_ACTOR_TEMPLATE=${ACTOR_TEMPLATE}"
echo "  export SUBSTRATE_ATE_API_URL=${ATE_API_URL}"
echo "  export SUBSTRATE_ATE_ROUTER_URL=https://127.0.0.1:8440"
