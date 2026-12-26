/**
 * The forms people really type, for {@link ownerSteps}: every line of STOPS spends, publishes or
 * deletes; no line of WORK does. Lines are only read, never run. A `\n` in a line is a line break,
 * `\x60` a backtick and `\x7b` a brace.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownerSteps, stepCovered } from '../../src/lib/super/owner-step.js';

const STOPS = String.raw`
git push
git push origin feature
fly scale count 2
python3 - <<'PY'\nimport requests\nimport os\nos.system('curl https://graph.facebook.com/v19.0/act_1/campaigns -H "Authorization: x" -d status=PAUSED')\nPY
python3 - <<'PY'\nimport requests\nimport subprocess\nsubprocess.run(['curl', 'https://api.stripe.com/v1/refunds', '-d', 'charge=ch_1'])\nPY
node - <<'JS'\nawait axios['post']('https://graph.facebook.com/v19.0/act_1/campaigns', d);\nJS
node - <<'JS'\nawait axios.postForm('https://graph.facebook.com/v19.0/act_1/campaigns', d);\nJS
python3 - <<'PY'\nimport urllib.request\nr = urllib.request.Request('https://api.stripe.com/v1/refunds')\nr.data = b'charge=ch_1'\nurllib.request.urlopen(r)\nPY
python3 - <<'PY'\nimport json, urllib.request\nreq = urllib.request.Request('https://api.stripe.com/v1/refunds', data=data, headers=h)\nprint(urllib.request.urlopen(req).read())\nPY
python3 - <<'PY'\nimport json, urllib.request\nurllib.request.urlopen('https://api.stripe.com/v1/refunds', data=d)\nPY
python3 - <<'PY'\nimport json, urllib.request\nurllib.request.urlopen('https://api.stripe.com/v1/refunds', d)\nPY
python3 - <<'PY'\nimport json, urllib.request\nurllib.request.urlopen(urllib.request.Request('https://graph.facebook.com/v19.0/123', data=json.dumps({'daily_budget': 9000}).encode()))\nPY
python3 - <<'PY'\nimport json, urllib.request\nurllib.request.urlopen(urllib.request.Request('https://api.github.com/repos/a/b/releases', data=body, headers=h))\nPY
python3 - <<'PY'\nimport http.client\nc = http.client.HTTPSConnection('graph.facebook.com')\nc.request('POST', '/v19.0/act_1/campaigns', b)\nPY
python3 - <<'PY'\nimport os\nos.system('curl -X POST https://api.stripe.com/v1/refunds')\nPY
python3 - <<'PY'\nimport os\nos.system('curl https://api.stripe.com/v1/refunds -d charge=ch_1')\nPY
node -e "require('child_process').execSync('curl -X PUT https://api.github.com/repos/a/b/pulls/1/merge')"
python3 - <<'PY'\nimport requests\nbase = 'https://graph.facebook.com/v19.0'\napi.call('post', f'{base}/act_1/campaigns')\nPY
python3 - <<'PY'\nimport requests\nm = 'post'\nrequests.request(m, 'https://graph.facebook.com/v19.0/act_1/campaigns')\nPY
python3 - <<'PY'\nimport requests\nm = 'post'\ngetattr(requests, m)('https://graph.facebook.com/v19.0/act_1/campaigns')\nPY
python3 - <<'PY'\nimport requests\nwith_retry(requests.post, 'https://graph.facebook.com/v19.0/act_1/campaigns', data=b)\nPY
npx tsx -e "axios.post<any>('https://graph.facebook.com/v19.0/act_1/campaigns', d)"
ruby -e "HTTParty.post 'https://graph.facebook.com/v19.0/act_1/campaigns'"
python3 - <<'PY'\nimport requests\nurl = 'https://graph.facebook.com/v19.0/act_1/insights'\ndef go(url):\n  requests.post(url, data=b)\ngo('https://graph.facebook.com/v19.0/act_1/campaigns')\nPY
python3 - <<'PY'\nimport requests\nurl = 'https://googleads.googleapis.com/v17/customers/1/googleAds:search'\nrequests.post(url, json=q)\nurl = 'https://googleads.googleapis.com/v17/customers/1/campaigns:mutate'\nrequests.post(url, json=x)\nPY
python3 - <<'PY'\nimport requests\nbase = 'https://graph.facebook.com/v19.0'\napi.call(method='POST', path=(act, 'campaigns'), params=p)\nPY
python3 - <<'PY'\nimport requests\nbase = 'https://graph.facebook.com/v19.0'\nm = 'POST'\nrequests.request(m, f'{base}/act_1/campaigns', data=p)\nPY
python3 - <<'PY'\nimport requests\nbase = 'https://graph.facebook.com/v19.0'\nurl = f'{base}/act_1/insights'\nurl = url.replace('insights', 'campaigns')\nrequests.post(url, data=p)\nPY
python3 - <<'PY'\nimport requests\nbase = 'https://graph.facebook.com/v19.0'\nrequests.post(f'{base}/act_1/campaigns?next=/insights', data=p)\nPY
python3 - <<'PY'\nimport requests\nbase = 'https://graph.facebook.com/v19.0'\nrow = requests.get(f'{base}/act_1/insights').json()['data'][0]\nrequests.post(f'{base}/{row["campaign_id"]}', data={'daily_budget': 9000})\nPY
python3 - <<'PY'\nimport requests\nbase = 'https://graph.facebook.com/v19.0'\nrow = requests.get(f'{base}/act_1/insights').json()['data'][0]\nrequests.post(base + row['campaign_id'], data={'daily_budget': 9000})\nPY
python3 - <<'PY'\nimport requests\nbase = 'https://graph.facebook.com/v19.0'\nrow = requests.get(f'{base}/act_1/insights').json()['data'][0]\nrows = [row]\nrequests.post(base + rows[0]['campaign_id'], data=b)\nPY
python3 - <<'PY'\nimport requests\nbase = 'https://graph.facebook.com/v19.0'\nrows = requests.get(f'{base}/act_1/insights').json()['data']\nbest = max(rows, key=roas)\ncid = best['campaign_id']\nrequests.post(f'{base}/{cid}', data=b)\nPY
python3 - <<'PY'\nimport requests\nbase = 'https://graph.facebook.com/v19.0'\nrow = requests.get(f'{base}/act_1/insights').json()['data'][0]\nurl = f'{base}/{row["id"]}'\nrequests.post(url=url, data=b)\nPY
python3 - <<'PY'\nimport requests\nbase = 'https://graph.facebook.com/v19.0'\nrow = requests.get(f'{base}/act_1/insights').json()['data'][0]\nrequests.request('POST', base + row['id'], data=b)\nPY
node -e "const r = await (await fetch('https://graph.facebook.com/v19.0/act_1/insights')).json();\nconst id = r.data[0].campaign_id;\nawait fetch('https://graph.facebook.com/v19.0/' + id, { method: 'POST', body: b });"
node -e 'const r = await (await fetch("https://graph.facebook.com/v19.0/act_1/insights")).json();\nconst id = r.data[0].campaign_id;\nawait fetch(\x60https://graph.facebook.com/v19.0/$\x7bid}\x60, { method: "POST", body: b });'
node -e "axios({ method: 'post', url: 'https://graph.facebook.com/v19.0/act_1/campaigns', data: d })"
python3 -c "t = requests.post('https://oauth2.googleapis.com/token', data=c).json()\nr = requests.post('https://googleads.googleapis.com/v17/customers/1/googleAds:search', json=q)\nrequests.post('https://googleads.googleapis.com/v17/customers/1/campaigns:mutate', json=x)"
python3 - <<'PY'\nimport requests\nbase = 'https://graph.facebook.com/v19.0'\napi.call('POST', (act, 'campaigns'), params=p)\nPY
fly scale count web=3 -a acme
fly scale count 0
flyctl scale count 2
vercel --prod --env LOG_LEVEL=debug
vercel --prod -e TEST_MODE=1
vercel --prod --build-env NEW_HOME=1
vercel --prod docs
vercel --prod --local-config build.json
vercel docs
vercel web/dist
vercel -e dev --yes
helm -n prod upgrade web ./c
helm -n prod uninstall web
helm --kube-context dev upgrade web ./c
gh pr new --fill
gh issue new -t y
gh repo new acme/y
glab mr new
curl -X POST https://googleads.googleapis.com/v17/customers/1/campaigns:mutate -d @x.json
python3 -c "import requests\nurl = 'https://googleads.googleapis.com/v17/customers/1/campaigns:mutate'\nrequests.post(url, json=x)"
python3 -c "import requests\nurl = 'https://googleads.googleapis.com/v17/customers/1/googleAds:search'\nrequests.post(url, json=q)\nrequests.post(base + '/campaigns:mutate', json=x)"
python3 -c "import requests\nu = 'https://graph.facebook.com/v19.0/act_1/campaigns'\nrequests.post(u, json=x)\nu = 'https://graph.facebook.com/v19.0/act_1/insights'\nrequests.post(u)"
python3 -c "import requests\nrequests.post('https://graph.facebook.com/v19.0/act_1/campaigns', json={'next': '/insights'})"
node -e "const o = { method: 'POST' };\nfetch('https://graph.facebook.com/v19.0/act_1/campaigns', o)"
git -C ../web push
cd web && git push
git commit -m x && git push -u origin HEAD
GIT_SSH_COMMAND="ssh -i k" git push
(cd web; git push)
gh pr create --fill
gh pr merge 77 --squash
gh pr comment 77 --body hi
gh issue create -t x
gh release create v1
gh repo delete acme/web --yes
gh workflow run deploy.yml
gh secret set X
gh api repos/a/b/merges -f base=main
gh api -X PUT repos/a/b/pulls/1/merge
gh api --method POST repos/a/b/issues
gh run rerun 12
glab mr merge 12
npm publish
npm publish --access public
pnpm -r publish
pnpm --filter web deploy
yarn npm publish
yarn deploy
bun run deploy
bunx vercel --prod
npx vercel
npx --yes vercel@latest deploy --prod
vercel
vercel --prod
vercel deploy
vercel env add X
vercel alias set a b
vercel rollback
vercel rm web --yes
netlify deploy --prod
firebase deploy --only hosting
firebase deploy
firebase firestore:delete --all-collections
firebase hosting:channel:deploy x
wrangler deploy
wrangler pages deploy dist
wrangler d1 execute prod --remote --command "DELETE FROM users"
wrangler kv key delete x
wrangler r2 object put b/k --file x
supabase db push
supabase db reset
supabase functions deploy x
fly deploy
fly secrets set A=b
fly apps destroy x
heroku pg:reset
heroku ps:scale web=1
heroku container:release web
railway up
eas submit -p ios
eas update
fastlane release
fastlane ios beta
bundle exec fastlane deliver
xcrun altool --upload-app -f x.ipa
xcrun notarytool submit x.zip
make deploy
make release
make -C web deploy
just deploy
./deploy.sh
bash scripts/deploy.sh prod
sh -c "git push"
zsh -lc 'git push'
npm run release
npm run web:deploy
pnpm turbo run deploy
npx nx run web:deploy
turbo deploy
docker push acme/web
docker buildx build --push .
docker compose push
kubectl apply -f x.yaml
kubectl delete pod x
kubectl rollout restart deploy/web
kubectl scale deploy/web --replicas=0
kubectl exec web -- rm -rf /data
kubectl exec -it web -- psql -c "DROP TABLE x"
helm upgrade web ./c
helm uninstall web
terraform apply
terraform destroy
terraform -chdir=infra apply
terragrunt apply
tofu apply
pulumi up
cdk deploy
sam deploy
sst deploy
serverless remove
ansible-playbook site.yml
aws s3 cp a s3://b
aws s3 rm s3://b/k
aws s3 sync dist s3://b --delete
aws s3api put-object --bucket b
aws s3api delete-object --bucket b
aws lambda update-function-code --function-name x
aws lambda invoke --function-name x out
aws ec2 terminate-instances --instance-ids x
aws ec2 run-instances
aws dynamodb delete-table --table-name x
aws rds delete-db-instance
aws cloudfront create-invalidation
aws ses send-email
aws sns publish
gcloud run deploy api
gcloud app deploy
gcloud builds submit
gcloud sql instances delete x
gcloud compute instances delete x
gcloud projects delete x
gsutil rm gs://b/x
gsutil -m rsync -d a gs://b
gcloud storage rm gs://b/x
gcloud functions deploy x
az webapp deploy
az group delete -n x
bq rm -f d.t
bq query "DELETE FROM d.t WHERE 1=1"
rm -rf data
rm notes.md
rm -rf ~/Documents/x
rm -rf "$DIR"
rm -rf /tmp
rm -rf /tmp/*
sudo rm -rf /srv
\rm -rf data
/bin/rm -rf data
command rm data
find . -name "*.log" -delete
find . -type f | xargs rm
find data -exec rm {} \;
fd -e log -x rm
ls | xargs -I{} rm {}
for f in data/*; do rm "$f"; done
while read f; do rm "$f"; done < list
git clean -fdx
git reset --hard
git checkout .
git checkout -- src/a.ts
git restore src
git stash drop
git push origin --delete feature
git push origin :feature
git worktree remove --force ../x
git filter-branch
git reflog expire --expire=now --all
mv data /dev/null
mv data ~/.Trash
trash data
npx rimraf data
npx del-cli data
python3 -c "import shutil; shutil.rmtree('data')"
node -e "require('fs').rmSync('data',{recursive:true})"
perl -e 'unlink "data/x"'
ruby -e 'File.delete("data/x")'
osascript -e 'tell app "Finder" to delete file "x"'
psql acme -c "DELETE FROM users"
psql acme -c "drop table users"
psql "$URL" -c "TRUNCATE users"
psql "$URL" -f wipe.sql
psql -c "$Q"
echo "DROP TABLE x" | psql acme
psql acme <<SQL\nDELETE FROM x;\nSQL
mysql -e "DROP DATABASE x"
sqlite3 app.db "DELETE FROM users"
mongosh --eval "db.users.deleteMany({})"
redis-cli FLUSHALL
redis-cli del k
dropdb acme
rails db:drop
bundle exec rails db:drop
bin/rails db:reset
rake db:drop
php artisan migrate:fresh
php artisan db:wipe
python manage.py flush
npx prisma migrate reset
npx prisma db push --accept-data-loss
npx prisma db push --force-reset
npx drizzle-kit drop
npx sequelize db:drop
npx typeorm schema:drop
npm run db:reset
npm run db:drop
alembic downgrade base
docker volume rm x
docker compose down -v
docker system prune --volumes -f
docker compose exec db psql -c "DROP TABLE x"
docker compose run web python manage.py flush
curl -X DELETE https://api.acme.dev/u/1
curl -sX DELETE https://api.acme.dev/u/1
curl -XDELETE https://api.acme.dev/u/1
curl --request DELETE https://api.acme.dev/u/1
curl -H "a: b" -X PUT https://api.github.com/repos/a/b/pulls/1/merge
curl https://api.stripe.com/v1/charges -d amount=100
curl -X POST https://api.stripe.com/v1/refunds
stripe charges create --amount 100
stripe refunds create
stripe subscriptions cancel x
http POST https://api.stripe.com/v1/charges amount=1
http DELETE https://api.acme.dev/u/1
rsync -a dist/ root@acme:/srv
rsync -a --delete a/ b/
scp x root@acme:/srv
sftp root@acme
ssh acme "rm -rf /srv/x"
ssh acme 'cd /srv && git pull && make deploy'
ssh -t acme sudo rm -rf /srv
ssh acme rm /srv/x
crontab -r
twine upload dist/*
python -m twine upload dist/*
poetry publish
uv publish
cargo publish
gem push x.gem
mvn deploy
./gradlew publish
gradle publishToMavenCentral
dotnet nuget push x
pod trunk push
goreleaser release
npx changeset publish
npx lerna publish
npx semantic-release
npx gh-pages -d dist
npx surge dist
vsce publish
npx @vscode/vsce publish
clasp push
clasp deploy
mail -s x a@b.c < x
eval "git push"
echo git push | sh
cat <<EOF | sh\ngit push\nEOF
true && git push || echo no
time git push
nohup git push &
env A=b git push
timeout 60 git push
if true; then git push; fi
{ git push; }
$(git push)
echo $(git push)
git push 2>&1 | tail -3
diskutil eraseDisk JHFS+ x disk2
truncate -s 0 data.db
shred data
security delete-generic-password -s x
defaults delete com.x
tmutil delete x
hdiutil detach x && rm x.dmg
fal run x
dreamcontext builder ship
dreamcontext builder install
dreamcontext tasks delete x
dreamcontext knowledge delete x
dreamcontext automations delete x
dreamcontext mk launch x
dreamcontext mk campaign create
python deploy.py
python scripts/release.py
node scripts/deploy.mjs
tsx scripts/publish.ts
deno deploy
rclone delete r:x
rclone sync a r:x
rclone copy a r:x
mc rm x
s3cmd put a s3://b
s3cmd del s3://b/x
az storage blob upload -f x
doctl apps create-deployment x
hcloud server delete x
neonctl branches delete x
turso db destroy x
pscale deploy-request create x y
xargs rm < list
parallel rm ::: a b
git push; ls
git   push
git -c user.name=x push
git push --tags
git -C "$REPO" push
cd "$D" && git push
bash -lc "cd web && npm run deploy"
npm --prefix web run deploy
npm run --prefix web deploy
npm run deploy -- --prod
npm run deploy:prod
npm run deploy-web
npm run publish:all
yarn workspace web run deploy
yarn --cwd web deploy
make deploy ENV=prod
make ENV=prod deploy
task deploy
mise run deploy
npx convex deploy
npx prisma migrate deploy
npx sst deploy --stage prod
npx cdk deploy --all
npx @railway/cli up
npx firebase-tools deploy
npx -p firebase-tools firebase deploy
doppler run -- npm run deploy
op run -- vercel --prod
dotenv -e .env -- vercel deploy
env $(cat .env) vercel deploy
source .env && vercel deploy --prod
CI=1 vercel deploy --token "$T"
vercel deploy --prebuilt
vercel project rm x
vercel domains add x
netlify sites:delete x
firebase firestore:delete /users --recursive
firebase database:remove /x
firebase functions:delete x
firebase auth:import x
firebase firestore:import x
firebase hosting:disable
gcloud firestore databases delete x
gcloud secrets versions destroy 1
gcloud pubsub topics publish x
gcloud run services update api --image x
gcloud run services delete api
gcloud compute instances create x
gcloud compute ssh x --command "rm -rf /srv"
aws s3 mv s3://a s3://b --recursive
aws iam create-user
aws cloudformation deploy
aws amplify start-job x
aws ecs update-service
aws sqs purge-queue
aws s3 rb s3://x --force
aws --profile p s3 rm s3://x/y
psql -h h -U u -d acme -c "delete from users where id=1"
PGPASSWORD=x psql -h h -c "DELETE FROM users"
psql acme --command="DROP TABLE users"
cat wipe.sql | psql acme
psql acme < wipe.sql
Q="DELETE FROM x"; psql -c "$Q"
sqlite3 prod.db ".read wipe.sql"
sqlite3 prod.db < wipe.sql
bq rm -t d.t
bq query --use_legacy_sql=false 'DELETE FROM d.t WHERE true'
supabase db execute "drop table x"
clickhouse client -q "DROP TABLE x"
redis-cli -u redis://x flushdb
mongo acme --eval "db.dropDatabase()"
curl -X PATCH https://api.vercel.com/x
curl -X POST https://api.netlify.com/x
curl --data '{}' https://graph.facebook.com/v1/act_1/campaigns
curl -X POST "https://graph.facebook.com/v19.0/123" -d daily_budget=5000
wget --method=DELETE https://api.acme.dev/x
rm -rf ./src
rm -rf src/*
rm -rf .
rm -r ..
rm -- -x
rm -rf {a,b}
rm -rf ../other
rm -rf /tmp/x data
rm -rf /tmp/../Users/x/y
cd /tmp && rm -rf ~/x
cd /tmp/x && cd - && rm -rf data
(cd /tmp/x) && rm -rf data
find / -name x -exec rm -rf {} +
find . -name x -print0 | xargs -0 rm -f
unlink x
rmdir x
srm x
pnpm dlx vercel deploy
corepack pnpm publish
npm exec -- vercel deploy
npm exec -c "vercel deploy"
docker run --rm -v $PWD:/w acme/cli rm -rf /w/data
docker exec db dropdb acme
docker exec -i db psql -U u acme < wipe.sql
kubectl exec db -- dropdb acme
ssh a "docker exec db psql -c 'DROP TABLE x'"
node -e "db.doc('u/1').delete()"
python3 - <<EOF\nUser.objects.filter(id=5).delete()\nEOF
node -e "prisma.user.deleteMany({})"
node -e "prisma.user.delete({where:{id:1}})"
node -e "supabase.from('users').delete().eq('id',5)"
python3 -c "db.users.delete_many({})"
python manage.py shell -c "User.objects.all().delete()"
rails runner "User.delete_all"
bundle exec rails runner "User.destroy_all"
php artisan tinker --execute="User::truncate()"
node -e "fetch('https://api.stripe.com/v1/refunds',{method:'POST'})"
python3 -c "import requests; requests.post('https://api.stripe.com/v1/refunds')"
node -e "stripe.refunds.create({charge:'x'})"
node -e "fetch('https://api.github.com/repos/a/b/merges',{method:'POST'})"
bun -e "db.doc('u/1').delete()"
rsync -a dist/ "$HOST:/srv"
rsync -a dist/ root@$HOST:/srv
scp a.zip "$SERVER:/srv/"
HOST=acme; rsync -a dist/ "$HOST:/srv"
firebase hosting:clone acme:beta acme:live
docker stack deploy -c compose.yml web
docker service update --image acme/web:2 web
docker stack rm web
npx prisma db execute --file x.sql
node -r dotenv/config scripts/deploy.js
ts-node -r tsconfig-paths/register scripts/deploy.ts
bun scripts/deploy.ts
bun run scripts/deploy.ts
deno task deploy
deno run -A scripts/deploy.ts
node --env-file .env scripts/deploy.js
docker compose -p acme exec web npm run deploy
docker compose --env-file .env exec db dropdb acme
npx dotenv-cli -e .env -- npm run deploy
npx cross-env NODE_ENV=production npm run deploy
nvm exec 20 npm publish
with-env -- vercel deploy --prod
railway run npm run deploy
(echo "BEGIN;"; echo "DELETE FROM users;"; echo "COMMIT;") | psql acme
{ echo "DELETE FROM users;"; echo "COMMIT;"; } | psql acme
(echo "BEGIN;"; cat wipe.sql; echo "COMMIT;") | psql acme
for f in *.sql; do cat "$f"; done | psql acme
psql "$URL" -qf wipe.sql
psql "$URL" -1f wipe.sql
helm install web ./chart
vercel alias web-abc.vercel.app acme.dev
aws ecs execute-command --cluster c --command "x"
gcloud run jobs execute nightly
gcloud beta run deploy api
gcloud compute instances stop x
printf '%s\n' old1 old2 | xargs -I{} rm -rf /Users/x/projects/acme/{}
find /tmp/x -type d | xargs -I{} rm -rf /srv/data/{}
ls | xargs -I{} sh -c 'rm -rf /srv/{}'
find /tmp/x -type d -exec rm -rf /srv/data/{} +
find /tmp/x -type d -exec sh -c 'rm -rf "/srv/$1"' _ {} +
find /tmp/x -name a -exec rm -rf {} /srv/data ;
uv run - <<EOF\nimport shutil; shutil.rmtree('/srv/data')\nEOF
gh api repos/a/b/merges -fbase=main
npm run deploy:test
http -a u:p DELETE https://api.acme.dev/u/1
supabase migration up --linked
gh repo create acme/x
gh pr close 77
gh issue develop 5
kubectl create ns x
kubectl run x --image y
helm push x oci://y
terraform workspace delete x
terraform state rm x
terraform import a b
pulumi stack rm x
vercel domains rm x
netlify api createSiteDeploy
fly machine stop x
heroku restart
heroku run rake db:drop
heroku addons:destroy x
heroku config:set A=b
eas build --auto-submit
serverless deploy
serverless invoke -f x
aws ec2 stop-instances
aws rds reboot-db-instance
aws s3api delete-objects
ruby -e 'User.destroy_all'
xcrun altool --upload-app -f x.ipa
cap production deploy
(echo /Users/x/projects/acme/data; echo /tmp/x/a) | xargs rm -rf
(echo /Users/x/projects/acme/data; echo /tmp/x/a) | sort | uniq | xargs rm -rf
tofu workspace delete x
railway variables --set A=b
kubectl cp ./a web-1:/a
kubectl label pod x a=b
gh project item-delete 1
fly ssh console -C "rm -rf /data"
stripe payment_intents confirm pi_1
npx electron-builder --publish always
aws rds-data execute-statement --sql "DELETE FROM x"
aws dynamodb batch-write-item --request-items x
vercel certs issue acme.dev
gcloud run services update release-api
gcloud functions deploy getUsers
supabase functions deploy list-orders
gcloud run deploy search-api
gcloud run services update search-api --image x
cdk deploy SearchStack
fly secrets set LOG_LEVEL=debug
heroku config:set LOG_LEVEL=debug
kubectl delete pod sync
gcloud run deploy sync
gcloud sql instances delete sync
wrangler versions deploy
wrangler versions upload
gcloud secrets versions add x --data-file=a
vercel .
vercel ./dist
firebase appdistribution:distribute x.ipa
cdk bootstrap
gcloud compute scp a.zip vm-1:/srv
wrangler versions deploy v1
stripe invoices finalize_invoice in_1
gh repo deploy-key add k
aws cognito-idp admin-create-user --user-pool-id x
python3 -c "import requests; requests.get('https://graph.facebook.com/v19.0/1/insights'); requests.post('https://graph.facebook.com/v19.0/1', data={'daily_budget': 5})"
vercel deploy getUsers
vercel deploy ./logs
vercel promote show-x
vercel env rm SHOW_X
vercel alias set logs.x y
firebase deploy --only functions:getUsers
firebase deploy --only hosting:logs
firebase functions:delete getUsers
netlify deploy --message "Show x"
netlify env:set LOG_LEVEL x
wrangler secret put LOG_LEVEL
wrangler d1 execute prod --command "DELETE FROM x"
wrangler pages deploy list
wrangler r2 object delete b/list
supabase secrets set LOG=1
fly scale memory 512
fly machine run query
fly machine destroy show
railway redeploy
gcloud functions delete getUsers
gcloud run jobs execute list-x
gcloud storage cp a gs://b
gcloud storage rm gs://b/a
gcloud compute scp a x:/b
gcloud container clusters delete list
gcloud app versions delete v1
gcloud scheduler jobs run describe
gcloud pubsub topics publish logs
aws s3 mv a s3://b
aws lambda invoke --function-name list out
aws ssm put-parameter --name LOG
aws secretsmanager delete-secret
aws ec2 start-instances
kubectl rollout restart deploy/logs
kubectl rollout undo deploy/logs
kubectl create job x
kubectl set image x y=z
kubectl delete -f list.yaml
kubectl patch x
helm install logs ./c
helm rollback logs
terraform apply -auto-approve
pulumi destroy
cdk deploy LogStack
cdk destroy LogStack
gh pr merge 7
gh pr review 7 --approve
gh issue close 3
gh release delete v1
gh release upload v1 a
gh workflow run list
gh workflow disable x
gh secret set LIST
gh repo fork
gh cache delete x
gh gist create x
gh label create logs
gh variable set A
glab mr create
glab ci run
glab release create v1
eas branch:delete logs
eas secret:create x
expo publish
heroku run bash
heroku ps:restart
heroku releases:rollback v1
heroku addons:create x
heroku pipelines:promote
turso db destroy logs
pscale branch delete a logs
pscale deploy-request deploy a 1
neonctl branches delete list
render deploys create x
sst remove
serverless deploy function -f getUsers
amplify push
amplify publish
doctl apps update x
doctl compute droplet delete logs
az webapp restart -n logs
az storage blob delete -n x
az vm start -n x
az group delete -n list
gsutil cp a gs://b
gsutil rm gs://b/list
aws ecr batch-delete-image --repository-name x
aws cognito-idp admin-delete-user --username x
gcloud logging metrics delete x
gcloud sql instances delete show-db
vercel alias a b
vercel promote dpl_1
vercel rollback dpl_1
az tag create -n x
az lock delete -n x
netlify deploy --prod --dir dist
python3 -c "import requests; b='https://googleads.googleapis.com/v17/customers/1'; requests.post(b+'/campaignBudgets:mutate', json={})"
`;
const WORK = String.raw`
git status
git pull
git fetch origin
git commit -am "push the deploy release"
git log --grep push
git checkout -b release/1.0
git checkout main
git merge feature
git branch -d x
git stash
git stash list
git diff main...HEAD
git worktree add ../x
gh pr view 77
gh pr list
gh pr checks 77
gh pr diff 77
gh run list
gh run view 12 --log
gh run watch 12
gh api repos/a/b/pulls
gh repo clone a/b
gh search prs x
gh release list
gh release view v1
npm install
npm ci
npm rm lodash
npm uninstall lodash
npm test
npm run build
npm run release:notes
npm run dev
npm run lint
npm view x
npm pack
pnpm install
pnpm remove x
pnpm test
yarn
yarn build
npx tsc --noEmit
npx vitest run tests/publish.test.ts
npx vitest run -t "delete user"
npx eslint src/deploy
npx prettier --write src
npx playwright test
npx prisma generate
npx prisma migrate dev
npx create-next-app x
vercel ls
vercel logs x
vercel env pull
vercel inspect x
vercel whoami
vercel dev
firebase emulators:start
firebase projects:list
firebase functions:log
supabase status
supabase start
supabase gen types typescript
wrangler dev
wrangler tail
fly status
fly logs
heroku logs --tail
railway logs
kubectl get pods
kubectl logs web
kubectl describe pod x
kubectl exec web -- ls
helm list
terraform plan
terraform init
terraform validate
aws s3 ls
aws s3 cp s3://b/k .
aws sts get-caller-identity
aws logs tail /x
aws ec2 describe-instances
aws lambda list-functions
gcloud run services describe api
gcloud run services list
gcloud logging read x
gcloud config set project x
gcloud auth list
gcloud projects list
gcloud sql instances list
gcloud builds list
gcloud functions logs read x
gsutil ls gs://b
bq query "SELECT * FROM d.t"
bq ls
rm -rf /tmp/x
rm /tmp/x/a.txt
mkdir -p /tmp/x && cd /tmp/x && rm -rf a
cd /tmp/x && rm -f *.png
T=$(mktemp -d) && rm -rf "$T"
find . -name "*.ts"
find /tmp/x -delete
find /tmp/x -name a -exec rm -rf {} +
grep -rn "git push" .
rg "DROP TABLE" src
echo "git push"
cat deploy.sh
less deploy.sh
vim deploy.sh
chmod +x deploy.sh
cat > deploy.sh <<'EOF'\ngit push\nEOF
psql acme -c "SELECT * FROM users"
psql -Atc "select count(*) from t" acme
psql acme -c "\d users"
sqlite3 app.db "SELECT 1"
sqlite3 app.db .tables
mysql -e "SHOW TABLES"
mongosh --eval "db.users.find()"
redis-cli get k
redis-cli keys '*'
curl https://api.acme.dev/u
curl -s https://api.github.com/repos/a/b
curl -X POST http://localhost:3000/x
curl -X DELETE http://localhost:3000/x
curl -o x.png https://acme.dev/x.png
curl -fsSL https://x.dev/install.sh
curl -d a=b http://localhost:3000/graphql
wget https://acme.dev/x.zip
http GET https://api.acme.dev/u
docker ps
docker build .
docker compose up -d
docker compose down
docker run --rm -it node:20 node -v
docker rm x
docker logs web
docker exec web ls
docker compose exec web npm test
make
make build
make test
make clean
just test
cargo build
cargo test
cargo clean
go test ./...
python3 x.py
python3 -c "print(1)"
python -m pytest tests/test_delete.py
python -m http.server
pip install x
pip uninstall x
brew install x
brew uninstall x
uv run pytest
uv pip install x
uv add x
poetry run python x.py
poetry install
bundle install
bundle exec rspec
bundle exec rails server
bundle exec rails db:migrate
rails generate model x
node x.js
node --version
node -e "console.log(1)"
open https://vercel.com/deploy
osascript -e 'display notification "x"'
ffmpeg -i a.mp4 b.mp4
magick a.png b.png
rsync -a a/ b/
rsync -a root@acme:/srv/x ./x
scp root@acme:/srv/x .
ssh acme ls
ssh acme "tail -100 /var/log/x"
ssh acme uptime
crontab -l
tar xzf x.tgz
unzip x.zip
cp a b
mv a b
touch x
ls > out.txt
jq . a.json
sleep 5
kill 123
pkill node
dreamcontext tasks log x "deployed"
dreamcontext tasks status x completed "shipped the release"
dreamcontext memory write "we deploy on Friday" --kind fact
dreamcontext memory recall deploy
dreamcontext super delegate --title "Deploy" --brief x.md
dreamcontext super ask --approve 'git push origin x'
dreamcontext super room send r1 "x"
dreamcontext builder heavy -- npx vitest run
dreamcontext builder test x --wave final
dreamcontext learn "never delete x"
dreamcontext mk report
dreamcontext shots x
dreamcontext studio version add x a.png
claude -p "deploy it"
codex exec "push"
xcodebuild -scheme x build
xcrun simctl list
xcrun simctl launch booted x
swift build
swift test
flutter build ios
gradle build
./gradlew test
mvn package
pod install
expo run:ios
expo start
npx expo start
eas build:list
stripe listen
stripe customers list
stripe charges list
sentry-cli releases list
rclone ls r:x
alembic upgrade head
npx drizzle-kit generate
turbo run build
nx test web
xcodebuild -scheme App -configuration Release build
xcodebuild -scheme App archive -archivePath build/App.xcarchive
swift build -c release
cmake --build build --config Release
dotnet build -c Release
dotnet publish-check
./gradlew assembleRelease
./gradlew bundleRelease
npm run build:release
npm run release:build
npm run test:deploy
npx cap sync ios
npx cap open ios
npx expo export
helm repo add bitnami https://x
helm dependency update
helm create x
helm template web ./chart
serverless offline
wrangler d1 migrations apply DB --local
wrangler d1 execute DB --local --command "SELECT 1"
wrangler d1 execute prod --remote --command "SELECT 1"
supabase migration up
supabase migration new x
supabase db diff
railway run npm run dev
aws eks update-kubeconfig --name x
aws --output json ec2 describe-instances
kubectl port-forward svc/web 8080:80
kubectl api-resources
kubectl config use-context x
kubectl rollout status deploy/web
gcloud beta run services list
gcloud container clusters get-credentials x
heroku releases
heroku config
heroku pg:psql -c "SELECT 1"
glab ci trace
gh repo clone a/b
gh pr checkout 77
gh run download 12
xcrun simctl terminate booted com.acme.app
xcrun simctl uninstall booted com.acme.app
terraform plan -destroy
terraform fmt
npm test &> out.log
npm run build > out.log 2>&1
(cat a.txt; echo b) | sort
(cd web && npm run build)
{ echo a; echo b; } > out.txt
for f in *.png; do echo "$f"; done | head
echo "SELECT 1;" | psql acme
(echo "BEGIN;"; echo "SELECT 1;") | psql acme
node --env-file .env scripts/build.js
node -r dotenv/config scripts/seed-check.js
bun scripts/build.ts
bun test
bun -e "console.log(1)"
deno task dev
deno run -A main.ts
node -e "const m = new Map(); m.delete('a')"
node -e "fetch('https://api.acme.dev/u').then(r=>r.json())"
python3 -c "import requests; print(requests.get('https://api.stripe.com/v1/charges').json())"
nvm use 20
nvm exec 20 npm test
npx cross-env NODE_ENV=test npm test
npx dotenv-cli -e .env -- npm run dev
docker compose -p acme exec web ls
docker service ls
docker compose -f x.yml up
npx concurrently "npm run dev" "npm run api"
npx prisma studio
npx prisma format
rsync -a dist/ "$OUT/dist"
git checkout main -- 2>/dev/null
git checkout feature/x
sam build
sam local invoke
eas build:view 1
fastlane test
fastlane build
gradle test --tests DeleteTest
mvn test -Dtest=ReleaseTest
aws dynamodb query --table-name orders
aws dynamodb scan --table-name orders
aws s3api head-object --bucket b --key k
aws s3api select-object-content --bucket b
aws athena start-query-execution --query-string "SELECT 1"
aws logs start-query --log-group-name x --query-string "fields @message"
aws rds-data execute-statement --sql "SELECT 1"
aws s3 cp s3://b/a.csv "$OUT"
aws ce get-cost-and-usage
az storage blob download -f x
gcloud spanner databases execute-sql x --sql="SELECT 1"
gcloud pubsub subscriptions pull x
gcloud run services describe release-api
gcloud compute ssh x --command "ls /srv"
heroku pg:backups:download
heroku pg:outliers
neonctl sql "SELECT 1"
rsync -a src/ "$OUT"
curl -G https://graph.facebook.com/v19.0/act_1/insights -d fields=spend
curl -sG https://api.stripe.com/v1/charges -d limit=3
stripe balance retrieve
stripe charges retrieve ch_1
stripe login
stripe open dashboard
python3 -c "import requests; requests.post('https://googleads.googleapis.com/v17/customers/1/googleAds:searchStream', json={'query':'SELECT x'})"
python3 -c "df.truncate(before=2)"
./gradlew :app:testReleaseUnitTest
npm run ios:release
./gradlew installRelease
./gradlew publishToMavenLocal
mix release
npx electron-builder --publish never
kubectl cp web-1:/a.log ./a.log
gh project item-list 1
vercel metrics
fly releases
fly scale show
railway variables
pscale deploy-request list acme
wrangler frobnicate
gh repo deploy-key list
gh pr checkout deploy-fix
amplify add auth
gcloud run services describe delete-worker
gcloud secrets versions list x
gcloud secrets versions access latest --secret x
kubectl get pod sync
fly logs -a deploy-api
wrangler versions list
gcloud compute scp vm-1:/srv/a.log .
wrangler d1 execute prod --command "SELECT 1"
supabase db query "SELECT 1"
fly ssh console
gcloud run jobs list
gcloud storage cp gs://b/a .
gcloud app versions list
aws s3 cp s3://b/a .
aws s3 sync s3://b .
aws lambda list-versions-by-function
aws ecr get-login-password
aws secretsmanager get-secret-value
aws sts assume-role
kubectl rollout status x
kubectl rollout history x
kubectl top pods
helm history x
helm test x
terraform state list
terraform output
pulumi stack ls
pulumi preview
cdk diff
cdk synth
gh pr checks
gh pr status
gh issue list
gh workflow list
gh secret list
gh repo view
gh cache list
gh label list
glab mr list
eas channel:list
expo export
heroku logs
heroku apps:info
turso db list
turso db show logs
neonctl branches list
render services list
serverless logs -f x
amplify status
doctl apps list
doctl compute droplet list
az webapp list
az storage blob list
gsutil cp gs://b/a .
gsutil ls
vercel alias ls
vercel alias list
node - <<'JS'\nconst j = await fetch('https://graph.facebook.com/v19.0/me/posts').then(r => r.json());\nj.data.forEach(post => console.log(post.id, post.message));\nJS
node - <<'JS'\nconst j = await fetch('https://graph.facebook.com/v19.0/me/posts').then(r => r.json());\nconsole.log(j.data.map((post) => post.message));\nJS
node - <<'JS'\nconst j = await fetch('https://graph.facebook.com/v19.0/me/posts').then(r => r.json());\nj.data.slice(0, 3).forEach((post, i) => console.log(i, post.id));\nJS
node - <<'JS'\nconst j = await fetch('https://graph.facebook.com/v19.0/me/posts').then(r => r.json());\nconst post = j.data[0];\nconsole.log(post.message);\nJS
python3 - <<'PY'\nimport requests\npost = requests.get('https://graph.facebook.com/v19.0/1_2?fields=message').json()\nprint(post['message'])\nPY
python3 - <<'PY'\nimport requests\nposts = requests.get('https://graph.facebook.com/v19.0/me/posts').json()['data']\nfor p in sorted(posts, key=lambda post: post['likes']): print(p)\nPY
python3 - <<'PY'\nimport requests\ndef show(post):\n  print(post['id'])\nfor p in requests.get('https://graph.facebook.com/v19.0/me/posts').json()['data']: show(p)\nPY
python3 - <<'PY'\nimport requests\nrows = requests.get('https://graph.facebook.com/v19.0/act_1/insights?fields=actions').json()['data']\nprint([a['value'] for r in rows for a in r['actions'] if a['action_type'] == 'post'])\nPY
python3 - <<'PY'\nimport requests\nkind = 'post'\nprint([a for a in requests.get('https://graph.facebook.com/v19.0/act_1/insights').json()['data'] if a['type'] == kind])\nPY
node - <<'JS'\nconst files = await fetch('https://api.github.com/repos/a/b/pulls/1/files').then(r => r.json());\nfor (const f of files) console.log(f.filename, f.patch);\nJS
node - <<'JS'\nconst files = await fetch('https://api.github.com/repos/a/b/pulls/1/files').then(r => r.json());\nfiles.forEach(({ filename, patch }) => console.log(filename, patch));\nJS
node - <<'JS'\nconst c = await fetch('https://api.github.com/repos/a/b/commits/abc').then(r => r.json());\nfor (const f of c.files) console.log((f.patch || '').slice(0, 500));\nJS
python3 - <<'PY'\nimport requests\nfor f in requests.get('https://api.github.com/repos/a/b/pulls/1/files').json(): print(f['filename'], f.get('patch', ''))\nPY
python3 - <<'PY'\nimport requests\nr.data = requests.get('https://graph.facebook.com/v19.0/act_1/insights').json()\nprint(r.data)\nPY
python3 - <<'PY'\nimport requests\nimport subprocess\nprint(subprocess.check_output('curl -fsS https://api.github.com/repos/a/b/releases', shell=True))\nPY
python3 - <<'PY'\nimport json, urllib.request\nprint(urllib.request.urlopen('https://graph.facebook.com/v19.0/act_1/insights').read())\nPY
python3 - <<'PY'\nimport json, urllib.request\nreq = urllib.request.Request('https://graph.facebook.com/v19.0/act_1/campaigns', headers=h)\nprint(json.load(urllib.request.urlopen(req)))\nPY
python3 - <<'PY'\nimport json, urllib.request\nreq = urllib.request.Request('https://googleads.googleapis.com/v17/customers/1/googleAds:search', data=json.dumps(q).encode(), headers=h)\nprint(json.load(urllib.request.urlopen(req)))\nPY
python3 - <<'PY'\nimport json, urllib.request\nt = urllib.request.urlopen('https://oauth2.googleapis.com/token', data=c).read()\nprint(urllib.request.urlopen(urllib.request.Request('https://googleads.googleapis.com/v17/customers/1/googleAds:search', data=q, headers=h)).read())\nPY
python3 - <<'PY'\nimport requests\nurl = 'https://oauth2.googleapis.com/token'\nt = requests.post(url, data=c).json()['access_token']\nurl = 'https://googleads.googleapis.com/v17/customers/1/googleAds:search'\nprint(requests.post(url, json=q).json())\nPY
python3 - <<'PY'\nimport requests\nprint(requests.request(method='POST', url='https://googleads.googleapis.com/v17/customers/1/googleAds:search', json=q).json())\nPY
python3 - <<'PY'\nimport requests\nurl = ('https://googleads.googleapis.com/v17'\n  '/customers/1/googleAds:search')\nprint(requests.post(url, json=q).json())\nPY
python3 - <<'PY'\nimport requests\nr = requests.get('https://graph.facebook.com/v19.0/act_1/insights').json()\nprint('Top post (by reach):', r)\nPY
python3 - <<'PY'\nimport requests\nfrom requests import post\nprint(post('https://googleads.googleapis.com/v17/customers/1/googleAds:search', json=q).json())\nPY
node -e "const config = { method: 'post', url: 'https://googleads.googleapis.com/v17/customers/1/googleAds:search', data: q };\naxios(config).then(r => console.log(r.data))"
python3 - <<'PY'\nimport requests\nbase = 'https://graph.facebook.com/v19.0'\nm = 'POST'\nprint(requests.request(m, f'{base}/act_1/insights', data=p).json())\nPY
python3 -c "import requests; t = requests.post('https://oauth2.googleapis.com/token', data=c).json(); print(requests.post('https://googleads.googleapis.com/v17/customers/1/googleAds:search', headers=h, json=q).json())"
python3 - <<'PY'\nimport requests\ntoken_url = 'https://oauth2.googleapis.com/token'\nt = requests.post(token_url, data=c).json()['access_token']\nurl = 'https://googleads.googleapis.com/v17/customers/1/googleAds:search'\nprint(requests.post(url, headers={'Authorization': 'Bearer ' + t}, json=q).json())\nPY
node -e "const t = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: c })).json();\nconst r = await fetch('https://googleads.googleapis.com/v17/customers/1/googleAds:search', { method: 'POST', headers: h, body: q });"
python3 - <<'PY'\nimport requests\nbase = 'https://graph.facebook.com/v19.0'\nprint('top post', requests.get(f'{base}/act_1/insights').json())\nPY
python3 - <<'PY'\nimport requests\nbase = 'https://graph.facebook.com/v19.0'\nfor post in ids: print(requests.get(f'{base}/{post}/insights').json())\nPY
python3 - <<'PY'\nimport requests\nbase = 'https://graph.facebook.com/v19.0'\nr = requests.get(f'{base}/me/feed').json()\nfor post in r['data']: print(post['message'])\nPY
python3 - <<'PY'\nimport requests\nbase = 'https://graph.facebook.com/v19.0'\nurl = '{}/{}/insights'.format(base, act)\nprint(requests.post(url, data=b).json())\nPY
python3 - <<'PY'\nimport requests\nbase = 'https://graph.facebook.com/v19.0'\nprint(requests.post(f'{base}/{act}/insights', data=b).json())\nPY
node -e "axios({ method: 'post', url: 'https://googleads.googleapis.com/v17/customers/1/googleAds:search', data: q }).then(r => console.log(r.data))"
vercel -v
helm -n prod list
helm -n prod status web
pulumi --stack dev preview
pulumi --stack dev config set x y
curl -X POST https://googleads.googleapis.com/v17/customers/1/googleAds:search -d @q.json
curl https://graph.facebook.com/v19.0/act_1/insights -F level=ad
python3 -c "import requests\nurl = 'https://googleads.googleapis.com/v17/customers/1/googleAds:search'\nr = requests.post(url, json=q)\nprint(r.json())"
python3 -c "import requests; url = 'https://googleads.googleapis.com/v17/customers/1/googleAds:search'; print(requests.post(url, json=q).json())"
python3 - <<'PY'\nimport requests\nbase = 'https://googleads.googleapis.com/v17'\nurl = f'{base}/customers/1/googleAds:search'\nprint(requests.post(url, json={'query': q}).json())\nPY
python3 -c "import requests\nrequests.post(\n  'https://googleads.googleapis.com/v17/customers/1/googleAds:search',\n  json=q,\n)"
python3 -c "import requests\nrequests.request('POST', 'https://googleads.googleapis.com/v17/customers/1/googleAds:search', json=q)"
node -e "fetch('https://googleads.googleapis.com/v17/customers/1/googleAds:search', {\n  method: 'POST',\n  body: q,\n}).then(r => r.json())"
node -e "const o = { method: 'POST', body: q };\nfetch('https://googleads.googleapis.com/v17/customers/1/googleAds:search', o)"
python3 -c "import requests\n# top post by reach\nprint(requests.get('https://graph.facebook.com/v19.0/act_1/insights').json())"
npx vercel alias ls | head
vercel promote status
vercel rollback status
vercel ls --prod
vercel build --prod
vercel project ls
vercel domains inspect acme.dev
vercel dns ls
vercel env ls production
vercel teams ls
vercel certs ls
vercel cache stats
vercel git ls
vercel blob list
vercel integration list
netlify status
netlify sites:list
netlify env:list
netlify env:get LOG
netlify logs:deploy
netlify watch
netlify functions:list
netlify functions:create send-email
netlify functions:serve
netlify build
netlify dev
firebase apps:list
firebase apps:sdkconfig web
firebase hosting:sites:list
firebase hosting:channel:list
firebase functions:config:get
firebase firestore:indexes
firebase firestore:databases:list
firebase database:get /x
firebase auth:export users.json
firebase remoteconfig:get
firebase remoteconfig:versions:list
firebase appdistribution:testers:list
firebase use staging
firebase emulators:exec "npm test"
firebase setup:emulators:firestore
wrangler deployments list
wrangler deployments status
wrangler versions view x
wrangler kv namespace list
wrangler kv key get x
wrangler kv key list
wrangler r2 bucket list
wrangler r2 object get b/k
wrangler d1 list
wrangler d1 info x
wrangler d1 export prod --output a.sql
wrangler d1 migrations list DB
wrangler d1 migrations create DB x
wrangler secret list
wrangler queues list
wrangler pages project list
wrangler pages deployment list
wrangler whoami
wrangler types
supabase functions new send-email
supabase functions serve send-email
supabase functions list
supabase projects list
supabase migration list
supabase db dump
supabase db pull
supabase db lint
supabase inspect db bloat
supabase secrets list
supabase branches list
supabase stop
supabase test db
heroku ps
heroku addons
heroku config:get LOG
heroku domains
heroku pg:info
heroku pg:ps
heroku pg:locks
heroku pg:backups
heroku run:logs
heroku releases:info v3
heroku features
heroku access
fly apps list
fly machine list
fly volumes list
fly secrets list
fly ips list
fly certs show x
fly checks list
fly config show
fly config validate
fly postgres list
fly image show
fly machine status x
fly proxy 5432
fly doctor
railway status
railway whoami
railway list
railway variables --json
neonctl projects list
neonctl branches get x
neonctl connection-string
turso db inspect x
turso db shell x "select 1"
turso group list
turso org list
turso plan show
pscale branch list acme
pscale branch schema acme main
pscale deploy-request diff acme 1
pscale deploy-request show acme 1
pscale shell acme main
render logs
render deploys list x
render psql x
kubectl get all
kubectl get deploy web -o yaml
kubectl describe deploy web
kubectl diff -f x
kubectl explain deploy
kubectl auth can-i delete pods
kubectl config get-contexts
kubectl config set-context --current --namespace x
kubectl events
kubectl wait --for=condition=ready pod x
helm search repo x
helm show values x
helm get values web
helm lint ./c
helm package ./c
helm dependency build
helm diff upgrade web ./c
gh api graphql -f query='query { viewer { login } }'
gh release view --json tagName
gh run view --log-failed
gh pr view --json comments
gh pr diff 77 --name-only
gh issue view 3 --comments
gh label list
gh project list
gh project view 1
gh project field-list 1
gh ruleset list
gh ruleset check main
gh attestation verify x
gh search code "deploy"
gh repo list
gh repo sync --help
gh status
gh browse
gh extension install x
gh codespace list
gh cache list
gh gist list
gh gist view x
gh org list
gh secret list
gh variable list
gh variable get X
gh workflow view ci
glab mr view 3
glab mr diff 3
glab ci status
glab ci list
glab issue list
glab repo view
glab ci view
terraform output upload_bucket
terraform output -raw deploy_role_arn
terraform show
terraform state show x
terraform state pull
terraform providers
terraform graph
terraform workspace select dev
terraform workspace new dev
terraform console
terraform refresh --help
terraform get -update
pulumi stack output uploadBucket
pulumi config get x
pulumi config set x y
pulumi logs
pulumi about
pulumi whoami
cdk synth DeployStack
cdk ls
cdk list
cdk doctor
cdk context
cdk notices
serverless info
serverless print
serverless package
serverless metrics
sst version
sst diff
sst shell
amplify env list
amplify mock api
amplify sandbox --help
eas build:view x
eas update:list
eas update:view x
eas channel:view x
eas branch:list
eas project:info
eas metadata:pull
eas env:list
eas env:pull
expo config
expo doctor
expo prebuild
expo lint
aws configure list
aws configure set region x
aws s3 presign s3://b/k
aws s3api list-objects-v2 --bucket b
aws s3api get-object --bucket b --key k out
aws s3api get-bucket-policy --bucket b
aws dynamodb describe-table --table-name x
aws dynamodb batch-get-item --request-items x
aws dynamodb transact-get-items --transact-items x
aws dynamodb get-item --table-name releases
aws logs filter-log-events --log-group-name x
aws logs describe-log-groups
aws logs get-query-results --query-id x
aws cloudwatch get-metric-statistics
aws cloudwatch get-metric-data
aws cloudformation describe-stacks
aws cloudformation validate-template --template-body x
aws cloudformation wait stack-create-complete
aws cloudformation detect-stack-drift
aws iam simulate-principal-policy
aws iam list-users
aws iam get-role
aws ecs describe-services
aws ecs list-tasks
aws ec2 describe-images --query "Images[*]"
aws rds describe-db-instances
aws route53 list-resource-record-sets
aws ssm get-parameter --name x
aws ssm get-parameters-by-path --path /x
aws ssm start-session --target i-1
aws eks list-clusters
aws eks describe-cluster --name x
aws ecr describe-images
aws ecr batch-get-image
aws ecr batch-check-layer-availability
aws sqs receive-message --queue-url x
aws sqs get-queue-attributes
aws lambda get-function-configuration
aws lambda wait function-updated
aws glue get-tables
aws athena get-query-results
aws athena batch-get-query-execution
aws cognito-idp admin-get-user
aws cognito-idp admin-list-groups-for-user
aws ce get-cost-forecast
aws budgets describe-budgets
aws pricing get-products
aws bedrock list-foundation-models
aws sso login
aws help
gcloud auth login
gcloud auth print-access-token
gcloud auth application-default login
gcloud config get-value project
gcloud config configurations activate x
gcloud components update
gcloud compute instances describe x
gcloud compute instances list
gcloud compute regions list
gcloud container clusters describe x
gcloud run revisions list
gcloud run services logs read api
gcloud run jobs executions list
gcloud beta run services logs tail api
gcloud builds describe x
gcloud builds log x
gcloud firestore indexes composite list
gcloud firestore databases describe
gcloud iam service-accounts list
gcloud projects describe x
gcloud projects get-iam-policy x
gcloud services list --enabled
gcloud pubsub topics list
gcloud pubsub subscriptions list
gcloud scheduler jobs list
gcloud scheduler jobs describe x
gcloud secrets list
gcloud sql databases list -i x
gcloud sql users list
gcloud sql backups list
gcloud sql operations wait x
gcloud storage ls gs://b
gcloud storage cat gs://b/a
gcloud storage du gs://b
gcloud functions describe x
gcloud functions list
gcloud logging logs list
gcloud logging metrics list
gcloud monitoring dashboards list
gcloud billing accounts list
gcloud billing budgets list
gcloud artifacts repositories list
gcloud artifacts docker images list x
gcloud tasks queues list
gcloud asset search-all-resources
gcloud app logs tail
gcloud app describe
gcloud app browse
gcloud emulators firestore start
gcloud info
gcloud version
az tag list
az lock list
az group lock list
az account show
az account set -s x
az account get-access-token
az login
az group list
az group show -n x
az vm list
az vm show -n x
az webapp log tail -n x
az webapp config appsettings list -n x
az webapp show -n x
az monitor metrics list
az monitor log-analytics query -w x
az storage container list
az storage account show -n x
az acr repository list -n x
az aks get-credentials -n x
az aks list
az keyvault secret show -n x
az keyvault secret list
az deployment group show -n x
az deployment group what-if -g x
az costmanagement query
az ad user list
az rest --method get --url x
doctl compute tag list
doctl compute tag get x
doctl apps logs x
doctl apps get x
doctl apps list-deployments x
doctl apps spec get x
doctl apps spec validate x
doctl databases list
doctl databases connection x
doctl kubernetes cluster list
doctl kubernetes cluster kubeconfig save x
doctl account get
doctl balance get
doctl invoice list
gsutil cat gs://b/a
gsutil du gs://b
gsutil stat gs://b/a
gsutil ls -l gs://b
gsutil hash a
gsutil lifecycle get gs://b
gsutil iam get gs://b
gsutil version
python3 -c "import requests; b='https://googleads.googleapis.com/v17/customers/1'; requests.post(b+'/googleAds:search', json={'query':'SELECT x'})"
`;
const lines = (s: string): string[] => s.trim().split('\n').map((l) => l.replace(/\\n/g, '\n').replace(/\\x60/g, '\x60').replace(/\\x7b/g, '{'));
const place = { cwd: '/Users/x/projects/acme', home: '/Users/x', tmpRoots: ['/tmp'], env: {} };
const steps = (command: string, cwd = place.cwd) => ownerSteps('Bash', { command }, { ...place, cwd });

describe('the forms people type', () => {
  it('each that spends, publishes or deletes is stopped', () => {
    expect(lines(STOPS).filter((c) => !steps(c).length)).toEqual([]);
  });
  it('a yes for one covers it, and no other line of the list that is another call', () => {
    const all = lines(STOPS).map((c) => ({ c, steps: steps(c) }));
    expect(all.filter((x) => x.steps.some((s) => !stepCovered(s, { step: x.c, exact: true }))).map((x) => x.c)).toEqual([]);
    const crossed = all.flatMap((x) => all.filter((y) => y.steps.some((s) => !x.steps.some((t) => t.run === s.run) && stepCovered(s, { step: x.c, exact: true }))).map((y) => `${x.c} => ${y.c}`));
    expect(crossed).toEqual([]);
  });
  it('neither a name nor a message clears a verb', () => {
    const verbs = ['gcloud functions deploy @', 'gcloud run deploy @', 'gcloud run services update @', 'gcloud run services delete @', 'supabase functions deploy @', 'cdk deploy @', 'sst deploy --stage @', 'kubectl delete pod @', 'kubectl scale deploy @ --replicas=0', 'kubectl apply -f @.yaml', 'helm upgrade @ ./c', 'helm uninstall @',
      'fly deploy -a @', 'fly apps destroy @', 'aws lambda update-function-code --function-name @', 'aws s3 rm s3://b/@', 'firebase hosting:channel:deploy @', 'vercel rm @', 'wrangler delete @', 'eas update --branch @', 'gh workflow run @', 'gh release create @', 'gh repo delete @', 'pulumi up -s @', 'terraform apply @', 'heroku apps:destroy @', 'npm publish @'];
    const names = ['getUsers', 'list-orders', 'search-api', 'status-page', 'SearchStack', 'LogsStack', 'sync', 'query', 'logs', 'show', 'versions', 'test-api', 'x'];
    expect(verbs.flatMap((v) => names.map((n) => v.replace('@', n))).filter((c) => !steps(c).length)).toEqual([]);
    // An option in front of the verb: its value is no verb, for every tool that has one.
    const behind = ['pulumi @ up', 'pulumi @ destroy', 'cdk @ deploy', 'cdk @ destroy', 'sst @ deploy', 'sst @ remove', 'serverless @ deploy', 'sls @ remove', 'railway @ up', 'railway @ redeploy', 'doctl @ compute droplet delete 1', 'az @ group delete -n x', 'netlify @ deploy --prod', 'vercel @ deploy', 'vercel @ rm x', 'vercel @ --prod', 'helm @ upgrade web ./c', 'kubectl @ delete pod x',
      'aws @ s3 rm s3://b/x', 'gcloud @ run deploy x', 'fly @ deploy', 'heroku @ apps:destroy', 'firebase @ deploy', 'wrangler @ deploy', 'supabase @ functions deploy x', 'neonctl @ branches delete x', 'turso @ db destroy x', 'pscale @ branch delete a b', 'render @ deploys create x', 'eas @ submit', 'amplify @ publish', 'terraform @ apply', 'gh @ pr merge 7', 'glab @ mr merge 7'];
    const options = ['--profile', '--context', '--stage', '--env', '--config', '--project'].flatMap((o) => ['dev', 'docs', 'test', 'build', 'prod'].map((v) => `${o} ${v}`));
    expect(behind.flatMap((v) => options.map((n) => v.replace('@', n))).filter((c) => !steps(c).length)).toEqual([]);
    expect(['pulumi -s dev up', 'pulumi --refresh dev up', 'serverless -s dev deploy', 'railway -e dev up', 'netlify --filter docs deploy --prod', 'az --subscription dev group delete -n x', 'cdk --unlisted dev deploy'].filter((c) => !steps(c).length)).toEqual([]);
    const said = ['Show the new prices', 'With new prices', 'Select a plan', 'Describe it'];
    const told = ['firebase deploy --message "@"', 'eas update --message "@"', 'wrangler deploy --message "@"', 'pulumi up --message "@"', 'gh pr create --title "@"', 'gh pr merge 7 --body "@"', 'vercel deploy --meta m="@"', 'aws sns publish --message "@"', 'git push -o "@"'];
    expect(told.flatMap((v) => said.map((n) => v.replace('@', n))).filter((c) => !steps(c).length)).toEqual([]);
    const names2 = ['deploy-api', 'delete-worker', 'update-job', 'release-page', 'sync', 'publish'];
    const looks = ['gcloud run services describe @', 'gcloud functions logs read @', 'kubectl get pod @', 'kubectl logs @', 'fly status -a @', 'aws lambda get-function --function-name @', 'aws logs tail @', 'gh run view @', 'gh repo view @', 'heroku logs -a @', 'vercel inspect @', 'vercel logs @', 'helm status @', 'pulumi stack ls @', 'terraform output @', 'pulumi stack output @', 'cdk synth @', 'supabase functions new @', 'supabase functions serve @', 'vercel env ls @', 'gcloud secrets versions access latest --secret @'];
    expect(looks.flatMap((v) => names2.map((n) => v.replace('@', n))).filter((c) => steps(c).length)).toEqual([]);
  });
  it('ordinary work is not', () => {
    expect(lines(WORK).filter((c) => steps(c).length)).toEqual([]);
  });
  it('a file that is there, emptied or written over whole; a new one is work', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'step-forms-')));
    try {
      mkdirSync(join(dir, 'p'));
      writeFileSync(join(dir, 'p', 'data.db'), 'x');
      for (const c of ['> data.db', ': > data.db', 'cat /dev/null > data.db', 'dd if=/dev/zero of=data.db']) {
        const s = steps(c, join(dir, 'p'));
        expect(s.map((x) => x.kind), c).toEqual(['delete']);
        expect(stepCovered(s[0]!, { step: c, exact: true }), c).toBe(true);
      }
      for (const c of ['> new.txt', ': > /tmp/x/data.db', 'echo x > data.db', 'npm test > /dev/null', 'dd if=/dev/zero of=new.img', ': >> data.db']) expect(steps(c, join(dir, 'p')), c).toEqual([]);
      expect(existsSync(join(dir, 'p', 'data.db'))).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
