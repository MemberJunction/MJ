#!/usr/bin/env bash
#
# CI gate: a label on a SOLID brand/status fill must use that fill's on-color (MJ#3372)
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
# Three failure kinds:
#   status  a theme-flipping, brand or fixed-white label on a solid status fill
#           (the bare token or its -hover, also inside a fallback or a gradient)
#   brand   a fixed-white label (`white`, `#fff`, `rgb(255,255,255)`,
#           `--mj-color-neutral-0`) on `--mj-brand-primary` / `-hover` / `-active`,
#           which dark mode lifts up the ramp under its dark `--mj-brand-on-primary`
#   darken  a brand/status fill darkened with `color-mix(..., black)` in a
#           :hover/:active/:focus rule or under a label; the on-colors are dark in
#           dark mode, so use the paired -hover / -active fill instead
#
# Checks every { ... } block on its OWN declarations (nested SCSS children are
# blanked out first), plus inline style="" / style='' attributes in .ts and .html
# templates. Block comments, // line comments (not in .html) and <!-- --> are
# stripped first, so documentation may quote the wrong form.
# Not checked: a fill and label split across bindings (`[style.background-color]`
# plus a class), or a hover rule in another block that changes only the fill under
# an inherited label without darkening it with black.
#
# Usage:
#   ./check-on-color-pairing.sh                # check files changed vs origin/next
#   ./check-on-color-pairing.sh --base <ref>   # check files changed vs <ref>
#   ./check-on-color-pairing.sh --all          # check ALL .css/.scss/.ts/.html in packages/Angular
#   ./check-on-color-pairing.sh --file <path>  # check one file (repeat --file for several)

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BASE_REF="${BASE_REF:-origin/next}"
MODE="diff"
SINGLE_FILES=()

while [ $# -gt 0 ]; do
    case "$1" in
        --base) BASE_REF="$2"; shift 2 ;;
        --all) MODE="all"; shift ;;
        --file) MODE="single"; SINGLE_FILES+=("$2"); shift 2 ;;
        -h|--help)
            sed -n '2,38p' "$0" | sed 's/^# \{0,1\}//'
            exit 0 ;;
        *) echo "Unknown arg: $1" >&2; exit 2 ;;
    esac
done

# The detector. perl reads every file named on its command line in one process (xargs batches
# them), and prints "file<TAB>line<TAB>kind<TAB>text" for each offending declaration.
read -r -d '' DETECTOR <<'PERL' || true
my $file = $ARGV;
my $is_html = $file =~ /\.html$/;
# Strip comments, keeping the line count so reported numbers are real. A // starts a comment
# only at a line start or after whitespace, so the scheme in url(https://...) is left alone.
s{/\*.*?\*/}{ "\n" x ($& =~ tr/\n//) }gse;
if ($is_html) { s{<!--.*?-->}{ "\n" x ($& =~ tr/\n//) }gse; }
else          { s{(^|[ \t])//[^\n]*}{$1}gm; }
my $src = $_;

# Every { } block, with its direct children blanked out (same length, newlines kept), so a rule
# is judged on its OWN declarations: an SCSS parent whose fill and label sit beside a nested
# `&:hover { }` is still checked, and a child never lends the parent its declarations.
my (@stack, @ranges, @blocks);
unless ($is_html) {
    while ($src =~ /([{}])/g) {
        if ($1 eq "{") { push @stack, [pos($src) - 1, []]; next; }
        my $open = pop @stack or next;
        my $close = pos($src) - 1;
        push @{ $stack[-1][1] }, [$open->[0], $close] if @stack;
        push @ranges, [$open->[0], $close, $open->[1]];
    }
    for my $r (@ranges) {
        my ($open, $close, $kids) = @$r;
        my $body = substr($src, $open + 1, $close - $open - 1);
        for my $k (@$kids) {
            my ($ko, $kc) = ($k->[0] - $open - 1, $k->[1] - $open - 1);
            substr($body, $ko, $kc - $ko + 1) =~ s/[^\n]/ /g;
        }
        push @blocks, [$body, $open + 1, $open];

    }
}
# Inline style="" / style='' attributes (a template string need not sit in a block).
while ($src =~ /style\s*=\s*(["'])(.*?)\1/gs) { push @blocks, [$2, $-[2], undef]; }

# The selector of the block whose "{" is at $open: the text after the previous { } or ;.
# Found by scanning back (rindex), never by a regex anchored at the end of a long prefix.
my $selector_at = sub {
    my ($open) = @_;
    return "" unless defined $open;
    my $from = -1;
    for my $c ("{", "}", ";") { my $i = rindex($src, $c, $open - 1); $from = $i if $i > $from; }
    return substr($src, $from + 1, $open - $from - 1);
};

# A label that is white in BOTH themes, so it cannot follow a fill that moves.
my $fixed_white = qr/(?:white|\#fff(?:fff)?|rgba?\(\s*255\s*,\s*255\s*,\s*255\s*(?:,\s*1(?:\.0*)?\s*)?\)|var\(\s*--mj-color-neutral-0\s*[,)])(?![\w-])/i;
# A SOLID status fill anywhere in the value: the bare token or its -hover, also as a fallback, a
# nested var() or a gradient stop. Never -bg / -text / -border / -light / -subtle (tints, text).
my $status_tok = qr/var\(\s*--mj-status-(?:success|warning|error|info)(?:-hover)?\s*[,)]/;
# The brand fill, which dark mode moves up the ramp (400/300/200) under its dark on-color.
my $brand_tok  = qr/var\(\s*--mj-brand-primary(?:-hover|-active)?\s*[,)]/;
# A brand/status fill darkened toward black.
my $darkened   = qr/color-mix\(\s*in\s+srgb\s*,\s*var\(\s*--mj-(?:brand-primary|status-(?:success|warning|error|info))\s*\)\s*[\d.]+%\s*,\s*(?:black|\#000(?:000)?)\s*\)/i;
my $interactive = qr/:(?:hover|active|focus|focus-visible)\b/;
my $bad_status_label = qr/^(?:var\(\s*--mj-(?:text-inverse|brand-on-primary)\s*[,)]|$fixed_white)/;

my %seen;
my $report = sub {
    my ($offset, $kind, $text) = @_;
    return if $seen{$offset}++;   # an inline style inside a { } block is found twice
    my $line = (substr($src, 0, $offset) =~ tr/\n//) + 1;
    $text =~ s/\s+/ /g;
    printf("%s\t%d\t%s\t%s\n", $file, $line, $kind, $text);
};
for my $b (@blocks) {
    my ($body, $start, $open) = @$b;
    my ($fill, $fill_at);
    while ($body =~ /(?:^|[\s;{"'])(background(?:-color)?\s*:\s*([^;"'}]*))/g) {
        ($fill, $fill_at) = ($2, $-[1]);   # the last declaration wins, as in the cascade
    }
    next unless defined $fill;
    my @labels;
    while ($body =~ /(?:^|[\s;{"'])(color\s*:\s*([^;"'}]*))/g) { push @labels, [$1, $2, $-[1]]; }
    if ($fill =~ $status_tok) {
        $_->[1] =~ $bad_status_label and $report->($start + $_->[2], 'status', $_->[0]) for @labels;
    } elsif ($fill =~ $brand_tok) {
        $_->[1] =~ /^$fixed_white/ and $report->($start + $_->[2], 'brand', $_->[0]) for @labels;
    }
    if ($fill =~ $darkened && (@labels || $selector_at->($open) =~ $interactive)) {
        $report->($start + $fill_at, 'darken', "background: $fill");
    }
}
PERL

case "$MODE" in
    all)
        FILES=$(find "$REPO_ROOT/packages/Angular" \
            \( -name node_modules -o -name dist -o -name .angular \) -prune -o \
            \( -name '*.css' -o -name '*.scss' -o -name '*.ts' -o -name '*.html' \) -print)
        ;;
    single)
        FILES=$(printf '%s\n' "${SINGLE_FILES[@]}")
        ;;
    *)
        FILES=$(git -C "$REPO_ROOT" diff --name-only --diff-filter=ACMR "$BASE_REF"...HEAD \
            | grep -E '\.(css|scss|ts|html)$' \
            | grep -v -E '(^|/)(node_modules|dist)/' \
            | sed "s|^|$REPO_ROOT/|" || true)
        ;;
esac

EXISTING=()
while IFS= read -r file; do
    if [ -n "$file" ] && [ -f "$file" ]; then EXISTING+=("$file"); fi
done <<< "$FILES"

HITS=""
if [ "${#EXISTING[@]}" -gt 0 ]; then
    HITS=$(printf '%s\0' "${EXISTING[@]}" | xargs -0 perl -0777 -ne "$DETECTOR")
fi

if [ -z "$HITS" ]; then
    echo "check:on-color-pairing — every solid brand/status fill uses its paired on-color"
    exit 0
fi

KINDS=""
while IFS=$'\t' read -r file lineno kind text; do
    echo "  ${file#"$REPO_ROOT"/}:$lineno: $text"
    KINDS="$KINDS $kind"
done <<< "$HITS"

case "$KINDS" in *status*) cat >&2 <<'MSG'

FAIL: label on a solid --mj-status-* fill uses a token that is not paired with it.

  --mj-text-inverse flips by theme while status fills do not, so the pairing
  fails WCAG AA in one theme (white on success-500 is 2.28:1). Use the fill's
  own on-color:
    background: var(--mj-status-success); color: var(--mj-status-on-success);
  (likewise -on-warning, -on-error, -on-info)
MSG
esac
case "$KINDS" in *brand*) cat >&2 <<'MSG'

FAIL: a fixed white label on the --mj-brand-primary fill.

  Dark mode lifts the brand fill up the ramp, where white falls below 4.5:1.
  Use the brand fill's own on-color:
    background: var(--mj-brand-primary); color: var(--mj-brand-on-primary);
MSG
esac
case "$KINDS" in *darken*) cat >&2 <<'MSG'

FAIL: a hover/press (or labelled) rule darkens a brand or status fill with black.

  The on-colors are dark in dark mode, so a darker fill drops below 4.5:1 under
  them. Use the paired state fill instead:
    var(--mj-brand-primary-hover) / var(--mj-brand-primary-active)
    var(--mj-status-success-hover) / -warning-hover / -error-hover
MSG
esac
exit 1
