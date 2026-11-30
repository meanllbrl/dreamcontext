import type { ReactNode } from 'react';

/**
 * The guide's drawings (telegram-rehber, approved drawing telegram-rehber-taslak.html): the
 * Telegram (or macOS) screen the person is about to see, drawn on our tokens, with the place to
 * press ringed and numbered. Drawings, never screenshots (D3): they do not go stale with a
 * Telegram release or depend on the user's Telegram language.
 *
 * Every label is passed in by the caller (an i18n string), except what Telegram and macOS ship
 * fixed: BotFather's own English labels, and the native confirm's Turkish text and "Bağla"
 * (desktop/src-tauri/src/telegram_confirm.rs, the same in every language).
 *
 * Every name drawn (the asker's label above all) is React text, never HTML.
 */

/** The phone: a chat header (avatar, name, sub line) and a screen whose content sits at the bottom. */
export function PhoneFrame({ title, sub, avatar = 'blue', children, small }: {
  title: string;
  sub?: string;
  avatar?: 'blue' | 'violet';
  children?: ReactNode;
  /** The half-size frame of a two-frame step (step 2). */
  small?: boolean;
}) {
  return (
    <div className={`tg-art-phone${small ? ' tg-art-phone--small' : ''}`} aria-hidden>
      <div className="tg-art-head">
        <span className={`tg-art-avatar tg-art-avatar--${avatar}`} />
        <div className="tg-art-head-text">
          <div className="tg-art-head-title">{title}</div>
          {sub && <div className="tg-art-head-sub">{sub}</div>}
        </div>
      </div>
      <div className="tg-art-screen">{children}</div>
    </div>
  );
}

/** A pointer, not a state: an outline and a numbered badge on the place to press. */
export function Ring({ n, children }: { n: string; children: ReactNode }) {
  return (
    <div className="tg-art-ring">
      {children}
      <span className="tg-art-ring-badge">{n}</span>
    </div>
  );
}

/** Telegram's own blue button. */
export function TgButton({ children }: { children: ReactNode }) {
  return <div className="tg-art-btn">{children}</div>;
}

/** A white list row (BotFather menus, settings). */
export function TgRow({ label, aside }: { label: string; aside?: ReactNode }) {
  return <div className="tg-art-row"><span>{label}</span>{aside !== undefined && <span className="tg-art-row-aside">{aside}</span>}</div>;
}

export function TgToggle() {
  return <span className="tg-art-toggle"><span /></span>;
}

/** A chat bubble from the bot. */
export function TgBubble({ children }: { children: ReactNode }) {
  return <div className="tg-art-bubble">{children}</div>;
}

/** The stage every drawing sits on (the grey panel of the approved drawing). */
export function ArtStage({ children, two }: { children: ReactNode; two?: boolean }) {
  return <div className={`tg-art-stage${two ? ' tg-art-stage--two' : ''}`}>{children}</div>;
}

// ─── Step drawings ───────────────────────────────────────────────────────────

/** Step 1: BotFather's chat, "Create a New Bot" ringed. */
export function ArtCreate({ bot }: { bot: string }) {
  return (
    <ArtStage>
      <PhoneFrame title="BotFather" sub={bot}>
        <TgRow label="My Bots" aside="0" />
        <Ring n="1"><TgButton>+ Create a New Bot</TgButton></Ring>
      </PhoneFrame>
    </ArtStage>
  );
}

/** Step 2, frame a: the chat's "Open" (it opens BotFather's app). Frame b: the toggle in the app. */
export function ArtMode({ bot, chatLine, appTitle, myBot }: { bot: string; chatLine: string; appTitle: string; myBot: string }) {
  return (
    <ArtStage two>
      <PhoneFrame title="BotFather" sub={bot} small>
        <TgBubble>{chatLine}</TgBubble>
        <Ring n="a"><TgButton>Open</TgButton></Ring>
      </PhoneFrame>
      <PhoneFrame title={appTitle} sub={myBot} small>
        <TgRow label="Bot Settings" aside="›" />
        <Ring n="b"><TgRow label="Bot Management Mode" aside={<TgToggle />} /></Ring>
      </PhoneFrame>
    </ArtStage>
  );
}

/** The mode toggle alone (the mode wait, and the hint inside step 3). */
export function ArtModeToggle({ appTitle, myBot, n = '2' }: { appTitle: string; myBot: string; n?: string }) {
  return (
    <ArtStage>
      <PhoneFrame title={appTitle} sub={myBot}>
        <TgRow label="Bot Settings" aside="›" />
        <Ring n={n}><TgRow label="Bot Management Mode" aside={<TgToggle />} /></Ring>
      </PhoneFrame>
    </ArtStage>
  );
}

/** Step 3: the token with Copy ringed. */
export function ArtToken({ myBot }: { myBot: string }) {
  return (
    <ArtStage>
      <PhoneFrame title="BotFather" sub={myBot}>
        <TgRow label="API Token" />
        <Ring n="3">
          <div className="tg-art-token">
            <span>8123…:AAH…</span>
            <TgButton>Copy</TgButton>
          </div>
        </Ring>
      </PhoneFrame>
    </ArtStage>
  );
}

/** Steps 4 and 6: a bot's empty chat with its START ringed. */
export function ArtStart({ title, sub, start, n, avatar }: { title: string; sub: string; start: string; n: string; avatar?: 'blue' | 'violet' }) {
  return (
    <ArtStage>
      <PhoneFrame title={title} sub={sub} avatar={avatar}>
        <Ring n={n}><TgButton>{start}</TgButton></Ring>
      </PhoneFrame>
    </ArtStage>
  );
}

/** The native macOS confirm, with the asker's name as it shows it (G3). Turkish in every language,
 *  like the sheet itself (telegram_confirm.rs `binding_text`). */
export function ArtMacConfirm({ who, question }: { who: string; question: string }) {
  return (
    <ArtStage>
      <div className="tg-art-mac" aria-hidden>
        <div className="tg-art-mac-title">Telegram bağlansın mı?</div>
        <div className="tg-art-mac-body">Telegram kullanıcısı <b>{who}</b> {question}</div>
        <div className="tg-art-mac-actions">
          <Ring n="✓"><div className="tg-art-mac-btn tg-art-mac-btn--default">Bağla</div></Ring>
          <div className="tg-art-mac-btn">Vazgeç</div>
        </div>
      </div>
    </ArtStage>
  );
}

/** Step 5: Telegram's create window with the name filled and its create button ringed. */
export function ArtNewBot({ labels, name, username }: {
  labels: { app: string; sub: string; heading: string; name: string; username: string; create: string };
  name: string;
  username: string;
}) {
  return (
    <ArtStage>
      <PhoneFrame title={labels.app} sub={labels.sub}>
        <div className="tg-art-card">
          <div className="tg-art-card-title">{labels.heading}</div>
          <div className="tg-art-card-label">{labels.name}</div>
          <div className="tg-art-card-value">{name}</div>
          <div className="tg-art-card-label">{labels.username}</div>
          <div className="tg-art-card-value">{username}</div>
        </div>
        <Ring n="5"><TgButton>{labels.create}</TgButton></Ring>
      </PhoneFrame>
    </ArtStage>
  );
}

/** Done: the new bot's chat with its first message. */
export function ArtDone({ title, sub, line }: { title: string; sub: string; line: string }) {
  return (
    <ArtStage>
      <PhoneFrame title={title} sub={sub} avatar="violet">
        <TgBubble>{line}</TgBubble>
      </PhoneFrame>
    </ArtStage>
  );
}
