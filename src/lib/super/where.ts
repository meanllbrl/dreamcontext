/**
 * Where a job's result really is (task super-bir-isin-sonucunu…, K1): the owner's target for a job
 * (`delegate --target`, `team ask --target`) and the place its finished reply says it reached.
 *
 * Field 15-18 Dec (a paywall job, 346 chats): the owner asked "is it done, is it live?" 26 times.
 * A child said "I checked", the event said `done`, the Super said "the prices are right", and the
 * owner found a difference on a phone. Nothing recorded WHERE the result stood. Every job now ends
 * on one status line pair the server reads, and a job short of its target is never told as done.
 *
 * Pure: no disk, no registry. The status lines are the job's own text (data): only the two words
 * the server needs are kept, server-cut.
 */

/** Where a result can be, in order: a draft, on a test or staging place, live, seen on the device. */
export const WHERE_TARGETS = ['draft', 'test', 'live', 'device'] as const;
export type WhereTarget = typeof WHERE_TARGETS[number];
/** A finished reply's place: one of the targets, or `unknown` when it carried no status line. */
export type WhereAt = WhereTarget | 'unknown';

export const isWhereTarget = (v: unknown): v is WhereTarget => typeof v === 'string' && (WHERE_TARGETS as readonly string[]).includes(v);

/** The longest `unchecked` the server keeps (one line, its own words cut). */
export const MAX_UNCHECKED = 160;

/** The two lines every job's last reply ends on (the brief tells it; the parser reads them). */
export const WHERE_LINE_HELP = '`Where: draft | test | live | device` (device = seen on the real phone or Mac) and `Unchecked: <what you did not look at, or none>`';

/** Words a reply may use for each place (English and Turkish, as children and members write). */
const PLACE_WORDS: ReadonlyArray<[RegExp, WhereTarget]> = [
  [/^(?:device|phone|seen on (?:the )?(?:device|phone|mac)|telefon(?:da)?(?: görüldü)?|cihaz(?:da)?(?: görüldü)?)\b/i, 'device'],
  [/^(?:live|prod(?:uction)?|canl[ıi](?:da)?|yay[ıi]nda)\b/i, 'live'],
  [/^(?:test|staging|preview|testte|stagingde|önizleme)\b/i, 'test'],
  [/^(?:draft|local|branch|taslak(?:ta)?|yerel(?:de)?)\b/i, 'draft'],
];

const WHERE_HEAD = /^[\s>*_`-]*(?:where|nerede)[\s*_`]*:[\s*_`]*(.+)$/i;
const UNCHECKED_HEAD = /^[\s>*_`-]*(?:unchecked|not checked|bak[ıi]lmad[ıi])[\s*_`]*:[\s*_`]*(.*)$/i;

export interface Where { at: WhereAt; unchecked?: string }

/**
 * The status lines of a job's finished reply: the LAST `Where:` line names the place (its first
 * word that is a place: `Where: test (staging)`), the last `Unchecked:` line what was not looked
 * at (`none` and the like keep nothing). No `Where:` line, or a word that is no place: `unknown`.
 */
export function parseWhere(text: unknown): Where {
  if (typeof text !== 'string' || !text) return { at: 'unknown' };
  let at: WhereAt = 'unknown';
  let unchecked: string | undefined;
  for (const line of text.split('\n')) {
    const w = WHERE_HEAD.exec(line);
    if (w) {
      const word = w[1].replace(/[*_`]/g, '').trim();
      at = PLACE_WORDS.find(([re]) => re.test(word))?.[1] ?? 'unknown';
      continue;
    }
    const u = UNCHECKED_HEAD.exec(line);
    if (u) {
      // eslint-disable-next-line no-control-regex
      const flat = u[1].replace(/[*_`]/g, '').replace(/[\u0000-\u001f\u007f"=<>]/g, ' ').replace(/\s+/g, ' ').trim();
      unchecked = !flat || /^(?:none|nothing|-|yok|hiçbir şey|hepsine bakıldı)\.?$/i.test(flat) ? undefined
        : flat.length > MAX_UNCHECKED ? `${flat.slice(0, MAX_UNCHECKED - 1).trimEnd()}…` : flat;
    }
  }
  return { at, ...(unchecked ? { unchecked } : {}) };
}

/** Did a result at `at` reach `target`? An unknown place never did. */
export function reached(target: WhereTarget, at: WhereAt): boolean {
  if (at === 'unknown') return false;
  return WHERE_TARGETS.indexOf(at) >= WHERE_TARGETS.indexOf(target);
}

/** The event line's fields: ` target=<t> at=<a> unchecked="<…>"` (only what is known). */
export function whereFields(target: WhereTarget | undefined, w: Where | null | undefined): string {
  if (!target && (!w || w.at === 'unknown')) return '';
  return `${target ? ` target=${target}` : ''} at=${w?.at ?? 'unknown'}${w?.unchecked ? ` unchecked="${w.unchecked}"` : ''}`;
}

/** The closing rule every job's brief carries (a child's first prompt, a member's request). */
export function whereBriefLine(target: WhereTarget | undefined): string {
  return `${target ? `Target: ${target} (the owner wants the result ${TARGET_WORDS[target]}). ` : ''}`
    + `End your final reply with two lines: ${WHERE_LINE_HELP}. "Done" means it is at its target`
    + `${target ? '' : ' (the place your brief asks for)'}; short of it, say what is left and who takes that step. `
    + 'A check you did not run yourself on that place (a price on one store, one country, the real phone) goes under Unchecked, never under done.';
}

const TARGET_WORDS: Record<WhereTarget, string> = {
  draft: 'as a draft (a branch, a local build, a file)',
  test: 'on a test or staging place',
  live: 'live, where users get it',
  device: 'seen on the real phone or Mac',
};
