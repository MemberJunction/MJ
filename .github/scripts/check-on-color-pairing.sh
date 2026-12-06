#!/usr/bin/env bash
#
# CI gate: a label on a SOLID status fill must use that fill's on-color (MJ#3372)
#
# `--mj-status-success` / `-warning` / `-error` / `-info` keep the same mid-tone
# 500 fill in light AND dark. `--mj-text-inverse` flips by theme (white in light,
# near-black in dark), so pairing the two passes WCAG in dark and fails in light
# (white on success-500 is 2.28:1). `--mj-brand-on-primary` is paired with
# `--mj-brand-primary`, not with a status fill. The legible label is the fill's
# own on-color, `--mj-status-on-<status>`, measured against its fill in both
# themes by ng-shared-generic's on-color-contrast.test.ts.
#
#   WRONG:   background: var(--mj-status-success); color: var(--mj-text-inverse);
#   RIGHT:   background: var(--mj-status-success); color: var(--mj-status-on-success);
#
# Checks each innermost { ... } block (and inline style="" attributes in .ts
# templates, which land in a block of the surrounding code). Block comments are
# stripped first, so documentation may quote the wrong form.
#
# Usage:
#   ./check-on-color-pairing.sh                # check files changed vs origin/next
#   ./check-on-color-pairing.sh --base <ref>   # check files changed vs <ref>
#   ./check-on-color-pairing.sh --all          # check ALL .css/.scss/.ts in packages/Angular
#   ./check-on-color-pairing.sh --file <path>  # check a single file

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BASE_REF="${BASE_REF:-origin/next}"
MODE="diff"
SINGLE_FILE=""

while [ $# -gt 0 ]; do
    case "$1" in
        --base) BASE_REF="$2"; shift 2 ;;
        --all) MODE="all"; shift ;;
        --file) MODE="single"; SINGLE_FILE="$2"; shift 2 ;;
        -h|--help)
            sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'
            exit 0 ;;
        *) echo "Unknown arg: $1" >&2; exit 2 ;;
    esac
done

# Emits "line<TAB>text" for each offending label declaration, after stripping comments.
find_offending() {
    perl -0777 -ne '
        # Strip block comments, preserving line count so reported numbers are real.
        s{/\*.*?\*/}{ "\n" x ($& =~ tr/\n//) }gse;
        my $src = $_;
        # Rule bodies, plus inline style="" attributes (a template string need not sit in a block).
        my @blocks;
        push @blocks, [$1, $-[1]] while $src =~ /\{([^{}]*)\}/g;
        push @blocks, [$1, $-[1]] while $src =~ /style="([^"]*)"/g;
        my %seen;
        for my $b (@blocks) {
            my ($body, $start) = @$b;
            # A SOLID status fill: the bare token, not its -bg / -text / -border / -hover variants.
            next unless $body =~ /background(?:-color)?\s*:\s*var\(\s*--mj-status-(?:success|warning|error|info)\s*\)/;
            while ($body =~ /(?:^|[\s;{"])(color\s*:\s*var\(\s*--mj-(?:text-inverse|brand-on-primary)\s*[,)][^;"]*)/g) {
                my $offset = $start + $-[1];
                next if $seen{$offset}++;   # an inline style inside a { } block is found twice
                my $line = (substr($src, 0, $offset) =~ tr/\n//) + 1;
                printf("%d\t%s\n", $line, $1);
            }
        }
    ' "$1"
}

case "$MODE" in
    all)
        FILES=$(find "$REPO_ROOT/packages/Angular" \
            \( -name node_modules -o -name dist -o -name .angular \) -prune -o \
            \( -name '*.css' -o -name '*.scss' -o -name '*.ts' \) -print)
        ;;
    single)
        FILES="$SINGLE_FILE"
        ;;
    *)
        FILES=$(git -C "$REPO_ROOT" diff --name-only --diff-filter=ACMR "$BASE_REF"...HEAD \
            | grep -E '\.(css|scss|ts)$' \
            | grep -v -E '(^|/)(node_modules|dist)/' \
            | sed "s|^|$REPO_ROOT/|" || true)
        ;;
esac

FAILED=0
for file in $FILES; do
    [ -f "$file" ] || continue
    hits=$(find_offending "$file" || true)
    [ -n "$hits" ] || continue
    FAILED=1
    rel="${file#"$REPO_ROOT"/}"
    while IFS=$'\t' read -r lineno text; do
        echo "  $rel:$lineno: $text"
    done <<< "$hits"
done

if [ "$FAILED" -eq 1 ]; then
    cat >&2 <<'MSG'

FAIL: label on a solid --mj-status-* fill uses a token that is not paired with it.

  --mj-text-inverse flips by theme while status fills do not, so the pairing
  fails WCAG AA in one theme (white on success-500 is 2.28:1). Use the fill's
  own on-color:
    background: var(--mj-status-success); color: var(--mj-status-on-success);
  (likewise -on-warning, -on-error, -on-info)
MSG
    exit 1
fi

echo "check:on-color-pairing — every solid status fill uses its paired on-color"
