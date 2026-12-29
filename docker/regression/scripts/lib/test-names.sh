# Sourced by the test-runner entrypoints.
#
# build_test_name_args sets the TEST_ARGS array for `mj test suite` from TEST_NAMES
# (a JSON array of exact test names, or a legacy comma-separated list). TEST_ARGS is
# empty when TEST_NAMES is not set, so the whole suite runs.
build_test_name_args() {
    TEST_ARGS=()
    if [ -z "${TEST_NAMES:-}" ]; then
        return 0
    fi
    local lib_dir name
    lib_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    while IFS= read -r -d '' name; do
        TEST_ARGS+=(--test "$name")
    done < <(node "$lib_dir/test-names.cjs" --nul TEST_NAMES)
    if [ "${#TEST_ARGS[@]}" -eq 0 ]; then
        echo "ERROR: TEST_NAMES is set but parsed to zero test names: ${TEST_NAMES}" >&2
        return 2
    fi
    echo "  Selected tests: ${TEST_NAMES}"
}
