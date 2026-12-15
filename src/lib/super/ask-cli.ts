import { readFileSync } from 'node:fs';

/**
 * `dreamcontext super ask`'s body, built from its argv (pure but for reading `@file` / `-`).
 *
 * Three ways in, one shape out: the question in AskUserQuestion's own input shape, which the
 * chat draws with the same card a normal agent's question gets.
 *   --json '<AskUserQuestion input>' | --json @file | --json -  (stdin)
 *   "<question>" with --title --description --header --multi --option "label::description"…
 *   "<question>" --options "a|b"   (the old form: sent exactly as before)
 */
export interface AskCliOpts {
  options?: string;
  json?: string;
  title?: string;
  description?: string;
  header?: string;
  multi?: boolean;
  option?: string[];
  /** `--show <cards…>` (an array), or `--no-show` (false). */
  show?: string[] | false;
  /** `--body <markdown|@file|->`: what the answer is about, drawn inside the card. */
  body?: string;
}

/** `--body`'s text: inline, `@file`, or `-` (stdin). */
function readBodyArg(arg: string, readStdin: () => string): string {
  return arg === '-' ? readStdin() : arg.startsWith('@') ? readFileSync(arg.slice(1), 'utf-8') : arg;
}

/**
 * The picture flags a question takes (`super ask`, `super queue ask`; task a-picture-question…):
 * `--show <cards…>` names the cards the stage presents with it, `--no-show` turns that off.
 * Combines with `--json`.
 */
export function showBody(show: string[] | false | undefined): Record<string, unknown> {
  if (show === false) return { noShow: true };
  return Array.isArray(show) && show.length ? { show } : {};
}

/** Commander's collector for a repeatable `--option`. */
export function collectOption(value: string, prev: string[] = []): string[] {
  return [...prev, value];
}

function readJsonArg(arg: string, readStdin: () => string): unknown {
  const src = arg === '-' ? readStdin() : arg.startsWith('@') ? readFileSync(arg.slice(1), 'utf-8') : arg;
  try {
    return JSON.parse(src);
  } catch (err) {
    throw new Error(`--json is not valid JSON: ${(err as Error).message}`);
  }
}

export function buildAskBody(
  text: string | undefined,
  o: AskCliOpts,
  readStdin: () => string = () => readFileSync(0, 'utf-8'),
): Record<string, unknown> {
  if (o.json !== undefined) {
    if (text || o.options || o.title || o.description || o.header || o.multi || o.option?.length) {
      throw new Error('--json carries the whole question: give no text or other flags with it');
    }
    if (o.json === '-' && o.body === '-') throw new Error('--json - and --body - cannot both read stdin');
    const ask = readJsonArg(o.json, readStdin);
    const body = o.body !== undefined ? readBodyArg(o.body, readStdin) : undefined;
    return { ask: body !== undefined && ask && typeof ask === 'object' && !Array.isArray(ask) ? { ...(ask as Record<string, unknown>), body } : ask, ...showBody(o.show) };
  }
  if (!text) throw new Error('write the question, or give it whole with --json');
  const body = o.body !== undefined ? readBodyArg(o.body, readStdin) : undefined;
  const rich = body !== undefined || o.title !== undefined || o.description !== undefined || o.header !== undefined || o.multi || (o.option?.length ?? 0) > 0;
  if (!rich) return { text, ...(o.options ? { options: o.options.split('|').map((x) => x.trim()) } : {}), ...showBody(o.show) };
  if (o.options && o.option?.length) throw new Error('use --option (repeatable) or --options "a|b", not both');
  const labels = o.option?.length
    ? o.option.map((raw) => {
      const at = raw.indexOf('::');
      return at < 0 ? { label: raw.trim() } : { label: raw.slice(0, at).trim(), description: raw.slice(at + 2).trim() };
    })
    : (o.options ? o.options.split('|').map((x) => ({ label: x.trim() })) : []);
  return {
    ask: {
      ...(o.title ? { title: o.title } : {}),
      ...(body !== undefined ? { body } : {}),
      questions: [{
        question: text,
        ...(o.header ? { header: o.header } : {}),
        ...(o.description ? { description: o.description } : {}),
        ...(o.multi ? { multiSelect: true } : {}),
        options: labels,
      }],
    },
    ...showBody(o.show),
  };
}
