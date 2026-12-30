import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { usePhoneGlass } from '../../../hooks/usePhoneLayout';
import { PresentPreview } from '../chat/PresentRow';
import type { ChatPanelCard, ChatPanelPresentation } from '../chat/chatPanelStore';
import { PhonePresent } from '../../phone/PhonePresent';
import { phoneOpenOf, ViewerLayer } from '../../phone/PhoneSuperDoors';
import { useI18n } from '../../../context/I18nContext';
import { useVaultId } from '../../../context/VaultContext';
import { agentFileUrl, THUMB_SMALL } from '../../../api/client';
import { cardGlyph } from '../../../lib/cardMention';
import { cardName, isPresentationTile, isProjectFileCard, presentRowCards, turnTiles, type KnownCard, type TurnCards, type TurnTile } from '../../../lib/turnCards';
import type { SuperContainer as Container } from '../../../lib/superTypes';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { PictureChip } from '../chat/ComposerRefLayer';
import { GLYPH_IMAGE } from '../chat/composerRefs';
import { useSuperStage } from './superJobsStore';
import { CardFullscreenView } from './CardFullscreenView';
import { fullscreenOf, type CardFullscreen } from './SuperContainer';
import { boardCardFields } from '../../../lib/designShown';
import { presentName } from './presentTabs';

/**
 * The cards a Super turn put on the stage, under its answer (owner 2026-11-08: "the presentation
 * gets lost; show it there and open it on click"). Each card (one per group) is the composer's own
 * chip, low, in a row: its picture or its kind's icon, its name, a group's count. Derived from the
 * turn's own record (turnCards.ts), so it stays after the card went to Others, a reload, a fresh
 * Super session, and after the owner closed it.
 *
 * A click brings the card to the front of the stage (a card side by side, a group presented), from
 * Others too; a card he closed is opened again the way he opens one himself. Where no stage is up
 * (the phone) it opens full screen. Only a card whose file is gone from disk is a quiet "closed"
 * line, never a click.
 */
export function TurnCardTiles({ turn, superSid, onOpenFile }: {
  turn: TurnCards;
  superSid: string | null | undefined;
  onOpenFile?: (path: string) => void;
}) {
  const { t } = useI18n();
  const { vault } = useVaultId();
  const stage = useSuperStage(superSid);
  const isPhone = useIsMobile();
  const [full, setFull] = useState<{ id: string; subject: CardFullscreen } | null>(null);
  const glass = usePhoneGlass();
  const [viewer, setViewer] = useState<{ slide: string; pair: boolean } | null>(null);
  const allTiles = turnTiles(turn, stage?.now ?? null);
  const gone = useGoneFiles(allTiles, vault);
  // The glass phone (plan pwa-liquid-glass D17, pwa-04 "agent-shows"): what the turn showed is drawn
  // as itself under the answer, the chat's own preview grid, a tap opens the phone's full-screen
  // viewer. The Mac's stage (its presentation queue, what is in front of him there) changes nothing
  // here. Only a card the phone cannot open (a task, the live browser) stays a chip below it.
  const phone = glass ? phoneShowsOf(allTiles, gone) : null;
  const tiles = phone ? phone.rest : allTiles;
  if (!tiles.length && !phone?.cards.length) return null;
  let preview: ReactNode = null;
  if (phone && phone.cards.length) {
    const title = presentName(phone.cards.map((c) => c.title));
    const p: ChatPanelPresentation = { id: `turn:${phone.cards[0].path}`, title, cards: phone.cards, at: 0, ...(phone.cards.length > 1 ? { layout: 'filmstrip' as const } : {}) };
    preview = (
      <>
        <PresentPreview cards={phone.cards} title={title} vault={vault} onOpen={(i) => setViewer({ slide: phone.cards[i].path, pair: false })} />
        {viewer && typeof document !== 'undefined' && createPortal(
          <ViewerLayer onClose={() => setViewer(null)}>
            <PhonePresent p={p} vault={vault} session="" slide={viewer.slide} pair={viewer.pair}
              onSlide={(slide) => setViewer((v) => (v ? { ...v, slide } : v))}
              onPair={(pair) => setViewer((v) => (v ? { ...v, pair } : v))}
              onClose={() => setViewer(null)} />
          </ViewerLayer>,
          document.body,
        )}
      </>
    );
  }
  const onStage = !!stage && !isPhone;
  // A turn that presented two or more cards on their own (no group) is ONE presentation, one row
  // (owner 25 Nov, "bir sunum bir sekme"): its name, how many pictures, Aç. The click presents
  // them again where a stage is up, the phone's Super page too (its full-page tab).
  const row = stage && !phone ? presentRowCards(tiles) : null;
  if (stage && row) {
    const cards = row;
    const name = presentName(cards.map(cardName));
    const img = thumbOfCards(cards, vault);
    return (
      <div className="super-turn-cards" role="group" aria-label={t('super.turnCards.label')} data-testid="super-turn-cards">
        <span className="super-turn-chip" data-testid="super-turn-present" data-cards={cards.length}>
          <PictureChip
            sent
            img={img}
            icon={img ? undefined : cardGlyph('group')}
            lead={GLYPH_IMAGE}
            rest={` ${name} · ${t('super.present.pictures').replace('{n}', String(cards.length))} · ${t('super.present.open')}`}
            state="ready"
            title={`${name}. ${t('super.turnCards.present')}`}
            onOpen={() => stage.present(cards.map((c) => c.id))}
            testId="super-turn-chip"
          />
        </span>
      </div>
    );
  }

  /** The full-screen subject of a card on a surface with no stage (a web page off this machine only). */
  const fullOf = (card: KnownCard): CardFullscreen | null => {
    const href = /^https:\/\//i.test(card.ref) ? card.ref : null;
    const c = asContainer(card);
    // The agenda's full screen draws the stage's live agenda: none off the stage.
    if (c.kind === 'agenda') return null;
    return fullscreenOf(c, cardName(card), href);
  };
  const openFull = (card: KnownCard) => {
    const subject = fullOf(card);
    if (!subject) return;
    // A clip plays in the chat's own viewer: the stage's full screen asks a card's player.
    if (subject.kind === 'video') { onOpenFile?.(subject.path); return; }
    setFull({ id: card.id, subject });
  };
  const cardsOf = (tile: Exclude<TurnTile, { kind: 'card' }> | Extract<TurnTile, { kind: 'card' }>): KnownCard[] =>
    tile.kind === 'card' ? [tile.card] : tile.cards;
  const clickOf = (tile: TurnTile): (() => void) | null => {
    const first = cardsOf(tile)[0];
    // The glass phone: a chip left beside the drawn preview opens the way its Stage row does
    // (phoneOpenOf), an https page in the phone's browser; a Mac-only card does not open here,
    // never into the Mac's full-screen view, which has nothing to draw on the phone.
    if (phone) {
      const url = cardsOf(tile).map((c) => phoneOpenOf(c.kind, c.ref, cardName(c))).find((o): o is { url: string } => !!o && 'url' in o)?.url;
      return url ? () => { window.open(url, '_blank', 'noopener,noreferrer'); } : null;
    }
    // A presentation of pictures opens as one wherever a stage is up (the phone's Super page too).
    if (onStage || (stage && isPresentationTile(tile))) {
      if (tile.kind === 'reopen') return () => { void stage!.reopen(tile.cards); };
      return () => stage!.bring(tile.kind === 'group' ? { group: tile.group.id } : { card: tile.card.id });
    }
    return fullOf(first) ? () => openFull(first) : null;
  };
  const thumbOf = (cards: readonly KnownCard[]) => thumbOfCards(cards, vault);

  return (
    <div className="super-turn-cards" role="group" aria-label={t('super.turnCards.label')} data-testid="super-turn-cards" data-phone={phone ? 'true' : undefined}>
      {preview}
      {tiles.map((tile) => {
        const cards = cardsOf(tile);
        const first = cards[0];
        const count = tile.kind === 'card' ? 1 : cards.length;
        const name = tile.kind === 'group' ? tile.group.name : cardName(first);
        if (tile.kind === 'reopen' && cards.every((c) => gone.has(c.id))) {
          return (
            <span key={tile.key} className="super-turn-card-closed" data-testid="super-turn-card-closed" title={name}>
              <span className="super-turn-card-closed-name">{name}</span>
              <span className="super-turn-card-closed-note">{t('super.turnCards.closed')}</span>
            </span>
          );
        }
        const click = clickOf(tile);
        const asPresentation = !!stage && isPresentationTile(tile);
        const hint = !click ? (phone ? t('phone.stage.macOnly') : name)
          : asPresentation ? t('super.turnCards.present')
          : !onStage ? t('super.turnCards.full')
          : tile.kind === 'reopen' ? t('super.turnCards.reopen')
          : t(tile.kind === 'group' ? 'super.turnCards.present' : 'super.turnCards.bring');
        const img = thumbOf(cards);
        const kind = count > 1 ? 'group' : first.kind;
        return (
          <span key={tile.key} className="super-turn-chip" data-testid="super-turn-card"
            data-card={tile.kind === 'group' ? tile.group.id : tile.kind === 'card' ? tile.card.id : first.id}
            data-reopen={tile.kind === 'reopen' ? 'true' : undefined}>
            <PictureChip
              sent
              img={img}
              icon={img ? undefined : cardGlyph(kind)}
              lead={GLYPH_IMAGE}
              rest={asPresentation
                ? ` ${name} · ${t('super.present.pictures').replace('{n}', String(count))} · ${t('super.present.open')}`
                : ` ${name}${count > 1 ? ` · ${count}` : boardWord(first, t)}`}
              state={click ? 'ready' : 'gone'}
              title={`${name}. ${hint}`}
              onOpen={click ?? undefined}
              testId="super-turn-chip"
            />
          </span>
        );
      })}
      {full && <CardFullscreenView subject={full.subject} cardId={full.id} onClose={() => setFull(null)} />}
    </div>
  );
}

/**
 * Which closed cards' files are gone from disk: asked once per card of a `reopen` tile that stands
 * on a project file, never for a card still on the stage. Only a plain 404 counts as gone; any other
 * answer (offline, refused) keeps the card reopenable.
 */
function useGoneFiles(tiles: readonly TurnTile[], vault: string | null): ReadonlySet<string> {
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
  const ask = tiles.flatMap((tile) => (tile.kind === 'reopen' ? tile.cards : [])).filter(isProjectFileCard);
  const key = ask.map((c) => `${c.id}=${c.ref}`).join('\u0001');
  useEffect(() => {
    if (!ask.length) return;
    const ctrl = new AbortController();
    void Promise.all(ask.map(async (c) => {
      try {
        // `probe`: the size and nothing else, never a stream of the several-megabyte file.
        const r = await fetch(`${agentFileUrl(vault, c.ref, { raw: true })}&probe=1`, { signal: ctrl.signal, cache: 'no-store' });
        void r.body?.cancel().catch(() => {});
        return r.status === 404 ? c.id : null;
      } catch { return null; }
    })).then((ids) => {
      if (ctrl.signal.aborted) return;
      setGone(new Set(ids.filter((x): x is string => !!x)));
    });
    return () => ctrl.abort();
    // `key` stands for `ask`: the same cards ask once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, vault]);
  return gone;
}

/**
 * What the phone draws of a turn's tiles: every card it can open in its own viewer (a picture, a
 * clip, a PDF, a board, a project page), in the order shown, and the tiles left as chips (none of
 * their cards opens on the phone). A closed card whose file is gone is neither. Pure.
 */
export function phoneShowsOf(tiles: readonly TurnTile[], gone: ReadonlySet<string>): { cards: ChatPanelCard[]; rest: TurnTile[] } {
  const cards: ChatPanelCard[] = [];
  const rest: TurnTile[] = [];
  for (const tile of tiles) {
    const list = tile.kind === 'card' ? [tile.card] : tile.cards;
    let any = false;
    for (const c of list) {
      if (gone.has(c.id)) continue;
      // The Stage tab's own rule (phoneOpenOf): a web address stays a chip, whose tap opens the page
      // in the phone's browser, as the Stage row does; a Mac-only card stays a chip that says so.
      const opens = phoneOpenOf(c.kind, c.ref, cardName(c), c.design);
      const card = opens && 'card' in opens ? opens.card : null;
      if (!card) continue;
      // Shown already (the same file twice): still drawn, never left behind as a chip.
      if (!cards.some((x) => x.path === card.path)) cards.push(card);
      any = true;
    }
    if (!any) rest.push(tile);
  }
  return { cards, rest };
}

/** The first project picture of these cards, as a small chip picture. */
function thumbOfCards(cards: readonly KnownCard[], vault: string | null): string | undefined {
  const pic = cards.find((c) => c.kind === 'image' && isProjectFileCard(c));
  return pic ? agentFileUrl(vault, pic.ref, { raw: true, thumb: THUMB_SMALL }) : undefined;
}

/** A card the turn knows, in the shape the stage's full-screen view reads (kind, ref, title). */
function asContainer(card: KnownCard): Container {
  return { id: card.id, kind: card.kind as Container['kind'], ref: card.ref, shape: 'square', place: 'float', ...(card.title ? { title: card.title } : {}), ...boardCardFields(card) } as Container;
}

/** What a board's tile opens at: how many screens of a design, or the part that changed. */
function boardWord(card: KnownCard, t: (k: string) => string): string {
  const n = card.design?.screens.length ?? 0;
  if (n) return ` · ${n === 1 ? t('studio.oneScreen') : t('studio.nScreens').replace('{n}', String(n))}`;
  return card.focus?.changed ? ` · ${t('studio.changedPart')}` : '';
}
