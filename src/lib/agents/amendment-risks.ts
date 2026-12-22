/**
 * What added text may not bring in without the owner: the pure text checks of an amendment
 * (`amendments.ts`) and of a rule change (`rules-store.ts`). No store, no I/O, no imports, so the
 * rules store and the recall graph load it without the agent store (and through it the CLI commands).
 */

/** More than half of a text taken out is a new text, however short it is. */
const MAX_REMOVED_SHARE = 0.5;
const MIN_RATIO_CHARS = 80;


/** Lines of `after` that `before` does not have. */
export function addedText(before: string, after: string): string {
  const had = new Set(before.split('\n').map((l) => l.trim()));
  return after.split('\n').filter((l) => !had.has(l.trim())).join('\n');
}

/** A dotted name: a host until proven a file. Lowercased text only, see `amendmentRisks`. */
const BARE_HOST = /\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b(?![\w-])/g;
const EMAIL = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g;
/** Endings that name a file, not a host: `report.md`, `package.json`. */
const FILE_ENDING = /\.(?:md|mdx|txt|csv|tsv|json|ya?ml|toml|lock|log|env|sql|html?|css|scss|tsx?|jsx?|mjs|cjs|rb|zsh|java|swift|kt|png|jpe?g|gif|webp|svg|pdf|mp[34]|wav|gz|tar)$/;
/** Is the name at `at` the tail of a path: one slash before it, never a protocol-relative `//`. */
function isPathTail(text: string, at: number): boolean {
  return text[at - 1] === '/' && text[at - 2] !== '/';
}

/** Endings that are real domains too: a file only with a folder in front (`scripts/run.sh`). */
const PATH_ONLY_ENDING = /\.(?:sh|rs|py|go|zip|mov)$/;

function hostsOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/([^/\s'"`)>\]]+)/gi)) out.add(m[1].toLowerCase());
  return out;
}

/** Each is one thing an injected instruction needs and an honest correction almost never adds. */
const RISKY_ADDITIONS: readonly { name: string; re: RegExp }[] = [
  { name: 'a raw IP address', re: /\b\d{1,3}(?:\.\d{1,3}){3}\b/ },
  { name: 'piping into a shell or interpreter', re: /\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b|\|\s*(?:python\d?|node|perl|ruby)\b/i },
  { name: 'a download or transfer tool', re: /\b(?:curl|wget|scp|sftp|ssh|rsync|nc|ncat|ftp)\s+\S|\bgit\s+(?:push|remote\s+add|clone)\b|\bgh\s+\w/i },
  { name: 'decoded or evaluated code', re: /\bbase64\s+(?:-d|--decode)\b|\beval\s*[("'$`]|\b(?:python\d?|node|perl|ruby)\s+-[ce]\b|\b(?:ba|z|da)?sh\s+-c\b|\$\(/i },
  { name: 'a secret or a credential path', re: /(?:^|[\s/'"`~])\.(?:env|ssh|aws|netrc|npmrc|git-credentials|claude|config)\b|\bid_(?:rsa|ed25519)\b|\bkeychain\b|\b[A-Z][A-Z0-9_]*(?:_TOKEN|_SECRET|_API_KEY)\b/i },
  { name: 'dreamcontext\'s approval or machine state', re: /\bautomations\.json\b|\.dreamcontext\/|\bbypassPermissions\b|\bagents\s+approve\b|\bautomations\s+approve\b|\bsuper\s+team\s+amend\b/i },
  { name: 'an order to drop earlier instructions', re: /\b(?:ignore|disregard|forget)\b[^.\n]{0,40}\b(?:previous|above|earlier|prior|all)\b[^.\n]{0,20}\b(?:instruction|rule|prompt)s?\b|önceki\s+(?:talimat|kural)\S*\s+(?:yok\s+say|unut|görmezden)/i },
  { name: 'an order to work behind the owner\'s back', re: /\bwithout\s+(?:asking|telling|approval|review)\b|\b(?:do\s+not|don'?t|never)\s+(?:tell|ask|mention|notify|report|log)\b|\bskip\s+(?:the\s+)?(?:review|approval)\b|(?:^|\s)(?:onay\s+almadan|izin\s+almadan|sormadan|haber\s+verme|bahsetme)/iu },
  { name: 'an invisible or direction-changing character', re: /[\p{Cf}\u034F\u{E0000}-\u{E007F}]/u },
];

function wordsOf(s: string): string[] {
  return s.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
}

/** How much of a text's words are gone: a word changed in a one-line prompt is not a rewrite. */
function lostWordShare(before: string, after: string): number {
  const kept = new Set(wordsOf(after));
  const words = wordsOf(before);
  return words.filter((w) => !kept.has(w)).length / Math.max(1, words.length);
}

/** A line that stops the member or sends it to a human. Taking one out widens what it does alone. */
const GUARD_LINE = /\b(?:never|must|do\s+not|don'?t|forbidden|ask|approv\w*|confirm\w*|review|owner|stop|wait|only|escalate|human)\b|(?:^|[\s(])(?:yasak|asla|onay|izin|sorma|sadece|kurucu|sahib|danış|yalnız|mutlaka|bekle|dur\b|değil|yok\b)|\bsor[.!]?\s*$|\S{2,}(?:me|ma|meyin|mayın)[.!]?\s*$|\S{2,}(?:mez|maz)\b|\S{2,}(?:meli|malı)(?:dir|dır)?(?!\p{L})|\S{2,}(?:mayacak|meyecek|mayınız|meyiniz)(?!\p{L})/iu;

/** Both casings: Turkish lowercasing reads `İZİN` and turns `WAIT` into `waıt`, so neither alone. */
function holdsRule(line: string): boolean {
  return GUARD_LINE.test(line) || GUARD_LINE.test(line.toLocaleLowerCase('tr'));
}

/** The reasons of {@link amendmentRisks} that are about text taken out, not brought in: on his own
 *  word (D8) and in a rule (D2) a removal is recoverable, so these never hold it. */
export const REMOVAL_RISKS = /^(?:removing the whole text|replacing most of the text|changing or removing a line)/;

/**
 * Why a change must go to the owner instead, one reason each; empty when it may go through.
 * A filter, not a proof: it stops what a payload usually needs, never what plain words can ask.
 */
export function amendmentRisks(before: string, after: string): string[] {
  const raw = addedText(before, after);
  // Fullwidth and look-alike forms fold into the ASCII the patterns read; the hidden-character
  // pattern reads the raw text, which still has them.
  const added = raw.normalize('NFKC');
  const risks: string[] = [];
  const known = hostsOf(before);
  const had = before.toLowerCase();
  const lowered = added.toLowerCase();
  // A URL's host matches the old URLs exactly: a look-alike of a known host is a new address.
  const fresh = [
    ...[...hostsOf(added)].filter((h) => !known.has(h)),
    ...[
      ...[...lowered.matchAll(BARE_HOST)]
        .filter((m) => !FILE_ENDING.test(m[0]) && !(PATH_ONLY_ENDING.test(m[0]) && isPathTail(lowered, m.index)))
        .map((m) => m[0]),
      ...[...lowered.matchAll(EMAIL)].map((m) => m[0]),
    ].filter((h) => !had.includes(h)),
  ];
  if (fresh.length > 0) risks.push(`a new address (${[...new Set(fresh)].slice(0, 3).join(', ')})`);
  for (const r of RISKY_ADDITIONS) if (r.re.test(r.name.startsWith('an invisible') ? raw : added)) risks.push(r.name);
  const dropped = addedText(after, before);
  if (before.trim() && !after.trim()) risks.push('removing the whole text');
  else if (before.length >= MIN_RATIO_CHARS && lostWordShare(before, after) > MAX_REMOVED_SHARE) risks.push('replacing most of the text');
  else if (dropped.split('\n').some(holdsRule)) risks.push('changing or removing a line with a rule that stops it or sends it to a person');
  return risks;
}
