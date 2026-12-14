#!/usr/bin/env bash
# Writes the settings file of the regression stack from the secrets of the Key Vault, with the
# identity of the VM. Installed as /usr/local/sbin/mj-write-env. Runs as root only: the
# instance metadata service, which gives the token, is closed to other users.
#
# Usage: mj-write-env <path of .env.test>
#
# Each enabled secret with the tag `env` gives one line `<env>=<value>`. Key Vault names cannot
# hold `_`, so the tag holds the variable name. The file is written through a temporary file,
# owned by runner, mode 600. When no secret has the tag GITHUB_TOKEN, an empty GITHUB_TOKEN line
# is added: the image build reads it as a BuildKit secret. Old copies in the target worktrees
# (/data/targets/*/docker/regression/.env.test) are deleted first.
# Prints only the number of names written, never a value.
set -euo pipefail
umask 077

SETTINGS=/etc/mj-regression/settings.env
API_VERSION=7.4
RUNNER_USER=runner
IMDS_TOKEN_URL="http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https%3A%2F%2Fvault.azure.net"

[ "$(id -u)" -eq 0 ] || { echo "ERROR: mj-write-env runs as root only" >&2; exit 1; }
[ $# -eq 1 ] || { echo "Usage: mj-write-env <path of .env.test>" >&2; exit 2; }
TARGET="$1"
TARGET_DIR="$(dirname "$TARGET")"
[ -d "$TARGET_DIR" ] || { echo "ERROR: no folder $TARGET_DIR" >&2; exit 1; }
VAULT="$(sed -n 's/^KEY_VAULT_NAME=//p' "$SETTINGS" | head -n 1)"
[[ "$VAULT" =~ ^[A-Za-z0-9-]{3,24}$ ]] || { echo "ERROR: no valid KEY_VAULT_NAME in $SETTINGS" >&2; exit 1; }
VAULT_URL="https://$VAULT.vault.azure.net"

WORK="$(mktemp -d)"
OUT=""
cleanup() {
    rm -rf "$WORK"
    [ -z "$OUT" ] || rm -f "$OUT"
}
trap cleanup EXIT

rm -f /data/targets/*/docker/regression/.env.test

# The token goes into a header file, so it is not in the arguments of a process.
curl -fsS --retry 5 --retry-delay 2 -H Metadata:true "$IMDS_TOKEN_URL" -o "$WORK/token.json"
printf 'Authorization: Bearer %s\n' "$(jq -r '.access_token' "$WORK/token.json")" > "$WORK/auth"
rm -f "$WORK/token.json"

# Gets a URL of the vault into a file. Refuses a URL of another host, so the token stays with the vault.
vault_get() {
    case "$1" in
        "$VAULT_URL"/*) ;;
        *) echo "ERROR: a Key Vault link points outside $VAULT_URL" >&2; return 1 ;;
    esac
    curl -fsS --retry 3 --retry-delay 2 -H @"$WORK/auth" "$1" -o "$2"
}

# One line `<env tag> <secret id>` for each enabled secret that has the tag.
url="$VAULT_URL/secrets?api-version=$API_VERSION"
: > "$WORK/secrets.tsv"
while [ -n "$url" ]; do
    vault_get "$url" "$WORK/page.json"
    jq -r '.value[] | select(.attributes.enabled != false) | select(.tags.env != null) | "\(.tags.env)\t\(.id)"' \
        "$WORK/page.json" >> "$WORK/secrets.tsv"
    url="$(jq -r '.nextLink // empty' "$WORK/page.json")"
done

OUT="$(mktemp "$TARGET_DIR/.env.test.XXXXXX")"
count=0
names=" "
while IFS=$'\t' read -r name id; do
    if [[ ! "$name" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
        echo "WARNING: skipped a secret whose env tag is not a variable name" >&2
        continue
    fi
    case "$names" in *" $name "*)
        echo "WARNING: two secrets have the env tag $name; the first one is kept" >&2
        continue ;;
    esac
    vault_get "$id?api-version=$API_VERSION" "$WORK/secret.json"
    if ! jq -e '.value | test("[\r\n]") | not' "$WORK/secret.json" > /dev/null; then
        echo "WARNING: the value of $name holds a line break; it is skipped" >&2
        rm -f "$WORK/secret.json"
        continue
    fi
    jq -r --arg name "$name" '"\($name)=\(.value)"' "$WORK/secret.json" >> "$OUT"
    rm -f "$WORK/secret.json"
    names="$names$name "
    count=$((count + 1))
done < "$WORK/secrets.tsv"

[ "$count" -gt 0 ] || { echo "ERROR: the Key Vault $VAULT has no secret with an env tag. Load them with: manual.sh secrets" >&2; exit 1; }
case "$names" in *" GITHUB_TOKEN "*) ;; *) echo "GITHUB_TOKEN=" >> "$OUT" ;; esac

chown "$RUNNER_USER:$RUNNER_USER" "$OUT"
chmod 600 "$OUT"
mv -f "$OUT" "$TARGET"
OUT=""
echo "Wrote $count names to $TARGET."
