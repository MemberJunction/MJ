#!/usr/bin/env bash
# Runs the regression suite on the VM, one target after the other, and keeps the results and the
# measurement data in one folder. `manual.sh run` copies this script into the results folder and
# starts it as the user runner in a transient systemd unit.
#
# Usage: run-suite.sh <results folder> "<targets>" <lanes> <true|false>
#   targets   next, edge or lts, separated by spaces
#   lanes     the --lanes value of run-target.sh
#   true      use the clone /data/repo as the source of each target (--source), for a branch
#             that is not in the target yet
#
# Writes in the results folder:
#   <target>/                  the collected results (run-target.mjs collect) and run-target.log
#   times.tsv                  start, end, seconds and exit code of each target
#   memory.tsv                 used memory in MiB, one sample each 60 seconds
#   peak-memory.txt            the highest memory sample
#   disk-before.txt, disk-after.txt   df of /data and docker system df
#   summary.md                 run-target.mjs summary
#   index.html                 run-target.mjs report (self-contained interactive dashboard)
#   report.json                run-target.mjs report (machine-readable run summary for agents)
#   exit-code                  the exit code of the run (2 before 1 before 0), written last
set -uo pipefail

[ $# -eq 4 ] || { echo "Usage: run-suite.sh <results folder> \"<targets>\" <lanes> <true|false>" >&2; exit 2; }
OUT="$1" TARGETS="$2" LANES="$3" SOURCE_IS_REPO="$4"
REPO=/data/repo
LANE_TOOLS="$REPO/docker/regression/lanes"
ENV_FILE="$REPO/docker/regression/.env.test"
export REGRESSION_TARGETS_DIR=/data/targets
cd "$REPO" || exit 2

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# The value of GITHUB_TOKEN in the settings file, without quotes. Empty when it is not there.
github_token() {
    local value
    value="$(sed -n 's/^GITHUB_TOKEN=//p' "$ENV_FILE" | head -n 1)"
    value="${value%\"}"
    value="${value#\"}"
    value="${value%\'}"
    value="${value#\'}"
    printf '%s' "$value"
}

used_memory_mib() {
    awk '/^MemTotal:/ { total = $2 } /^MemAvailable:/ { available = $2 } END { printf "%d\n", (total - available) / 1024 }' /proc/meminfo
}

sample_memory() {
    while true; do
        printf '%s\t%s\n' "$(now)" "$(used_memory_mib)" >> "$OUT/memory.tsv"
        sleep 60
    done
}

disk_report() {
    { echo "# $(now)"; df -h /data; echo; docker system df; } > "$OUT/disk-$1.txt" 2>&1
}

token="$(github_token)"
if [ -n "$token" ]; then
    export GITHUB_TOKEN="$token"
fi
unset token

echo "== $(now) run in $OUT: targets $TARGETS, lanes $LANES, clone as source: $SOURCE_IS_REPO"
disk_report before
printf 'time\tused_mib\n' > "$OUT/memory.tsv"
sample_memory &
SAMPLER=$!
trap 'kill "$SAMPLER" 2> /dev/null' EXIT

printf 'target\tstart\tend\tseconds\texit\n' > "$OUT/times.tsv"
overall=0
for target in $TARGETS; do
    mkdir -p "$OUT/$target"
    since="$(date -u +%Y%m%d-%H%M)"
    start="$(date -u +%s)"
    args=(--target "$target" --lanes "$LANES" --down)
    collect_args=(--target "$target" --out "$OUT" --since "$since")
    if [ "$SOURCE_IS_REPO" = true ]; then
        args+=(--source "$REPO")
        collect_args+=(--source "$REPO")
    fi
    echo "== $(now) target $target: run-target.sh ${args[*]}"
    bash "$LANE_TOOLS/run-target.sh" "${args[@]}" 2>&1 | tee "$OUT/$target/run-target.log"
    code="${PIPESTATUS[0]}"
    end="$(date -u +%s)"
    printf '%s\t%s\t%s\t%s\t%s\n' "$target" "$(date -u -d "@$start" +%Y-%m-%dT%H:%M:%SZ)" "$(date -u -d "@$end" +%Y-%m-%dT%H:%M:%SZ)" \
        "$((end - start))" "$code" >> "$OUT/times.tsv"
    echo "== $(now) target $target ended with exit code $code after $(((end - start) / 60)) minutes"
    node "$LANE_TOOLS/run-target.mjs" collect "${collect_args[@]}" --exit "$code" \
        || echo "WARNING: the results of $target were not collected"
    case "$code" in
        0) ;;
        1) [ "$overall" -eq 2 ] || overall=1 ;;
        *) overall=2 ;;
    esac
done

kill "$SAMPLER" 2> /dev/null
printf '%s\t%s\n' "$(now)" "$(used_memory_mib)" >> "$OUT/memory.tsv"
sort -t "$(printf '\t')" -k2,2n "$OUT/memory.tsv" | tail -n 1 | awk -F '\t' '{ print "Peak used memory: " $2 " MiB at " $1 }' > "$OUT/peak-memory.txt"
disk_report after
report_args=(--dir "$OUT")
if [ -n "${GITHUB_RUN_ID:-}" ]; then
    report_args+=(--run-id "$GITHUB_RUN_ID" --repo "${GITHUB_REPOSITORY:-MemberJunction/MJ}" --artifact-name "regression-${GITHUB_RUN_ID}")
fi
node "$LANE_TOOLS/run-target.mjs" summary "${report_args[@]}" > "$OUT/summary.md" \
    || echo "WARNING: no summary; see the messages above"
node "$LANE_TOOLS/run-target.mjs" report "${report_args[@]}" \
    || echo "WARNING: no HTML report; see the messages above"
echo "$overall" > "$OUT/exit-code"
echo "== $(now) run ended with exit code $overall"
exit "$overall"
