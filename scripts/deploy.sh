#!/usr/bin/env bash
# Deploys the Liar's Dice realm to a gno.land network and points the web app at it.
#
#   scripts/deploy.sh <gnokey-key-name> [version]
#
# Env: CHAIN_ID (default onyx-1), REMOTE (default Onyx RPC), GNOHOME (gnokey home).
# The realm is published at gno.land/r/<your-address>/liarsdice[/vN].
set -euo pipefail

KEY="${1:?usage: deploy.sh <key-name> [version]}"
VERSION="${2:-}"
CHAIN_ID="${CHAIN_ID:-onyx-1}"
REMOTE="${REMOTE:-https://rpc.onyx.testnets.gno.land:443}"
GNOHOME="${GNOHOME:-$HOME/.config/gno}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

ADDR="$(gnokey list -home "$GNOHOME" | sed -n "s/^[0-9]*\. $KEY ([a-z]*) - addr: \(g1[a-z0-9]*\).*/\1/p")"
[ -n "$ADDR" ] || { echo "key '$KEY' not found in $GNOHOME"; exit 1; }

PKGPATH="gno.land/r/$ADDR/liarsdice"
[ -n "$VERSION" ] && PKGPATH="$PKGPATH/$VERSION"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cp "$ROOT"/realm/liarsdice/*.gno "$TMP"/
printf 'module = "%s"\ngno = "0.9"\n' "$PKGPATH" > "$TMP/gnomod.toml"

echo "Deploying $PKGPATH to $CHAIN_ID ($REMOTE) with key $KEY ($ADDR)"
gnokey maketx addpkg \
  -pkgdir "$TMP" -pkgpath "$PKGPATH" \
  -gas-fee 200000ugnot -gas-wanted 150000000 -max-deposit 100000000ugnot \
  -broadcast -chainid "$CHAIN_ID" -remote "$REMOTE" \
  -home "$GNOHOME" ${GNOKEY_PASSWORD_STDIN:+-insecure-password-stdin} \
  "$KEY"

sed -i.bak "s#realm: \".*\"#realm: \"$PKGPATH\"#" "$ROOT/web/config.js" && rm -f "$ROOT/web/config.js.bak"
echo "Done. Realm: https://onyx.testnets.gno.land/r/$ADDR/liarsdice${VERSION:+/$VERSION}"
echo "web/config.js now points at $PKGPATH"
