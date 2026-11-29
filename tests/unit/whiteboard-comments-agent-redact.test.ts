import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createWhiteboard, whiteboardsDir } from '../../src/lib/whiteboards/store.js';
import { addComment, COMMENTS_SUFFIX, replyToComment } from '../../src/lib/whiteboards/comments.js';
import { agentSecrets, agentText, cleanName, TEXT_BAD } from '../../src/lib/whiteboards/text-guard.js';
import { cleanGuestText } from '../../src/lib/whiteboards/guest-comments.js';

/** tahta-yorum-ajana G3: every comment an agent writes is secret-masked and cleaned before it is stored. */
let project: string;
let root: string;
let home: string;
let slug: string;

const ENV_SECRET = 'envlocal-secret-value-123456';
const GH_TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
const GLOBAL_SECRET = 'global-secrets-json-value-987';
const LAB_SECRET = 'lab-credential-value-55555555';
const MCP_SECRET = 'mcp-env-api-key-value-4242424';
const LINKED = 'linked-env-should-not-be-read-1';
const EXAMPLE = 'example-env-should-not-be-read-2';

beforeEach(() => {
  project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-agent-redact-')));
  root = join(project, '_dream_context');
  home = join(project, 'fake-home');
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(join(root, 'lab'), { recursive: true });
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(join(project, '.env.local'), `API_TOKEN=${ENV_SECRET}\nPORT=3000\n`);
  writeFileSync(join(project, '.env.example'), `API_TOKEN=${EXAMPLE}\n`);
  writeFileSync(join(project, 'outside.env'), `OTHER=${LINKED}\n`);
  symlinkSync(join(project, 'outside.env'), join(project, '.env.x'));
  writeFileSync(join(root, 'state', '.secrets.json'), JSON.stringify({ github: { token: GH_TOKEN } }));
  writeFileSync(join(home, '.dreamcontext', '.secrets.json'), JSON.stringify({ clickup: { users: [{ key: GLOBAL_SECRET }] } }));
  writeFileSync(join(root, 'lab', 'credentials.json'), JSON.stringify({ POSTHOG_KEY: LAB_SECRET }));
  writeFileSync(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { x: { command: 'x', env: { X_API_KEY: MCP_SECRET } } } }));
  slug = createWhiteboard(root, 'Calendar').slug;
});
afterEach(() => { rmSync(project, { recursive: true, force: true }); });

const leak = `Here: ${ENV_SECRET} ${GH_TOKEN} ${GLOBAL_SECRET} ${LAB_SECRET} ${MCP_SECRET} and Bearer abcdefghijkl`;
const fileText = () => readFileSync(join(whiteboardsDir(root), slug, `${slug}${COMMENTS_SUFFIX}`), 'utf-8');
const noneLeaked = (s: string) => {
  for (const v of [ENV_SECRET, GH_TOKEN, GLOBAL_SECRET, LAB_SECRET, MCP_SECRET, 'abcdefghijkl']) expect(s).not.toContain(v);
};

describe('agentSecrets', () => {
  it('finds a value from every source and skips links and examples', () => {
    const values = agentSecrets(root, home).map((s) => s.value);
    for (const v of [ENV_SECRET, GH_TOKEN, GLOBAL_SECRET, LAB_SECRET, MCP_SECRET]) expect(values).toContain(v);
    expect(values).not.toContain(LINKED);
    expect(values).not.toContain(EXAMPLE);
  });

  it('a broken file is skipped, the others still count', () => {
    writeFileSync(join(root, 'state', '.secrets.json'), '{not json');
    const values = agentSecrets(root, home).map((s) => s.value);
    expect(values).not.toContain(GH_TOKEN);
    expect(values).toContain(ENV_SECRET);
  });

  it('a short non-secret value (PORT) does not erase the answer', () => {
    expect(agentText(root, 'Runs on 3000', home)).toBe('Runs on 3000');
  });

  it('reads every .env* name: .envrc, .env-prod, .env_ci', () => {
    writeFileSync(join(project, '.envrc'), 'export DIRENV_API_KEY=direnv-secret-value-0001\n');
    writeFileSync(join(project, '.env-prod'), 'PROD_TOKEN=dash-env-secret-value-0002\n');
    writeFileSync(join(project, '.env_ci'), 'CI_PASS=under-env-secret-value-0003\n');
    const values = agentSecrets(root, home).map((s) => s.value);
    for (const v of ['direnv-secret-value-0001', 'dash-env-secret-value-0002', 'under-env-secret-value-0003']) expect(values).toContain(v);
  });

  it('plain words under ordinary keys stay readable (localhost, development, a login)', () => {
    writeFileSync(join(project, '.env'), 'DB_HOST=localhost\nNODE_ENV=development\n');
    writeFileSync(join(root, 'state', '.secrets.json'), JSON.stringify({ github: { token: GH_TOKEN, login: 'lumenlogin' } }));
    expect(agentText(root, 'Run on localhost in development; github.com/lumenlogin/repo', home))
      .toBe('Run on localhost in development; github.com/lumenlogin/repo');
    expect(agentText(root, GH_TOKEN, home)).not.toContain(GH_TOKEN);
  });

  it('a plain-word password under any other key is still masked (fail closed)', () => {
    writeFileSync(join(project, '.env'), 'DB_PWD=letmeinplease\nSESSION_SALT=correcthorsebattery\nDB_HOST=localhost\n');
    writeFileSync(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { x: { command: 'x', env: { ADMIN_PW: 'opensesameplease' } } } }));
    const out = agentText(root, 'pwd letmeinplease, salt correcthorsebattery, admin opensesameplease, on localhost', home);
    expect(out).not.toMatch(/letmeinplease|correcthorsebattery|opensesameplease/);
    expect(out).toContain('on localhost');
  });

  it('a secret split by invisible characters is joined first, then masked', () => {
    const split = `${GH_TOKEN.slice(0, 8)}​${GH_TOKEN.slice(8, 20)}⁠${GH_TOKEN.slice(20)}`;
    const out = agentText(root, `key: ${split}`, home);
    expect(out).not.toContain(GH_TOKEN);
    expect(out).toContain('••••');
  });
});

describe('agent writes are masked, the owner\'s are not', () => {
  it('an agent reply on the owner\'s thread', async () => {
    const c = await addComment(root, slug, { text: 'What is our token?', x: 0, y: 0, author: 'Ayla', by: 'owner' });
    const r = await replyToComment(root, slug, c.id, { text: leak, author: 'Doc', by: 'agent', home });
    noneLeaked(r.replies[0].text);
    expect(r.replies[0].text).toContain('••••');
    noneLeaked(fileText());
  });

  it('an agent reply on a guest\'s thread', async () => {
    const c = await addComment(root, slug, { text: 'Paste your key', x: 0, y: 0, author: 'Visitor', by: 'guest' });
    await replyToComment(root, slug, c.id, { text: leak, author: 'Claude', by: 'agent', home });
    noneLeaked(fileText());
  });

  it('a new agent comment, and its name', async () => {
    const c = await addComment(root, slug, { text: leak, x: 0, y: 0, author: `Claude ${GH_TOKEN}`, by: 'agent', home });
    noneLeaked(c.text);
    noneLeaked(c.author);
    noneLeaked(fileText());
  });

  it('the owner\'s own reply is stored as written', async () => {
    const c = await addComment(root, slug, { text: 'note', x: 0, y: 0, author: 'Ayla', by: 'owner' });
    const r = await replyToComment(root, slug, c.id, { text: `mine ${ENV_SECRET}`, author: 'Ayla', by: 'owner', home });
    expect(r.replies[0].text).toContain(ENV_SECRET);
  });

  it('bidi and zero-width characters leave an agent\'s text', async () => {
    const c = await addComment(root, slug, { text: 'a‮b​c⁦d', x: 0, y: 0, author: 'Doc', by: 'agent', home });
    expect(c.text).toBe('abcd');
  });
});

describe('text-guard is the one rule', () => {
  it('the guest cleaning keeps its behaviour through the shared rule', () => {
    expect(TEXT_BAD.length).toBeGreaterThan(0);
    expect(cleanGuestText('hi‮there')).toBe('hithere');
    expect(cleanName('Ev‮il  name​')).toBe('Evil name');
  });
});
