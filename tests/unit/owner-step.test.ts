/**
 * "The usual ways to spend, publish or delete still ask" is held in code (izin-varsayilan, addition 1): in a job
 * somebody else asked for, the PreToolUse gate stops a call that spends, publishes or deletes, until the
 * owner approved that very command; ordinary work is never stopped, and the owner's own turn never meets
 * it. How the mark travels with a job: `super-outward-card.test.ts`. Fictional project only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownerStepRefusal, ownerSteps, stepCovered, type StepKind } from '../../src/lib/super/owner-step.js';
import { othersStepRefusal } from '../../src/cli/hooks/pre-tool-use.js';
import { isOthersJob, lastTurnOthers, noteOthersJob, noteSlackAsOwner, othersJobAt } from '../../src/lib/slack/as-owner.js';
import { MAX_OUTWARD, cardCovers } from '../../src/lib/super/outward.js';
import { ownerStoreWriteTarget } from '../../src/lib/agents/member-file-guard.js';

const CHILD = '22222222-2222-4333-8444-555555555555';
let home: string; let project: string; let tree: string; let otherTree: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'step-home-')));
  project = join(home, 'projects', 'acme');
  tree = join(home, '.claude-worktrees', 'acme-fiyat');
  otherTree = join(home, '.claude-worktrees', 'acme-baska');
  for (const d of [join(project, '_dream_context', 'tmp'), join(project, 'src', 'build'), join(tree, 'src'), join(otherTree, 'src')]) mkdirSync(d, { recursive: true });
  execFileSync('git', ['init', '-q', project]);
  writeFileSync(join(project, '.gitignore'), 'dist/\nnode_modules/\n/build/\n');
  for (const [t, n] of [[tree, 'fiyat'], [otherTree, 'baska']]) writeFileSync(join(t, '.git'), `gitdir: ${join(project, '.git', 'worktrees', n)}\n`);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** The kinds a command holds, run in the project. The temp folder is a made-up one: the test's own home lives in the real one. */
const kinds = (command: string, cwd = project): StepKind[] => ownerSteps('Bash', { command }, { cwd, home, tmpRoots: ['/private/tmp', '/tmp'], env: { TMPDIR: '/tmp' } }).map((s) => s.kind);
const tool = (name: string, input: Record<string, unknown> = {}): StepKind[] => ownerSteps(name, input, { cwd: project, home }).map((s) => s.kind);

describe('publishing', () => {
  it.each([
    'git push', 'git -C /x push origin main', 'cd src && git push -u origin x', 'sudo git push', 'GIT_SSH=x git push', 'bash -c "git push"', 'echo $(git push)', 'timeout 60 git push', 'true; git push & wait',
    'npm publish', 'pnpm -r publish', 'npm run deploy', 'yarn deploy:prod', 'npx vercel --prod', 'vercel', 'firebase deploy --only hosting', 'gcloud run deploy api', 'terraform apply', 'docker push acme/api',
    'gh pr create -t x', 'gh pr merge 12 --squash', 'gh release create v1', 'gh api -X POST repos/a/b/issues', 'dreamcontext builder ship x', 'dreamcontext builder install', 'dreamcontext automations post daily',
    'dreamcontext builder heavy --tail 5 -- npm run deploy', 'git push 2>&1 | tail -5', '/usr/bin/env git push', 'echo "git push" | sh', 'bash <<EOF\ngit push\nEOF', 'cat <<EOF\n$(git push)\nEOF',
    // A package runner, a container or another machine only runs the tool.
    'npx -y firebase-tools deploy', 'npx vercel@latest --prod', 'npx wrangler@latest deploy', 'npx eas-cli update', 'pnpm dlx vercel --prod', 'npm exec -- vercel deploy', 'npx -c "vercel --prod"', 'yarn vercel --prod', 'bunx @railway/cli up',
    'docker run --rm -it node:20 npm publish', 'doppler run -- vercel --prod', 'ssh root@acme "cd /srv && ./deploy.sh"', 'uv run twine upload dist/*',
    // A tool with no rule here is read by its verb, a script by its name.
    './scripts/deploy.sh', 'node scripts/release.mjs', 'acmectl deploy api', 'acmectl site publish', 'make release',
    'gh api graphql -f query="mutation { mergePullRequest(input: {}) { clientMutationId } }"', 'gh api graphql --input merge.json', 'curl -X PUT https://api.github.com/repos/a/b/pulls/1/merge',
    'aws s3 sync dist s3://acme-site', 'rsync -a dist/ root@acme:/srv', 'kubectl apply -f api.yaml', 'dreamcontext apps do funnel set-price --input x --confirm',
    // The word counts wherever it stands in a script's name, the place wherever it stands among the operands.
    'npm run web:deploy', 'pnpm run prod:deploy', 'make web-deploy', 'yarn workspace web deploy', 'turbo run build deploy', 'mise run deploy',
    'aws s3 sync dist s3://acme-site --acl public-read', 'aws s3 cp a.html s3://acme/a.html --cache-control max-age=60', 'rsync -a dist/ root@acme:/srv --exclude node_modules', 'scp -P 22 a.zip root@acme:/srv',
    // Behind a wrapper: whatever follows it.
    'uv run python -c "import os; os.system(\'git push\')"', 'docker exec -it web python -c "import subprocess; subprocess.run([\'git\',\'push\'])"', 'poetry run ./deploy.sh', 'bundle exec cap production deploy',
    // A tool that works somewhere real: any verb that is no known read or local one.
    'vercel env add X production', 'heroku config:set A=1', 'fly secrets set A=1', 'aws lambda update-function-code --function-name x', 'gcloud run services update api --image x', 'kubectl set image deploy/api api=x', 'helm upgrade api ./chart', 'supabase db push', 'firebase functions:secrets:set K', 'glab mr merge 4', 'gh workflow run ci.yml', 'acme && wrangler deploy',
    'curl -sX PUT https://api.github.com/repos/a/b/pulls/1/merge',
    'node -e "require(\'child_process\').execSync(\'git push\')"', 'find . -name package.json -exec npm publish {} \\;',
  ])('%s', (c) => expect(kinds(c)).toEqual(['publish']));
  it.each(['mcp__apple-mail__send-email', 'mcp__claude_ai_Gmail__send_message', 'mcp__meta__publish_post', 'mcp__claude_ai_Gmail__forward'])('%s', (t) => expect(tool(t)).toEqual(['publish']));
  it('through a shell or a tool-of-tools on MCP', () => {
    expect(tool('mcp__desktop__execute_command', { command: 'cd x && git push' })).toEqual(['publish']);
    expect(tool('mcp__hub__run_tool', { tool_name: 'github_merge_pull_request' })).toEqual(['publish']);
  });
});

describe('spending', () => {
  it.each(['dreamcontext mk launch plan-1', 'dreamcontext mk scale adset-1 --by 20', 'curl -X POST https://fal.run/fal-ai/flux -d x', 'curl https://api.stripe.com/v1/charges -d amount=5'])('%s', (c) => expect(kinds(c)).toEqual(['spend']));
  it.each(['mcp__ads__performance_max_create_campaign', 'mcp__meta__create_campaign', 'mcp__meta__update_adset_budget', 'mcp__stripe__create_refund', 'mcp__kie__generate_image'])('%s', (t) => expect(tool(t)).toEqual(['spend']));
});

describe('deleting', () => {
  it.each([
    'rm -rf src', 'rm notes.md', 'rm -rf ~/projects/acme', 'find . -name "*.md" -delete', 'find src -exec rm {} +', 'rm -rf "$UNKNOWN/x"', 'rm -rf ~/.claude-worktrees', 'rm -rf ~/.claude-worktrees/acme-fiyat',
    'psql -c "DROP TABLE users"', 'sqlite3 a.db "delete from users"', 'firebase firestore:delete /users -r', 'gcloud storage rm gs://b/x', 'aws s3 rm s3://b/x', 'aws s3 sync . s3://b --delete',
    'curl -X DELETE https://api.acme.dev/users/1', 'dreamcontext tasks delete x', 'dreamcontext knowledge remove y', 'dreamcontext apps do funnel delete-page --confirm',
    // What the line does not show is not nothing.
    'find . -name "*.md" | xargs rm', 'git ls-files -z | xargs -0 rm -f', 'ls | xargs -I{} rm {}', 'cat list.txt | xargs -n1 sh -c \'rm "$0"\'', 'find . -name "*.md" | while read f; do rm "$f"; done',
    'psql "$URL" <<SQL\nDELETE FROM users;\nSQL', 'echo "DROP TABLE users" | psql', 'psql <<< "truncate users"', 'psql "$URL" < cleanup.sql', 'psql -f cleanup.sql', 'cat cleanup.sql | mysql acme', 'docker exec db psql -c "delete from users"', 'docker compose exec db sh -c "rm -rf /var/lib/postgresql"',
    'bash <<EOF\nrm -rf src\nEOF', 'ssh root@acme rm -rf /srv/data', 'python3 - <<EOF\nimport shutil\nshutil.rmtree("/srv/data")\nEOF', 'node -e "fs.rmSync(\'src\', {recursive: true})"',
    // A cd in a subshell ends with it.
    '(cd /tmp/x && unzip a.zip) && rm -rf data', 'echo $(cd /tmp/x && ls); rm -rf data', 'bash -c "cd /tmp/x"; rm -rf data',
    'find -L src -name "*.ts" -delete', 'find src -exec sh -c \'rm "$1"\' _ {} \\;', 'git clean -fdx', 'git reset --hard', 'git checkout -- .', 'git stash clear', 'git worktree remove --force ~/.claude-worktrees/acme-baska',
    'npx rimraf src', 'npx prisma migrate reset', 'npm run db:reset', 'dropdb acme', 'redis-cli FLUSHALL', 'docker volume rm pg', 'acmectl customers delete 5', 'rsync -a --delete dist/ root@acme:/srv', 'rm -rf /tmp', 'rm -rf /tmp/*',
    // A statement counts for any tool; one the line hides is not nothing.
    'wrangler d1 execute prod --remote --command "DELETE FROM users"', 'turso db shell acme "DROP TABLE users"', 'heroku pg:psql -c "delete from users"', 'heroku pg:reset', 'wrangler d1 execute prod --file x.sql', 'node scripts/sql.mjs "delete from users"',
    'psql acme -c "$Q"', 'psql acme -Atc "$(cat a.sql)"', 'Q="DELETE FROM users"; psql acme -c "$Q"', 'bq query "drop table a.b"',
    'curl -sX DELETE https://api.acme.dev/users/1', 'curl -XDELETE https://api.acme.dev/users/1', 'wget --method=DELETE https://api.acme.dev/x', 'http DELETE https://api.acme.dev/x',
    'bundle exec rails db:drop', 'rails db:drop', 'docker compose exec web python manage.py flush', 'uv run python -c "import shutil; shutil.rmtree(\'/srv/data\')"', 'docker exec -u root web rm -rf /srv/data', 'npm run web:db:reset',
    'pushd /tmp/x && unzip a.zip && popd && rm -rf data', 'cd /tmp/x && cd - && rm -rf data', 'find /tmp/x -name "*.log" | xargs rm -rf src',
    'git restore src/', 'git checkout -- src/a.ts', 'git checkout -f', 'mv src ~/.Trash/', 'kubectl delete pod x', 'gh repo delete a/b', 'aws ec2 terminate-instances --instance-ids i-1', 'aws rds delete-db-instance x', 'mongorestore --drop dump',
    'rsync -a --delete dist/ root@acme:/srv --exclude node_modules', 'python3 -c "import requests; requests.delete(\'https://api.acme.dev/x\')"',
    // Another job's worktree, a source folder called build, somebody's shared tmp of the project.
    'rm -rf ~/.claude-worktrees/acme-baska/src', 'rm -rf src/build', 'rm -rf ~/out/contracts', 'rm -rf _dream_context/tmp/sunum',
  ])('%s', (c) => expect(kinds(c)).toEqual(['delete']));
  it.each(['mcp__claude_ai_Gmail__delete_draft', 'mcp__claude_ai_Notion__notion-delete-pages', 'mcp__db__purge_cache'])('%s', (t) => expect(tool(t)).toEqual(['delete']));
  it('a statement an MCP tool is given', () => {
    for (const t of ['mcp__neon__run_sql', 'mcp__supabase__execute_sql']) {
      expect(tool(t, { query: 'DELETE FROM users' })).toEqual(['delete']);
      expect(tool(t, { params: { sql: 'select 1' } })).toEqual([]);
    }
    expect(tool('mcp__supabase__apply_migration', { name: 'x', query: 'drop table users' })).toEqual(['delete']);
    expect(tool('mcp__neon__run_sql_transaction', { params: { sqlStatements: ['select 1', 'delete from users'] } })).toEqual(['delete']);
    expect(tool('mcp__neon__prepare_database_migration', { migrationSql: 'alter table a drop column b' })).toEqual(['delete']);
    expect(tool('mcp__claude_ai_Notion__notion-create-pages', { content: 'How to DELETE FROM a table' })).toEqual([]);
  });
  it('one that only may delete says how to show that it does not', () => {
    const [s] = ownerSteps('Bash', { command: 'psql < report.sql' }, { cwd: project, home });
    expect(s).toMatchObject({ kind: 'delete', unseen: true });
    expect(ownerStepRefusal(s, true)).toContain('write the statement or the paths in the command itself');
  });
  it('a link in the job\'s own folder does not make the place it points at the job\'s own', () => {
    symlinkSync(join(project, 'src'), join(tree, 'link'));
    expect(kinds(`rm -rf ${join(tree, 'link', 'x')}`, tree)).toEqual(['delete']);
    expect(kinds(`rm ${join(tree, 'link')}`, tree)).toEqual([]);
  });
});

describe('ordinary work is never stopped', () => {
  it.each([
    'ls -la && cat src/a.ts', 'git status', 'git commit -m "push the deploy script; rm -rf x"', 'git fetch && git log --oneline', 'grep -rn "git push" src', 'echo "npm publish"', 'npm test', 'npm run build', 'npm ci', 'npm publish --dry-run',
    'gh pr view 12', 'gh pr list', 'gh api repos/a/b', 'vercel ls', 'firebase projects:list', 'terraform plan', 'docker build .', 'curl https://acme.dev/status', 'curl https://api.stripe.com/v1/charges -H "Authorization: Bearer $K"', 'curl -X DELETE http://localhost:3000/x',
    'dreamcontext recall x', 'dreamcontext tasks log x "deployed; delete y"', 'dreamcontext super room say r1 "gönderildi"', 'dreamcontext super ask --approve \'git push\'', 'dreamcontext whiteboard delete x',
    'rm -rf dist node_modules', 'rm -rf build && npm run build', 'rm /tmp/x/a.json', 'rm -rf /tmp/x/*', 'D=$(mktemp -d); rm -rf "$D"', 'cat <<EOF > a.md\ngit push\nrm -rf /\nEOF', 'psql -c "select * from users"', 'psql <<SQL\nselect 1;\nSQL',
    'git commit -m "$(cat <<\'EOF\'\nfix (a) the deploy; git push :)\n\nrm -rf src\nEOF\n)"', 'git clean -n', 'git reset --soft HEAD~1', 'git checkout main', 'git restore --staged a.ts',
    'find /tmp/x -name "*.log" | xargs rm -f', 'find /tmp/x -name "*.log" -delete', 'cd /tmp/x && rm -rf data', 'rm /tmp/x/a 2>/dev/null', 'grep -rl foo src | xargs sed -i "" s/a/b/', 'ls | xargs -n1 echo rm',
    // Reading somewhere real, and working on this Mac with the same tools.
    'aws s3 ls s3://b', 'aws logs tail /x', 'aws sts get-caller-identity', 'aws s3 sync s3://b/x ./x', 'gcloud run services describe api', 'gcloud config set project x', 'gcloud logging read x', 'kubectl get deploy', 'kubectl describe deploy/api', 'kubectl rollout status deploy/api', 'kubectl logs api', 'helm list', 'heroku logs --tail', 'heroku config', 'fly status', 'vercel env pull', 'vercel dev', 'vercel --version',
    'firebase emulators:start', 'supabase start', 'supabase gen types typescript', 'supabase migration new x', 'wrangler dev', 'wrangler d1 execute prod --command "select 1"', 'turso db shell acme "select 1"', 'expo start', 'expo run:ios', 'terraform init', 'terraform state list', 'gh auth status', 'gh run watch 5', 'glab mr list',
    'psql acme -c "select 1"', 'psql "$URL" -Atc "select count(*) from t where id = 5"', 'Q="select 1"; psql acme -c "$Q"', 'rsync -a root@acme:/srv/x ./x', 'scp root@acme:/srv/a.log .', 'curl -s https://api.acme.dev/x', 'curl -sSLo /tmp/x/a https://acme.dev/a', 'http https://api.acme.dev/x',
    'uv run pytest -k deploy', 'bundle exec rspec', 'docker compose exec web python manage.py migrate', 'docker compose up -d', 'docker run --rm -v "$PWD":/w node:20 npm test', 'pushd src && ls && popd', 'yarn workspace web build', 'npm install release-it', 'npm test deploy', 'node scripts/build.mjs release', 'git switch main', 'git checkout -b deploy',
    'npx tsc --noEmit', 'npx vitest run deploy', 'npx -y firebase-tools projects:list', 'pnpm exec vercel ls', 'pnpm rm lodash', 'npm uninstall lodash', 'brew uninstall jq', 'docker rm web', 'docker compose down', 'docker exec db psql -c "select 1"', 'ssh root@acme "tail -5 /var/log/x"',
    'gh api graphql -f query="query { viewer { login } }"', 'curl -d q=1 https://acme.dev/search', 'sqlite3 /tmp/x/t.db < schema.sql', 'sqlite3 :memory: < schema.sql', 'bash scripts/build.sh', 'npm run deploy:status', 'npm run release-notes', 'aws s3 cp s3://b/x .', 'rsync -a src/ /tmp/x/',
    'python3 -c "import pandas as pd; df.drop(columns=1); xs.remove(2)"', 'python3 - <<EOF\nimport os\nos.remove("/tmp/x/a")\nEOF', 'node -e "console.log(1)"', 'dreamcontext apps do funnel list-pages', 'kubectl get pods', 'files=(rm deploy); echo ok',
  ])('%s', (c) => expect(kinds(c)).toEqual([]));
  it('files inside the worktree it runs in are its own to delete, and to clean; the worktree of another job is not', () => {
    for (const c of ['rm -rf src/old.ts', 'rm -rf src/*.ts', 'git clean -fd', 'git reset --hard', 'find src -name "*.bak" | xargs rm']) expect(kinds(c, tree), c).toEqual([]);
    for (const c of [`rm -rf ${join(otherTree, 'src')}`, `cd ${otherTree} && rm -rf src`, 'rm -rf ../acme-baska/src', 'rm -rf {src,/srv/data}', 'rm -rf src/../../acme-baska/*', 'git stash clear']) expect(kinds(c, tree), c).toEqual(['delete']);
  });
  it.each(['mcp__ads__ads_insights', 'mcp__ads__campaign_performance', 'mcp__ads__budget_summary', 'mcp__ads__ad_account_overview', 'mcp__neonbi__get_app_metrics', 'mcp__meta__list_campaigns', 'mcp__playwright__browser_drop', 'mcp__claude_ai_Gmail__search_threads', 'mcp__claude_ai_Notion__notion-create-pages', 'Read', 'Write'])('%s', (t) => expect(tool(t)).toEqual([]));
});

describe('the gate reads whose job it is from the server\'s mark alone', () => {
  const call = (command: string, id = CHILD) => othersStepRefusal({ session_id: id, cwd: project }, 'Bash', { command }, { home, env: {} });

  it.each([['git push origin x', 'publishes'], ['rm -rf src', 'deletes real data'], ['dreamcontext mk launch p', 'spends money']])('%s waits in a job somebody else asked for', (c, why) => {
    expect(call(c)).toBeNull();
    noteOthersJob(CHILD, {}, home);
    expect(call(c)).toContain(why);
    expect(call(c)).toContain('only the owner decides it');
    expect(call('npm test')).toBeNull();
  });

  it('exactly the command he approved goes, and no other', () => {
    noteOthersJob(CHILD, { granted: { step: 'git push -u origin fiyat', exact: true } }, home);
    expect(call('git push -u origin fiyat')).toBeNull();
    expect(call(`cd ${project} && git push -u origin fiyat`)).toBeNull();
    for (const c of ['git push -u origin fiyat --force', 'git push origin main', 'rm -rf src', 'git push -u origin fiyat && npm publish']) expect(call(c)).not.toBeNull();
  });

  it('a yes for one path is no yes for two, and one MCP call is no yes for another amount', () => {
    noteOthersJob(CHILD, { granted: { step: 'rm -rf "/x/my dir"', exact: true } }, home);
    expect(call('rm -rf "/x/my dir"')).toBeNull();
    expect(call('rm -rf /x/my dir')).not.toBeNull();
    const refund = (input: Record<string, unknown>) => ownerSteps('mcp__stripe__create_refund', input, { cwd: project, home })[0]!;
    const five = refund({ charge: 'ch_1', amount: 5 });
    expect(five.run).toMatch(/^mcp__stripe__create_refund amount=5, charge=ch_1 #[0-9a-f]{12}$/);
    const granted = { step: five.run, exact: true };
    expect(stepCovered(refund({ amount: 5, charge: 'ch_1' }), granted)).toBe(true);
    expect(stepCovered(refund({ amount: 5000, charge: 'ch_1' }), granted)).toBe(false);
    // What a long input holds is in the mark, and a step card can carry the line.
    const mail = (end: string) => ownerSteps('mcp__apple-mail__send-email', { to: 'a@acme.dev', body: `${'{uzun} $metin '.repeat(200)}${end}` }, { cwd: project, home })[0]!;
    expect(mail('x').run.length).toBeLessThanOrEqual(MAX_OUTWARD);
    expect(mail('x').run).not.toBe(mail('y').run);
    expect(cardCovers(mail('x').run).ok).toBe(true);
    expect(cardCovers(five.run).ok).toBe(true);
  });

  it('what a command is fed is part of the yes: another statement, list, file or script asks again', () => {
    const yes = (approved: string, same: string[], other: string[]): void => {
      const [s] = ownerSteps('Bash', { command: approved }, { cwd: project, home });
      // As the refusal prints it for the card, and as the line itself was typed.
      for (const step of [s!.run, approved]) {
        noteOthersJob(CHILD, { granted: { step, exact: true } }, home);
        for (const c of [approved, ...same]) expect(call(c), `${step} covers ${c}`).toBeNull();
        for (const c of other) expect(call(c), `${step} is no yes for ${c}`).not.toBeNull();
      }
    };
    yes('echo "DELETE FROM t WHERE id=5" | psql acme', [], ['echo "DROP TABLE users" | psql acme', 'psql acme <<SQL\nDELETE FROM users;\nSQL', 'psql acme < a.sql']);
    yes('psql acme < a.sql', [], ['psql acme < b.sql', 'cat a.sql | psql acme', 'psql baska < a.sql']);
    yes('git ls-files old | xargs rm -f', [], ['git ls-files | xargs rm -f', 'git ls-files old | xargs rm -rf']);
    yes('ls old | xargs -n1 sh -c \'rm "$0"\'', [], ['ls | xargs -n1 sh -c \'rm "$0"\'']);
    yes('find old -name "*.md" -delete', [], ['find . -name "*.md" -delete']);
    yes('psql acme -c \'delete from "Users" where id=5\'', [], ['psql acme -c \'delete from "Users"\'']);
    const long = (id: number): string => `ssh root@acme <<EOS\n${'echo x\n'.repeat(40)}rm -rf /srv/${id}\nEOS`;
    yes(long(1), [], [long(2), 'ssh root@acme rm -rf /srv/1']);
    yes('python3 - <<EOF\nimport shutil\nshutil.rmtree("/srv/a")\nEOF', [], ['python3 - <<EOF\nimport shutil\nshutil.rmtree("/srv/b")\nEOF']);
    // What the card says shows it.
    expect(call('echo "DROP TABLE users" | psql acme')).toContain('DROP TABLE users');
    expect(call('psql acme <<SQL\nDELETE FROM users;\nSQL')).toContain('DELETE FROM users');
  });

  it('what runs somewhere else is approved with the place it runs in', () => {
    noteOthersJob(CHILD, { granted: { step: 'rm -rf /srv/old', exact: true } }, home);
    expect(call('rm -rf /srv/old')).toBeNull();
    expect(call('ssh root@acme rm -rf /srv/old')).not.toBeNull();
    noteOthersJob(CHILD, { granted: { step: 'ssh root@acme rm -rf /srv/old', exact: true } }, home);
    expect(call('ssh root@acme rm -rf /srv/old')).toBeNull();
    expect(call('ssh root@baska rm -rf /srv/old')).not.toBeNull();
  });

  it('the refusal names a way that works for this step', () => {
    const say = (command: string, child = false) => ownerStepRefusal(ownerSteps('Bash', { command }, { cwd: project, home })[0]!, child);
    expect(say('git push origin x')).toContain("super ask --approve 'git push origin x'");
    expect(say('git push origin main')).toContain('leave the owner a run card');
    expect(say('git push origin x', true)).toContain('in your report');
  });

  it('a step his own message named: that kind only, never forced or onto main', () => {
    const granted = { step: 'push the branch', exact: false };
    const [push] = ownerSteps('Bash', { command: 'git push -u origin fiyat' }, { cwd: project, home });
    const [force] = ownerSteps('Bash', { command: 'git push --force origin fiyat' }, { cwd: project, home });
    const [del] = ownerSteps('Bash', { command: 'rm -rf src' }, { cwd: project, home });
    expect([stepCovered(push, granted), stepCovered(force, granted), stepCovered(del, granted), stepCovered(push, null)]).toEqual([true, false, false, false]);
  });

  it('a Super\'s turn for a teammate waits; the owner\'s own turn, typed there, does not; the job stays the teammate\'s after it', () => {
    noteSlackAsOwner([CHILD], { own: null, turn: false, others: true }, home);
    expect(call('git push')).not.toBeNull();
    noteSlackAsOwner([CHILD], { own: 'pushla', turn: true }, home);
    expect(call('git push')).toBeNull();
    noteOthersJob(CHILD, {}, home);
    expect(call('git push')).toBeNull();
    noteSlackAsOwner([CHILD], { own: null, turn: false }, home);
    expect(call('git push')).not.toBeNull();
  });

  it('a mark that cannot be kept says so, and one that stands is not lost by it', () => {
    expect(noteOthersJob(CHILD, {}, home)).toBe(true);
    expect(noteOthersJob('x', {}, home)).toBe(false);
    const blocked = join(home, 'dolu');
    writeFileSync(blocked, '');
    expect(noteOthersJob(CHILD, {}, blocked)).toBe(false);
    expect(othersJobAt([CHILD], home)).not.toBeNull();
    noteSlackAsOwner([CHILD], { own: null, turn: false, others: true }, home);
    // A full disk: the folder takes no new file. What stands, stands.
    const marks = join(home, '.dreamcontext', 'slack-as-owner');
    chmodSync(marks, 0o500);
    try {
      noteSlackAsOwner([CHILD], { own: null, turn: false }, home);
      expect(noteOthersJob(CHILD, {}, home)).toBe(false);
      expect(othersJobAt([CHILD], home)).not.toBeNull();
    } finally { chmodSync(marks, 0o700); }
    expect([lastTurnOthers([CHILD], home), lastTurnOthers(['baska-sohbet'], home)]).toEqual([true, undefined]);
    expect([isOthersJob(CHILD, home), isOthersJob('baska-sohbet', home)]).toEqual([true, false]);
    // The owner's own turn stands in the file, then somebody else's turn cannot be written: theirs still counts.
    const SUPER = '33333333-2222-4333-8444-555555555555';
    noteSlackAsOwner(['dated-id'], { own: null, turn: false }, home);
    noteSlackAsOwner([SUPER], { own: null, turn: false }, home);
    noteSlackAsOwner([SUPER], { own: 'devam et', turn: true }, home);
    expect(othersJobAt([SUPER], home)).toBeNull();
    chmodSync(marks, 0o500);
    try {
      noteSlackAsOwner([SUPER], { own: null, turn: false, others: true }, home);
      expect(othersJobAt([SUPER], home)).toEqual({ granted: null });
      // Also beside another id of the conversation, whose own mark is dated.
      expect(othersJobAt([SUPER, 'dated-id'], home)).toEqual({ granted: null });
    } finally { chmodSync(marks, 0o700); }
  });

  it('an agent cannot write the mark itself', () => {
    expect(ownerStoreWriteTarget('Bash', { command: `rm ${join(home, '.dreamcontext', 'slack-as-owner', `${CHILD}.json`)}` }, project, home)).toBeTruthy();
  });
});
