#!/usr/bin/env bash
# Start both pulls during setup. A slow MCR response has held a runner for 773s.
# Retry each independently, allowing three minutes per attempt (normally tens of seconds).
set -euo pipefail
state="$RUNNER_TEMP/integration-images"
pull() {
    local image=$1 attempt
    if docker image inspect "$image" >/dev/null 2>&1; then return 0; fi
    for attempt in 1 2 3; do
        if timeout -k 10s 180s docker pull -q "$image"; then return 0; fi
        echo "::warning::Pull of $image failed (attempt $attempt of 3)"
        if (( attempt < 3 )); then sleep $((attempt * 10)); fi
    done
    return 1
}

# Deterministic workers can boot the container as soon as both images are local.
# Other jobs still own their own startup options and request pulls only.
start_server() {
    local attempt
    for attempt in 1 2 3; do
        if docker run --rm -d --network local-net --name sql \
             -e "ACCEPT_EULA=Y" -e "MSSQL_SA_PASSWORD=VeryStr0ngP@ssw0rd" \
             -p 1433:1433 mcr.microsoft.com/mssql/server:2022-latest; then
            return 0
        fi
        docker rm -f sql >/dev/null 2>&1 || true
        if (( attempt < 3 )); then
            echo "::warning::SQL Server container did not start (attempt $attempt/3) — retrying in $((attempt * 10))s."
            sleep $((attempt * 10))
        fi
    done
    echo "::error::Could not start SQL Server after 3 attempts."
    return 1
}

# A listening port can still stall the first heavy transaction during recovery.
wait_for_server() {
    local i
    for i in $(seq 1 30); do
        if docker run --rm --network local-net mcr.microsoft.com/mssql-tools \
             /opt/mssql-tools/bin/sqlcmd -S sql -U SA -P 'VeryStr0ngP@ssw0rd' -Q "SELECT 1" >/dev/null 2>&1; then
            echo "SQL Server is ready (attempt $i)."
            return 0
        fi
        echo "Waiting for SQL Server... (attempt $i/30)"
        sleep 2
    done
    echo "::error::SQL Server did not become ready within the timeout."
    return 1
}

case "$1" in
    start)
        mkdir "$state"
        if [[ "${2:-}" == --boot ]]; then touch "$state/boot"; fi
        nohup bash "$0" pull "${@:2}" </dev/null >"$state/log" 2>&1 &
        ;;
    pull)
        trap 'echo "$?" > "$state/status"' EXIT
        pull mcr.microsoft.com/mssql/server:2022-latest &
        server=$!
        pull mcr.microsoft.com/mssql-tools &
        tools=$!
        wait "$server"
        wait "$tools"
        if [[ "${2:-}" == --boot ]]; then
            start_server
            wait_for_server
        fi
        ;;
    wait)
        # Also bound the join if the background shell never recorded an exit code.
        # Allow an extra three minutes for container retries and readiness checks.
        checks=310
        if [[ -f "$state/boot" ]]; then checks=400; fi
        for ((i=0; i<checks; ++i)); do
            if [[ -s "$state/status" ]]; then break; fi
            sleep 2
        done
        cat "$state/log"
        [[ -s "$state/status" && "$(cat "$state/status")" == 0 ]]
        ;;
    *) exit 2 ;;
esac
