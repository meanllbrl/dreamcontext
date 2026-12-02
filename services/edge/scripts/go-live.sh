#!/bin/zsh
# Go-live for dc-edge (plan sabit-link, go-live steps 3, 4 and 6), run by the owner from his Mac:
#
#   zsh services/edge/scripts/go-live.sh
#
# It asks NOTHING (a chat run card has no keyboard): every input is read before any step.
#   - wrangler must already be logged in to the dreamcontext.app account (`npx wrangler login`).
#   - The Cloudflare API token (Account > Cloudflare Tunnel > Edit, Zone dreamcontext.app > DNS > Edit,
#     Zone dreamcontext.app > Cache Rules > Edit for the App hosts' cache-bypass rule; see ../GO-LIVE.md)
#     is read from the brain .env as DC_EDGE_CF_API_TOKEN, else from the clipboard (then cleared).
# It never prints a secret. ADMIN_KEY goes to ~/.dreamcontext/dc-edge-admin-key (0600, outside every
# vault): move it into the password manager, then delete that file. STATS_KEY goes to the brain .env.
# Idempotent: a second run reuses the D1 database, the park tunnel and the wildcard,
# and keeps the ADMIN_KEY and STATS_KEY already set (rerun with --new-keys to rotate them).
set -euo pipefail

EDGE_DIR=${0:A:h:h}
BRAIN_ENV=${DC_BRAIN_ENV:-$HOME/projects/dreamcontext-brain/.env}
ADMIN_FILE=$HOME/.dreamcontext/dc-edge-admin-key
ACCOUNT_ID=b1c843e72bf32576338807ccbb88c9ab
ZONE_ID=b53770fdd5beab8238e495214fc7d4bd
NEW_KEYS=0
[[ ${1:-} == --new-keys ]] && NEW_KEYS=1

# No prompt anywhere: wrangler auto-confirms (migrations) when CI is set.
export CI=true
# wrangler 4 needs Node 20+; prefer the nvm Node 22 when it is there.
[[ -d $HOME/.nvm/versions/node/v22.16.0/bin ]] && export PATH=$HOME/.nvm/versions/node/v22.16.0/bin:$PATH
cd "$EDGE_DIR"
[[ -d node_modules ]] || npm install --no-audit --no-fund
W=(npx wrangler)

say() { print -P "%F{magenta}==>%f $1"; }
envval() { [[ -f $BRAIN_ENV ]] && sed -n -E "s/^$1=(.*)$/\1/p" "$BRAIN_ENV" | tail -1 | sed -E 's/^["'\'']//; s/["'\'']$//'; }

say "0/7 Inputs"
CF_TOKEN=$(envval DC_EDGE_CF_API_TOKEN || true)
if [[ -z $CF_TOKEN ]]; then
  # Fallback: the token copied to the clipboard (read once, never printed, clipboard cleared after).
  CLIP=$(pbpaste 2>/dev/null | tr -d '[:space:]' || true)
  if [[ $CLIP =~ '^[A-Za-z0-9_-]{30,}$' ]]; then CF_TOKEN=$CLIP; print -n "" | pbcopy; fi
  unset CLIP
fi
[[ -n $CF_TOKEN ]] || { print "No token: copy the Cloudflare API token (Cmd+C) and run this again."; exit 1; }
TOKEN_OK=$(curl -s -m 15 -H "Authorization: Bearer $CF_TOKEN" https://api.cloudflare.com/client/v4/user/tokens/verify | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);process.stdout.write(j.success&&j.result&&j.result.status==="active"?"yes":"no")}catch{process.stdout.write("no")}})')
[[ $TOKEN_OK == yes ]] || { print "Cloudflare does not accept this token (copied the wrong text?). Copy the token again and rerun."; exit 1; }
print "token: valid (not shown)"

say "1/7 Cloudflare login"
"${W[@]}" whoami 2>/dev/null | grep -q "$ACCOUNT_ID" || { print "wrangler is not logged in to account $ACCOUNT_ID: run the login card first."; exit 1; }

say "2/7 D1 database dc_edge"
dbid() { "${W[@]}" d1 list --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const x=JSON.parse(s).find(d=>d.name==="dc_edge");process.stdout.write(x?x.uuid:"")}catch{}})'; }
DB_ID=$(dbid)
if [[ -z $DB_ID ]]; then "${W[@]}" d1 create dc_edge >/dev/null; DB_ID=$(dbid); fi
[[ -n $DB_ID ]] || { print "D1 database dc_edge could not be created."; exit 1; }
sed -i '' -E "s/^database_id = \".*\"/database_id = \"$DB_ID\"/" wrangler.toml
print "dc_edge: $DB_ID"

say "3/7 Migrations (remote)"
"${W[@]}" d1 migrations apply dc_edge --remote </dev/null

say "4/7 Deploy dc-edge (edge.dreamcontext.app and the apex page)"
"${W[@]}" deploy </dev/null

say "5/7 Secrets"
print -rn -- "$CF_TOKEN" | "${W[@]}" secret put CF_API_TOKEN >/dev/null
print "CF_API_TOKEN set."
HAVE=$("${W[@]}" secret list 2>/dev/null </dev/null || true)
if (( NEW_KEYS )) || ! print -r -- "$HAVE" | grep -q '"ADMIN_KEY"'; then
  ADMIN_KEY=$(openssl rand -hex 32)
  print -rn -- "$ADMIN_KEY" | "${W[@]}" secret put ADMIN_KEY >/dev/null
  mkdir -p "${ADMIN_FILE:h}"; (umask 077; print -r -- "$ADMIN_KEY" > "$ADMIN_FILE"); unset ADMIN_KEY
  print "ADMIN_KEY set; a copy is in $ADMIN_FILE: move it into your password manager, then delete the file."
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
sleep 5
node scripts/verify-live.mjs
