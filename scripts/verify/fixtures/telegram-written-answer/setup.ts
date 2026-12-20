/**
 * Scratch state for scripts/verify/written-answer-telegram.mjs, run with tsx under the FAKE HOME:
 * main's Super on with a recorded session and one hub-written Telegram binding (main's bot) for
 * one owner. Imports the repo under test (argv[2]). Prints `{ mainSession }` as JSON.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [, , repo, project] = process.argv;
const from = (p: string) => import(pathToFileURL(join(repo, p)).href);
const root = join(project, '_dream_context');
const home = process.env.HOME!;

const { emptySuperState } = await from('src/lib/super/types.ts');
const { SUPER_STATE_REL } = await from('src/lib/super/store.ts');
const { writeBinding, scopeOfContextRoot } = await from('src/lib/telegram/config.ts');

const mainSession = '11111111-2222-4333-8444-555555555555';
writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: mainSession, enabled: true }));
const scope = scopeOfContextRoot(root);
const owner = { chatId: 777, userId: 777, boundAt: new Date().toISOString() };
writeBinding(scope, 'super', { token: '111111:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', botId: 111111, botUsername: 'acme_super_bot', ...owner }, home);
process.stdout.write(`${JSON.stringify({ mainSession })}\n`);
