/**
 * The Telegram guide (telegram-rehber C6, criteria 3 and 8): the step machine walks a sheet with no
 * manager through 1-6 and Settings through 1-4 then "Hazır"; the mode wait holds until the mode
 * reads on; a new bot waits for the owner's Start; a pending row read before the pairing began is
 * never taken as this pairing's Start. Each step draws one picture and ONE primary button; the
 * confirm step draws the asker's name as text (G3) and always offers "Bu ben değilim".
 * Fictional names throughout.
 */
import { describe, it, expect, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'tr', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));

const {
  ConfirmStep, GuideBody, MAC_QUESTION, WAITING_STEPS, botStartLink, guideDots, introLine, isPastedToken, pendingSince, resolveGuideStep,
  safeTelegramUrl, whoseName,
} = await import('../../dashboard/src/components/telegram/TelegramGuide.js');
type GuideLocal = import('../../dashboard/src/components/telegram/TelegramGuide.js').GuideLocal;
type GuideStep = import('../../dashboard/src/components/telegram/TelegramGuide.js').GuideStep;
type Row = import('../../src/lib/telegram/contract.js').TelegramStatusRow;

const start = { pairingId: 'p'.repeat(22), deepLink: 'https://t.me/kestane_dc_bot?start=abc', botUsername: 'kestane_dc_bot', expiresAt: Date.now() + 600_000 };
const pairing = (over: Partial<Extract<GuideLocal, { step: 'pairing' }>> = {}): GuideLocal =>
  ({ step: 'pairing', start, since: 1000, asked: false, cancelled: false, who: null, ...over });
const mgr = (over: Partial<Row> = {}): Row => ({ scope: 'global', target: '@manager', state: 'active', botUsername: 'kestane_dc_bot', ...over } as Row);
const member = (over: Partial<Row> = {}): Row => ({ scope: 'project', target: 'pusula', state: 'active', botUsername: 'pusula_7k_bot', managed: true, ...over } as Row);
const sheet = (local: GuideLocal, manager: Row | null, row: Row | null = null, readAt = 2000) =>
  resolveGuideStep(local, { manager, row, readAt, settings: false });
const settings = (local: GuideLocal, manager: Row | null, readAt = 2000) =>
  resolveGuideStep(local, { manager, row: null, readAt, settings: true });

describe('resolveGuideStep walks the approved steps', () => {
  it('a sheet with no manager: 1 → 2 → 3 → 4 → confirm → 5 → 6 → done, without Settings', () => {
    expect(sheet({ step: 'auto' }, null)).toBe('create');
    expect(sheet({ step: 'mode' }, null)).toBe('mode');
    expect(sheet({ step: 'paste' }, null)).toBe('paste');
    expect(sheet(pairing(), null)).toBe('start');
    expect(sheet(pairing(), mgr({ state: 'pending', userLabel: '@ada' }))).toBe('confirm');
    expect(sheet(pairing({ asked: true, confirmed: true }), mgr())).toBe('newbot');
    expect(sheet({ step: 'creating', link: 'https://t.me/newbot/kestane_dc_bot/pusula_bot', until: 9e12 }, mgr())).toBe('creating');
    expect(sheet({ step: 'auto' }, mgr(), member({ awaitingStart: true }))).toBe('newbotStart');
    expect(sheet({ step: 'auto' }, mgr(), member())).toBe('done');
  });

  it('Settings: steps 1-4, then "Hazır" (the guide draws nothing)', () => {
    expect(settings({ step: 'auto' }, null)).toBe('create');
    expect(settings(pairing(), null)).toBe('start');
    expect(settings(pairing(), mgr({ state: 'pending', userLabel: '@ada' }))).toBe('confirm');
    expect(settings(pairing({ asked: true, confirmed: true }), mgr())).toBe('ready');
    expect(settings({ step: 'auto' }, mgr())).toBe('ready');
  });

  it('a manager already live starts the sheet at step 5', () => {
    expect(sheet({ step: 'auto' }, mgr())).toBe('newbot');
  });

  it('mode off holds the wait step, and it moves on by itself once the mode reads on', () => {
    expect(sheet({ step: 'auto' }, mgr({ managementOff: true }))).toBe('modeWait');
    expect(settings({ step: 'auto' }, mgr({ managementOff: true }))).toBe('modeWait');
    expect(sheet(pairing({ asked: true, confirmed: true }), mgr({ managementOff: true }))).toBe('modeWait');
    expect(sheet({ step: 'auto' }, mgr())).toBe('newbot');
  });

  it('a pending row read before this pairing began stays on step 4; once asked it stays on confirm', () => {
    expect(sheet(pairing({ since: 5000 }), mgr({ state: 'pending', userLabel: '@ada' }), null, 4000)).toBe('start');
    expect(sheet(pairing({ asked: true }), null)).toBe('confirm');
  });

  it('re-keying a live manager: the old active row never skips the new pairing', () => {
    expect(settings(pairing(), mgr())).toBe('start');
    expect(settings(pairing({ asked: true }), mgr())).toBe('confirm');
    expect(settings(pairing({ asked: true, confirmed: true }), mgr())).toBe('ready');
  });

  it('a manager in alarm shows the alarm and re-keys the same bot, never step 1 (a second manager)', () => {
    const alarmed = mgr({ state: 'disabled' });
    expect(sheet({ step: 'auto' }, alarmed)).toBe('alarm');
    expect(sheet({ step: 'create' }, alarmed)).toBe('alarm');
    expect(sheet({ step: 'paste' }, alarmed)).toBe('paste');
    expect(sheet(pairing(), alarmed)).toBe('start');
    expect(sheet(pairing({ asked: true, confirmed: true }), mgr())).toBe('newbot');
    expect(guideDots('alarm')).toEqual({ a: 2, b: -1 });
    expect(WAITING_STEPS).not.toContain('alarm');
  });

  it('"Bu ben değilim" goes back to paste with its reason, even while a pending row from someone else is still read', () => {
    const stranger = mgr({ state: 'pending', userLabel: '@yabanci' });
    expect(sheet({ step: 'paste', reason: 'notMe' }, stranger)).toBe('paste');
    expect(settings({ step: 'paste', reason: 'notMe' }, stranger)).toBe('paste');
  });

  it('polls while a step waits on Telegram, never on the steps the owner acts on', () => {
    for (const s of ['start', 'confirm', 'modeWait', 'newbot', 'creating', 'newbotStart'] as GuideStep[]) expect(WAITING_STEPS).toContain(s);
    for (const s of ['alarm', 'create', 'mode', 'paste', 'done', 'ready'] as GuideStep[]) expect(WAITING_STEPS).not.toContain(s);
  });
});

describe('the guide\'s helpers', () => {
  it('progress dots: phase A for 1-4, phase B for 5-6, both full when done', () => {
    expect(guideDots('create')).toEqual({ a: 0, b: -1 });
    expect(guideDots('confirm')).toEqual({ a: 3, b: -1 });
    expect(guideDots('modeWait')).toEqual({ a: 4, b: -1 });
    expect(guideDots('newbot')).toEqual({ a: 4, b: 0 });
    expect(guideDots('newbotStart')).toEqual({ a: 4, b: 1 });
    expect(guideDots('done')).toEqual({ a: 4, b: 2 });
  });

  it('whoseName: Turkish genitive by the last vowel, English possessive', () => {
    expect(whoseName('Atlas', 'tr')).toBe("Atlas'ın");
    expect(whoseName('Ege', 'tr')).toBe("Ege'nin");
    expect(whoseName('Doc', 'tr')).toBe("Doc'un");
    expect(whoseName('Super', 'tr')).toBe("Super'in");
    expect(whoseName('Ürün', 'tr')).toBe("Ürün'ün");
    expect(whoseName('Atlas', 'en')).toBe("Atlas'");
    expect(whoseName('Ege', 'en')).toBe("Ege's");
  });

  it('opens Telegram links only, and a bot Start link only for a username Telegram could issue', () => {
    expect(safeTelegramUrl('https://t.me/BotFather?startapp')).toBe('https://t.me/BotFather?startapp');
    expect(safeTelegramUrl('https://evil.example/t.me')).toBeNull();
    expect(safeTelegramUrl('javascript:alert(1)')).toBeNull();
    expect(safeTelegramUrl('http://t.me/BotFather')).toBeNull();
    expect(safeTelegramUrl('https://t.me.evil.example/x')).toBeNull();
    expect(safeTelegramUrl('https://user@t.me/x')).toBeNull();
    expect(safeTelegramUrl('https://t.me:8443/x')).toBeNull();
    expect(safeTelegramUrl('not a url')).toBeNull();
    // A quote is percent-encoded, never passed through raw.
    expect(safeTelegramUrl('https://t.me/x"onload')).toBe('https://t.me/x%22onload');
    expect(safeTelegramUrl(undefined)).toBeNull();
    expect(botStartLink('@pusula_7k_bot')).toBe('https://t.me/pusula_7k_bot?start=dc');
    expect(botStartLink('a/b')).toBeNull();
    expect(botStartLink(undefined)).toBeNull();
  });

  it('every creation link the server builds opens, whatever the member is called', () => {
    // Built exactly like manager.ts creationStart: encodeURIComponent leaves ' ( ) ! * ~ as they are.
    const link = (name: string) => `https://t.me/newbot/kestane_dc_bot/pusula_7k_bot?name=${encodeURIComponent(name).replace(/%20/g, '+')}`;
    for (const name of ['Doc (Ops)', "Mehmet'in Asistanı", 'Atlas · Growth lead', 'Super · orbit', 'Wow! *~']) {
      expect(safeTelegramUrl(link(name)), name).not.toBeNull();
    }
  });

  it('a token submits by itself only when it arrives in one paste, never while it is typed', async () => {
    const tok = '123456789:' + 'A'.repeat(35);
    const { TELEGRAM_TOKEN_RE: re } = await import('../../src/lib/telegram/contract.js');
    expect(isPastedToken('', tok, re)).toBe(true);
    expect(isPastedToken(tok.slice(0, -1), tok, re)).toBe(false);
    expect(isPastedToken('', 'not a token at all, pasted', re)).toBe(false);
  });

  it('the intro line is the one the bot sends', () => {
    expect(introLine('Pusula', 'orbit')).toBe('Ben Pusula (orbit projesi). Buradan yazabilirsin.');
  });

  it('pendingSince is re-exported where telegram-window reads it', async () => {
    const sheetMod = await import('../../dashboard/src/components/telegram/TelegramBindSheet.js');
    expect(sheetMod.pendingSince).toBe(pendingSince);
  });
});

const t = (k: string) => k;

describe('the confirm step names who asks (G3)', () => {
  it('draws the label as text, never markup, and always offers "Bu ben değilim"', () => {
    const html = renderToStaticMarkup(createElement(ConfirmStep, {
      who: '<b>x</b>', question: MAC_QUESTION.manager, cancelled: false, t, onNotMe: () => {}, onAskAgain: () => {},
    }));
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(html).not.toContain('<b>x</b>');
    expect(html).toContain('data-testid="tg-not-me"');
    expect(html).toContain('Telegram bağlansın mı?');
    expect(html).toContain('Bağla');
    // Not an @username: the display-name note.
    expect(html).toContain('telegram.guide.confirm.displayName');
  });

  it('an @username drops the display-name note; a cancelled confirm offers to ask again', () => {
    const html = renderToStaticMarkup(createElement(ConfirmStep, {
      who: '@ada', question: MAC_QUESTION.member('Pusula'), cancelled: true, t, onNotMe: () => {}, onAskAgain: () => {},
    }));
    expect(html).toContain('@ada');
    expect(html).toContain('Pusula üyesine bağlansın mı?');
    expect(html).not.toContain('telegram.guide.confirm.displayName');
    expect(html).toContain('data-testid="tg-ask-again"');
    expect(html).toContain('data-testid="tg-not-me"');
  });
});

describe('every step: one drawing, one primary button, at most one link', () => {
  const noop = () => {};
  const body = (step: GuideStep, local: GuideLocal, over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(GuideBody, {
    step, local, manager: mgr({ state: 'pending', userLabel: '@ada' }), row: member({ awaitingStart: true }), t,
    whose: "Pusula'nın", displayName: 'Pusula', target: 'pusula', appTitle: 'BotFather app', myBot: 'Benim dc', project: 'orbit',
    busy: false, token: '', qr: false, onQr: noop, onToken: noop, onSubmit: noop, open: noop, goto: noop, onCreate: noop,
    onNotMe: noop, onAskAgain: noop, onOwnToken: noop, readopt: null, onReadopt: noop,
    actions: createElement('div', { 'data-testid': 'tg-actions' }), ...over,
  }));
  const count = (html: string, needle: string) => html.split(needle).length - 1;

  const cases: [GuideStep, GuideLocal, number][] = [
    ['alarm', { step: 'auto' }, 1],
    ['create', { step: 'create' }, 1],
    ['mode', { step: 'mode' }, 1],
    ['paste', { step: 'paste' }, 0],
    ['start', pairing(), 1],
    ['confirm', pairing({ asked: true, who: '@ada' }), 0],
    ['modeWait', { step: 'auto' }, 1],
    ['newbot', { step: 'auto' }, 1],
    ['newbotStart', { step: 'auto' }, 1],
    ['done', { step: 'auto' }, 0],
  ];
  for (const [step, local, primaries] of cases) {
    it(`${step}: ${primaries} primary, one drawing, ≤ 1 link`, () => {
      const html = body(step, local);
      expect(count(html, 'tg-btn--primary')).toBe(primaries);
      expect(count(html, 'class="tg-art-stage')).toBe(1);
      expect(count(html, 'tg-link--center')).toBeLessThanOrEqual(1);
    });
  }

  it('step 2 draws two frames: the chat\'s Open (a) and the app\'s toggle (b)', () => {
    const html = body('mode', { step: 'mode' });
    expect(count(html, 'tg-art-phone--small')).toBe(2);
    expect(html).toContain('>Open<');
    expect(html).toContain('Bot Management Mode');
  });

  it('step 6 never claims the bot wrote before the owner pressed Start', () => {
    const html = body('newbotStart', { step: 'auto' });
    expect(html).not.toContain('telegram.connected.fresh');
    expect(html).not.toContain('telegram.guide.done.wrote');
    expect(html).toContain('telegram.guide.newbotStart.wait');
    expect(html).not.toContain('<a '); // links are buttons that open through safeTelegramUrl
  });

  it('re-keying a manager in alarm: the paste step offers Vazgeç back to the alarm, and only then', () => {
    const alarmed = body('paste', { step: 'paste' }, { manager: mgr({ state: 'disabled' }) });
    expect(alarmed).toContain('data-testid="tg-rekey-cancel"');
    expect(count(alarmed, 'tg-link--center')).toBe(1);
    expect(body('paste', { step: 'paste' })).not.toContain('tg-rekey-cancel');
    expect(sheet({ step: 'auto' }, mgr({ state: 'disabled' }))).toBe('alarm');
  });

  it('the paste step\'s two reasons (expired link, a stranger) each say what happened', () => {
    expect(body('paste', { step: 'paste', reason: 'expired' })).toContain('telegram.guide.paste.expired');
    expect(body('paste', { step: 'paste', reason: 'notMe' })).toContain('telegram.guide.paste.notMe');
  });

  it('step 5 offers the earlier bot when there is one, else the own-token link (one link)', () => {
    expect(body('newbot', { step: 'auto' }, { readopt: { botUsername: 'pusula_old_bot' } })).toContain('data-testid="tg-readopt"');
    const own = body('newbot', { step: 'auto' });
    expect(own).toContain('data-testid="tg-own-token"');
    expect(own).not.toContain('data-testid="tg-readopt"');
  });
});
