#!/bin/zsh
# Go-live for dc-edge (plan sabit-link, go-live steps 3, 4 and 6), run by the owner from his Mac:
#
#   zsh services/edge/scripts/go-live.sh
#
# Before it: 2FA on the Cloudflare account, and an API token with exactly
#   Account > Cloudflare Tunnel > Edit  and  Zone dreamcontext.app > DNS > Edit.
# It asks for that token once (hidden input) and never prints a secret.
# Idempotent: a second run reuses the D1 database, the park tunnel and the wildcard,
# and keeps the ADMIN_KEY and STATS_KEY already set (rerun with --new-keys to rotate them).
set -euo pipefail

EDGE_DIR=${0:A:h:h}
BRAIN_ENV=${DC_BRAIN_ENV:-$HOME/projects/dreamcontext-brain/.env}
ACCOUNT_ID=b1c843e72bf32576338807ccbb88c9ab
ZONE_ID=b53770fdd5beab8238e495214fc7d4bd
NEW_KEYS=0
[[ ${1:-} == --new-keys ]] && NEW_KEYS=1

# wrangler 4 needs Node 20+; prefer the nvm Node 22 when it is there.
[[ -d $HOME/.nvm/versions/node/v22.16.0/bin ]] && export PATH=$HOME/.nvm/versions/node/v22.16.0/bin:$PATH
cd "$EDGE_DIR"
[[ -d node_modules ]] || npm install --no-audit --no-fund
W=(npx wrangler)

say() { print -P "%F{magenta}==>%f $1"; }

say "1/7 Cloudflare login"
if ! "${W[@]}" whoami 2>/dev/null | grep -q "$ACCOUNT_ID"; then
  "${W[@]}" login
  "${W[@]}" whoami | grep -q "$ACCOUNT_ID" || { print "This login does not see account $ACCOUNT_ID (dreamcontext.app)."; exit 1; }
fi

say "2/7 D1 database dc_edge"
DB_ID=$("${W[@]}" d1 list --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const x=JSON.parse(s).find(d=>d.name==="dc_edge");process.stdout.write(x?x.uuid:"")})')
if [[ -z $DB_ID ]]; then
  "${W[@]}" d1 create dc_edge >/dev/null
  DB_ID=$("${W[@]}" d1 list --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const x=JSON.parse(s).find(d=>d.name==="dc_edge");process.stdout.write(x?x.uuid:"")})')
fi
[[ -n $DB_ID ]] || { print "D1 database dc_edge could not be created."; exit 1; }
sed -i '' -E "s/^database_id = \".*\"/database_id = \"$DB_ID\"/" wrangler.toml
print "dc_edge: $DB_ID"

say "3/7 Migrations (remote)"
"${W[@]}" d1 migrations apply dc_edge --remote

say "4/7 Deploy dc-edge (edge.dreamcontext.app and the apex page)"
"${W[@]}" deploy

say "5/7 Secrets"
print -n "Paste the Cloudflare API token (hidden), then Enter: "
read -rs CF_TOKEN; print
[[ -n $CF_TOKEN ]] || { print "No token given."; exit 1; }
print -rn -- "$CF_TOKEN" | "${W[@]}" secret put CF_API_TOKEN >/dev/null

HAVE=$("${W[@]}" secret list 2>/dev/null || true)
if (( NEW_KEYS )) || ! print -r -- "$HAVE" | grep -q '"ADMIN_KEY"'; then
  ADMIN_KEY=$(openssl rand -hex 32)
  print -rn -- "$ADMIN_KEY" | "${W[@]}" secret put ADMIN_KEY >/dev/null
  print -rn -- "$ADMIN_KEY" | pbcopy
  print -n "ADMIN_KEY is on the clipboard: save it in your password manager as 'dc-edge ADMIN_KEY', then Enter: "
  read -r _; print -n "" | pbcopy; unset ADMIN_KEY
else
  print "ADMIN_KEY already set, kept."
fi
if (( NEW_KEYS )) || ! print -r -- "$HAVE" | grep -q '"STATS_KEY"'; then
  STATS_KEY=$(openssl rand -hex 32)
  print -rn -- "$STATS_KEY" | "${W[@]}" secret put STATS_KEY >/dev/null
  # The hourly alert automation reads it from the brain's .env (D11); written there, never printed.
  touch "$BRAIN_ENV"; chmod 600 "$BRAIN_ENV"
  grep -v '^DC_EDGE_STATS_KEY=' "$BRAIN_ENV" > "$BRAIN_ENV.tmp" || true
  print -r -- "DC_EDGE_STATS_KEY=$STATS_KEY" >> "$BRAIN_ENV.tmp"
  mv "$BRAIN_ENV.tmp" "$BRAIN_ENV"; chmod 600 "$BRAIN_ENV"; unset STATS_KEY
  print "STATS_KEY set and written to $BRAIN_ENV as DC_EDGE_STATS_KEY."
else
  print "STATS_KEY already set, kept."
fi

say "6/7 Park tunnel and the *.dreamcontext.app wildcard"
CF_API_TOKEN=$CF_TOKEN ACCOUNT_ID=$ACCOUNT_ID ZONE_ID=$ZONE_ID node scripts/setup-park.mjs --zone dreamcontext.app
unset CF_TOKEN

say "7/7 Live check"
node scripts/verify-live.mjs
