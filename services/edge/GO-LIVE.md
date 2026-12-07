# dc-edge go-live runbook

The owner runs this from his Mac. Nothing here is automatic: the edge is not live until he does it.
dc-edge gives every Mac `https://<slug>.dreamcontext.app` (hands-free) and every App it hosts
`https://<slug>-<key>.dreamcontext.app` (fixed App links, phone installs, the phone widget).

## 1. Before you start

- `npx wrangler login` on the dreamcontext.app account.
- A Cloudflare API token with exactly these permissions:
  - Account > Cloudflare Tunnel > Edit
  - Zone (dreamcontext.app) > DNS > Edit
  - Zone (dreamcontext.app) > Cache Rules > Edit (new with App hosts: step 6 adds the cache-bypass
    rule with it; without it that step stops with a `403` after the park tunnel and the wildcard
    are made, and a rerun with the right token finishes it)
- Put the token in the brain `.env` as `DC_EDGE_CF_API_TOKEN`, or copy it to the clipboard (it is
  read once and the clipboard is cleared). It is never printed.

## 2. Run it

```
zsh services/edge/scripts/go-live.sh
```

It asks nothing and is safe to run again (it reuses the D1 database, the park tunnel, the wildcard,
the cache rule and the keys already set; `--new-keys` rotates ADMIN_KEY and STATS_KEY). Its steps:

0. Read and check the token with Cloudflare.
1. Check the wrangler login.
2. Create or reuse the D1 database `dc_edge` and write its id into `wrangler.toml`.
3. Apply the migrations (`0001_init`, `0002_lease_hosts`: the table that holds every record a lease
   owns and counts the two pools).
4. `wrangler deploy` (edge.dreamcontext.app and the apex page).
5. Secrets: CF_API_TOKEN; ADMIN_KEY to `~/.dreamcontext/dc-edge-admin-key` (0600: move it into the
   password manager, then delete the file); STATS_KEY to the brain `.env`.
6. `scripts/setup-park.mjs`: the connector-less park tunnel, the proxied `*.dreamcontext.app`
   wildcard to it (an address with no lease answers Cloudflare's 530), and the **cache-bypass rule**
   `dc_hosts_cache_bypass`: expression `(ends_with(http.host, ".dreamcontext.app"))`, cache off.
   Cloudflare then stores nothing an App host or a hands-free host answers. The Mac also sends
   `private, no-store` on every App answer; the rule is the second layer.
7. `scripts/verify-live.mjs`: edge health (with `hosts: true`: the App-hosts build is the live one),
   the apex page, and a random unleased address answering 530.

## 3. Check the cache-bypass rule yourself

`verify-live.mjs` does not check the rule yet, and the `ends_with` expression has so far been tested
only against the fake Cloudflare API. After the run, open dreamcontext.app > Caching > Cache Rules
and confirm a rule "dc: never cache *.dreamcontext.app" is there and on. If Cloudflare refused the
expression, add the same rule by hand (Hostname ends with `.dreamcontext.app`, Bypass cache) and
rerun the script: it keeps every rule already there.

## 4. The App pool numbers

The zone is a Free zone made after 2024-09-01, so it holds 200 DNS records. The edge counts every
record it writes from its own `lease_hosts` rows, in two pools that never borrow from each other:

| Setting (`wrangler.toml` `[vars]`) | Value | What it limits |
|---|---|---|
| `LIVE_LEASES_FULL` | 150 | base hands-free records (`<slug>`) |
| `APP_HOSTS_FULL` | 40 | App host records (`<slug>-<key>`), all Macs together |
| `APP_HOSTS_PER_SLUG` | 10 | App hosts one Mac may hold at once |
| `APP_HOSTS_PER_NET` | 10 | App hosts from one network |
| `HOST_UPDATES_PER_SLUG_DAY` | 200 | App host set changes per Mac a day |

150 + 40 leaves 10 records for the park wildcard, the Public Suffix List TXT record and operations.
App hosts never take a base slot, so they never lock anyone out of hands-free. A full App pool
answers `409 edge_full {pool: 'apps'}`; the per-network cap answers `429 rate_limited {pool: 'apps',
retryAfter: 900}`; a full base pool on a new lease stays `503 edge_full {pool: 'base'}`. The Mac then
opens that share as a quick link with a one-line reason, and "Telefonda aç" says "dreamcontext.app
şu an dolu, biraz sonra yeniden dene". `/v1/stats` carries `hosts: {base, apps}` and the counters
`hosts_full_base`, `hosts_full_apps`.

Changing a number is an edit in `wrangler.toml` and `npx wrangler deploy`, no new code. Costs stay
0 USD. The paid step is for a pool that is full on a normal day: Cloudflare Pro (3,500 records,
about 20 to 25 USD a month). That is the owner's money call; nothing is bought by this runbook.

## 5. The Public Suffix List entry

Until `dreamcontext.app` is on the Public Suffix List, every `*.dreamcontext.app` host is same-site
with every other. The App host listener does not rely on SameSite (its request gate refuses every
cross-site request except a top-level GET navigation), but browsers then also let a page on one host
set cookies for `dreamcontext.app` that reach the others (sign-outs, no data). The entry closes that.

1. Add a TXT record `_psl.dreamcontext.app` whose value is the URL of the pull request below
   (Cloudflare dashboard, DNS; it uses one of the 10 spare records).
2. Open a pull request to `github.com/publicsuffix/list` adding `dreamcontext.app` in the PRIVATE
   DOMAINS section, with the owner and a contact address, following the list's guidelines.
3. Keep the TXT record for as long as the entry stays. Review takes weeks, and each browser picks the
   list up on its own release cycle, so nothing here waits for it.

## 6. Redeploy (the edge was already live before App hosts)

Run `go-live.sh` again with a token that has Cache Rules > Edit. It applies `0002_lease_hosts`,
redeploys and adds the cache rule; everything else is kept. The Macs need nothing: a Mac that found the
old edge asks its health again every 15 minutes and at every "Telefonda aç", sees `hosts: true` and
brings its App hosts up on the lease it already holds (a Mac on a build from before 7 Dec needs a
quit and reopen of dreamcontext). Until then "Telefonda aç" says at once that fixed App links are
not on yet (`edge_outdated`), and a new App link opens as a quick link with that reason. To roll back, deploy the previous edge
and, only once no lease is left, run `migrations/down/0002_lease_hosts.sql` by hand
(`npx wrangler d1 execute dc_edge --remote --file migrations/down/0002_lease_hosts.sql`).

## 7. After go-live

The owner's real-device checks of the fixed App link (criterion 9 of task
`her-mac-in-hic-degismeyen-bir-adresi-olur-hesapsiz-sabit-link-qr-ile-eslesen-pwa-telefondan-uyandir`,
plan `app-sabit-pwa`): "Telefonda aç" and Add to Home Screen, a guest link with one password, relaunch
after force-quit, reboot and a Return, the lid closed, "Çıkar", two Apps side by side, Stop and Start.
