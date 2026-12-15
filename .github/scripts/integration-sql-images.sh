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

case "$1" in
    start)
        mkdir "$state"
        nohup bash "$0" pull </dev/null >"$state/log" 2>&1 &
        ;;
    pull)
        trap 'echo "$?" > "$state/status"' EXIT
        pull mcr.microsoft.com/mssql/server:2022-latest &
        server=$!
        pull mcr.microsoft.com/mssql-tools &
        tools=$!
        wait "$server"
        wait "$tools"
        ;;
    wait)
        # Also bound the join if the background shell never recorded an exit code.
        for ((i=0; i<310; ++i)); do
            if [[ -s "$state/status" ]]; then break; fi
            sleep 2
        done
        cat "$state/log"
        [[ -s "$state/status" && "$(cat "$state/status")" == 0 ]]
        ;;
    *) exit 2 ;;
esac
