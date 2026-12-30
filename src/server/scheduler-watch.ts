import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { defaultNotify } from '../lib/automations/runner.js';
import { checkScheduler, newWatchMemory, WATCH_EVERY_MS, type Outage } from '../lib/automations/scheduler-watch.js';
import { appendPostEntry } from '../lib/automations/threads.js';
import { both } from '../lib/telegram/both.js';
import type { RoomLang } from '../lib/telegram/room-lines.js';
import { resolvePostChannel } from '../lib/threads/channels.js';
import { notifyPriorityPost } from '../lib/threads/notify.js';
import { formatRef } from '../lib/threads/ref.js';
import { SUPER_POST_AUTHOR } from '../lib/threads/ref-shape.js';
import { listVaults } from '../lib/vaults.js';
import { ownerLangOf } from './rooms/owner-lang.js';

/** Where the news lands when the owner keeps such a channel; without one it shows in All. */
const TEAM_CHANNEL = 'teams';

const LINES = both({
  tr: {
    title: 'Rutinler durmuştu, yeniden çalışıyor',
    stopped: (a: string, b: string) => `Zamanlayıcı ${a} ile ${b} arasında çalışmadı. Yeniden başlattım.`,
    none: 'Kaçan iş yok.',
    lost: '**Hiç çalışmayanlar:**',
    late: '**Geç kalanlar, şimdi çalışıyor:**',
    times: (n: number) => (n === 1 ? '' : `: ${n} kez`),
    project: (p: string, n: number) => `- ${p}: **${n}** rutin`,
    stuckTitle: 'Rutinler çalışmıyor',
    stuck: (a: string) => `Zamanlayıcı ${a} saatinden beri duruyor. İki kez yeniden başlattım, olmadı. Saatte bir denemeye devam ediyorum.`,
  },
  en: {
    title: 'Routines had stopped and are running again',
    stopped: (a: string, b: string) => `The scheduler did not run between ${a} and ${b}. I started it again.`,
    none: 'Nothing was missed.',
    lost: '**Never ran:**',
    late: '**Late, running now:**',
    times: (n: number) => (n === 1 ? '' : `: ${n} times`),
    project: (p: string, n: number) => `- ${p}: **${n}** routines`,
    stuckTitle: 'Routines are not running',
    stuck: (a: string) => `The scheduler has been down since ${a}. I started it twice and it did not come up. I keep trying every hour.`,
  },
});

const when = (iso: string, lang: RoomLang): string =>
  new Date(iso).toLocaleString(lang === 'tr' ? 'tr-TR' : 'en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

const plain = (s: string): string => s.replace(/[\r\n`*_[\]]+/g, ' ').trim();

/** Past this the message names projects, not every routine: a page of names is not read. */
const NAMED_MAX = 2000;

/** The message, whole: every routine by name; past {@link NAMED_MAX}, counts per project instead. */
export function outageText(o: Outage, lang: RoomLang, nameOf: (root: string) => string): { title: string; body: string } {
  const say = LINES[lang];
  const lost = o.missed.filter((m) => m.lost > 0);
  const late = o.missed.filter((m) => m.late);
  const head = say.stopped(when(o.from, lang), when(o.to, lang));
  if (!lost.length && !late.length) return { title: say.title, body: `${head}\n\n${say.none}` };
  const build = (rows: (list: Outage['missed'], counts: boolean) => string[]): string => [
    head,
    ...(lost.length ? ['', say.lost, ...rows(lost, true)] : []),
    ...(late.length ? ['', say.late, ...rows(late, false)] : []),
  ].join('\n');
  const named = build((list, counts) => list.map((m) => `- ${plain(nameOf(m.projectRoot))} · ${plain(m.title)}${counts ? say.times(m.lost) : ''}`));
  if (named.length <= NAMED_MAX) return { title: say.title, body: named };
  return { title: say.title, body: build((list) => {
    const n = new Map<string, number>();
    for (const m of list) n.set(m.projectRoot, (n.get(m.projectRoot) ?? 0) + 1);
    return [...n].map(([root, c]) => say.project(plain(nameOf(root)), c));
  }) };
}

/** One post from the most affected project's main agent; lost work also rings. */
export function tellOutage(o: Outage | { stuckSince: string }, home: string = homedir()): void {
  const vaults = listVaults(home);
  const vaultOf = (root: string) => vaults.find((v) => resolve(v.path) === resolve(root));
  const missed = 'missed' in o ? o.missed : [];
  const hits = new Map<string, number>();
  for (const m of missed) if (vaultOf(m.projectRoot)) hits.set(m.projectRoot, (hits.get(m.projectRoot) ?? 0) + 1);
  const vault = vaultOf([...hits].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '') ?? vaults[0];
  const contextRoot = vault ? join(vault.path, '_dream_context') : null;
  const lang = ownerLangOf(contextRoot ? { root: contextRoot, id: 'main' } : null);
  const { title, body } = 'missed' in o
    ? outageText(o, lang, (r) => vaultOf(r)?.name ?? r.split('/').pop() ?? r)
    : { title: LINES[lang].stuckTitle, body: LINES[lang].stuck(when(o.stuckSince, lang)) };
  const urgent = !('missed' in o) || missed.some((m) => m.lost > 0);
  if (contextRoot && vault) {
    try {
      const channel = resolvePostChannel(TEAM_CHANNEL, home).channel;
      const entry = appendPostEntry(contextRoot, SUPER_POST_AUTHOR, {
        role: 'agent', title, text: body, postKind: 'report', priority: urgent ? 'priority' : 'normal', ...(channel ? { channel } : {}), home,
      });
      if (urgent) notifyPriorityPost({ vault: vault.name, author: vault.name, slug: SUPER_POST_AUTHOR, ref: formatRef(vault.name, SUPER_POST_AUTHOR, entry.runId) }, { home });
      return;
    } catch (err) { console.warn(`[scheduler-watch] the post failed: ${(err as Error).message}`); }
  }
  // No project to post in (or the post failed): the Mac still says it.
  defaultNotify(title, body.split('\n')[0], home);
}

export function startSchedulerWatch(everyMs = WATCH_EVERY_MS): () => void {
  const mem = newWatchMemory();
  let busy = false;
  const look = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      await checkScheduler(mem, {
        onBack: (o) => tellOutage(o),
        onStuck: (since) => tellOutage({ stuckSince: since }),
        log: (l) => console.log(l),
      });
    } catch (err) { console.warn(`[scheduler-watch] ${(err as Error).message}`); } finally { busy = false; }
  };
  const timer = setInterval(() => void look(), everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
