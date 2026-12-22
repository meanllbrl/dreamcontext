import { Command } from 'commander';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ensureContextRoot } from '../../lib/context-path.js';
import { checkReport } from '../../lib/report/check.js';
import { writeNewReport } from '../../lib/report/template.js';
import { callPanel } from './present.js';
import { windowEnv } from './window.js';

/**
 * `dreamcontext report …`: the page an agent puts in front of the owner (owner 2026-12-22). `new`
 * writes it from the one template; `check` runs the look the app takes before it opens a page.
 *
 * The project is the one of the chat this runs in, asked of the app itself: a child working in
 * another repo's worktree still writes its report where the stage can open it.
 */

/** The brain folder of the chat's own project; with no window (or an older app), the current one.
 *  `note`: a chat whose app did not name its project, so the page may be one its stage cannot open. */
export async function reportContextRoot(env: NodeJS.ProcessEnv = process.env): Promise<{ root: string; note?: string }> {
  const inChat = !!windowEnv(env);
  if (inChat) {
    const r = await callPanel('root', {}, env);
    const at = (r.body.result as { contextRoot?: unknown } | undefined)?.contextRoot;
    if (r.status === 200 && typeof at === 'string' && existsSync(at)) return { root: at };
  }
  const root = ensureContextRoot();
  return inChat ? { root, note: `the app did not say which project this chat is in, so the current folder's was used (${dirname(root)}); the app opens only pages of the chat's own project` } : { root };
}

function fail(message: string, error: string): void {
  process.stderr.write(`${JSON.stringify({ ok: false, error, message }, null, 2)}\n`);
  process.exitCode = 1;
}

export function registerReportCommand(program: Command): void {
  const r = program
    .command('report')
    .description('The page you show the owner (a result, a finding, a plan): start it from the one template, check it before it opens');

  r.command('new <topic>')
    .description('Write a new report page (_dream_context/tmp/super/<topic>.html) from the template, every part filled with a sample and a note on when to drop it; then fill it and open it')
    .requiredOption('--title <claim>', 'The report\'s one claim, as a sentence in the reader\'s language')
    .action(async (topic: string, o: { title: string }) => {
      const { root, note } = await reportContextRoot();
      const made = writeNewReport(root, topic, o.title);
      if (!made.ok) { fail(made.message, made.error); return; }
      process.stdout.write(`${JSON.stringify({ ok: true, page: made.rel, file: made.path, next: `fill it, then \`dreamcontext super open web ${made.rel} --title "<name>"\` (a normal chat: \`dreamcontext present ${made.rel}\`); the app checks it before it opens`, ...(note ? { note } : {}) }, null, 2)}\n`);
    });

  r.command('check <file>')
    .description('Check a page the way the app does before it opens it for the owner: the template, codes and tables in the main part, and the drawn page at phone and panel width. Exit 1 when something is to be fixed')
    .option('--json', 'The whole answer as JSON')
    .action(async (file: string, o: { json?: boolean }) => {
      const { root: contextRoot } = await reportContextRoot();
      const project = dirname(contextRoot);
      const path = (isAbsolute(file) ? [file] : [join(project, file), resolve(file)]).find((p) => existsSync(p));
      if (!path) { fail(`no file ${file} in ${basename(project)} or here`, 'unknown_file'); return; }
      let html: string;
      let rel: string;
      try {
        html = readFileSync(path, 'utf-8');
        rel = relative(realpathSync(project), realpathSync(path)).split(sep).join('/');
      } catch (err) { fail(err instanceof Error ? err.message : String(err), 'unreadable'); return; }
      const { checkDepsFor } = await import('../../server/report-gate.js');
      const started = Date.now();
      const res = await checkReport(html, file, rel.startsWith('..') ? {} : checkDepsFor(contextRoot, rel));
      const ms = Date.now() - started;
      if (!res.ok) process.exitCode = 1;
      if (o.json) { process.stdout.write(`${JSON.stringify({ ...res, ms }, null, 2)}\n`); return; }
      const lines = [
        res.ok ? `Ready: ${file} (${ms} ms${res.rendered ? '' : ', text only'})` : `Not ready: ${file}`,
        ...res.blocking.map((f) => `- ${f.code}: ${f.where}\n  ${f.fix}`),
        ...res.notes.map((n) => `  note: ${n}`),
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
    });
}
