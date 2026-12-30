import { useEmbed } from '../../embed/embedMode';
import { softFocus } from '../../../lib/softFocus';
import { haptic } from '../../../lib/haptics';
import { Fragment, memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useMemo, type ReactNode } from 'react';
import { McpPicker } from './McpPicker';
import { asMcpHost } from './useMcpLive';
import { pickFiles, pickFolders, pickerError, isDesktop } from '../../../lib/desktop';
import { useVoiceCapture, canRetryTake, PHONE_MAX_TAKE_MS, PHONE_LONG_TAKE_MS, LOCAL_COPY_MAX_MS, STT_RETRIES, type TakeAudio, type TakeEvent, type TakePreview } from '../../../lib/voice/useVoiceCapture';
import { addPendingVoice, bubbleOnTakeEvent, dropPendingVoice, heldState, nextVoiceToSend, patchHeld, publishPendingVoice, readPendingVoice, stopPendingVoice, takeNote, type PendingVoice } from '../../../lib/voice/pendingVoice';
import { clockOf, deleteMacTake, settleMacTakes, takeAudioUrl } from '../../../lib/voice/liveTake';
import {
  NO_TAKE, takeReducer, takeFace, takeStatus, sendIsDoubleClick, lockKeyOf, escCancelsHeld,
  type TakeAction, type TakeBy, type TakeFace, type TakeHold, type TakeState,
} from '../../../lib/voice/takeState';
import { cancelNativeTake } from '../../../lib/voice/nativeMic';
import { holdEsc, takeCardForKey } from '../escOwners';
import { TakeActions, TakeLead, TakeLine, TakeLock } from './TakeBar';
import { usePhoneGlass } from '../../../hooks/usePhoneLayout';
import { usePhonePaneEvent } from '../../phone/PhoneChatInfo';
import { deleteTake, getByRef, putTake } from '../../phone/phoneVoiceStore';
import { recGesture, recRelease } from '../../phone/recGesture';
import { PhoneRecorder } from '../../phone/PhoneRecorder';
import { noteTakeSent, noteTakeStored } from '../../phone/PhoneVoiceBubble';
import { publishVoiceActivity, publishVoiceLevel } from '../../../lib/voice/voiceActivity';
import { VoiceMeter } from './VoiceMeter';
import {
  parseHotkey, matchesHotkey, releasesHotkey, isHeldChordRepeat, hotkeyLabel, isLatchKey, effectiveMode,
} from '../../../lib/voice/hotkey';
import { voicePrefs, refreshVoicePrefs, onVoicePrefs } from '../../../lib/voice/voicePrefs';
import { onSpeechMuted } from '../../../lib/voice/audioFocus';
import { readAloudEnabled, onReadAloud } from '../../../lib/voice/readAloud';
import { toggleReadAloud, wireReadAloudPersistence } from '../../../lib/voice/readAloudPersist';
import { primeReplyPlayer } from '../../../lib/voice/replyPlayer';

/** The exact text of the unspoken-answer notice, named so it can be RETRACTED without
 *  clobbering an unrelated message sharing the same row. */
/** The voice row's notices are i18n KEYS (`voice.note.*`), drawn through `t()`. */
const SPEECH_MUTED_NOTICE = 'voice.note.muted';
const ADDED_TO_DRAFT_NOTICE = 'voice.note.added';
import { registerPushToTalk, ownsPushToTalk, onScreen } from '../../../lib/voice/pushToTalkScope';
import { onExternalPushToTalk, onTakeCommand, takeKeyAct, type TakeKeyEdge } from '../../../lib/voice/externalPushToTalk';
import { DEFAULT_PUSH_TO_TALK } from '../../../lib/voice/hotkeyDefaults';

import { useVaultId, useInstanceEvent, emitInstance } from '../../../context/VaultContext';
import { readDeviceShell } from '../../../lib/uxMode';
import { useI18n } from '../../../context/I18nContext';
import { copyPickedPicture, uploadAgentFile, uploadAgentFileOutcome, uploadUntilReached } from '../../../lib/agentDrop';
import { isMacPhoneSurface } from '../../../lib/phoneSurface';
import { enterSends } from '../../../lib/enterKey';
import { PHONE_PHOTOS_PER_MESSAGE, jpegName, photoUploadSignal, preparePhonePhotoQueued, withPhotoUploadSlot } from '../../../lib/phonePhoto';
import { splitPhonePicks } from '../../../lib/phoneAttach';
import { compressPhoneVideoQueued, shouldCompressVideo } from '../../../lib/phoneVideo';
import { useAgentSessionStats, useClaudeAccounts, useToolAccounts, useUsageLimits, usePhoneDictation } from '../../../hooks/useAgentCapabilities';
import {
  effortLabel, effortsForModel, modelLabelFor, quotePath, isSignInCommand, isMcpCommand, contextLimitFor, usageLimits,
  fmtTokens, CONTEXT_TIGHT_PCT, contextBands, bandEdgesOf, contextReading, fitLadderToWindow, type ContextUsage,
  slashQueryAt, filterSlashCommands, applySlashCommand, type ModelConfig,
  mentionQueryAt, filterPeerMentions, groupPeerMentions, mentionListFit, applyPeerMention, addressedPeer,
  type PeerMention,
} from '../../../lib/agentComposer';
import { agentFileUrl, peerLogoUrl } from '../../../api/client';
import { usePeerMentions } from '../../../hooks/usePeerMentions';
import { DEFAULT_CHAT_MODE, type ChatMode } from '../../../lib/chatModes';
import { chatDefaultPatch, onAgentSettings, patchAgentSettings, readAgentSettings, savedChatDefault, savesDefault, superDefaultPatch } from '../../../lib/agentSettings';
import { claudeAccountOptions, toolAccountOptions } from './accountOptions';
import { useIsNewShell } from '../../../lib/uxMode';
import { savedDefaultReceipt } from './defaultReceipt';
import { MemberAutonomy } from '../../aiteam/AutonomyChip';
import { useAgents, findAgent } from '../../../hooks/useAgents';
import {
  composerBodyHeight, composerHeightBounds, composerPane, draftOnlyGrew, fieldContentHeight, keepFieldTextChildless, measureBodyChrome, readFieldMetrics,
  type FieldMetrics,
} from './composerHeight';
import {
  promptHistory, canRecallHistory, stepHistory, NO_HISTORY_NAV, type HistoryNav,
} from './chatEntities';
import {
  addAttachments, armTypedSend, boxHoldsSomething, composeOutgoing, unattachedInText, countsAsContent, disarmTypedSend, expandCardChips, dropRefs, dropSentAttachments, markInserted, nextAttachmentId, ownWords, pendingUploads,
  readScratch, removeAttachment, repend, setQuote, stagePicked, restoreRefs, setAttachmentPreview, settleAttachment, stageRefs, stageUpload, subscribeScratch, trackUpload, wasSent, type Attachment,
  attachedKindOf, attachmentStaged, freePreview, isAttachedKind, patchAttachment, releaseChips, setUploadWaiting, setVideoFrameHook, takeForHold, voicePending, type VoiceChip,
} from './composerScratch';
import { drawVideoFrame } from '../../../lib/videoFrame';
import { noteThreadSend, threadFilterOf, withAbout, withThreadAbout } from '../super/superThreadFilter';
import {
  GLYPH_IMAGE, deleteTokenAt, draftFromMessage, insertTakeAt, insertTokenAt, isChatReply, isMediaRef, isTokenRef, parseRefTokens, reconcileRefs, refLabel, refToken,
  refTokenId, sanitizePaste, copyPayload, adoptCopied, COMPOSER_CLIP_TYPE, stashCopy, readStash, snapSelection, stripTokens, tokensOnly,
} from './composerRefs';
import { MIRROR_TAIL, syncMirror } from './composerMirror';
import { useOpenBoardRef } from './useOpenBoardRef';
import { RefPopover, RefRuns, RefSrList, refMirrorSegments, refsInOrder } from './ComposerRefLayer';
import { usePicturePeek } from './PicturePeek';
import { persistDraft, readDraft, draftForBox, subscribeDraft, withHeld, type SavedDraft } from './composerDrafts';
import { Popover } from '../SkillPickerPopover';
import { ComposerModelPicker } from './model-picker/ComposerModelPicker';
import { Chevron, ModeMenu, ModeTrigger, ModelMenu, UsageMenu, type AccountOption, type ToolPick } from './ComposerMenus';
import { useMemoryVersionNumber } from '../../../memory-v1/version';
import { useAnchoredMenu, MENU_TRIGGER_ATTR } from './useAnchoredMenu';
import { ConcentricRings } from './UsageRings';
import type { ComposerHost, ComposerHostModel } from './composerHost';
import './composer.css';
import { useDictationReady } from '../../../lib/voice/useDictationReady';
import { HushIcon, MicIcon } from './voiceIcons';
import { MicSplit } from './MicSplit';
import { takeMode as readTakeMode, setTakeMode, onTakeMode, type TakeMode } from '../../../lib/voice/takeMode';
import { micVisible, micSetupSteps, micPressAction } from '../../../lib/voice/micMenu';
import { useMicPermission } from '../../../lib/voice/micPermission';
import { readPhoneMicPermission, isStandaloneApp, shouldShowMicHint, micHintSeen, markMicHintSeen } from '../../../lib/voice/phoneMicHint';
import { recordPhoneEvent } from '../../../lib/phoneConnLog';
import { REPLY_TO_RE } from '../../../lib/superTypes';
import { useStageCards } from '../super/stageCards';
import { noteOwnerWrote } from '../../../lib/ownerAtMac';
import { isDefaultTool, isOpenRouterModel, openRouterEffort, openRouterModelName, toolLabel } from '../../../lib/runtimeTools';
import { useChatPanelBus } from './ChatSidePanel';
import { GlobeGlyph, TerminalGlyph } from '../super/PagePanelView';
import { rememberLastChat } from '../../handsfree/phone/phoneRecord';

/** A staged video's first frame and length onto its chip (owner 2026-12-12); a frame drawn for a
 *  chip that has gone is freed. Set once for every composer: `stageUpload`/`stagePicked` call it. */
function drawStagedVideoFrame(convId: string, id: string, src: Blob | string): void {
  framingVideos.add(id);
  // A frame that will not come in time (a slow decoder, a stuck seek) never keeps the chip out of
  // his words: after FRAMING_WAIT_MS it goes in reading "Video", its frame filled in when it comes.
  const late = setTimeout(() => { if (framingVideos.delete(id)) patchAttachment(convId, id, {}); }, FRAMING_WAIT_MS);
  void drawVideoFrame(src).then((r) => {
    clearTimeout(late);
    framingVideos.delete(id);
    // Always a patch, so a chip waiting for its frame goes into the text either way (`ms: 0`: its
    // length could not be read, the chip reads "Video").
    const patch: Partial<Attachment> = { ...(r.poster ? { url: r.poster } : {}), ms: r.ms ?? 0 };
    if (!patchAttachment(convId, id, patch) && r.poster) freePreview(r.poster);
  }, () => { clearTimeout(late); framingVideos.delete(id); patchAttachment(convId, id, { ms: 0 }); });
}

/** Videos whose first frame is being drawn: their chip goes into the text once it is. */
const framingVideos = new Set<string>();
/** The longest a video's chip waits for its first frame before it goes in anyway. */
const FRAMING_WAIT_MS = 900;

/** The words a picture's, video's or voice note's chip reads in the text (owner 2026-12-12: never
 *  a file name): "Fotoğraf", a length ("0:12"); a file or folder its own name. */
function attachedLabel(a: Attachment, t: (k: string) => string): string {
  if (a.kind === 'image') return a.failed ? a.name : t('chat.photo.chip');
  if (a.kind === 'video') return typeof a.ms === 'number' && a.ms > 0 ? clockOf(a.ms) : t('chat.chip.video');
  if (a.kind === 'voice') return a.voice && a.voice.ms > 0 ? clockOf(a.voice.ms) : t('chat.chip.voice');
  return a.name;
}
setVideoFrameHook(drawStagedVideoFrame);

/** The recorded audio of each voice chip in the box or in a held message, by chip id: Try again
 *  writes it out again (a failed or garbled chip), the chip's popover plays it. */
const chipAudio = new Map<string, TakeAudio>();
/** A voice chip went (sent, removed, silent, dropped): its recording in memory and its copy on this
 *  device go with it (that store is shared with his sent voice messages and capped). The Mac's copy
 *  stays: a sent chip's take is bound to its message there. */
function forgetChip(c: { id: string; voice?: { local?: string } } | undefined): void {
  if (!c) return;
  // The desktop app's own copy of it too: it would come back as an unfinished recording.
  void chipAudio.get(c.id)?.copy?.drop();
  chipAudio.delete(c.id);
  if (c.voice?.local) void deleteTake(c.voice.local);
}

/** The store's recording a take's audio is, when it is one. */
function storedRef(a: TakeAudio | undefined): string | null {
  return a?.copy?.ref ?? (a?.url ? /\/voice\/take\/(vt_[0-9a-f]{32})\/audio/.exec(a.url)?.[1] ?? null : null);
}

const CONVERSATION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** How long a touch send waits for its own click (iOS sends it ~40 ms after the lift). */
const SEND_TAP_HOLD_MS = 600;

/** The phone's last chat (C5): only a real conversation (a UUID; a feed or peer host has none),
 *  titled by its first message so the off page can name it. Best effort: a failed write is silent. */
function rememberPhoneChat(vault: string | null, conversationId: string, superView: boolean, model: ComposerHostModel, sentText: string): void {
  if (!vault || !CONVERSATION_ID_RE.test(conversationId)) return;
  const first = [...model.history, ...model.items].find((it) => it.kind === 'user' && typeof it.text === 'string' && it.text.trim());
  const title = (first && 'text' in first && typeof first.text === 'string' ? first.text : sentText).trim().replace(/\s+/g, ' ').slice(0, 80);
  void rememberLastChat({ vault, conversationId, kind: superView ? 'super' : 'chat', title }).catch(() => {});
}

/**
 * The redesigned Agent Chat (beta) composer (task T6, plan rev.3) — replaced the inline
 * `ChatComposer` and is mounted by the `ChatPane` orchestrator against the pinned
 * contract C8.
 *
 * ── SEVERAL SURFACES, ONE COMPOSER ──────────────────────────────────────────────────
 * `ChatPane` (a live session), `PeerSessionCard` (a live session in another project) and the
 * agents channel and thread panel (no session at all — a post is an HTTP write and the answers
 * come from headless runs). They differ in what they HAVE, not in what a composer is, so the
 * difference is carried by props rather than by a second implementation: `session` is the
 * structural {@link ComposerHost} (a `ChatSession` satisfies it unchanged), and the `show*`
 * flags below draw a control only where something sits behind it; see composerHost.ts for why
 * that was worth doing.
 *
 * ── Draft discipline (preserved EXACTLY from the current `ChatComposer`) ────────────
 * The textarea's text is LOCAL React state, not derived from `session.getModel().draft`
 * on every render — safe because the pane never unmounts while its session is alive (see
 * chatSession.ts's header). `syncDraft` mirrors every keystroke into the model so an
 * EXTERNAL `sendText` (file drop routed by AgentSurface, a page-level skill insert) can
 * append to an accurate draft; its `draftEpoch` bump is what tells this composer to ADOPT
 * that appended value instead of clobbering free typing. `setFocusTarget` registers the
 * textarea so `session.focus()` (click-to-focus on the transcript, etc.) has a target.
 *
 * That mirror is also what makes the draft survive a RESPAWN, which is the one thing the
 * "never unmounts" rule above does not cover: a mode switch (and a permission switch into
 * Bypass, which the CLI refuses to apply live) replaces the session object, so this pane
 * unmounts and a fresh one mounts against the new session. AgentSurface reads `conv.draft`
 * off the outgoing session and hands it to the incoming one (`carryDraftInto`), and the
 * `useState` initializer below picks it up on first paint. The chips and the quote survive
 * the same respawn by a DIFFERENT route — they are keyed by conversation id, which no respawn
 * changes, so there is nothing to carry (see composerScratch.ts).
 *
 * ── Attachments (state 7) ───────────────────────────────────────────────────────────
 * Everything he attaches — a picture, a file, a folder, a picked element, a board item, the
 * message he replies to — is a chip IN the text at the caret (owner 2026-10-30: nothing sits
 * above the text), a token composerRefs.ts draws; the message is built from the chips where
 * they stand only at submit time, each followed by the words he wrote after it.
 *
 * They live in `composerScratch`, keyed by CONVERSATION id, not in this component's state —
 * along with the reply quote, which `ChatPane` reads from the same place. That is what makes
 * them survive the respawn case below (and it is why nothing here revokes an object URL on
 * unmount any more: an unmount is not evidence that the user is done with a chip).
 *
 * ── The chrome (D1-C) ───────────────────────────────────────────────────────────────
 * The toolbar is five controls: mode+permission, attach, spacer, usage ring, model+effort,
 * send. The Skills popover and its accent chip are GONE — the `/` menu below already lists
 * every command this session reported, including every skill, so a second door onto the
 * same list cost a control and taught two paths to one place. The idle placeholder names
 * the surviving one.
 *
 * Three of the toolbar's menus (mode / model+effort / usage) are absolutely-positioned
 * children of `.chat-cmp` under `useAnchoredMenu`, not `Popover`s — they are full-card-width
 * panels that line up with the composer's edges. The Attach menu stays a `Popover`: it is a
 * short list that clamps to its trigger. See ComposerMenus.tsx and useAnchoredMenu.ts.
 *
 * ── Parity with the terminal's readline (07-26) ─────────────────────────────────────
 * Two things the terminal pane gets free from the CLI's own readline, which a headless chat
 * has to build, and whose absence made the DEFAULT surface worse than the fallback one:
 *   QUEUE   — ⏎ while `busy` no longer no-ops. It STEERS: the message goes to the turn already
 *             running and the CLI folds it in at its next tool boundary (07-29 — the first cut
 *             held it back until the turn settled, which on a long turn made ⏎ useless for the
 *             correction it exists for). "Not this turn, the next one" is still available, as
 *             ⌥⏎ (once the ⇡ disc, gone 2026-11-07), and lands as an editable row in the strip above
 *             (QueuedMessages.tsx). The queue lives on the session model, not here, so it
 *             survives minimize/restore and drains where the busy edge is observed.
 *   HISTORY — ↑/↓ walk this conversation's own past prompts (`promptHistory`, newest first,
 *             `history` + `items` so a RESUMED chat can re-run its earlier turns). The nav
 *             state is local because it is a cursor into a view, not conversation state; the
 *             rules that keep it from eating a half-typed draft are pure and tested in
 *             chatEntities.ts (`canRecallHistory`, `stepHistory`).
 */

/** Drawn rather than typed as "+": a text plus inherits the label's font weight and optical
 *  size, so it sat heavier than the ✦ beside it. This one is stroked to match. */
function PlusIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
      <path d="M6 1.5v9M1.5 6h9" />
    </svg>
  );
}

// The voice line icons (mic, speaker, hush) live in `voiceIcons.tsx`, shared with the mic split.

// ── Memoized pieces: a keystroke re-renders the field row, not the whole card ─────────
//
// Every key is a `setDraft`, and the composer is ~2k lines of render: the toolbar, the
// mascot, the usage rings, the chip rows and any open menu used to re-render on every key
// (task: the desktop app stays light on an 8GB MacBook Air). The parts that do not read the
// draft live below behind `memo`, fed primitives and {@link useStableHandler}s, so they sit
// out a keystroke.

/** The latest `fn` behind one stable identity, so a memoized child is not re-rendered by a
 *  handler the composer rebuilds every render. */
function useStableHandler<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: A) => ref.current(...args), []);
}

/** The line under a grouped `@` list (`.chat-cmp-mention-more`): its height and gap, fixed in composer.css. */
const MENTION_MORE_PX = 41;

const MemoModeMenu = memo(ModeMenu);
const MemoModelMenu = memo(ModelMenu);
const MemoUsageMenu = memo(UsageMenu);

/**
 * The Super dock's page chip (owner 2026-10-25): the page the next message is written from. It is
 * context the dock stages, never something he attached, so it is not a chip in the text; and
 * nothing sits above the text any more (owner 2026-10-30), so it lives in the toolbar, beside
 * the attach button.
 */
const PageChip = memo(function PageChip({ page, convId }: { page: Attachment; convId: string }) {
  return (
    <div className="chat-cmp-page-chip" data-testid="chat-cmp-page-chip" title={page.name}>
      <span className="chat-cmp-attachment-glyph" aria-hidden>⌖</span>
      <span className="chat-cmp-page-chip-name"><PageChipName name={page.name} /></span>
      <button type="button" className="chat-cmp-chip-x" aria-label={`Remove ${page.name}`} onClick={() => removeAttachment(convId, page.id)}>✕</button>
    </div>
  );
});

/** The page chip's name: the page's own name whole, only the item after it clipped (a long
 *  board or view name must never hide which page it is). */
function PageChipName({ name }: { name: string }) {
  const cut = name.indexOf(' · ');
  if (cut < 0) return <span className="chat-cmp-page-label">{name}</span>;
  return (
    <span className="chat-cmp-page-row">
      <span className="chat-cmp-page-label">{name.slice(0, cut)}</span>
      <span className="chat-cmp-page-item">{name.slice(cut + 1)}</span>
    </span>
  );
}

/** The Attach `+` and its menu: files and folders, on the app's frosted glass. */
const AttachButton = memo(function AttachButton({ onPick }: {
  onPick: (kind: 'files' | 'folders', close: () => void) => void;
}) {
  // An app's frame has no native picker: a dropped file still lands.
  if (useEmbed()) return null;
  return (
    <Popover
      align="left"
      menuClassName="agent-composer-menu--glass"
      trigger={(open, toggle) => (
        <button type="button" className="chat-cmp-iconbtn" onClick={toggle} title="Attach files or folders" aria-label="Attach" aria-haspopup="menu" aria-expanded={open}>
          <PlusIcon />
        </button>
      )}
    >
      {(close) => (
        <div className="chat-cmp-menu-list">
          <button type="button" role="menuitem" onClick={() => { onPick('files', close); }}>Attach files…</button>
          <button type="button" role="menuitem" onClick={() => { onPick('folders', close); }}>Attach folders…</button>
        </div>
      )}
    </Popover>
  );
});

/** A paperclip, drawn (the hands-free phone's attach button: photos AND files). */
function PhotoIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.9-8.9a3.7 3.7 0 0 1 5.2 5.2l-8.9 8.9a1.8 1.8 0 0 1-2.6-2.6l8.2-8.2" />
    </svg>
  );
}

/**
 * The hands-free phone's attach control (task hands-free-phone-shows-every-picture…, D3): the `+`
 * menu's files, folders and task all need the Mac's own picker, so on the phone it is ONE button
 * that opens the phone's own sheet — photo library, camera, files. No `accept` (owner 2026-10-27:
 * a zip or any file must be pickable, `image/*` hid them) and no `capture`, so the sheet offers
 * all three; `multiple`, the composer keeps the first six.
 */
const PhotoButton = memo(function PhotoButton({ onFiles, label }: { onFiles: (files: File[]) => void; label: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className="chat-cmp-iconbtn chat-cmp-photobtn" onClick={() => input.current?.click()} title={label} aria-label={label} data-testid="phone-photo-button">
        <PhotoIcon />
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        data-testid="phone-photo-input"
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          // Cleared at once, so picking the same photo again still fires a change.
          e.currentTarget.value = '';
          if (files.length) onFiles(files);
        }}
      />
    </>
  );
});

/** The model + effort trigger. */
const ModelTrigger = memo(function ModelTrigger({ modelLabel, effortValue, disabled, open, onToggle, temporary = false, tag }: {
  modelLabel: string;
  /** A small tag after the model (Eco Plus: this Mac's saving mode chose Sonnet). */
  tag?: string;
  effortValue: string;
  disabled: boolean;
  open: boolean;
  onToggle: () => void;
  /** The pick is a temporary one (AI Team), not the default: the trigger is tinted. */
  temporary?: boolean;
}) {
  return (
    <div className="chat-cmp-model-wrap">
      <button
        type="button"
        {...{ [MENU_TRIGGER_ATTR]: '' }}
        className={`chat-cmp-modeltrigger${temporary ? ' chat-cmp-modeltrigger--temp' : ''}`}
        disabled={disabled}
        onClick={onToggle}
        title="Model and reasoning effort — switch applies from the next turn"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <span className="chat-cmp-modeltrigger-model">{modelLabel}</span>
        {effortValue && <span className="chat-cmp-modeltrigger-effort">{effortLabel(effortValue)}</span>}
        {tag && <span className="chat-cmp-modeltrigger-tag">{tag}</span>}
        <Chevron />
      </button>
    </div>
  );
});

// The ring geometry and drawing live in UsageRings.tsx, shared with a chat card's rate-limit ring.
/** The context meter, demoted to a ring — see the call site. `nudgeAt`/`hardAt` are the
 *  handoff thresholds when handoff is ON, else null. */
const UsageRingButton = memo(function UsageRingButton({ ctx, nudgeAt, hardAt, edges, open, onToggle }: {
  ctx: ContextUsage | null;
  nudgeAt: number | null;
  hardAt: number | null;
  /** The pane's band edges ({@link bandEdgesOf}): a Super child's ring splits at its own ladder. */
  edges: readonly number[];
  open: boolean;
  onToggle: () => void;
}) {
  // The gauge, as a ring. `ctx.pct` drives an arc over a 6.5px-radius circle; the full
  // reading stays reachable as the button's title (a hover) and as `aria-valuetext` (a
  // screen reader) — demoted, never deleted.
  // A window nobody knows draws the empty mark: no arc, no percentage, the tokens in words.
  const limit = ctx?.limit ?? null;
  const bands = ctx && limit !== null ? contextBands(ctx.used, limit, edges) : [];
  const isTight = !!ctx && (ctx.pct ?? 0) >= CONTEXT_TIGHT_PCT;
  // The handoff threshold. Same guard as the bar's marker: only when handoff is ON and the
  // threshold actually falls INSIDE the window, so the notch can never land on the seam at
  // 12 o'clock where it would read as a rendering artefact. The notch's ANGLE is now a
  // per-band fraction (computed at the ring below) rather than a fraction of the whole
  // window — three arcs means "20% of the window" is no longer a single place on the mark.
  const handoffOn = nudgeAt != null && limit !== null && nudgeAt > 0 && nudgeAt < limit;
  const ctxReading = ctx && limit === null
    ? `Context: ${fmtTokens(ctx.used)} tokens used. This model's window size is not known.`
    : ctx && limit !== null
    ? `Context window ${ctx.pct}% — ${fmtTokens(ctx.used)} of ${fmtTokens(limit)} used, ${fmtTokens(Math.max(0, limit - ctx.used))} free`
      + (handoffOn ? ` · ECO asks at ${fmtTokens(nudgeAt!)}, insists at ${fmtTokens(hardAt ?? 0)}` : '')
    : 'Session usage';
  return (
    <button
      type="button"
      {...{ [MENU_TRIGGER_ATTR]: '' }}
      className="chat-cmp-usagebtn"
      data-tight={isTight}
      onClick={onToggle}
      title={ctxReading}
      aria-label={ctxReading}
      aria-haspopup="menu"
      aria-expanded={open}
    >
      <ConcentricRings
        role={limit !== null ? 'meter' : undefined}
        aria-valuemin={limit !== null ? 0 : undefined}
        aria-valuemax={limit !== null ? 100 : undefined}
        aria-valuenow={limit !== null ? ctx?.pct ?? undefined : undefined}
        aria-valuetext={limit !== null ? ctxReading : undefined}
        aria-hidden={limit !== null ? undefined : true}
        rings={(bands.length ? bands : [null, null, null]).map((band) => ({
          band: band?.key,
          frac: band?.frac ?? 0,
          // The notch rides whichever ring's band actually CONTAINS the threshold, so
          // the mark and the arc it qualifies can never drift apart. On the SHIPPED
          // ladder it therefore draws nothing at all, and that is the correct answer:
          // the default threshold IS the first band edge, so the seam between ring 1
          // and ring 2 already marks it and a second tick on top would be noise. The
          // branch stays live for a vault that has tuned `--nudge-at` off an edge.
          notchFrac: band && handoffOn && nudgeAt! > band.from && nudgeAt! < band.to
            ? (nudgeAt! - band.from) / (band.to - band.from)
            : null,
        }))}
      />
    </button>
  );
});

/** The phone take's slide distances (px): left this far cancels, up this far locks. */

/** Instance-bus event: `{text}` seeds an empty, visible composer (see the listener below). */
export const COMPOSER_PREFILL_EVENT = 'dc-composer-prefill';

/** The globe (plan D4): opens this chat's Browser tab on the right. Only where the panel can host it (a desktop pane wide enough). */
function ChatBrowserButton() {
  const { t } = useI18n();
  const bus = useChatPanelBus();
  if (!bus?.hostsBrowser) return null;
  const label = t('super.browser.open');
  return (
    <button type="button" className="chat-cmp-iconbtn" data-testid="chat-cmp-browser" onClick={bus.showBrowser} title={`${label} (⇧⌘B)`} aria-label={label}>
      <GlobeGlyph />
    </button>
  );
}

/** The terminal (owner 3 Dec): opens this chat's Terminal tab on the right, or switches to it. */
function ChatTerminalButton() {
  const { t } = useI18n();
  const bus = useChatPanelBus();
  if (!bus?.hostsTerminal) return null;
  const label = t('super.terminal.open');
  return (
    <button type="button" className="chat-cmp-iconbtn" data-testid="chat-cmp-terminal" onClick={bus.showTerminal} title={label} aria-label={label}>
      <TerminalGlyph />
    </button>
  );
}

/** The phone recorder's press: where it began, whether it went hands free, when, and which finger. */

export function Composer({
  session, model, effort, modelConfig, onModelChange, onEffortChange, busy, connected, linkLost = false,
  quote, onClearQuote, permissionMode = 'auto', projectPermissionMode,
  onPermissionModeChange, onSignIn, mcpPicker, onPeerMessage,
  mode = DEFAULT_CHAT_MODE, onModeChange, agent = '', hidePermission = false, idle = false, toolPick, onSetModelDefault, shelved = false, checkoutChip,
  mentions, renderMentionFace, renderMentionRow, mentionsLabel = 'Connected projects', mentionsMore,
  idlePlaceholder, busyPlaceholder, unavailable, sendVia,
  showModel = true,
  modelMenu,
  activeAccountId = '', onAccountChange, superView = false, onRefJump,
  contextHandoff: paneHandoff, onContextHandoffChange, folded = false, onFieldTap, onQueued, onSent,
  leadSlot, modelSlot, quietRefs = false, dictate = false, onHold,
}: {
  session: ComposerHost;
  /** A surface's own leading control in place of the mode trigger (the whiteboard's Quick /
   *  Super pick, owner 2026-11-24: "the chat composer, overridden in one or two places"). */
  leadSlot?: ReactNode;
  /** A surface's own model control in place of the model + effort trigger (the whiteboard's
   *  quick edit runs on its own model pick, any tool). */
  modelSlot?: ReactNode;
  /** A ref chip staged from outside (a board element selected on the canvas) and a draft the
   *  host replaced land without moving the keyboard into the box: the canvas keeps its keys. */
  quietRefs?: boolean;
  /** Every take is written into the box, whatever the mic menu says (a Studio comment: words he
   *  reads before they are posted). */
  dictate?: boolean;
  /** A send waits for its picture's upload (true), and that wait is over (false, after the send). */
  onHold?: (held: boolean) => void;
  /** Phone: the reader has scrolled up, so an empty composer folds to one row. */
  folded?: boolean;
  /** Phone: a tap on the text field, which takes the transcript to its end. A tap and not focus:
   *  the app also focuses this field itself, and that must never move the reader. */
  onFieldTap?: () => void;
  /** A message went to the queue at his press (⌥⏎, or a turn that could not take it): the
   *  moment the Super view moves for it, never its later drain. */
  onQueued?: () => void;
  /** A message left this box (sent, steered, queued or parked): the phone's agenda view closes
   *  on it so he lands in the chat with his message in view (owner 2026-12-05). */
  onSent?: () => void;
  model: string;
  effort: string;
  modelConfig: ModelConfig;
  onModelChange: (id: string) => void;
  onEffortChange: (level: string) => void;
  busy: boolean;
  connected: boolean;
  /** The link is really gone (`ChatSession.linkLost`), not just being taken up again. */
  linkLost?: boolean;
  /**
   * THIS SESSION's permission mode — what the running `claude` process is actually under, not
   * the project's remembered default for the NEXT one.
   *
   * The distinction is the whole reason this doc changed: a handoff-spawned session is forced
   * to `auto` even inside a project whose remembered default is `bypass`, so rendering the
   * remembered value would print "bypass" over a process running `--permission-mode auto`.
   * A security indicator that can disagree with the process is worse than no indicator.
   * `ChatPane` owns the resolution (the CLI's own `conv.permissionMode`, falling back to
   * `session.bypass`); this composer renders what it is handed, verbatim, and reports a
   * change.
   *
   * OPTIONAL only because a surface with no mode trigger has no session whose permission it
   * could report (the agents channel's runs are headless, under a permission mode set by the
   * delivery path and not by this control). A surface that DOES draw the trigger must pass it —
   * the fallback below exists to keep the type honest, not as a value worth rendering.
   */
  /** This pane's context-handoff toggle, as the SERVER has it on disk (ChatPane forwards
   *  `conv.contextHandoff`). Absent ⇒ the ring draws no notch and the popover no switch,
   *  which is exactly what an unpinned pane or a pre-feature server should render. */
  contextHandoff?: { enabled: boolean; nudgeAt: number; hardAt: number; remindEvery: number };
  onContextHandoffChange?: (enabled: boolean) => void;
  permissionMode?: 'auto' | 'bypass';
  /**
   * The PROJECT's remembered permission default — what `onPermissionModeChange` actually
   * writes, as opposed to what `permissionMode` above DISPLAYS.
   *
   * Forwarded straight to `ModeMenu`, which names both scopes in its note (see its prop doc).
   * This composer holds the two apart rather than merging them: they answer different
   * questions, and the whole reason the indicator is trustworthy is that it shows the session
   * rather than the default.
   */
  projectPermissionMode?: 'auto' | 'bypass';
  /** OPTIONAL for the same reason as {@link onModeChange}, and the two travel together:
   *  they are the two halves of one trigger, so a surface that offers neither draws none. */
  onPermissionModeChange?: (mode: 'auto' | 'bypass') => void;
  /** The quoted-reply text (state 11's ↩ Quote-reply), or `null` when nothing is queued.
   *  Owned by the orchestrator (`ChatPane`, wave 4) — this composer only renders/consumes it. */
  quote: string | null;
  /** Dismiss the queued quote WITHOUT sending (the chip's ✕). Also called by this
   *  composer itself right after a successful submit, since sending consumes the quote. */
  onClearQuote: () => void;
  /** Take over a submitted `/login` (or `/logout`): this engine is headless and answers both
   *  with "isn't available in this environment", so sending them would spend a turn to be told
   *  nothing. The handler opens an interactive terminal Claude tab that CAN run the flow. */
  onSignIn: () => void;
  /**
   * `/mcp` opens the MCP popover above the composer (task mcp-management) instead of being
   * sent: the engine ANSWERS that command with a sentence pointing at a terminal. OPTIONAL: a
   * host with no live chat behind it (a peer session card) leaves the command alone.
   */
  mcpPicker?: boolean;
  /**
   * Take over a message ADDRESSED to a connected project (`@acme-payments …`). Like `onSignIn`, this
   * is a message this session must not send: it belongs to another project's agent, and
   * forwarding it here would get a confident answer from the wrong brain — the worst possible
   * failure, because it looks exactly like a right one.
   *
   * The handler opens a live session in that peer (see PeerSessionCard). OPTIONAL: without it
   * the mention is just text and reaches the local agent as written, which is the correct
   * degradation for a surface that has not wired peer sessions.
   */
  onPeerMessage?: (peer: PeerMention, body: string) => void;
  /**
   * How this conversation's agent is briefed to WORK (plain / plan / develop). OPTIONAL with a
   * default so this file compiles and renders the moment it lands: `ChatPane` wires the real
   * value a wave later, and until it does the trigger reads "Basic" — which is exactly what an
   * unwired session is running.
   */
  mode?: ChatMode;
  /** Inert by default for the same reason — see `mode`. */
  onModeChange?: (mode: ChatMode) => void;
  /** The agent this chat speaks as (`''` = Claude), shown on the trigger. */
  agent?: string;
  /** No permission switch in the mode menu: a surface whose permission handler does nothing
   *  (the peer session card). Agent and member chats hide it on their own. */
  hidePermission?: boolean;
  /** Nothing runs yet (the landing, a parked tab): a permission change waits for the start,
   *  so the switch's note never says it reloads a chat. */
  idle?: boolean;
  /** Claude / Codex in the model menu (Track T W1). Absent = no tool choice on this composer. */
  toolPick?: ToolPick;
  /**
   * OVERRIDE for "Set as default" — not the thing that makes the button work.
   *
   * The write is SELF-CONTAINED here: `saveModelDefault` below persists `chatDefaultModel` /
   * `chatDefaultEffort` to `~/.dreamcontext/agent-ui.json` via `patchAgentSettings`, because
   * this component already holds both values the write needs and the settings module is a
   * plain import — routing it through the pane would add a hop carrying no decision. So the
   * footer is ALWAYS rendered and the default is ALWAYS persisted; no caller supplies this
   * prop today and none needs to.
   *
   * Pass it only to do something ELSE with the gesture (write somewhere other than the
   * settings blob, confirm first). Doing so REPLACES the built-in write — it does not run
   * alongside it. NOTE: `ModelMenu` hides its footer when given no `onSetDefault`, but that
   * arm is unreachable from here — this composer always hands it `saveModelDefault`.
   */
  onSetModelDefault?: () => void;
  /** The pinned shelf has an open row docked to this card's top edge, so the card squares its
   *  top corners and the two read as one object. Off until the shelf exists. */
  shelved?: boolean;
  /** The pane's checkout chip (`CheckoutChips`), drawn in the bottom row right after the `+`.
   *  Absent where the pane has no shelf (a peer panel, a bare surface). */
  checkoutChip?: ReactNode;
  /**
   * WHO the `@` menu offers, supplied by the caller instead of fetched.
   *
   * Absent (the chat) = this vault's CONNECTED PROJECTS, fetched by `usePeerMentions`. Supplied
   * (the agents channel) = the caller's own roster, which no per-vault peer endpoint answers
   * for; `[]` (a thread panel) = nobody to address.
   *
   * One picker, two sources — the alternative was a caller keeping its own `@` menu: a second
   * mention parser, a second keyboard handler, a second caret-restore trick, all of which had
   * to be right twice. `PeerMention` is the shape both speak, so a roster entry arrives as one
   * and everything downstream — the filter, the token rewrite, the highlight mirror — is the
   * code the chat already ships.
   *
   * NOTE the deliberate asymmetry with `onPeerMessage`: supplying `mentions` says "these names
   * are addressable", not "route to them". The agents channel sends `@name` as TEXT (its host
   * resolves the delivery), so it passes no `onPeerMessage` and nothing is intercepted.
   */
  mentions?: PeerMention[];
  /**
   * Draw a mention row's face yourself. Absent (the chat) = the peer's logo, or the `◈` glyph.
   * The agents channel passes its `AgentAvatar`, so an agent without a photo shows its initials
   * as it does everywhere else on that page, not a glyph that means "connected project".
   */
  renderMentionFace?: (p: PeerMention) => ReactNode;
  /**
   * Draw a mention row's whole content yourself, on ONE line (Threads: face, name, its project).
   * Absent = the face, `@token` and the one-liner under it. Only what the row shows changes: the
   * keyboard, the filter and the token written stay the Composer's.
   */
  renderMentionRow?: (p: PeerMention) => ReactNode;
  /** The `@` listbox's accessible name. Absent = "Connected projects", which is what the chat
   *  offers; a caller whose `mentions` are something else names them. */
  mentionsLabel?: string;
  /** The line that stays under a grouped `@` list with more in it than is on screen. */
  mentionsMore?: string;
  /**
   * Replaces the IDLE placeholder only — the busy and connecting arms are saying something
   * more urgent than where to find a feature and are never overridden.
   *
   * The default names the `/` menu, which is the right pointer for a surface that HAS one. A
   * host with no slash commands (no CLI reported any) pointing at them would be advertising a
   * menu that never opens.
   */
  idlePlaceholder?: string;
  /** Replaces the BUSY placeholder: a tool that takes no message inside a turn says the message
   *  waits for the turn's end (D16: "Tur bitince gönderilir (tur içinde mesaj Gemini'de yok)"). */
  busyPlaceholder?: string;
  /** A host's own delivery: nothing reaches the session. False = refused, the box keeps it all. */
  sendVia?: (message: string) => boolean;
  /**
   * The field is DOWN for a reason of the surface's own, and this is the sentence that says
   * which. Present ⇒ the field and Send are disabled and the placeholder is `reason`.
   *
   * Deliberately NOT `connected: false`, which was the first shape of this and was wrong:
   * `connected` means the TRANSPORT has not settled, and it is read by two things that have
   * nothing to do with composing — `useUsageLimits` and `useClaudeAccounts`, the account's
   * 5-hour and weekly caps, which are machine-global and shared by every pane. The agents
   * channel is down for a completely different reason (one run per project at a time, and
   * another agent holds the slot), and expressing that as `connected: false` froze those
   * polls for the whole duration of every run — and drew NO usage button at all on a page
   * first opened mid-run, since the query had never fetched. Exactly the reading a channel
   * about to spend a headless run most wants in front of it, missing exactly when it matters.
   */
  unavailable?: { reason: string };
  /**
   * Draw the model + effort trigger. Default ON, because every surface that composes into a
   * process the USER is choosing a model for has something behind it.
   *
   * Off for the agents channel, and not as a simplification: an automation runs on the model
   * IT is configured with, so a trigger there would read as "pick the model for this run" and
   * change nothing. Same rule as `showMode`/`showAttach` below — a control is drawn when there
   * is something behind it.
   */
  showModel?: boolean;
  /**
   * The model menu's extra slots, for a surface whose pick is TEMPORARY rather than a new
   * default (AI Team): a head above the list, a foot that replaces "Set as default", the row
   * tagged "Default", and a tinted trigger while the pick differs from it.
   */
  modelMenu?: { head?: ReactNode; foot?: ReactNode; defaultId?: string; temporary?: boolean };
  /** Which account THIS conversation is running on, so the picker can mark it. '' means the
   *  server resolved the default and no explicit account was named. */
  activeAccountId?: string;
  /** Absent ⇒ the picker's rows are read-only. Present ⇒ picking one RESPAWNS this
   *  conversation on that account, at the turn boundary. */
  onAccountChange?: (accountId: string) => void;
  /**
   * The Super view (owner 2026-10-24): an agenda ↩ or a message ↩ drops a reference chip INTO
   * the text at the caret (composerRefs.ts), several per message. A normal chat's ↩ is a
   * chip at the caret too (owner 2026-10-30), its block the quote; its text is sent as typed.
   */
  superView?: boolean;
  /** A reply chip's "Go to message": scroll the transcript to the message it names. */
  onRefJump?: (ref: string, from: 'super' | 'owner') => void;
}) {
  // Which project a pasted image is uploaded into. From THIS subtree, never a module global:
  // with several projects live in one window the bytes would otherwise land in the temp dir of
  // whichever chip the user last touched.
  const { vault, bus } = useVaultId();
  const { t } = useI18n();
  // Memory V1 (plan hafiza-v2-ayar): the mode chip and menu show this project's brief versions.
  const memoryVersion = useMemoryVersionNumber();
  // Re-read on every render (the pane re-renders on every applied event — see ChatPane): this
  // is the live conversation model, not a snapshot.
  const conv = session.getModel();
  const [draft, setDraft] = useState(() => conv.draft);
  // `/mcp` — the popover opens as soon as the draft IS the command (typed, not sent).
  const [mcpOpen, setMcpOpen] = useState(false);
  /** The popover was opened by SENDING `/mcp` (which clears the draft), not by typing it. */
  const mcpSentRef = useRef(false);
  /** Whether an open was asked for since the last close — read by the effect below so a closed
   *  popover is not closed again on every keystroke (that same-value set cost React a second
   *  commit per key, verify:idle-load k). Written WITH every open and close, never from render:
   *  a keystroke rendering before a queued open lands must still see it and close it. */
  const mcpOpenRef = useRef(false);
  useEffect(() => {
    if (mcpPicker && /^\/mcp$/.test(draft.trim())) { mcpOpenRef.current = true; setMcpOpen(true); }
    // The draft moved on (backspaced, kept typing): the popover is not what is being typed any more.
    // An empty draft right after SENDING the command keeps the popover; emptied by hand, it closes.
    else if (mcpOpenRef.current && !isMcpCommand(draft) && !(mcpSentRef.current && !draft.trim())) { mcpOpenRef.current = false; setMcpOpen(false); }
    if (draft.trim()) mcpSentRef.current = false;
  }, [draft, mcpPicker]);
  const closeMcp = useCallback(() => {
    mcpOpenRef.current = false;
    setMcpOpen(false);
    mcpSentRef.current = false;
    if (isMcpCommand(draft)) { setDraft(''); session.syncDraft(''); }
  }, [draft, session]);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  /** The text an app prefilled into this box (C3): a send of a draft that still holds it is the
   *  app's words, not his, so it carries no typed mark. Cleared by the send and by an empty box. */
  const prefilledRef = useRef<string | null>(null);
  useEffect(() => { if (!draft.trim()) prefilledRef.current = null; }, [draft]);

  // A page asked this project's Chat to start with a ready message (the Apps page's empty state
  // seeds `/apps `). Only an EMPTY, visible composer takes it: never over a half-typed draft.
  useInstanceEvent<{ text?: unknown; accepted?: boolean; notSuper?: boolean }>(COMPOSER_PREFILL_EVENT, (detail) => {
    if (shelved || !detail || typeof detail.text !== 'string' || detail.accepted || draft.trim()) return;
    // A publish handoff is never the Super's: it falls through to a new develop chat.
    if (superView && detail.notSuper) return;
    // Visible means on screen: a composer of a tab that is not showing would swallow the ask.
    if (!taRef.current || taRef.current.getClientRects().length === 0) return;
    detail.accepted = true;
    prefilledRef.current = detail.text.trim() || null;
    setDraft(detail.text);
    session.syncDraft(detail.text);
  });

  // ── Caret after a PROGRAMMATIC draft replacement ─────────────────────────────────
  //
  // Applied in the SAME commit the new value lands, not a frame later. An `rAF` loses the
  // race against fast typing and splices the following keystrokes into the middle of what was
  // just inserted — measured, not theorised: picking `@alpha` from the menu and immediately
  // typing "just you: ping" produced `@alpha  pingjust you:` (a scripted keyboard types faster
  // than a hand, which is where this surfaced).
  //
  // This fix came from a second composer that was retired in favour of this one. Porting it
  // here rather than leaving it behind is the whole dividend of there being a single composer:
  // the better of two implementations wins once, for every surface. It covers all three
  // replacement paths — the `@` menu, the `/`
  // menu, and a prompt recalled with ↑ (whose caret goes to the end, so it also asks the field
  // to scroll there).
  const pendingCaret = useRef<{ pos: number; scrollToEnd?: boolean; quiet?: boolean } | null>(null);
  useLayoutEffect(() => {
    const want = pendingCaret.current;
    const ta = taRef.current;
    if (!want || !ta) return;
    pendingCaret.current = null;
    // A quiet insert (a board element's chip) places the caret without taking the keyboard.
    // On a phone only a tap raises the keyboard: an insert keeps a focused box focused, nothing more.
    if (!want.quiet || document.activeElement === ta) softFocus(ta);
    ta.setSelectionRange(want.pos, want.pos);
    if (want.scrollToEnd) ta.scrollTop = ta.scrollHeight;
  }, [draft]);

  // ── Prompt history (↑/↓) ─────────────────────────────────────────────────────────
  // The terminal pane gets this from the CLI's own readline; a headless chat has to build it,
  // and the only honest source is what this conversation has already sent — including the
  // replayed `history` of a resumed one, since re-running an earlier turn is half the point of
  // resuming. Derived per render rather than held in state: it changes only when a message is
  // sent, and a snapshot would go stale exactly then.
  const historyEntries = promptHistory(conv.history, conv.items);
  const [nav, setNav] = useState<HistoryNav>(NO_HISTORY_NAV);
  // Mirrored in a ref because `syncSlash` runs in the SAME handler that ends a walk and has to
  // see the new value, not the pre-update render's.
  const navRef = useRef(nav);
  const setNavBoth = (next: HistoryNav) => { navRef.current = next; setNav(next); };
  /** Move the textarea (and the mirrored model draft) to a recalled prompt. */
  const applyRecalled = (text: string) => {
    setDraft(text);
    session.syncDraft(text);
    // Caret to the END of the recalled text: you recall a prompt to extend or re-send it, and
    // a caret parked at 0 would also mean the next ↑ is read as "recall again" (see
    // canRecallHistory) when the user meant to move within the line. Synchronous, via
    // `pendingCaret` — a recall is entered from an empty draft with the caret at 0, so losing
    // the race here PREPENDS the next keystrokes instead of appending them.
    pendingCaret.current = { pos: text.length, scrollToEnd: true };
  };
  const recall = (dir: 'back' | 'forward'): boolean => {
    const staged = superView ? readScratch(convId).attachments.filter((a) => (a.kind === 'about' || a.kind === 'card') && !a.pending) : undefined;
    const stepped = stepHistory(historyEntries, nav, dir, draft, staged);
    if (!stepped) return false;
    setNavBoth(stepped.nav);
    if (!superView) { applyRecalled(stepped.text); return true; }
    // The Super view: a sent message comes back with its chips, never its header text; ↓ back
    // to the stash stages the chips it held.
    const back = stepped.refs
      ? { draft: stepped.text, refs: [...stepped.refs] }
      : draftFromMessage(stepped.text, { mint: nextAttachmentId, words: refLabelWords, fits: chipFits(), card: stageCards?.cardOf });
    stageRefs(convId, back.refs, back.draft);
    applyRecalled(back.draft);
    return true;
  };

  // ── Preserved verbatim: focus-target registration ────────────────────────────────
  useEffect(() => {
    session.setFocusTarget(taRef.current);
    return () => session.setFocusTarget(null);
  }, [session]);

  // ── Preserved verbatim: draftEpoch adoption (rewind prefill / external sendText) ──
  const draftEpoch = session.getModel().draftEpoch;
  useEffect(() => {
    if (draftEpoch > 0) {
      let adopted = session.getModel().draft;
      {
        if (superView && session.getModel().draftEpochReason === 'rewind') {
          // A rewound message comes back with its chips (plan R3-2): read once, written back to
          // the session, and the reason consumed, so a remount never converts it again.
          const back = draftFromMessage(adopted, { mint: nextAttachmentId, words: refLabelWords, fits: chipFits(), card: stageCards?.cardOf });
          adopted = back.draft;
          session.syncDraft(adopted);
          stageRefs(convId, back.refs, adopted);
          session.clearDraftEpochReason?.();
        } else {
          // An external append (a dropped file, a respawn's carried draft): its tokens are
          // matched by id against what this conversation has staged (pictures in every view).
          // A normal chat reads chips only while a picture is staged or a token is in (isolates
          // he pasted are never mistaken for a damaged chip).
          const staged = readScratch(convId).attachments;
          if (superView || parseRefTokens(adopted).length > 0 || staged.some((a) => isTokenRef(a) && !a.pending)) {
            const r = reconcileRefs(adopted, staged, adopted.length, { mint: nextAttachmentId });
            if (r.draft !== adopted) { adopted = r.draft; session.syncDraft(adopted); }
            // A picture whose chip stayed behind (the text came from another conversation) is a
            // not-attached chip here, never its name as words.
            if (r.lost.length) addAttachments(convId, r.lost);
            // An attachment whose chip the new draft lacks (a rewind's prefill) is put back, not lost.
            const pics = r.dropped.filter(isMediaRef).map((a) => a.id);
            if (pics.length) repend(convId, pics);
            const rest = r.dropped.filter((a) => !isMediaRef(a)).map((a) => a.id);
            if (rest.length) dropRefs(convId, rest);
          }
        }
      }
      setDraft(adopted);
      // The session replaced the draft wholesale (a rewind prefill, a dropped file's path), so
      // any history walk in progress is over — its stash describes a draft that no longer
      // exists, and ↓ restoring it would throw the new text away.
      setNavBoth(NO_HISTORY_NAV);
      const ta = taRef.current;
      if (ta && !quietRefs) {
        softFocus(ta);
        // The caret follows an external append to the end of the text.
        requestAnimationFrame(() => { try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch { /* detached */ } });
      }
    }
  }, [session, draftEpoch]);

  // ── Attachments (state 7) — staged per CONVERSATION, folded into the message at submit ──
  // The chips live in `composerScratch`, keyed by the conversation id, NOT in this component:
  // a mode/permission respawn unmounts this pane, and chips staged against the conversation
  // must outlive the process the way the conversation itself does. That module owns their
  // object URLs too, so there is no revoke-on-unmount here any more — an unmount is no longer
  // evidence that the user is done with a chip. See composerScratch.ts's header.
  //
  // Local state mirrors the store so React re-renders; the SUBSCRIPTION is what makes an
  // upload that settles after a respawn reach the new pane. `submit` reads the store directly
  // rather than a ref, which is what retired the old "ref first, state second" hazard: there
  // is no second copy left to be a render behind.
  // The SCRATCH key — the attachment chips and the reply quote. Normally the conversation id,
  // for the reasons composerScratch.ts gives; a host with no conversation supplies its own,
  // because `''` is not a key, it is the ABSENCE of one, and two such hosts sharing it would
  // share a bucket (a file staged in one reappearing in the other).
  const convId = session.scratchId || session.claudeId;
  /** The project the kept draft is stored under (`ComposerHost.draftHome`). */
  const draftHome = session.draftHome === undefined ? vault : session.draftHome;
  const [attachments, setAttachments] = useState<Attachment[]>(() => readScratch(convId).attachments);
  /** Why the last Attach files…/folders… opened nothing (null: it opened, or was cancelled). */
  const [pickNotice, setPickNotice] = useState<string | null>(null);
  /** The Super dock's page chip, drawn in the toolbar: every other attachment is a chip IN the
   *  text. A staged one with no token yet goes in at the caret (below). */
  const pageChip = attachments.find((a) => a.kind === 'page');
  useEffect(() => {
    setAttachments(readScratch(convId).attachments);
    return subscribeScratch(convId, (next) => setAttachments(next.attachments));
  }, [convId]);

  // ── Inline reference chips (the Super view, owner 2026-10-24; pictures everywhere, 10-27) ──
  // A chip is a token in the draft (composerRefs.ts); these keep it whole. About chips come only
  // from the Super view; a picture chip from a paste, a drop or the phone's picker in any view. The caret never
  // stops inside one, a delete takes it whole, a paste never forges one, and a ↩ puts its
  // token where the caret last was, even when the box was not focused (the agenda's ↩).
  /** Where a ↩ or a voice take lands: the caret as of the last select, change or blur. */
  const lastCaretRef = useRef<number | null>(null);
  /** The caret before the last selection change: which way a caret travelled into a token. */
  const prevCaretRef = useRef(0);
  /** An IME composition is open: the caret and the text are the IME's until it ends. */
  const composingRef = useRef(false);
  const [fieldFocused, setFieldFocused] = useState(false);
  /** The chip flashing (the same target pressed again, a pasted copy of one): its attachment id. */
  const [flashing, setFlashing] = useState<string | null>(null);
  /** The stage's cards (the handed-over Super chat only): a recalled card chip's icon or picture. */
  const stageCards = useStageCards();
  const refLabelWords = { question: t('super.agenda.aboutAQuestion'), super: t('super.ref.super'), own: t('super.ref.own'), card: t('super.ref.card') };

  /**
   * A chip's widest share of its field (plan criterion 8): a label is clipped further until its
   * chip, measured in the textarea's own font, is at most 60% of the field. Keeps the phone's
   * chips on one line whatever the letters are; on a wide field the grapheme cap binds first.
   */
  const measureRef = useRef<CanvasRenderingContext2D | null>(null);
  const chipFits = (): ((label: string) => boolean) | undefined => {
    const ta = taRef.current;
    const field = ta?.parentElement?.getBoundingClientRect().width ?? 0;
    if (!ta || field <= 0) return undefined;
    measureRef.current ??= document.createElement('canvas').getContext('2d');
    const ctx = measureRef.current;
    if (!ctx) return undefined;
    // From the longhands: the computed `font` shorthand is '' in some engines, and a canvas
    // left on its default font would measure every label as fitting.
    const cs = getComputedStyle(ta);
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    return (label) => ctx.measureText(`● ${label}`).width <= 0.6 * field;
  };

  /** Flash a staged chip and put the caret right after it. */
  const flashRef = (attId: string) => {
    const att = readScratch(convId).attachments.find((a) => a.id === attId);
    const ta = taRef.current;
    if (!att || !ta) return;
    const span = parseRefTokens(ta.value).find((x) => x.id === refTokenId(att));
    setFlashing(attId);
    window.setTimeout(() => setFlashing((cur) => (cur === attId ? null : cur)), 700);
    if (!span) return;
    const pos = Math.min(ta.value.length, span.end + (ta.value[span.end] === ' ' ? 1 : 0));
    ta.focus();
    ta.setSelectionRange(pos, pos);
    lastCaretRef.current = pos;
  };

  // A ↩ staged a ref (`insertRef`, pending): its token goes in at the caret, then it is staged
  // for good. A walk through ↑ history ends here (a recalled entry is now his draft, with a chip).
  const flashSeenRef = useRef(new Map<string, number>());
  useEffect(() => {
    for (const a of attachments) {
      if (a.kind !== 'about' || !a.flash || flashSeenRef.current.get(a.id) === a.flash) continue;
      flashSeenRef.current.set(a.id, a.flash);
      flashRef(a.id);
    }
    // Read live, not from this render: on a mount that also adopts a rewind, that effect has just
    // re-staged the refs and rewritten the draft.
    // A video waits (well under a second) for its first frame and length, so its chip goes in
    // reading "0:12", never relabelled under his caret.
    const pending = readScratch(convId).attachments.filter((a) => isTokenRef(a) && a.pending && !(a.kind === 'video' && framingVideos.has(a.id)));
    if (!pending.length) return;
    let next = session.getModel().draft;
    let caret = lastCaretRef.current ?? next.length;
    caret = snapSelection(next, caret, caret, caret).start;
    const fits = chipFits();
    const chips: Record<string, string> = {};
    const noted: string[] = [];
    for (const a of pending) {
      // The whole ref with its shown name: a board ref's label names its board from its text.
      chips[a.id] = refLabel({ ...a, name: attachedLabel(a, t) }, fits);
      ({ draft: next, caret } = insertTokenAt(next, caret, refToken({ ...a, chip: chips[a.id] })));
      // A note a draft kept on it while attachments sat on a row (12 Dec): his words after it.
      const note = isAttachedKind(a.kind) ? (a.comment ?? '').trim() : '';
      if (note) {
        next = `${next.slice(0, caret)} ${note} ${next.slice(caret)}`;
        caret += note.length + 2;
        noted.push(a.id);
      }
    }
    markInserted(convId, pending.map((a) => a.id), chips);
    for (const id of noted) patchAttachment(convId, id, { comment: undefined });
    setDraft(next);
    session.syncDraft(next);
    setNavBoth(NO_HISTORY_NAV);
    lastCaretRef.current = caret;
    pendingCaret.current = { pos: caret, quiet: quietRefs };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reacts to staged refs only; the draft is read live
  }, [attachments, superView]);

  /** Backspace at a chip's end, Delete at its start: the whole chip goes. False when the caret
   *  is at no chip's edge (the key does what it always did). */
  const deleteRefAt = (dir: 'backward' | 'forward'): boolean => {
    const ta = taRef.current;
    if (!ta || composingRef.current || ta.selectionStart !== ta.selectionEnd) return false;
    const r = deleteTokenAt(ta.value, ta.selectionStart ?? 0, dir);
    if (!r) return false;
    const gone = readScratch(convId).attachments.filter((a) => isTokenRef(a) && refTokenId(a) === r.id).map((a) => a.id);
    setDraft(r.draft);
    session.syncDraft(r.draft);
    if (gone.length) dropRefs(convId, gone);
    lastCaretRef.current = r.caret;
    pendingCaret.current = { pos: r.caret };
    return true;
  };
  const deleteRefAtRef = useRef(deleteRefAt);
  deleteRefAtRef.current = deleteRefAt;
  // React's onBeforeInput does not fire for delete input types; the native event does, and it is
  // what a phone keyboard sends (its keydown says nothing). `onKeyDown` is the fallback.
  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    const onBeforeInput = (e: InputEvent) => {
      if (e.isComposing) return;
      const dir = e.inputType === 'deleteContentBackward' || e.inputType === 'deleteWordBackward' ? 'backward'
        : e.inputType === 'deleteContentForward' || e.inputType === 'deleteWordForward' ? 'forward' : null;
      if (dir && deleteRefAtRef.current(dir)) e.preventDefault();
    };
    ta.addEventListener('beforeinput', onBeforeInput);
    return () => ta.removeEventListener('beforeinput', onBeforeInput);
  }, []);

  /** Take one chip out (its popover's Remove, the screen reader's list): the token and one
   *  space beside it. */
  const removeRef = (attId: string) => {
    const att = readScratch(convId).attachments.find((a) => a.id === attId);
    const cur = liveRef.current.draft;
    const span = att && parseRefTokens(cur).find((x) => x.id === refTokenId(att));
    if (att) dropRefs(convId, [attId]);
    // A voice chip taken out on purpose: its recording here goes with it (a Backspace keeps it,
    // so a cut chip pasted back still plays).
    if (att?.kind === 'voice') forgetChip(att);
    setRefPop((cur2) => (cur2?.id === attId ? null : cur2));
    if (!span) return;
    const r = deleteTokenAt(cur, span.end, 'backward');
    if (!r) return;
    setDraft(r.draft);
    session.syncDraft(r.draft);
    lastCaretRef.current = r.caret;
    pendingCaret.current = { pos: r.caret };
  };

  /** The chip whose popover is open, and where it is anchored in the field. */
  const [refPop, setRefPop] = useState<{ id: string; slot: number; left: number; bottom: number } | null>(null);
  const closeRefPop = useCallback(() => setRefPop(null), []);
  /** What a video or voice chip's popover plays: its own bytes here, else the Mac's copy. */
  const chipMedia = (a: Attachment): string | undefined => {
    if (a.kind === 'video') return a.path ? agentFileUrl(vault, a.path, { raw: true }) : undefined;
    if (a.kind !== 'voice') return undefined;
    if (a.url) return a.url;
    const audio = chipAudio.get(a.id);
    if (audio?.url) return audio.url;
    const kept = a.voice?.ref ?? a.voice?.saved;
    return kept ? takeAudioUrl(kept, vault) : undefined;
  };
  const openBoard = useOpenBoardRef();
  /** A click or tap on a chip (the pointer inside its mark in the mirror) opens its popover. */
  const openRefAt = (x: number, y: number) => {
    if (!hlRef.current) return;
    for (const m of Array.from(hlRef.current.querySelectorAll<HTMLElement>('mark[data-ref-id]'))) {
      for (const r of Array.from(m.getClientRects())) {
        if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
        // Viewport coordinates: the popover is portaled to the body, above the chip.
        setRefPop({ id: m.dataset.refId ?? '', slot: Number(m.dataset.slot) || 1, left: Math.max(8, Math.min(r.left, window.innerWidth - 328)), bottom: window.innerHeight - r.top + 6 });
        return;
      }
    }
  };
  /** A picture chip under the pointer shows the picture itself (owner 2026-11-07): the same
   *  hover card as a sent chip. The chip is drawn in the mirror BEHIND the textarea, so the
   *  pointer is hit-tested against its marks, like a click; never while its popover is open. */
  const picPeek = usePicturePeek();
  const peekRefAt = (x: number, y: number) => {
    if (!hlRef.current || refPop) { picPeek.hide(); return; }
    for (const m of Array.from(hlRef.current.querySelectorAll<HTMLElement>('mark.chat-cmp-hl-img[data-ref-id]'))) {
      for (const r of Array.from(m.getClientRects())) {
        if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
        const att = attachments.find((a) => a.id === m.dataset.refId);
        if (att?.kind === 'image' && att.url) { picPeek.show(att.id, att.url, { left: r.left, top: r.top, right: r.right, bottom: r.bottom }); return; }
        picPeek.hide();
        return;
      }
    }
    picPeek.hide();
  };
  // Not past this many milliseconds: each notice says its sentence, then goes.
  useEffect(() => {
    if (!pickNotice) return;
    const id = window.setTimeout(() => setPickNotice(null), 6000);
    return () => window.clearTimeout(id);
  }, [pickNotice]);

  const pickPaths = async (kind: 'files' | 'folders', close: () => void) => {
    const paths = kind === 'folders' ? await pickFolders() : await pickFiles();
    close();
    // A picker that could not open says so here, never a click that does nothing.
    if (!paths.length) { setPickNotice(pickerError()); return; }
    setPickNotice(null);
    // Each pick is a chip in the text at the caret, the same as a pasted picture (owner
    // 2026-10-28 for pictures, 10-30 for files and folders).
    stagePicked(convId, paths, kind === 'folders' ? 'folder' : 'file',
      (p) => copyPickedPicture(vault, p), (p) => agentFileUrl(vault, p, { raw: true }));
  };

  // Clipboard-paste image capture (drag/drop of real files is handled at the surface
  // level — see composer.css's header note — so only paste needs a local handler here).
  //
  // A pasted image has BYTES and no path, and the chat protocol carries text only — so the
  // bytes go straight to the vault's gitignored temp dir and the chip holds the path that
  // comes back. This is the same channel a dropped file uses (`POST /api/agent/drop`); the
  // beta shipped without it, which is what made a pasted screenshot a picture the user could
  // see and the agent never received (owner report 07-27).
  // Staged in the store (`stageUpload`), which is both what `submit` reads (so there is no
  // flush-ordering question — a settle that lands in the same microtask batch as a send is
  // already visible) and what survives a respawn. The upload's resolution is addressed by
  // CONVERSATION id, so a mode switch mid-upload still lands the path on the right chip in
  // the pane that replaced this one. Any clipboard FILE is taken, not only an image MIME: a file
  // copied in Explorer/Finder pastes as one, and its bytes are what the agent needs.
  // Copy or cut with a chip in the selection: the readable words go to text/plain (any other app),
  // the chips themselves to the dreamcontext type (any other composer). Without a chip the browser's
  // own copy stands. A cut then deletes through the browser's own edit, so the field reads it as typing.
  const onCopyChips = (e: React.ClipboardEvent<HTMLTextAreaElement>, cut: boolean) => {
    const ta = e.currentTarget;
    const a = ta.selectionStart ?? 0;
    const b = ta.selectionEnd ?? a;
    if (a === b) return;
    const sc = readScratch(convId);
    const out = copyPayload(ta.value, a, b, [...sc.attachments, ...(sc.recent ?? [])]);
    if (!out) return;
    stashCopy(out.stash);
    e.preventDefault();
    e.clipboardData.setData('text/plain', out.plain);
    e.clipboardData.setData(COMPOSER_CLIP_TYPE, out.data);
    if (cut) document.execCommand('delete');
  };
  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    // A paste never forges a chip (plan R3-1): a copied chip of THIS conversation that is not
    // already in the box comes back with its reference (moving a chip = cut + paste); any other
    // token becomes text, and a copy of a chip already here flashes that one.
    // A normal chat only has picture chips: there, a paste is read for chips only when it holds one.
    let pasted = e.clipboardData.getData('text/plain');
    // Copied from another dreamcontext composer: its chips come with their refs, staged here under
    // new ids (the copy side is `onCopyChips`); the rest of the paste is the same path.
    let carried: Attachment[] = [];
    const scNow = readScratch(convId);
    const clip = e.clipboardData.getData(COMPOSER_CLIP_TYPE);
    const stash = clip ? readStash(clip) : null;
    if (stash) {
      const got = adoptCopied(stash, [...scNow.attachments, ...(scNow.recent ?? [])], nextAttachmentId);
      if (got) {
        pasted = got.text;
        carried = got.adopted.map((a) => (a.kind === 'image' && a.path ? { ...a, url: agentFileUrl(vault, a.path, { raw: true }) } : a));
      }
    }
    // A copied video draws its first frame again (its preview died with the page it came from).
    for (const v of carried) if (v.kind === 'video' && v.path && !v.url) drawStagedVideoFrame(convId, v.id, agentFileUrl(vault, v.path, { raw: true }));
    const tokenish = (superView ? /[\u2068\u2069\u2061-\u2064]/.test(pasted) : parseRefTokens(pasted).length > 0);
    if (pasted && tokenish && !Array.from(items).some((it) => it.kind === 'file')) {
      e.preventDefault();
      const ta = e.currentTarget;
      const s0 = ta.selectionStart ?? ta.value.length;
      const s1 = ta.selectionEnd ?? s0;
      const sc = readScratch(convId);
      const r = sanitizePaste(pasted, { draft: ta.value, selStart: s0, selEnd: s1, staged: sc.attachments, recent: [...(sc.recent ?? []), ...carried], mint: nextAttachmentId });
      restoreRefs(convId, r.restore);
      if (r.lost.length) addAttachments(convId, r.lost);
      const joined = ta.value.slice(0, s0) + r.text + ta.value.slice(s1);
      const rec = reconcileRefs(joined, readScratch(convId).attachments, s0 + r.text.length);
      if (rec.dropped.length) dropRefs(convId, rec.dropped.map((a) => a.id));
      setDraft(rec.draft);
      session.syncDraft(rec.draft);
      lastCaretRef.current = rec.caret;
      pendingCaret.current = { pos: rec.caret };
      if (r.flash.length) flashRef(r.flash[0]);
      return;
    }
    let addedFile = false;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind !== 'file') continue;
      const file = item.getAsFile();
      if (!file) continue;
      stageUpload(convId, file, (f) => uploadAgentFile(vault, f, f.name || 'Pasted image'));
      addedFile = true;
    }
    if (addedFile) e.preventDefault(); // don't also paste raw image bytes as garbage text
  };

  // ── The hands-free phone's photos (task hands-free-phone-shows-every-picture…) ──────────
  // Each picked photo becomes a chip AT ONCE (its own preview) and its upload starts at once: iOS
  // may evict a backgrounded tab, and bytes already on the Mac survive that. It is re-encoded on
  // the phone first (lib/phonePhoto.ts: oriented, ≤ 2560 px, JPEG, no EXIF), then goes through the
  // same channel a pasted image does, so the message quotes its path exactly as the desktop's.
  const phonePhotos = isMacPhoneSurface();
  const [photoCapNote, setPhotoCapNote] = useState(false);
  // A photo or file cut off by a dropped connection waits in the box and goes once the Mac is
  // back (owner 2026-12-13: never "couldn't attach, add it again"); only a real refusal fails it.
  // Each try takes its own upload slot (none is held while waiting) and its own time limit.
  const sendWhenReached = (id: string, attempt: () => ReturnType<typeof uploadAgentFileOutcome>) => uploadUntilReached(attempt, {
    wanted: () => attachmentStaged(convId, id),
    onWaiting: (w) => { setUploadWaiting(convId, id, w ? t('chat.photo.waitingMac') : null); },
  });
  const onPhonePhotos = (picked: File[]) => {
    // A refused chip holds no room: only what can still be sent counts toward the six.
    const staged = readScratch(convId).attachments.filter((a) => (a.kind === 'image' || a.kind === 'video' || a.kind === 'file') && !a.failed).length;
    const { picks, overCap } = splitPhonePicks(picked, PHONE_PHOTOS_PER_MESSAGE - staged);
    setPhotoCapNote(overCap);
    // In pick order, so the chips and the paths in the message read as he picked them.
    for (const { file, route } of picks) {
      const id = nextAttachmentId();
      if (route !== 'photo') {
        // Not a photo (a zip, a PDF, a text file, a video, a PSD): its own bytes under its own
        // name, so the agent's path still says what it is. The Mac stores it as it came, never
        // extracted. Any size (a large one goes in parts, each with its own time limit); an empty one is refused here.
        const name = file.name || 'file';
        // A video is a chip of its own (owner 2026-12-12): its first frame and length, never the
        // grey page icon.
        const kind = attachedKindOf(name, file.type) === 'video' ? 'video' as const : 'file' as const;
        if (route !== 'file') {
          addAttachments(convId, [{ id, kind, name, size: file.size, failed: true, note: t('chat.file.empty'), inline: true, pending: true }]);
          continue;
        }
        const big = kind === 'video' && shouldCompressVideo(file.size);
        addAttachments(convId, [{ id, kind, name, size: file.size, uploading: true, inline: true, pending: true, ...(big ? { note: t('chat.video.compressing') } : {}) }]);
        if (kind === 'video') drawStagedVideoFrame(convId, id, file);
        // A big video is made smaller on the phone first (`phoneVideo.ts`); anything that goes
        // wrong there sends the original, as before. The chip says the size before and after.
        const ready: Promise<{ body: Blob; name: string }> = !big ? Promise.resolve({ body: file, name })
          : compressPhoneVideoQueued(file, { wanted: () => attachmentStaged(convId, id) }).then((small) => {
            // The size before is a field of its own, so "48 MB → 9 MB" outlives the upload and any wait.
            patchAttachment(convId, id, small ? { note: undefined, size: small.blob.size, sizeBefore: file.size } : { note: undefined });
            return small ? { body: small.blob, name: small.name } : { body: file, name };
          });
        // One resume point per chip: a try after a dropped connection goes on from the last part that landed.
        const resume = { at: 0 };
        // A chip removed while its video was being made smaller is never uploaded.
        trackUpload(convId, ready.then(({ body, name: sentName }) => (!attachmentStaged(convId, id) ? null
          : sendWhenReached(id, () => withPhotoUploadSlot(() => uploadAgentFileOutcome(vault, body, sentName, undefined, resume)))))
          .then((path) => { settleAttachment(convId, id, path); }));
        continue;
      }
      const name = jpegName(file.name || 'photo');
      // No preview from the original (a 24 MP decode per chip): the small JPEG becomes it.
      addAttachments(convId, [{ id, kind: 'image', name, uploading: true }]);
      const job = preparePhonePhotoQueued(file).then((jpeg) => {
        if (!jpeg) { settleAttachment(convId, id, null, t('chat.photo.unreadable')); return; }
        setAttachmentPreview(convId, id, URL.createObjectURL(jpeg));
        return sendWhenReached(id, () => withPhotoUploadSlot(() => uploadAgentFileOutcome(vault, jpeg, name, photoUploadSignal())))
          .then((path) => { settleAttachment(convId, id, path); });
      });
      trackUpload(convId, job);
    }
  };

  // ── Slash-command autocomplete ───────────────────────────────────────────────────
  // Typing `/` opens the same menu the CLI's own TUI offers, from the SAME list: the
  // command names `system:init` reported for this session (built-ins + this project's
  // `.claude/commands/` + plugin/skill commands). The query is derived from the caret on
  // every keystroke rather than held in state, so it can never disagree with the textarea.
  // It opens at ANY token boundary, not only the first character — naming a skill on the
  // third line of a prompt is as common as opening with a command.
  const commands = session.getModel().slashCommands ?? [];
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const slashMatches = slashQuery === null ? [] : filterSlashCommands(commands, slashQuery);
  const slashOpen = slashQuery !== null && slashMatches.length > 0;
  const slashListRef = useRef<HTMLDivElement | null>(null);

  /** Re-derive the open/closed state from wherever the caret now is. */
  const syncSlash = (text: string, caret: number) => {
    // A prompt RECALLED from history was not typed, so a leading `/…` in it must not spring the
    // command menu open — ⏎ would then COMPLETE the command instead of re-sending the prompt,
    // which is the one thing the recall was for. (`setSelectionRange` fires `onSelect`, so
    // suppressing it once at the recall site would not hold.) The first keystroke ends the walk
    // and the menu behaves normally from there.
    const q = navRef.current.index !== null ? null : slashQueryAt(text, caret);
    // The `@` menu rides the same caret sync — one `onSelect`/`onChange` pass keeps both
    // menus honest, and they can never both be open (the caret is in at most one token).
    const mq = navRef.current.index !== null ? null : mentionQueryAt(text, caret);
    // Both closed and staying closed (plain typing): nothing to set. React's `onSelect` also
    // fires on every key's `keyup`, and re-setting the same nulls there cost a second commit
    // per key (verify:idle-load k: 2 -> 1).
    if (q === null && mq === null && slashQuery === null && mentionQuery === null) return;
    setSlashQuery(q);
    setSlashIndex(0);
    setMentionQuery(mq);
    setMentionIndex(0);
  };

  // Keep the active row in view when arrowing past the visible window.
  useEffect(() => {
    if (!slashOpen) return;
    slashListRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [slashOpen, slashIndex]);

  // ── `@peer` autocomplete ─────────────────────────────────────────────────────────
  // The twin of the slash menu above, for addressing ANOTHER PROJECT. Same caret-derived
  // query, same key handling, same "replace only the token" rewrite — a user who has learned
  // `/` has already learned this. The peer list is fetched once per vault (see
  // usePeerMentions): it changes only on connect/disconnect, and a picker that has to load is
  // a picker the user has already typed past.
  //
  // A caller may supply the list instead (`mentions` — the agents channel's roster). The fetch
  // is then disabled rather than raced: the hook keeps being CALLED (a hook cannot be
  // conditional) but does no request, so a surface with its own roster never fires a
  // per-vault peer lookup at all.
  const fetchedPeers = usePeerMentions(mentions === undefined);
  const peers = mentions ?? fetchedPeers;
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const mentionMatches = mentionQuery === null ? [] : groupPeerMentions(filterPeerMentions(peers, mentionQuery));
  const mentionOpen = mentionQuery !== null && mentionMatches.length > 0;
  const mentionListRef = useRef<HTMLDivElement | null>(null);
  // The two listboxes' ids, so the textarea can say which one it drives and which row is
  // highlighted (`aria-controls` / `aria-activedescendant`). Without them a screen reader hears
  // the field and nothing of the menu the arrow keys are moving through.
  const menuId = useId();
  const mentionListId = `${menuId}-mention`;
  const slashListId = `${menuId}-slash`;
  const activeOptionId = mentionOpen
    ? `${mentionListId}-${mentionIndex}`
    : slashOpen ? `${slashListId}-${slashIndex}` : undefined;

  useEffect(() => {
    if (!mentionOpen) return;
    mentionListRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [mentionOpen, mentionIndex]);

  // A list with headings (`PeerMention.group`, Threads) is cut at a whole row, and says so under
  // it. The CSS `max-height` is its cap; the room above the box can only make it shorter.
  const mentionGrouped = mentionMatches.some((p) => p.group);
  const [mentionFit, setMentionFit] = useState<{ height: number; more: boolean } | null>(null);
  useLayoutEffect(() => {
    const list = mentionListRef.current;
    const menu = list?.parentElement;
    if (!mentionOpen || !mentionGrouped || !list || !menu) return undefined;
    const fit = () => {
      const top = list.getBoundingClientRect().top - list.scrollTop;
      const rows = Array.from(list.querySelectorAll('[role="option"]'), (r) => r.getBoundingClientRect().bottom - top);
      const chrome = menu.offsetHeight - list.offsetHeight - (menu.querySelector('.chat-cmp-mention-more') ? MENTION_MORE_PX : 0);
      const cap = parseFloat(getComputedStyle(menu).maxHeight) || Infinity;
      const above = menu.getBoundingClientRect().bottom - (window.visualViewport?.offsetTop ?? 0) - 8;
      const next = mentionListFit(rows, list.scrollHeight > list.clientHeight ? list.scrollHeight : rows[rows.length - 1] ?? 0, Math.min(cap, above) - chrome, MENTION_MORE_PX);
      setMentionFit((cur) => (cur && cur.height === next.height && cur.more === next.more ? cur : next));
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [mentionOpen, mentionGrouped, mentionQuery, peers]);

  // ── Mention highlight layer ──────────────────────────────────────────────────────
  // A textarea cannot color a span of itself, so the picked `@peer` gets its emphasis from
  // a MIRROR painted behind the field: same text, same metrics, everything transparent
  // except a tinted pill under each token that names a known peer. The textarea's own text
  // renders on top, so nothing about typing, selection or the caret changes. Rendered only
  // while a mention exists — the common draft pays nothing.
  const hlRef = useRef<HTMLDivElement | null>(null);
  const acceptMention = (vault: string) => {
    const ta = taRef.current;
    const caret = ta?.selectionStart ?? draft.length;
    const next = applyPeerMention(draft, caret, vault);
    setDraft(next.text);
    session.syncDraft(next.text);
    setMentionQuery(null);
    pendingCaret.current = { pos: next.caret };
  };

  const acceptSlash = (command: string) => {
    const ta = taRef.current;
    const caret = ta?.selectionStart ?? draft.length;
    const next = applySlashCommand(draft, caret, command);
    setDraft(next.text);
    session.syncDraft(next.text);
    setSlashQuery(null);
    // Caret after the inserted "/command " so arguments can be typed straight away.
    pendingCaret.current = { pos: next.caret };
  };

  // ── Composer height: auto-grow, with the drag handle as a floor (state 7) ──────────
  //
  // Two lines at rest, one more per typed line, capped at ten lines OR half the pane —
  // whichever is smaller — and back to two the frame a message is sent. The rule that keeps
  // the top drag handle and auto-grow from fighting over the same number lives (with its
  // WHY) in composerHeight.ts: `applied = min(ceiling, max(autoGrown, draggedFloor))`.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  /** What the user last dragged/keyed the composer to — a FLOOR, not the applied height. */
  const [draggedH, setDraggedH] = useState<number | null>(null);
  const [bodyHeight, setBodyHeight] = useState<number | null>(null);
  /** Whether THIS height change skips the CSS ease (see composer.css): true while the drag
   *  handle or a pane resize owns the number, false for auto-grow. Set in the same commit as
   *  the height it describes, so the attribute is never applied a frame late — a late mark
   *  would let one eased frame through and read as the drag lagging the pointer. */
  const [instantH, setInstantH] = useState(false);
  /** Set for the duration of a resize-observer-driven measurement — the pane changing size
   *  is not the composer growing, and easing it would trail the window's own edge. */
  const instantRef = useRef(false);
  /** The first applied height replaces the CSS fallback rather than growing from anything —
   *  there is nothing to ease FROM, so it lands instantly. */
  const firstApplyRef = useRef(true);
  const dragRef = useRef<{ startY: number; startH: number } | null>(null);
  // Read by `resize` (a stable callback) and written by the drag, which must not re-run the
  // measurement once per pointermove through a dependency array.
  const draggedRef = useRef<number | null>(draggedH);
  draggedRef.current = draggedH;
  /** The phone's glass row opens at one line (D15); written below where `glass` is read. */
  const minLinesRef = useRef<number | undefined>(undefined);

  // ── What the keystroke path reuses instead of re-reading (see composerHeight.ts) ──
  /** The field's line metrics — read on mount, on a field WIDTH change, on theme, zoom and
   *  font load; never per key (a `getComputedStyle` forces a whole-document style resolve). */
  const metricsRef = useRef<FieldMetrics | null>(null);
  /** The body's non-field height — re-read only when a chip row changes or the pane resizes. */
  const chromeRef = useRef<number | null>(null);
  /** The pane's height, kept by the pane's ResizeObserver. */
  const paneHRef = useRef(0);
  /** When the pane's observer last re-measured (the field's observer skips a second pass). */
  const paneResizedAtRef = useRef(-Infinity);
  /** The last content height, and whether the next pass must collapse the field to see it
   *  shrink (the draft got shorter or was replaced, the width changed). */
  const contentRef = useRef<number | null>(null);
  const needFullRef = useRef(true);
  const needChromeRef = useRef(true);
  /** The height last handed to React — an unchanged pass sets no state at all. */
  const appliedRef = useRef<number | null>(null);
  /** At most one content measure per animation frame: a second pass inside the same frame is
   *  folded into one rAF re-run. */
  const frameRef = useRef<{ busy: boolean; again: boolean; ease: boolean }>({ busy: false, again: false, ease: false });
  /** Set only around a measure the owner's own edit caused (the draft, a chip row): the one
   *  change that eases. Anything else (mount, a late font or pane measure, a face change) lands
   *  at once, so a chat that just opened never animates its composer (sohbet-anlik-acilis). */
  const easeRef = useRef(false);

  const quietRefsRef = useRef(quietRefs);
  quietRefsRef.current = quietRefs;
  /** The pane whose half-height is the ceiling. `||`, not `??`: a pane parked in the
   *  surface's detached garage measures 0, which is not a ceiling — it is "unknown yet". */
  const paneHeight = () => {
    if (paneHRef.current > 0) return paneHRef.current;
    const paneEl = composerPane(rootRef.current);
    const h = paneEl?.getBoundingClientRect().height || 0;
    if (h > 0) paneHRef.current = h;
    return h || window.innerHeight;
  };
  const fieldMetrics = (ta: HTMLTextAreaElement): FieldMetrics => {
    if (!metricsRef.current) metricsRef.current = readFieldMetrics(ta);
    return metricsRef.current;
  };
  const bodyChrome = (body: HTMLElement, row: HTMLElement): number => {
    if (needChromeRef.current || chromeRef.current == null) {
      // The Super's waiting chat and the live one that takes its place in the same frame: the
      // stylesheet's 8px, or the box opens 8px short and moves once homed (sohbet-yarim).
      chromeRef.current = measureBodyChrome(body, row, session.waits || session.tookOver ? 8 : 0);
      needChromeRef.current = false;
    }
    return chromeRef.current;
  };

  /** Measure → clamp → apply. Runs in a LAYOUT effect so a sent message never paints the
   *  tall box it was typed in, and a re-measure never shows the intermediate size. */
  const resize = useCallback(() => {
    const ta = taRef.current, body = bodyRef.current, row = rowRef.current;
    if (!ta || !body || !row) return;
    const frame = frameRef.current;
    if (frame.busy) { frame.again = true; frame.ease = frame.ease || easeRef.current; return; }
    if (typeof requestAnimationFrame === 'function') {
      frame.busy = true;
      requestAnimationFrame(() => {
        frame.busy = false;
        if (frame.again) {
          frame.again = false;
          easeRef.current = frame.ease;
          frame.ease = false;
          try { resizeRef.current(); } finally { easeRef.current = false; }
        }
      });
    }
    const ease = easeRef.current;
    const { lineHeight, fieldChrome, border } = fieldMetrics(ta);
    const contentHeight = fieldContentHeight(ta, border, contentRef.current, needFullRef.current);
    contentRef.current = contentHeight;
    needFullRef.current = false;
    const next = composerBodyHeight({
      contentHeight,
      lineHeight,
      fieldChrome,
      chromeHeight: bodyChrome(body, row),
      paneHeight: paneHeight(),
      draggedHeight: draggedRef.current,
      minLines: quietRefsRef.current ? 1 : minLinesRef.current,
    });
    if (next === appliedRef.current) return;
    appliedRef.current = next;
    setBodyHeight(next);
    setInstantH(!ease || instantRef.current || dragRef.current != null || firstApplyRef.current);
    firstApplyRef.current = false;
  }, []);
  const resizeRef = useRef(resize);
  resizeRef.current = resize;

  // Clear the mark the frame AFTER it was used. This render changes only the attribute — the
  // height is unchanged, so re-enabling the transition here can't animate anything; the next
  // instant change re-marks itself in its own commit.
  // On the next frame, not in this passive effect: a mark set from a layout effect has its
  // passive effects flushed before the browser styles the frame, so clearing here let the
  // instant height ease after all (sohbet-anlik-acilis, an opened chat's composer moving).
  useEffect(() => {
    if (!instantH) return undefined;
    if (typeof requestAnimationFrame !== 'function') { setInstantH(false); return undefined; }
    const raf = requestAnimationFrame(() => setInstantH(false));
    return () => cancelAnimationFrame(raf);
  }, [instantH, bodyHeight]);

  // Every input that can change how many lines the draft occupies, or how much of the box
  // the chips have taken: typing/paste (`draft`), an external `sendText` or a rewind prefill
  // (also `draft`, via the draftEpoch adoption above), submit (draft → ''), and the quote /
  // attachment rows appearing or disappearing. Only a draft that GREW by insertion skips the
  // collapse measure; a chip row change is the only thing that re-reads the body's chrome.
  const prevMeasuredRef = useRef({ draft, quote, attachments });
  // Before any keystroke reaches React: the field's text child is never rewritten, so the
  // measure below resolves the field's style, not the pane's (composerHeight.ts).
  useLayoutEffect(() => { if (taRef.current) keepFieldTextChildless(taRef.current); });
  useLayoutEffect(() => {
    const prev = prevMeasuredRef.current;
    if (draft !== prev.draft && !draftOnlyGrew(prev.draft, draft)) needFullRef.current = true;
    if (quote !== prev.quote || attachments !== prev.attachments) {
      needChromeRef.current = true;
      needFullRef.current = true;
    }
    const chips = parseRefTokens(draft).length > 0;
    prevMeasuredRef.current = { draft, quote, attachments };
    // His own edit is made in the field: a draft adopted while it is not focused (a stored draft
    // read after the chat opened, an external fill) lands at once.
    const edited = draft !== prev.draft || quote !== prev.quote || attachments !== prev.attachments;
    easeRef.current = edited && typeof document !== 'undefined' && document.activeElement === taRef.current;
    try { resize(); } finally { easeRef.current = false; }
    // The board's box opens up for a new chip and rests at the bottom, so the last line and the
    // caret show (the chip stands above, the words below).
    // Only while the caret is at the end: editing an earlier line keeps its own view.
    if (quietRefs && chips && draft.length > prev.draft.length && taRef.current && taRef.current.selectionStart >= draft.length) {
      const ta = taRef.current;
      requestAnimationFrame(() => { ta.scrollTop = ta.scrollHeight; });
    }
  }, [resize, draft, draggedH, quote, attachments]);

  // Width changes rewrap the text (so the line COUNT moves without the draft changing) and
  // height changes move the ceiling — neither is a React render. Guarded on the observed box
  // actually changing, so the height we ourselves just applied can't feed a second pass back
  // through the observer.
  useEffect(() => {
    const el = composerPane(rootRef.current) ?? rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let last = { w: 0, h: 0 };
    const ro = new ResizeObserver(([entry]) => {
      const { width: w, height: h } = entry.contentRect;
      if (w === last.w && h === last.h) return;
      last = { w, h };
      // With no pane around it (a floating box) the window is the ceiling, never the box's own height.
      paneHRef.current = entry.target === rootRef.current ? 0 : (entry.target as HTMLElement).getBoundingClientRect().height;
      needFullRef.current = true;
      needChromeRef.current = true;
      instantRef.current = true;
      resize();
      instantRef.current = false;
      // Stamped AFTER the measure: with long panes the forced layout alone can take 25-50 ms,
      // and a stamp taken before it would let the field observer below measure a second time.
      paneResizedAtRef.current = performance.now();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [resize]);

  // The cached field metrics go stale only when the field's own box or the tokens behind it
  // move: a field WIDTH change (a height change is our own doing), the theme, the zoom (which
  // scales the font tokens) and a web font finishing its load.
  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    const refresh = () => {
      metricsRef.current = null;
      needFullRef.current = true;
      needChromeRef.current = true;
      resize();
    };
    let lastW = -1;
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(([entry]) => {
      const w = entry.contentRect.width;
      if (w === lastW) return;
      const first = lastW < 0;
      lastW = w;
      if (first) return;
      // A field that widened with its pane was just re-measured by the pane's observer (same
      // delivery, created first): drop the cached metrics for the next pass and stop there —
      // a second full measure here forced two more layouts per composer on every sidebar
      // toggle and pane switch (verify:chat-smooth, 8 -> 12 layouts).
      if (performance.now() - paneResizedAtRef.current < 16) { metricsRef.current = null; return; }
      refresh();
    });
    ro?.observe(ta);
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(refresh);
    mo?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    window.addEventListener('dreamcontext-zoom', refresh);
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    fonts?.addEventListener?.('loadingdone', refresh);
    return () => {
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener('dreamcontext-zoom', refresh);
      fonts?.removeEventListener?.('loadingdone', refresh);
    };
  }, [resize]);

  const beginResize = (clientY: number, pointerId: number, target: Element) => {
    // Starts from the APPLIED height, not from the stored floor: the handle should continue
    // from where auto-grow left the box, not jump back to the last dragged size.
    dragRef.current = { startY: clientY, startH: bodyHeight ?? 0 };
    try { (target as Element & { setPointerCapture?: (id: number) => void }).setPointerCapture?.(pointerId); } catch { /* not a pointer target */ }
  };
  const onHandlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    beginResize(e.clientY, e.pointerId, e.currentTarget);
  };
  const onHandlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragRef.current;
    if (!st) return;
    // Dragging UP (smaller clientY) grows the composer — the handle sits at its top. The
    // real min/ceiling clamp is `composerBodyHeight`'s job; this only has to stay sane.
    setDraggedH(Math.max(0, st.startH + (st.startY - e.clientY)));
  };
  const onHandlePointerUp = () => { dragRef.current = null; };
  const onHandleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const ta = taRef.current, body = bodyRef.current, row = rowRef.current;
    if (!ta || !body || !row) return;
    const { lineHeight, fieldChrome } = fieldMetrics(ta);
    const { min, ceiling } = composerHeightBounds({
      lineHeight, fieldChrome, chromeHeight: bodyChrome(body, row), paneHeight: paneHeight(),
      minLines: quietRefs ? 1 : minLinesRef.current,
    });
    const step = (d: number) => setDraggedH((h) => Math.min(ceiling, Math.max(min, (h ?? bodyHeight ?? min) + d)));
    if (e.key === 'ArrowUp') { e.preventDefault(); step(16); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); step(-16); }
  };

  // ── Context + cost readout (state 1/11) ──────────────────────────────────────────
  const lastResult = conv.lastResult;
  // The STREAM is the primary source: Claude Code ≥2.1.x flushes a live session's transcript
  // only on exit/rotation, so `/agent/session-stats` (which reads that transcript) reports
  // nulls for the whole life of a chat — which is why this readout used to stay blank
  // forever. The polled stats remain as the fallback for a RESUMED conversation, whose
  // earlier turns are already on disk but whose usage this process has not seen stream by.
  /**
   * CAN THE USER ACT? Every control that writes into this composer is gated on this, not on
   * `connected` — a surface can be perfectly connected and still have nowhere to send (see
   * `unavailable`). The two ACCOUNT-level polls below stay on raw `connected` on purpose:
   * they are machine-global readings shared by every pane, and a field that is down for this
   * surface's own reason is no reason to stop reading the account's caps.
   */
  const canCompose = connected && !unavailable;
  // The phone's glass face (plan pwa-liquid-glass D13): with the chat's socket down (the Mac
  // asleep, the link waking) a message is still written and parked in the chat's own queue,
  // which sends it when the socket returns. On the Mac the same while its chat CONNECTS (an opening
  // chat, a return): the box is his from the first frame and the row goes on the open edge.
  const glass = usePhoneGlass();
  minLinesRef.current = glass ? 1 : undefined;
  // The face changing (a rotation into or out of glass) re-measures with the new floor.
  useLayoutEffect(() => { resizeRef.current(); }, [glass]);
  const parkable = !connected && !unavailable && (glass || session.status === 'connecting');
  const canWrite = canCompose || parkable;

  // Polled only until the stream has supplied usage of its own (`lastResult`): from then on
  // the stream is fresher than the transcript, and every 5 s poll was a full transcript read.
  // A disabled query keeps its last data, so the fallback reading does not blank.
  const stats = useAgentSessionStats(session.claudeId, connected && !lastResult, busy).data;
  // `used > 0` on the fallback too: a transcript whose only turn was a synthetic notice
  // (e.g. "Please run /login") reports zero tokens, and "0% 0/1.0M" is noise, not a reading.
  const statsLimit = stats?.contextLimit ?? (isDefaultTool(session.tool) ? contextLimitFor(stats?.contextTokens ?? 0, conv.model) : null);
  const statsTokens = stats?.contextTokens ?? 0;
  // Memoized so the reading keeps one identity between keystrokes (the ring is memoized).
  const statsCtx = useMemo(
    () => (statsTokens ? contextReading(statsTokens, statsLimit) : null),
    [statsTokens, statsLimit],
  );
  const ctx = conv.context ?? statsCtx;
  // `total_cost_usd` off the result frame is already cumulative for the conversation.
  const costUsd = lastResult?.costUsd ?? stats?.costUsd ?? null;

  // The pane's hand-off ladder on the window it really has: the ring's edges, the popover's marks
  // and the ECO line all read this one, as the reminder itself does (context-watch.ts).
  const ctxLimit = ctx?.limit ?? null;
  const contextHandoff = useMemo(() => (paneHandoff ? fitLadderToWindow(paneHandoff, ctxLimit) : undefined), [paneHandoff, ctxLimit]);

  // The ACCOUNT's 5-hour and weekly caps, stacked under the context bar in the usage popover.
  // Keyed by THIS PANE'S account, because that is whose quota the next turn spends — a pane
  // moved to another account by auto-switch was previously shown the primary account's bars.
  // One 60s poll shared by every pane on the same account (see useUsageLimits); `usageLimits`
  // drops any cap whose source is missing, stale or describing a window that has already
  // rolled over — so an absent cap draws NO bar rather than an empty one.
  // A Codex pane spends a CODEX account (Track T W2): its chip lists Codex accounts and its bars
  // are that account's 5-hour and weekly windows. Claude's two reads are off for it.
  // Any tool but the default one keeps its own accounts (`/api/agent/accounts/<tool>`).
  const isCodex = !isDefaultTool(session.tool);
  const claudeUsageRes = useUsageLimits(connected && !isCodex, activeAccountId).data ?? null;
  const codexRes = useToolAccounts(session.tool ?? '', connected && isCodex).data ?? null;
  const usageRes = useMemo(() => {
    if (!isCodex) return claudeUsageRes;
    // Only THIS pane's account: another account's bars would read as this chat's room.
    const acct = codexRes?.accounts.find((a) => a.id === activeAccountId);
    if (!acct) return null;
    // A Free/Go plan has only a monthly window: drawn as its own bar (T3's first monthly window).
    const month = acct.windows.find((w) => w.kind === 'monthly' && w.resetsAt);
    const monthly = month ? [{ key: 'monthly' as const, percent: Math.round(month.usedPercent), resetsAt: Date.parse(month.resetsAt!) }] : [];
    return { limits: [...acct.limits, ...monthly], fetchedAtMs: acct.fetchedAtMs };
  }, [isCodex, claudeUsageRes, codexRes, activeAccountId]);
  // The connected accounts, fetched HERE for the same reason the usage limits are: they are
  // machine-global, one shared cache entry serves every pane, and threading them down through
  // three layers would buy nothing. The mapping (and why "—" is never 0%) is accountOptions.ts.
  const accountsRes = useClaudeAccounts(connected && !isCodex).data ?? null;
  const accounts = useMemo<AccountOption[]>(
    () => (isCodex ? toolAccountOptions(session.tool, codexRes?.accounts, t) : claudeAccountOptions(accountsRes?.accounts)),
    [isCodex, session.tool, codexRes, accountsRes, t],
  );
  // Re-derived when a reading changes or every 30 s (the staleness check reads the clock),
  // not on every keystroke — the open usage panel is memoized on these.
  const staleTick = Math.floor(Date.now() / 30_000);
  const { limits: usageBars, staleAsOf } = useMemo(
    () => usageLimits(ctx, usageRes, Date.now(), contextHandoff),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `staleTick` stands in for the clock
    [ctx, usageRes, contextHandoff, staleTick],
  );
  // The ring's band edges, stable across renders (the memoised ring re-renders only when a rung moves).
  const bandNudgeAt = contextHandoff?.nudgeAt;
  const bandHardAt = contextHandoff?.hardAt;
  const bandEdges = useMemo(() => bandEdgesOf({ nudgeAt: bandNudgeAt, hardAt: bandHardAt }, ctxLimit), [bandNudgeAt, bandHardAt, ctxLimit]);

  const runCompact = () => {
    if (!canCompose) return;
    session.send('/compact');
  };

  // ── Submit ────────────────────────────────────────────────────────────────────────
  // Every attachment reaches the agent the same way: as a path in the message text. A
  // file/folder pick has one from the native picker; a pasted image has one once its bytes
  // land in the vault temp dir. An image whose upload FAILED has none, so it is not sendable
  // content and (unlike everything else) survives the submit — the chip stays, saying it
  // wasn't sent, rather than disappearing as if it had been.
  // An About chip (the agenda line the message is about) is not content: alone it sends nothing.
  const sendableAttachments = attachments.filter(countsAsContent);
  // Only an About chip staged and nothing typed: the box asks for the words about that line.
  // The Super view's chips are text in the draft, but never words of his: tested without them.
  const plainDraft = stripTokens(draft);
  const nonPage = attachments.filter((a) => a.kind !== 'page');
  const aboutOnly = !plainDraft.trim() && nonPage.length > 0 && nonPage.every((a) => a.kind === 'about');
  // A reply chip (its ↩ on one message, owner 2026-10-23) asks for his answer, not "about".
  const aboutPlaceholder = attachments.some((a) => a.kind === 'about' && (REPLY_TO_RE.test(a.text ?? '') || isChatReply(a)))
    ? t('super.reply.placeholder') : t('super.agenda.aboutPlaceholder');
  const uploadingCount = attachments.filter((a) => a.uploading).length;
  // The phone's line under its chips says only the cap (owner 2026-12-12, approved chip-2: no
  // '1 fotoğraf · 2 dosya' count line; each chip shows its own upload on itself).
  const photoMeta = phonePhotos && photoCapNote && attachments.some((a) => isAttachedKind(a.kind)) ? t('chat.photo.max') : null;
  const hasSendableContent = !!plainDraft.trim() || sendableAttachments.length > 0
    || uploadingCount > 0;

  /** Everything `commit` builds the message from, re-read AFTER the await below — this
   *  render's closure would be stale by then (the user keeps typing; the turn can flip
   *  busy) and the message has to be the one that was actually in the box. */
  const liveRef = useRef({ draft, busy, connected: canCompose, quote, parkable });
  liveRef.current = { draft, busy, connected: canCompose, quote, parkable };

  // ── The kept draft (composerDrafts.ts) ──────────────────────────────────────────────
  // What is in the box outlives the box: a restart, a closed tab reopened, the Super Agent.
  // On mount — or when the roster's seed lands after it — an EMPTY box takes the kept draft
  // back; a box that already has words (a respawn carried it, the user typed) wins, and is
  // what gets mirrored from then on. Decided once per conversation.
  const keptAppliedRef = useRef(false);
  useEffect(() => {
    keptAppliedRef.current = false;
    const take = (d: SavedDraft | null) => {
      if (keptAppliedRef.current || !d) return;
      keptAppliedRef.current = true;
      const sc = readScratch(convId);
      const back = draftForBox(d, { draft: liveRef.current.draft, staged: sc.attachments.length > 0 || !!sc.quote });
      if (!back) return;
      // A message he sent that still waits for its voice notes' words is in this run's memory,
      // and the kept draft carries it folded in (`withHeld`): only a NEW run takes it back.
      if (readPendingVoice(session).some((p) => !!p.held)) return;
      if (back.attachments.length) addAttachments(convId, back.attachments);
      if (back.quote) setQuote(convId, back.quote);
      if (back.text) {
        setDraft(back.text);
        session.syncDraft(back.text);
        pendingCaret.current = { pos: back.text.length, scrollToEnd: true };
      }
    };
    take(readDraft(draftHome, convId));
    return subscribeDraft(draftHome, convId, take);
    // `session` is stable for a mounted pane (a respawn remounts it).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftHome, convId]);
  /** Guards the window between "⏎ pressed" and "upload settled" against a second submit. */
  const sendingRef = useRef(false);
  /** The next commit is a push-to-talk take sent untouched: it arms the read-aloud with the
   *  message it actually sends. Consumed by that commit, whatever becomes of it. */
  const spokenRef = useRef(false);
  /** The dictated take the draft IS, word for word: sent unchanged, its frame names the take
   *  (`voiceTake`) so the agent can retranscribe it. Any edit and the text no longer matches. */
  const voiceTakeRef = useRef<{ text: string; ref: string } | null>(null);
  /** The last take's audio, by its ref: the phone keeps it to play its own voice bubble (C7). */
  const takeAudioRef = useRef<(TakeAudio & { ref: string }) | null>(null);
  // A respawned session (an account switch) carries no take from the one before.
  useEffect(() => { voiceTakeRef.current = null; }, [session]);
  const [awaitingUpload, setAwaitingUpload] = useState(false);
  // A touch sends when the finger lifts (telefon-premium-cita F3): iOS delivers the tap's click
  // ~40 ms later, so a send on click cleared the box three frames after the tap. The button stays
  // mounted and enabled until that click (its iOS tick rides on it, lib/haptics.ts), which is
  // then swallowed instead of sending twice. Cleared by the click, or after SEND_TAP_HOLD_MS when
  // no click comes.
  const [sendTapAt, setSendTapAt] = useState<number | null>(null);
  useEffect(() => {
    if (sendTapAt === null) return undefined;
    const t = window.setTimeout(() => setSendTapAt(null), SEND_TAP_HOLD_MS);
    return () => window.clearTimeout(t);
  }, [sendTapAt]);

  /** `auto` — ⏎ and the ↑ button: send, or steer into the running turn.
   *  `queue` — hold for the NEXT turn whatever is happening now. ⌥⏎ while a turn runs; its
   *  ⇡ disc left the toolbar (owner 2026-11-07). */
  type SubmitMode = 'auto' | 'queue';
  /** The words of a voice message sent first (`commit`): what is told when the chat took them. */
  type VoiceOnlySend = { text: string; take?: string; settle?: (ok: boolean) => void; composed?: true };

  // ── Push-to-talk ──────────────────────────────────────────────────────────────────
  //
  // The mic is drawn ONLY in the desktop app (AC15) and the hands-free phone. The web dashboard
  // has no microphone path at all (no Info.plist to carry a usage string and no WKWebView to
  // grant against), so a button there would be a control that cannot work.
  // ALWAYS DRAWN on the desktop (owner, 2026-11-08). It used to wait for local dictation, and
  // macOS asks for the microphone only when something first records, so a Mac with no model or
  // no grant had no way to reach either step: the chicken and the egg. Both are now steps in the
  // mic's menu (`micSetupSteps`), and a press with a step missing opens that menu instead of
  // recording (`micPressAction`). The hands-free phone draws the mic while the Mac has dictation
  // (usePhoneDictation): its take goes to the Mac's whisper. Read-aloud and the hotkey stay the
  // laptop's (the tunnel refuses their routes), so the few lines below that differ ask `phoneVoice`.
  const dictationReady = useDictationReady(isDesktop());
  const phoneVoice = usePhoneDictation();
  const inAppFrame = !!useEmbed();
  const voiceEnabled = micVisible({ inAppFrame, desktop: isDesktop(), phoneVoice });
  const micPermission = useMicPermission(voiceEnabled && isDesktop());
  const micSteps = micSetupSteps({ permission: micPermission, dictationReady, phone: phoneVoice && !isDesktop() });
  const [micMenuOpen, setMicMenuOpen] = useState(false);
  /** Send a finished take, or paste it into the box (the mic menu's row; shared by every composer). */
  const [takeModePick, setTakeModeState] = useState<TakeMode>(readTakeMode);
  const takeModeState: TakeMode = dictate ? 'paste' : takeModePick;
  const takeModeRef = useRef(takeModeState);
  takeModeRef.current = takeModeState;
  /** A take now would be dictated into the box, never sent (`onTranscript`): what the recorder says. */
  const takeDictates = takeModeState === 'paste' || boxHoldsSomething(draft, attachments, quote);
  useEffect(() => { setTakeModeState(readTakeMode()); return onTakeMode(setTakeModeState); }, []);
  /** Read by the press through a ref: a fresh array each render must not rebuild `startTake`,
   *  which the hotkey listener depends on (a listener rebuilt mid-take would strand the take). */
  const micStepsRef = useRef(micSteps);
  micStepsRef.current = micSteps;
  /** Voice settings is reachable from this composer (not the notch, an app frame or the phone). */
  const micSettingsAvailable = isDesktop() && !inAppFrame && mode !== 'assistant' && !readDeviceShell();
  const micSettingsRef = useRef(micSettingsAvailable);
  micSettingsRef.current = micSettingsAvailable;
  /** The draft as it stood when the take began, so a transcript can tell "the owner typed
   *  while I was transcribing" from "nothing changed". */
  const draftAtTakeRef = useRef('');
  /** Bumped to ask for a submit AFTER the draft state has landed. `commit` reads
   *  `liveRef.current`, which is only refreshed by a render, so submitting in the same tick
   *  as `setDraft` would send the PREVIOUS draft — a message the owner never spoke. */
  const [voiceSubmitTick, setVoiceSubmitTick] = useState(0);
  const submitRef = useRef<(m?: SubmitMode) => void>(() => {});
  const [voiceNotice, setVoiceNotice] = useState('');
  /** The phone's one-time "why iOS keeps asking" hint (`phoneMicHint.ts`), up until dismissed. */
  const [micHint, setMicHint] = useState(false);
  // "Added to draft" says what the box holds: once the box is empty (sent, or cleared) it is gone.
  useEffect(() => {
    if (!draft.trim()) setVoiceNotice((cur) => (cur === ADDED_TO_DRAFT_NOTICE ? '' : cur));
  }, [draft]);
  /** Voice messages sent before their words (owner 2026-12-07: "önce gitmeli, orada çevrilmeye
   *  çalışılmalı"): drawn as his voice bubble at the chat's end (`pendingVoice.ts`) the moment
   *  the take is sent; the one being written out is `activeVoiceIdRef`. A failed one stays,
   *  audio and all, until he tries again or removes it. */
  // A respawn carried the old session's onto this one before this composer rendered (`carryPendingVoice`).
  const [pendingVoice, setVoiceBubbles] = useState<PendingVoice[]>(() => readPendingVoice(session));
  // Mirror every change of the box into the kept draft; an emptied box (a send) clears it.
  // The first commit is skipped only when the box is EMPTY: that is the pre-restore box, and
  // writing it would wipe the very draft the effect above is about to put back. A box that
  // mounts WITH content (a draft carried onto a new conversation id) is written at once.
  // A message he sent that still waits for its voice notes' words is kept with it (`withHeld`):
  // a reload before it went brings it back into the box, never loses it.
  const keptArmedRef = useRef(false);
  useEffect(() => {
    const first = !keptArmedRef.current;
    keptArmedRef.current = true;
    const held = pendingVoice.flatMap((p) => (p.held ? [p.held] : []));
    if (first && !draft.trim() && !attachments.some(wasSent) && !quote && !held.length) return;
    persistDraft(draftHome, convId, withHeld({ text: draft, attachments, quote }, held));
  }, [draftHome, convId, draft, attachments, quote, pendingVoice]);
  const activeVoiceIdRef = useRef<string | null>(null);
  /** A voice CHIP whose take the hook still reports on (it could not be detached in its tick, or
   *  it is being written out again): its id. */
  const activeChipRef = useRef<string | null>(null);
  /** `voiceChipPatch` (declared below, beside the take's listeners) for `onTranscript`. */
  const voiceChipPatchRef = useRef<(chipId: string, patch: Partial<VoiceChip> | null) => void>(() => {});
  /** `keepChipRecording` (declared below) for `onTranscript`. */
  const keepChipRecordingRef = useRef<(audio: TakeAudio, chipId: string) => Pick<VoiceChip, 'local' | 'saved'>>(() => ({}));
  /** A held message as the box would have sent it (`commit`'s compose), set beside `commit`. */
  const composeHeldRef = useRef<(held: NonNullable<PendingVoice['held']>) => string>(() => '');
  /** `commit` (declared below), for the words of a voice message sent first. */
  const commitRef = useRef<(m: SubmitMode, voiceOnly?: VoiceOnlySend) => boolean>(() => false);
  /** The audio of the take whose bubble is in the chat: the box stays quiet about a take only
   *  while the hook reports on THAT take (`voice.audio` is this very object). Every new take, a
   *  recovered one or a failed mic open included, has other audio or none, so it speaks again. */
  const [bubbleAudio, setBubbleAudio] = useState<TakeAudio | null>(null);
  /**
   * A voice message's words, sent as that message. Its bubble goes only once the chat has REALLY
   * taken them (`settle`, which a chat taken back from the Mac's window answers later); refused,
   * the bubble stays with the words and its take ref, so Try again sends them linked to the
   * recording, exactly as the first send would have.
   */
  const sendVoiceWords = useCallback((id: string, text: string, take?: string, composed?: boolean) => {
    commitRef.current('auto', {
      text,
      ...(take ? { take } : {}),
      // A held message is the whole message already (his words, its chips): sent as it is.
      ...(composed ? { composed: true as const } : {}),
      settle: (ok) => {
        // Off the chat's end in the same tick its message lands there (one commit, never two copies).
        if (ok) dropPendingVoice(session, id);
        setVoiceBubbles((list) => {
        if (!ok) return list.map((p) => (p.id === id ? { ...p, status: 'failed' as const, detail: t('voice.pending.unsent'), text, ...(take ? { take } : {}) } : p));
        // A held message's chips go with it: their previews and recordings are freed.
        const gone = list.find((p) => p.id === id);
        if (gone?.held) { releaseChips(gone.held.chips); gone.held.chips.forEach(forgetChip); }
        return list.filter((p) => p.id !== id);
        });
      },
    });
  }, [t, session]);


  /** The configured push-to-talk chord, read from the shared prefs cache and kept live: a
   *  chord changed in Settings must reach a chat window that is already open, and the Voice
   *  card publishes to this same cache the moment it saves. */
  const [pushToTalk, setPushToTalk] = useState(voicePrefs().pushToTalk);
  const [pushToTalkMode, setPushToTalkMode] = useState(voicePrefs().pushToTalkMode);
  /** The playback rate, tracked for the SAME reason the chord is: it is shown on screen while
   *  the agent speaks, and a rate changed in Settings must reach a chat window already open. */
  const [speechRate, setSpeechRate] = useState(voicePrefs().speechRate);
  /**
   * Is the agent speaking right now.
   *
   * React state here, unlike the input level: this changes once or twice a TURN, not at audio
   * rate, and it has to change what is rendered.
   */
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => {
    if (!voiceEnabled) { setSpeaking(false); return; }
    return session.onSpeaking?.(setSpeaking);
  }, [voiceEnabled, session]);

  /**
   * READ ALOUD, opt-in. Off by default and shared by every composer in every window
   * (`lib/voice/readAloud.ts`), so the notch, a popped-out window and a pane never disagree.
   * Turning it off from ANY of them silences this pane now, through the same stop path Hush
   * uses; the queue itself declines to fetch audio for new replies while it is off.
   */
  const [readAloud, setReadAloudState] = useState(readAloudEnabled);
  useEffect(() => {
    if (!voiceEnabled) return;
    wireReadAloudPersistence();
    setReadAloudState(readAloudEnabled());
    return onReadAloud((on) => {
      setReadAloudState(on);
      if (!on) session.bargeInSpeech?.();
    });
  }, [voiceEnabled, session]);

  /**
   * ANOTHER PANE HAD THE SPEAKER, so this answer was not read out.
   *
   * Said in the composer's voice row — the same place a refused take is reported, and for the
   * same reason given there: an answer that was never spoken looks exactly like a mode that
   * stopped working, and only this row can tell the owner which it was. Filtered by session
   * because the event is window-wide and there can be several assistant panes; without the
   * filter the pane that DID speak would also claim it had been muted.
   */
  useEffect(() => {
    if (!voiceEnabled) return;
    return onSpeechMuted(({ session: id, muted }) => {
      if (id !== session.claudeId) return;
      if (muted) { setVoiceNotice(SPEECH_MUTED_NOTICE); return; }
      // Taken down only if it is still OUR notice. The row is shared with the transcription
      // and correction messages, and clearing it blindly would wipe whichever of those the
      // owner is reading right now.
      setVoiceNotice((cur) => (cur === SPEECH_MUTED_NOTICE ? '' : cur));
    });
  }, [voiceEnabled, session.claudeId]);
  useEffect(() => {
    // Not on the phone: prefs and the hotkey are the laptop's routes.
    if (!voiceEnabled || phoneVoice) return;
    // No warm-up here any more: loading the local model whenever assistant mode opened (every
    // launch) took the app down on 8 GB Macs (owner, 2026-10-27). The first take loads it.
    const adopt = (p: { pushToTalk: string; pushToTalkMode: 'hold' | 'toggle'; speechRate: number }) => {
      setPushToTalk(p.pushToTalk);
      setPushToTalkMode(p.pushToTalkMode);
      setSpeechRate(p.speechRate);
    };
    void refreshVoicePrefs().then(adopt);
    return onVoicePrefs(adopt);
  }, [voiceEnabled, phoneVoice]);

  /**
   * A transcript lands in the box as the local model heard it — no second model rewrites it
   * (owner, 2026-09-27: the correction pass is gone; whisper is primed with the project's own
   * vocabulary instead, which is how Handy gets the same words right with the same model).
   */
  /** A long take whose parts did not all come out (each retried): the message still goes with
   *  its audio and says which minutes could not be written out (owner 2026-12-05). */
  const voiceWords = useCallback((heardText: string, audio?: TakeAudio) => (audio?.failed?.length
    ? `${heardText}\n\n${t('voice.note.failedSpans').replace('{spans}', audio.failed.map((f) => `${clockOf(f.startMs)}–${clockOf(f.endMs)}`).join(', '))}`
    : heardText), [t]);
  const onTranscript = useCallback((heardText: string, take?: string, audio?: TakeAudio) => {
    const text = voiceWords(heardText, audio);
    const typed = liveRef.current.draft;
    takeAudioRef.current = take && audio ? { ...audio, ref: take } : null;
    // SENT FIRST (owner 2026-12-07): its bubble is already in the chat; the words become that
    // message now, whatever is in the box (which stays his). A refused send keeps the bubble.
    const pendingId = activeVoiceIdRef.current;
    if (pendingId) {
      activeVoiceIdRef.current = null;
      sendVoiceWords(pendingId, text, take);
      return;
    }
    // A VOICE CHIP's take (owner 2026-12-12): its words go on its chip, never into the box.
    const chipId = activeChipRef.current;
    if (chipId) {
      activeChipRef.current = null;
      voiceChipPatchRef.current(chipId, { state: 'done', words: text, detail: undefined, ...(take ? { ref: take } : {}) });
      return;
    }
    // DICTATION: the take is INSERTED at the caret and nothing is sent, in PASTE mode (owner,
    // 2026-11-22) and whenever the box holds anything at all, chips, a photo, a file or typed
    // words (owner 2026-12-08: a reply chip, then his voice, then another chip and more voice,
    // all sent together with one press). Every chip and every typed word stays where it was: the
    // words go in at the caret (after the chip a ↩ just put there), never in place of the draft.
    // The same on the phone and the Mac (one composer).
    const scratch = readScratch(convId);
    const holds = boxHoldsSomething(typed, scratch.attachments, liveRef.current.quote);
    // Send mode with anything in the box: a voice chip with its words (a take that resolved
    // before it could be handed to a chip), never words typed into the box.
    if (takeModeRef.current !== 'paste' && holds) {
      const id = nextAttachmentId();
      if (audio) chipAudio.set(id, audio);
      let url: string | undefined;
      if (audio?.blob) { try { url = URL.createObjectURL(audio.blob); } catch { /* no DOM */ } }
      const voiceNow: VoiceChip = { ms: audio?.ms ?? 0, state: 'done', words: text, ...(take ? { ref: take } : {}) };
      addAttachments(convId, [{ id, kind: 'voice', name: t('chat.chip.voice'), ...(url ? { url } : {}), voice: voiceNow }]);
      const kept = audio ? keepChipRecordingRef.current(audio, id) : {};
      if (kept.local || kept.saved) patchAttachment(convId, id, { voice: { ...voiceNow, ...kept } });
      return;
    }
    if (takeModeRef.current === 'paste') {
      const ins = insertTakeAt(typed, lastCaretRef.current, text);
      setDraft(ins.draft);
      session.syncDraft(ins.draft);
      setNavBoth(NO_HISTORY_NAV);
      lastCaretRef.current = ins.caret;
      // No words of his own beside the chips (a photo, a reply): the message still names its take,
      // so its bubble plays his voice. Any edit before the send drops the link (`take.text === text`).
      voiceTakeRef.current = !superView && !stripTokens(typed).trim() && take ? { text: ins.draft, ref: take } : null;
      // Caret after the pasted words, once the new draft is rendered (not on the phone: a focus
      // there would raise the keyboard under a hands-free take).
      const ta = taRef.current;
      if (ta && isDesktop()) requestAnimationFrame(() => { try { ta.focus(); ta.setSelectionRange(ins.caret, ins.caret); } catch { /* detached */ } });
      return;
    }
    // An empty box: the take is the message. AC3f: an async transcript NEVER overwrites what the owner typed while it was in flight.
    // The busy guard stops a second TAKE, but it cannot stop a keyboard, so the arriving text
    // has to notice. Untouched, it becomes the message. Touched, it is appended and LEFT for
    // the owner to send: their sentence is theirs to finish, and clobbering it — or sending a
    // half-typed thought glued to a spoken one — is the failure this guards.
    const untouched = typed === draftAtTakeRef.current;
    const next = untouched ? text : `${typed.trimEnd()} ${text}`.trim();
    setDraft(next);
    session.syncDraft(next);
    voiceTakeRef.current = untouched && take ? { text: next, ref: take } : null;
    if (!untouched) {
      setVoiceNotice(ADDED_TO_DRAFT_NOTICE);
      return;
    }
    setVoiceSubmitTick((n) => n + 1);
  }, [session, superView, voiceWords, convId, t]);

  /**
   * The live input level, fanned out to whoever is drawing it.
   *
   * A Set rather than a single callback because the subscriber MOUNTS AND UNMOUNTS with the
   * take — the meter is only in the tree while recording — and the audio graph must not care.
   * Nothing here is React state: see `VoiceMeter`'s header for why the level never goes
   * through a render.
   */
  const levelSubsRef = useRef(new Set<(level: number) => void>());
  const onLevel = useCallback((level: number) => {
    for (const fn of levelSubsRef.current) fn(level);
    // Surfaces that draw the take bigger than this strip (the notch's listening state).
    if (vault) publishVoiceLevel(vault, level);
  }, [vault]);
  const subscribeLevel = useCallback((fn: (level: number) => void) => {
    levelSubsRef.current.add(fn);
    return () => { levelSubsRef.current.delete(fn); };
  }, []);

  // The phone's glass face holds a take at its cap rather than sending it: only the arrow sends.
  // The glass face streams its take to the Mac while it is recorded (owner 2026-12-05, rule
  // isme3ydlzb: "15 20 dk konuşuyorum", never lost): no practical length cap.
  const phoneMaxMs = glass ? PHONE_LONG_TAKE_MS : PHONE_MAX_TAKE_MS;
  /** This chat has no message yet: an unfinished recording of a chat that never had one is its too. */
  const macFresh = connected && !conv.historyPending && conv.history.length === 0 && conv.items.length === 0;
  const macFreshRef = useRef(macFresh);
  macFreshRef.current = macFresh;
  // THE DESKTOP APP'S TAKE is on disk while it is spoken, pauses when its chat leaves the screen,
  // and one this chat lost is offered here (`nativeTape.ts`), unless a bubble or a chip has it.
  const macTake = voiceEnabled && isDesktop() && !phoneVoice ? {
    box: convId, fresh: macFresh, onScreen: () => onScreen(rootRef.current),
    carried: () => {
      const chips = [...readScratch(convId).attachments, ...pendingVoiceRef.current.flatMap((p) => p.held?.chips ?? [])];
      return new Set([
        ...pendingVoiceRef.current.map((p) => storedRef(p.audio)),
        ...chips.flatMap((c) => [c.voice?.saved ?? null, storedRef(chipAudio.get(c.id))]),
      ].filter((r): r is string => !!r));
    },
  } : undefined;
  const voice = useVoiceCapture({ vault, onTranscript, onLevel, conv: convId, mac: macTake, ...(phoneVoice ? { phone: true, maxMs: phoneMaxMs, atMax: glass ? 'pause' as const : 'stop' as const, stream: glass } : {}) });

  // SENT FIRST (owner 2026-12-07). A take spoken into an empty box, to be sent, is a voice message:
  // its bubble lands in the chat the moment it is sent and is written out there. A take that adds
  // to words in the box, or is pasted, still lands in the box as text (nothing is sent by itself).
  // The same rule as the hook's `retry` (its length cap is the phone's whenever the phone dictates).
  const phoneTake = phoneVoice;
  // THE BUBBLE OWNS ITS TAKE (owner 2026-12-07: "ses kaydı direkt gidiyor ama composer'da
  // bekliyoruz"). Once its bubble is in the chat the take is handed to it (`voice.detach`): the
  // box is empty and idle and the mic records the next take at once, while the bubble alone says
  // how far its take is and becomes its message. A chat left meanwhile keeps the words: they wait
  // on its bubble, sent with Try again (a recording is never lost, rule isme3ydlzb).
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const takeListenerRef = useRef<(id: string) => (e: TakeEvent) => void>(() => () => {});
  takeListenerRef.current = (id) => {
    const home = session;
    return (e) => {
      if (e.kind === 'done') {
        const text = voiceWords(e.text, e.audio);
        if (sessionRef.current !== home) {
          const kept = readPendingVoice(home);
          const words = { status: 'failed' as const, detail: t('voice.pending.unsent'), text, ...(e.take ? { take: e.take } : {}) };
          publishPendingVoice(home, kept.some((p) => p.id === id)
            ? kept.map((p) => (p.id === id ? { ...p, ...words } : p))
            : [...kept, { id, audio: e.audio, at: Date.now(), retryable: false, ...words }], null);
          return;
        }
        // Its words wait their turn: they go once every note sent before it has settled.
        setVoiceBubbles((list) => list.map((p) => (p.id === id ? { ...p, text, queued: true, ...(e.take ? { take: e.take } : {}) } : p)));
        return;
      }
      if (sessionRef.current !== home) return;
      const note = e.kind === 'progress' ? takeNote(e.progress, e.attempt, {
        uploading: t('voice.note.uploading'), parts: t('voice.note.parts'), retry: t('voice.note.retry'), clock: clockOf, retries: STT_RETRIES,
      }) : '';
      setVoiceBubbles((list) => bubbleOnTakeEvent(list, id, e, note));
    };
  };
  /**
   * A VOICE CHIP's take changed (owner 2026-12-12): its words came, it was not understood, it was
   * not written out, or it held no speech (`null`: the chip goes). The chip is in the box, or in a
   * message he already sent that waits for its words (`held`, pendingVoice.ts); a chat he left
   * meanwhile still gets the change on its own bus.
   */
  const voiceChipPatch = (home: ComposerHost, conv: string, chipId: string, patch: Partial<VoiceChip> | null) => {
    const inBox = readScratch(conv).attachments.find((a) => a.id === chipId);
    if (inBox?.voice) {
      if (patch === null) { removeAttachment(conv, chipId); forgetChip(inBox); return; }
      patchAttachment(conv, chipId, { voice: { ...inBox.voice, ...patch } });
      return;
    }
    if (patch === null) forgetChip(pendingVoiceRef.current.flatMap((p) => p.held?.chips ?? []).find((c) => c.id === chipId) ?? { id: chipId });
    if (sessionRef.current === home) setVoiceBubbles((list) => patchHeld(list, chipId, patch));
    else publishPendingVoice(home, patchHeld(readPendingVoice(home), chipId, patch), null);
  };
  voiceChipPatchRef.current = (chipId, patch) => voiceChipPatch(session, convId, chipId, patch);
  const chipListenerRef = useRef<(chipId: string) => (e: TakeEvent) => void>(() => () => {});
  chipListenerRef.current = (chipId) => {
    const home = session;
    const conv = convId;
    return (e) => {
      if (e.kind === 'progress') return;
      if (e.kind === 'silent') { voiceChipPatch(home, conv, chipId, null); return; }
      if (e.kind === 'done') {
        voiceChipPatch(home, conv, chipId, { state: 'done', words: voiceWords(e.text, e.audio), detail: undefined, ...(e.take ? { ref: e.take } : {}) });
        return;
      }
      voiceChipPatch(home, conv, chipId, e.kind === 'garbled'
        ? { state: 'garbled', ...(e.heard ? { detail: e.heard } : {}) }
        : { state: 'failed', ...(e.error ? { detail: e.error } : {}) });
    };
  };
  /**
   * A voice chip's recording kept from its first second (rule isme3ydlzb: never lost):
   *  - on the MAC (`saved`, POST /api/agent/voice/chip-take; a long live take is there already by
   *    its own ref): what a restart of the desktop app, whose page origin changes every launch,
   *    brings back. Patched onto the chip when the Mac answers.
   *  - on this device (`local`, the phone's voice store): what a phone that lost the Mac brings back.
   * A restart before its words brings the chip back with Try again; one found nowhere then says so.
   * Returns what is known at once (`local`, or `saved` for a long take).
   */
  const keepChipRecording = (audio: TakeAudio, chipId: string): Pick<VoiceChip, 'local' | 'saved'> => {
    const out: Pick<VoiceChip, 'local' | 'saved'> = {};
    const long = audio.url ? /\/voice\/take\/(vt_[0-9a-f]{32})\/audio/.exec(audio.url)?.[1] : undefined;
    if (long) out.saved = long;
    if (!audio.blob || !convId) return out;
    // Not in the desktop app: its page origin changes every launch, so a copy there would never
    // be found again (nor deleted); the Mac copy below is its one home.
    if (!isDesktop()) try { out.local = `vc_${Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('')}`; } catch { /* no crypto: the Mac copy alone */ }
    if (out.local) void putTake(out.local, { blob: audio.blob, ms: audio.ms, conversationId: convId, text: '' });
    const home = session;
    const conv = convId;
    const blob = audio.blob;
    void (async () => {
      try {
        const res = await fetch('/api/agent/voice/chip-take', {
          method: 'POST',
          headers: { 'Content-Type': 'audio/wav', ...(vault ? { 'X-Dreamcontext-Vault': vault } : {}) },
          body: await blob.arrayBuffer(),
        });
        const body = await res.json().catch(() => ({})) as { ref?: unknown };
        if (res.ok && typeof body.ref === 'string' && /^vt_[0-9a-f]{32}$/.test(body.ref)) {
          voiceChipPatch(home, conv, chipId, { saved: body.ref });
          // One recording, one keeper: this copy brings the chip back, the take's own is done.
          void audio.copy?.drop();
        }
      } catch { /* the Mac is not reachable: this device's copy stands */ }
    })();
    return out;
  };
  /** Where a voice chip's recording is kept (the Mac, this device) and its length, in the box or
   *  in a held message. */
  const chipKept = (chipId: string): { saved?: string; local?: string; ms: number } => {
    const v = readScratch(convId).attachments.find((a) => a.id === chipId)?.voice
      ?? pendingVoiceRef.current.flatMap((p) => p.held?.chips ?? []).find((x) => x.id === chipId)?.voice;
    return { ...(v?.saved ? { saved: v.saved } : {}), ...(v?.local ? { local: v.local } : {}), ms: v?.ms ?? 0 };
  };
  /** Write a failed or garbled voice chip's take out again (its popover's Try again, a held
   *  message's). False when it cannot be (another take runs, no recording kept). */
  const retryChip = (chipId: string): boolean => {
    if (activeVoiceIdRef.current || activeChipRef.current) return false;
    const audio = chipAudio.get(chipId);
    if (!audio) {
      // After a restart: its recording comes back from the Mac, else from this device's store,
      // then is written out. Found nowhere: the chip says it could not be kept (never a Try
      // again that does nothing).
      const kept = chipKept(chipId);
      if (!kept.saved && !kept.local) return false;
      const home = session;
      const conv = convId;
      void (async () => {
        let blob: Blob | null = null;
        let ms = kept.ms;
        // Only the Mac saying it has no such recording (404) counts as gone; a dropped connection
        // or a Mac error leaves the chip failed with Try again, its recording still there.
        let unreachable = false;
        if (kept.saved) {
          try {
            const res = await fetch(takeAudioUrl(kept.saved, vault));
            if (res.ok) blob = await res.blob();
            else if (res.status !== 404) unreachable = true;
          } catch { unreachable = true; }
        }
        if (!blob && kept.local) {
          const v = await getByRef(kept.local);
          if (v) { blob = v.blob; ms = v.ms; }
        }
        if (chipAudio.has(chipId)) return;
        if (!blob) {
          voiceChipPatch(home, conv, chipId, unreachable ? { state: 'failed', detail: t('chat.chip.macUnreachable') } : { state: 'lost', detail: undefined });
          return;
        }
        chipAudio.set(chipId, { blob, ms });
        retryChipRef.current(chipId);
      })();
      return true;
    }
    activeChipRef.current = chipId;
    if (!voice.retry(audio)) { activeChipRef.current = null; return false; }
    voiceChipPatch(session, convId, chipId, { state: 'transcribing', detail: undefined });
    return true;
  };
  const retryChipRef = useRef(retryChip);
  retryChipRef.current = retryChip;
  keepChipRecordingRef.current = keepChipRecording;
  const detachTake = voice.detach;
  useEffect(() => {
    // A voice chip's take (one that could not be detached at once, or a retry): handed to its chip.
    const chip = activeChipRef.current;
    if (chip) {
      if (voice.state === 'transcribing') {
        if (detachTake(chipListenerRef.current(chip))) activeChipRef.current = null;
        else if (voice.audio) setBubbleAudio(voice.audio);
        return;
      }
      if (voice.state === 'silent') {
        activeChipRef.current = null;
        voiceChipPatch(session, convId, chip, null);
        return;
      }
      // Ended with no words and no word why (the hook was reset): kept with its audio, never lost.
      if (voice.state === 'idle') {
        activeChipRef.current = null;
        voiceChipPatch(session, convId, chip, { state: 'failed' });
        return;
      }
      if (voice.state === 'garbled' || voice.state === 'error' || voice.state === 'unconfigured') {
        activeChipRef.current = null;
        voiceChipPatch(session, convId, chip, voice.state === 'garbled'
          ? { state: 'garbled', ...(voice.heard ? { detail: voice.heard } : {}) }
          : { state: 'failed', ...(voice.error ? { detail: voice.error } : {}) });
      }
      return;
    }
    const id = activeVoiceIdRef.current;
    if (!id) {
      if (voice.state !== 'transcribing' || !voice.audio) return;
      if (takeModeRef.current !== 'send') return;
      const scratch = readScratch(convId);
      // A box that holds anything, when the take began or now (the same test `onTranscript` asks):
      // the take is a VOICE CHIP on the row at once (owner 2026-12-12, "ses kaydı beklemeden
      // mesaja eklenir"), never words typed into the box. The chip owns its take (`voice.detach`):
      // the mic records again at once, the box never says it transcribes.
      if (boxHoldsSomething(`${draftAtTakeRef.current}${liveRef.current.draft}`, scratch.attachments, liveRef.current.quote)) {
        const audio = voice.audio;
        const chipId = nextAttachmentId();
        chipAudio.set(chipId, audio);
        let url: string | undefined;
        if (audio.blob) { try { url = URL.createObjectURL(audio.blob); } catch { /* no DOM */ } }
        addAttachments(convId, [{ id: chipId, kind: 'voice', name: t('chat.chip.voice'), ...(url ? { url } : {}), voice: { ms: audio.ms, state: 'transcribing' } }]);
        // After it is on the row: the Mac's answer patches it there.
        const kept = keepChipRecording(audio, chipId);
        if (kept.local || kept.saved) patchAttachment(convId, chipId, { voice: { ms: audio.ms, state: 'transcribing', ...kept } });
        if (detachTake(chipListenerRef.current(chipId))) return;
        activeChipRef.current = chipId;
        setBubbleAudio(audio);
        return;
      }
      // The Super dock's page is context, not something he put there: the box stays empty, so the
      // take is a message and goes. It goes through the box, so its [On page] block travels along.
      if (scratch.attachments.some((a) => a.kind === 'page')) return;
      const audio = voice.audio;
      const next = `pv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      setVoiceBubbles((list) => [...list, { id: next, audio, status: 'transcribing', at: Date.now(), retryable: canRetryTake(audio, phoneTake) }]);
      if (detachTake(takeListenerRef.current(next))) return;
      // Not detachable (it resolved in this very tick): the hook reports on it here, as before.
      activeVoiceIdRef.current = next;
      setBubbleAudio(audio);
      return;
    }
    // A retry writes the bubble's copy out as a new take: the bubble owns that one too.
    if (voice.state === 'transcribing') {
      if (detachTake(takeListenerRef.current(id))) { activeVoiceIdRef.current = null; return; }
      if (voice.audio) setBubbleAudio(voice.audio);
      return;
    }
    // Nothing in it was speech: nothing to keep or send.
    if (voice.state === 'silent' || voice.state === 'idle') {
      activeVoiceIdRef.current = null;
      setVoiceBubbles((list) => list.filter((p) => p.id !== id));
      return;
    }
    // Not understood, or not written out: the bubble stays with its audio, never sent as text.
    if (voice.state === 'garbled' || voice.state === 'error' || voice.state === 'unconfigured') {
      activeVoiceIdRef.current = null;
      const status = voice.state === 'garbled' ? 'garbled' as const : 'failed' as const;
      const detail = voice.state === 'garbled' ? voice.heard : voice.error;
      setVoiceBubbles((list) => list.map((p) => (p.id === id ? { ...p, status, ...(detail ? { detail } : {}) } : p)));
    }
  }, [voice.state, voice.audio, voice.heard, voice.error, phoneTake, convId, detachTake]);

  const retryTake = voice.retry;
  const retryPendingVoice = useCallback((id: string) => {
    const item = pendingVoice.find((p) => p.id === id);
    if (!item || item.status === 'transcribing' || activeVoiceIdRef.current) return;
    // A held message whose words were never sent: its voice chips that failed are written out again.
    if (item.held && !item.text) {
      for (const c of item.held.chips) {
        if (c.kind === 'voice' && (c.voice?.state === 'failed' || c.voice?.state === 'garbled')) { retryChipRef.current(c.id); return; }
      }
      return;
    }
    if (item.text) {
      // Its words, sent linked to its recording, in their turn among the notes still going.
      setVoiceBubbles((list) => list.map((p) => (p.id === id ? { ...p, status: 'transcribing' as const, queued: true } : p)));
      return;
    }
    activeVoiceIdRef.current = id;
    if (!retryTake(item.audio)) { activeVoiceIdRef.current = null; return; }
    setVoiceBubbles((list) => list.map((p) => (p.id === id ? { id: p.id, audio: p.audio, status: 'transcribing' as const, at: p.at, retryable: p.retryable } : p)));
  }, [pendingVoice, retryTake]);
  // IN SPOKEN ORDER: the next note whose words wait goes once every earlier one has settled
  // (sent, refused, garbled, failed or silent); the mic stays free meanwhile.
  useEffect(() => {
    const p = nextVoiceToSend(pendingVoice);
    if (!p || typeof p.text !== 'string') return;
    const { id, text, take } = p;
    setVoiceBubbles((list) => list.map((x) => (x.id === id ? { ...x, queued: false } : x)));
    // The phone keeps the audio for the sent bubble by this ref.
    takeAudioRef.current = take ? { ...p.audio, ref: take } : null;
    sendVoiceWords(id, text, take, !!p.held);
  }, [pendingVoice, sendVoiceWords]);
  // A HELD message (sent while a voice chip's words were still coming, owner 2026-12-12): once
  // every voice chip has its words it is composed exactly as the box would have sent it and waits
  // its turn (`nextVoiceToSend`); one that failed or was not understood says so on its bubble.
  useEffect(() => {
    if (!pendingVoice.some((p) => p.held && !p.queued && typeof p.text !== 'string')) return;
    // Applied to the list as it is THEN: a chip's words or another bubble landing meanwhile stay.
    setVoiceBubbles((list) => {
    let changed = false;
    const next: PendingVoice[] = [];
    for (const p of list) {
      if (!p.held || p.queued || typeof p.text === 'string') { next.push(p); continue; }
      const h = heldState(p.held.chips);
      if (h.state === 'ready') {
        const text = composeHeldRef.current(p.held);
        changed = true;
        // Nothing left to send (he took every chip out): the bubble goes.
        if (!text.trim()) { releaseChips(p.held.chips); p.held.chips.forEach(forgetChip); continue; }
        const { detail: _d, ...rest } = p;
        next.push({ ...rest, status: 'transcribing', text, queued: true });
        continue;
      }
      const status = h.state === 'waiting' ? 'transcribing' as const : h.state;
      if (status === p.status && h.detail === p.detail) { next.push(p); continue; }
      changed = true;
      const { detail: _d, ...rest } = p;
      next.push({ ...rest, status, ...(h.detail ? { detail: h.detail } : {}) });
    }
    return changed ? next : list;
    });
  }, [pendingVoice]);
  const removePendingVoice = useCallback((id: string) => {
    if (activeVoiceIdRef.current === id) return;
    // Thrown away for good: the desktop app's copy must not come back as an unfinished recording.
    const audio = pendingVoiceRef.current.find((p) => p.id === id)?.audio;
    const stored = isDesktop() ? storedRef(audio) : null;
    if (audio?.copy) void audio.copy.drop();
    else if (stored) void deleteMacTake(stored, vault);
    setVoiceBubbles((list) => {
      const gone = list.find((p) => p.id === id);
      if (gone?.held) { releaseChips(gone.held.chips); gone.held.chips.forEach(forgetChip); }
      return list.filter((p) => p.id !== id);
    });
  }, [vault]);
  /** A held message without its voice chips that could not be written out: the rest goes. */
  const dropHeldVoice = useCallback((id: string) => {
    setVoiceBubbles((list) => list.map((p) => {
      if (p.id !== id || !p.held) return p;
      const out = p.held.chips.filter((c) => c.kind === 'voice' && c.voice?.state !== 'done');
      releaseChips(out);
      out.forEach(forgetChip);
      const { detail: _d, ...rest } = p;
      return { ...rest, status: 'transcribing' as const, held: { ...p.held, chips: p.held.chips.filter((c) => !out.includes(c)) } };
    }));
  }, []);
  // The chat draws them (ChatPane → PendingVoiceBubbles); the one being written out says how far.
  const voiceProgressNote = voice.state !== 'transcribing' ? '' : takeNote(voice.progress, voice.attempt, {
    uploading: t('voice.note.uploading'), parts: t('voice.note.parts'), retry: t('voice.note.retry'), clock: clockOf, retries: STT_RETRIES,
  });
  useEffect(() => {
    const items = voiceProgressNote
      ? pendingVoice.map((p) => (p.id === activeVoiceIdRef.current ? { ...p, detail: voiceProgressNote } : p))
      : pendingVoice;
    publishPendingVoice(session, items, { retry: retryPendingVoice, remove: removePendingVoice, dropVoice: dropHeldVoice });
  }, [session, pendingVoice, voiceProgressNote, retryPendingVoice, removePendingVoice, dropHeldVoice]);
  // Leaving the chat stops a take being written out (the hook drops it): its bubble stays, to be
  // tried again here; a streamed one with no copy here is offered again by the recovered row.
  const pendingVoiceRef = useRef(pendingVoice);
  pendingVoiceRef.current = pendingVoice;
  const convIdRef = useRef(convId);
  convIdRef.current = convId;
  useEffect(() => () => {
    activeVoiceIdRef.current = null;
    activeChipRef.current = null;
    // A voice chip's take stops with this composer too: kept with its recording, Try again (in the
    // box, or on the held message it went with).
    const stopped = (c: Attachment): Attachment => (c.kind === 'voice' && c.voice?.state === 'transcribing' ? { ...c, voice: { ...c.voice, state: 'failed' } } : c);
    for (const a of readScratch(convIdRef.current).attachments) {
      if (a.kind === 'voice' && a.voice?.state === 'transcribing') patchAttachment(convIdRef.current, a.id, stopped(a));
    }
    // A respawn already carried them onto the new session (`carryPendingVoice`, AgentSurface).
    publishPendingVoice(session, stopPendingVoice(pendingVoiceRef.current), null);
  }, [session]);
  /** A voice bubble in the chat already says what this take is doing: the box says it no more. */
  const bubbleSaysIt = !!voice.audio && voice.audio === bubbleAudio && (voice.state === 'transcribing' || voice.state === 'garbled' || voice.state === 'error');
  // After the effect that publishes the bubbles: a take that became one is on the bus before this lets go.
  // A waiting chat (`waits`) is held only while the take runs: one that failed is kept with its
  // recording and offered again in the live chat, which must not wait for it. A send that waits for
  // its file's upload holds it too: the switch would drop that send without a word.
  const holdsTake = (!!session.waits && awaitingUpload) || !bubbleSaysIt && (voice.state === 'recording' || voice.state === 'transcribing' || (!session.waits && !!voice.audio && (voice.state === 'garbled' || voice.state === 'error')));
  useEffect(() => { session.holdsTake?.(holdsTake); }, [session, holdsTake]);
  /** The recorder's one line for a streamed take. */
  const recStatus = !voice.link ? null
    : voice.interrupted ? { text: t('phone.rec.interrupted'), warn: true }
      : voice.link.offline ? { text: t('phone.rec.offline'), warn: true }
        : voice.link.savedMs > 0 ? { text: t('phone.rec.saved').replace('{t}', clockOf(voice.link.savedMs)) } : null;

  // ── WHAT THE RECORDER IS DOING (`takeState.ts`): who holds the take, hands free, thrown away ──
  const [rec, setRec] = useState<TakeState>(NO_TAKE);
  const recRef = useRef(rec);
  // The ref follows at once, not on the next render: a slide that locks and a lift in the same
  // frame must read "locked".
  const act = useCallback((a: TakeAction) => {
    recRef.current = takeReducer(recRef.current, a);
    setRec(recRef.current);
  }, []);
  /** The desktop's recorder: a row in the toolbar's place. The phone has its own (`PhoneRecorder`). */
  const macRec = voiceEnabled && !phoneVoice;
  const face: TakeFace = takeFace(rec, voice.state === 'recording', voice.paused);
  const faceRef = useRef(face);
  faceRef.current = face;
  /** The row's face while a take stands on it. */
  const takeOn = macRec && (face === 'holding' || face === 'locked' || face === 'paused') ? face : null;
  const dropped = macRec && face === 'dropped';

  // The capture state, published for a surface that draws it bigger (lib/voice/voiceActivity.ts).
  // One he threw away is over for everybody, though it can still come back here.
  const voicePhase = dropped ? 'idle' as const : voice.state;
  useEffect(() => {
    if (!vault) return;
    publishVoiceActivity({ vault, phase: voicePhase, elapsed: voice.elapsed, attempt: voice.attempt, error: voice.error, device: voice.device, face, adds: takeDictates });
  }, [vault, voicePhase, voice.elapsed, voice.attempt, voice.error, voice.device, face, takeDictates]);
  // A composer that is gone holds no take: nothing may go on drawing or guarding one.
  useEffect(() => () => {
    if (vault) publishVoiceActivity({ vault, phase: 'idle', elapsed: 0, attempt: 0, error: '', face: 'none' });
  }, [vault]);

  /**
   * WHICH STATE THE CARD IS IN, as one word — the value the left rail is coloured by and the
   * only thing that has to change for the whole card to change state.
   */
  const voiceState: 'idle' | 'recording' | 'thinking' | 'speaking' | 'trouble' =
    !voiceEnabled ? 'idle'
      : voice.state === 'recording' && !(macRec && (face === 'paused' || dropped)) ? 'recording'
        : voice.state === 'transcribing' ? 'thinking'
          // Below the two capture states: if the owner has started talking over the answer,
          // THEIR take is the live thing.
          : speaking ? 'speaking'
            : (voice.state === 'error' || voice.state === 'unconfigured' || voice.state === 'no-signal') ? 'trouble'
              : 'idle';

  /** THE MIRROR: an overlay that marks the owner's @mentions, recomputed from the draft. */
  const hlSegments = refMirrorSegments(draft, peers, attachments);
  const hlActive = hlSegments.some((s) => s.kind !== 'text');
  // A chip at the very end with nothing after it, while he is in the box: the mirror writes
  // what the textarea's own placeholder can no longer show ("Write about this line…").
  const lastToken = parseRefTokens(draft).at(-1);
  const trailingRef = lastToken && !draft.slice(lastToken.end).trim()
    ? attachments.find((a) => isTokenRef(a) && refTokenId(a) === lastToken.id) : undefined;
  /** The chips in the order they stand, for the screen reader's list; the row above the box
   *  keeps everything else. */
  const srRefs = refsInOrder(draft, attachments);
  const srListId = `${convId}-refs`;
  const refHint = trailingRef && fieldFocused
    ? (trailingRef.kind === 'image' ? t('chat.photo.inlineHint') : isMediaRef(trailingRef) ? t('chat.chip.inlineHint')
      : REPLY_TO_RE.test(trailingRef.text ?? '') || isChatReply(trailingRef) ? t('super.reply.placeholder') : t('super.agenda.aboutPlaceholder'))
    : '';

  useLayoutEffect(() => {
    // A mirror that just appeared — a completed mention — starts at scrollTop 0 even when the
    // field is scrolled; a new line can bring the scrollbar (a narrower text box) or move the
    // scroll. Align it before it is ever seen, and again whenever the field is resized.
    const ta = taRef.current;
    if (!hlActive || !ta) return;
    const align = () => { if (hlRef.current) syncMirror(ta, hlRef.current); };
    align();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(align);
    ro.observe(ta);
    return () => ro.disconnect();
  }, [hlActive, draft]);

  /** The meter takes the text slot while a take is anywhere in the pipeline. `frozen` keeps
   *  the last picture through transcription rather than blanking it — the take is still going
   *  somewhere, and an empty strip would say it had stopped. */
  const meterPhase: 'live' | 'frozen' | null =
    voice.state === 'recording' && (macRec || voiceState === 'recording') ? 'live' : voiceState === 'thinking' ? 'frozen' : null;
  /** On the desktop the live meter is the row's; this one only keeps the picture the frozen phase
   *  shows, unseen, so the words in the box stay readable. */
  const meterAway = macRec && meterPhase === 'live';

  /** A tap instead of a hold: the mic gives a short nudge (and a buzz where the device has one)
   *  instead of a sentence telling the owner off. Motion is skipped under reduced motion. */
  const [micNudge, setMicNudge] = useState(false);
  useEffect(() => {
    if (voice.state !== 'too-short') { setMicNudge(false); return; }
    setMicNudge(true);
    haptic('error');
    const id = window.setTimeout(() => setMicNudge(false), 420);
    return () => window.clearTimeout(id);
  }, [voice.state]);

  useEffect(() => {
    if (voiceSubmitTick > 0) {
      spokenRef.current = true;
      submitRef.current('auto');
    }
  }, [voiceSubmitTick]);

  /** Press. Synchronous on purpose: {@link ComposerHost.bargeInSpeech} both silences whatever
   *  is playing (barge-in) and banks WebKit's autoplay activation, and the second only counts
   *  inside a real gesture handler. */
  /** The next `idle` is the thrown away take's, not the one just begun. */
  const freshPressRef = useRef(false);
  /** False: nothing began. `hotkey`: the shell opened this take at the hotkey's press. */
  const startTake = useCallback((hotkey = false): boolean => {
    const again = recRef.current.dropped !== null;
    if (!voiceEnabled || (voice.busy && !again)) return false;
    // Something is missing (the permission, a model): the press opens the menu on that step,
    // never a take that cannot work and never nothing at all.
    if (micPressAction(micStepsRef.current, { dictationFixable: micSettingsRef.current }) === 'open-menu') { setMicMenuOpen(true); return false; }
    // The one he threw away a moment ago goes for good: this press is the next.
    if (again) { voice.cancel(); freshPressRef.current = true; }
    setVoiceNotice('');
    draftAtTakeRef.current = liveRef.current.draft;
    session.bargeInSpeech?.();
    // The phone's gesture for a spoken message: unlock the reply player now, since the take is
    // sent seconds later, outside any gesture (the mic takes the audio anyway).
    if (phoneVoice) primeReplyPlayer();
    // The take starts: a confirmed press (owner 2026-12-12: "ses kaydı almaya başladığında haptic
    // feedback yok"). Android buzzes from here; on iOS 26.5 the mic's own armed tap ticks (data-haptic).
    haptic('medium');
    voice.start({ hotkey });
    // The phone: read the permission WITHOUT asking (the take above asks, in the gesture), log it
    // as evidence, and when iOS will show its sheet again, say once how to stop that for good.
    if (phoneVoice && !isDesktop()) {
      void readPhoneMicPermission().then((permission) => {
        recordPhoneEvent('mic', convId ?? '', { reason: permission });
        if (shouldShowMicHint({ permission, standalone: isStandaloneApp(), seen: micHintSeen() })) {
          markMicHintSeen();
          setMicHint(true);
        }
      });
    }
    return true;
  }, [voiceEnabled, voice, session, phoneVoice, convId]);

  const endTake = useCallback(() => {
    if (!voiceEnabled) return;
    // A release is heard by every composer: one with no take has nothing to finish.
    if (recRef.current !== NO_TAKE || faceRef.current !== 'none') act({ type: 'finish' });
    voice.stop();
  }, [voiceEnabled, voice, act]);

  // ── The phone's recorder (owner 2026-12-05, the wide card; recGesture.ts) ──────────────
  // Press = record, and the card turns into the recorder at once. A tap keeps it recording hands
  // free (locked); a hold records while held, slide up locks, slide left cancels, and letting go
  // ENDS the take (owner 2026-12-12, item 11): an empty box sends it at once, a box holding text or
  // an attachment gets it as a chip. Send in the hands-free recorder does the same. The pointer is captured, so a finger leaving the
  // disc never ends the take.
  const glassRec = rec.take;
  const setGlassRec = useCallback((next: TakeHold | null) => { act(next ? { type: 'press', hold: next } : { type: 'end' }); }, [act]);
  // A take that left `recording` (ended, thrown away, let go of by the shell) has no recorder.
  useEffect(() => {
    if (voice.state === 'recording') return;
    if (freshPressRef.current) { freshPressRef.current = false; return; }
    if (recRef.current !== NO_TAKE) act({ type: 'end' });
  }, [voice.state, act]);
  /** A hold let go before the device opened: the end it asked for, applied once recording starts
   *  (ending it while still opening would cancel it, and the words would be lost). */
  const endPendingRef = useRef(false);
  const glassMicDown = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
    // Every take starts with no end waiting (one left by a take that never opened is dropped).
    endPendingRef.current = false;
    // A selection (or its copy bar) left from before must not survive the press. In his own box
    // it collapses to its end and his caret stays: emptying the document's ranges sets a focused
    // field's caret to 0, and the take's voice chip went in before his first word (2026-12-12).
    const ta = taRef.current;
    if (ta && document.activeElement === ta) {
      const end = ta.selectionEnd ?? ta.value.length;
      if (ta.selectionStart !== end) ta.setSelectionRange(end, end);
    } else window.getSelection()?.removeAllRanges();
    setGlassRec({ by: 'pointer', x: e.clientX, y: e.clientY, locked: false, at: Date.now(), id: e.pointerId });
    startTake();
  }, [startTake, setGlassRec]);
  const glassMicMove = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    const r = recRef.current.take;
    if (!r || r.locked) return;
    const move = recGesture(e.clientX - r.x, e.clientY - r.y);
    // A gesture has no click of its own, so its tick is called here (Android; iOS cannot, lib/haptics.ts).
    if (move === 'cancel') { haptic('medium'); setGlassRec(null); voice.cancel(); return; }
    if (move === 'lock') setGlassRec({ ...r, locked: true });
  }, [voice, setGlassRec]);
  const glassMicUp = useCallback(() => {
    const r = recRef.current.take;
    if (!r) return;
    const release = recRelease(r.locked, Date.now() - r.at);
    if (release === 'wait') return;
    // A hold let go: the take ends and goes, no preview step (owner 2026-12-12; recGesture.ts). An
    // empty box sends it, words or chips already there take it as a chip (`endTake`, the Mac's
    // own release). Still opening (a slow device, a permission sheet): the end waits for it.
    if (release === 'send') {
      if (voice.state === 'recording') { haptic('medium'); setGlassRec(null); endTake(); }
      else { setGlassRec({ ...r, locked: true }); endPendingRef.current = true; }
      return;
    }
    setGlassRec({ ...r, locked: true });
  }, [voice, setGlassRec, endTake]);
  useEffect(() => {
    if (voice.state !== 'recording') return;
    if (endPendingRef.current) { endPendingRef.current = false; setGlassRec(null); endTake(); }
  }, [voice.state, endTake, setGlassRec]);
  // ── THE HOLD ENDS WHEREVER THE FINGER LIFTS (2026-12-13, the stuck recorder) ──────────────
  // The holding face has no button of its own and is drawn OVER the mic, so its only end was the
  // mic's own pointerup. That release does not always reach the mic: a connection blip disables
  // it mid-hold (`canCompose`), a re-render can drop its pointer capture. The recorder then stayed
  // "holding" with nothing on it to press, until the app was killed. So while a hold is open the
  // window hears the lift too: the hold's own finger ends it as a release does (`glassMicUp`, which
  // is idempotent, so the mic hearing it as well changes nothing), and any OTHER finger, a tap on
  // the stuck face, opens the hands-free face (Delete, Pause, Send) rather than guessing.
  // ── The desktop's recorder (owner 2026-12-23): the same gestures, in the toolbar's row ──────
  // A click records hands free, a second click in the same place is Send. A hold records while
  // held; up locks, left throws away, and letting go anywhere else ends it, as it always did.
  const beginTake = useCallback((by: TakeBy, locked: boolean, at: { x: number; y: number; id: number } = { x: 0, y: 0, id: -1 }): boolean => {
    if (!startTake(by === 'global')) return false;
    act({ type: 'press', hold: { by, locked, ...at, at: Date.now() } });
    return true;
  }, [startTake, act]);
  const lockTake = useCallback(() => act({ type: 'lock', now: Date.now() }), [act]);
  // A take that paused under his hand (he left the chat, a press elsewhere, the limit) is held by
  // nobody from there on: it goes on hands free, with the row's buttons, whoever lets go of what.
  useLayoutEffect(() => { if (macRec && voice.paused) lockTake(); }, [macRec, voice.paused, lockTake]);
  /** What one key edge does to this chat's take. Every key asks here and nowhere else. */
  const liveNow = voice.now;
  const keyAct = useCallback((e: TakeKeyEdge) => takeKeyAct(e, {
    owns: ownsPushToTalk(rootRef.current, { global: e.key === 'global' }),
    status: takeStatus(recRef.current, liveNow()),
    by: recRef.current.take?.by ?? null,
  }), [liveNow]);
  /** Cancel never loses a take at once: it is paused, and Undo stands for a few seconds. Only where
   *  he can see that Undo. False: this chat is not on screen, and its take stays. */
  const dropTake = useCallback((): boolean => {
    if (!onScreen(rootRef.current)) return false;
    haptic('medium');
    if (voice.state !== 'recording') { act({ type: 'dropOnOpen' }); return true; }
    voice.pause();
    act({ type: 'drop', now: Date.now() });
    return true;
  }, [voice, act]);
  // The microphone opened for a take thrown away meanwhile. If he left the chat too, it stays.
  useEffect(() => {
    if (voice.state === 'recording' && recRef.current.dropping && !dropTake()) act({ type: 'end' });
  }, [voice.state, dropTake, act]);
  const cancelVoiceRef = useRef(voice.cancel);
  cancelVoiceRef.current = voice.cancel;
  const droppedUntil = rec.dropped?.until ?? 0;
  useEffect(() => {
    if (!droppedUntil) return undefined;
    const id = window.setTimeout(() => { cancelVoiceRef.current(); act({ type: 'end' }); }, Math.max(0, droppedUntil - Date.now()));
    return () => window.clearTimeout(id);
  }, [droppedUntil, act]);
  // Leaving inside those seconds: what he threw away stays thrown away. A layout effect, because it
  // must run before the hook keeps whatever it still holds.
  useLayoutEffect(() => () => { if (recRef.current.dropped) cancelVoiceRef.current(); }, []);
  const undoDrop = useCallback(() => act({ type: 'undo' }), [act]);
  const rowSend = useCallback(() => { if (!sendIsDoubleClick(recRef.current, Date.now())) endTake(); }, [endTake]);
  /** The mic button itself was pressed with a key: Send takes the focus over. */
  const [micByKey, setMicByKey] = useState(false);
  const macMicDown = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    // The main button only; Control-click is macOS's other button.
    if (e.button !== 0 || e.ctrlKey) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
    setMicByKey(false);
    beginTake('pointer', false, { x: e.clientX, y: e.clientY, id: e.pointerId });
  }, [beginTake]);
  const macMicMove = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    const r = recRef.current.take;
    if (!r || r.locked || r.by !== 'pointer') return;
    const move = recGesture(e.clientX - r.x, e.clientY - r.y);
    if (move === 'cancel') dropTake();
    else if (move === 'lock') lockTake();
  }, [dropTake, lockTake]);
  const macMicUp = useCallback(() => {
    const r = recRef.current.take;
    if (!r || r.locked || r.by !== 'pointer') return;
    // Paused under his finger (a press elsewhere, the limit): it waits for him, nothing is sent.
    if (faceRef.current === 'paused' || recRelease(false, Date.now() - r.at) === 'lock') lockTake();
    else endTake();
  }, [lockTake, endTake]);
  /** Space or Return on the button (a click no pointer made). */
  const macMicClick = useCallback((e: React.MouseEvent) => {
    if (e.detail !== 0) return;
    setMicByKey(true);
    beginTake('pointer', true);
  }, [beginTake]);
  // The lock stands over the mic, wherever the row put it.
  const micRef = useRef<HTMLButtonElement | null>(null);
  const [lockAt, setLockAt] = useState<{ right: number; bottom: number } | null>(null);
  const slides = takeOn === 'holding' && glassRec?.by === 'pointer';
  useLayoutEffect(() => {
    const root = rootRef.current?.getBoundingClientRect();
    const mic = micRef.current?.getBoundingClientRect();
    setLockAt(slides && root && mic ? { right: Math.round(root.right - mic.left - mic.width / 2 - 18), bottom: Math.round(root.bottom - mic.top + 8) } : null);
  }, [slides]);

  const glassMicUpRef = useRef(glassMicUp);
  glassMicUpRef.current = macRec ? macMicUp : glassMicUp;
  const holding = !!glassRec && !glassRec.locked && glassRec.by === 'pointer';
  useEffect(() => {
    if (!holding) return undefined;
    const onLift = (e: PointerEvent) => {
      const r = recRef.current.take;
      if (!r || r.locked) return;
      if (e.pointerId === r.id) { glassMicUpRef.current(); return; }
      setGlassRec({ ...r, locked: true });
    };
    window.addEventListener('pointerup', onLift, true);
    window.addEventListener('pointercancel', onLift, true);
    return () => {
      window.removeEventListener('pointerup', onLift, true);
      window.removeEventListener('pointercancel', onLift, true);
    };
  }, [holding, setGlassRec]);
  const glassCancel = useCallback(() => { endPendingRef.current = false; setGlassRec(null); voice.cancel(); }, [voice, setGlassRec]);
  const glassLockedSend = useCallback(() => { setGlassRec(null); endTake(); }, [endTake, setGlassRec]);
  /** The preview of a paused take: its tape as audio and a waveform, taken once per pause. */
  const [recPreview, setRecPreview] = useState<TakePreview | null>(null);
  const voicePreview = voice.preview;
  // A long desktop take is played from the store, once all of it is there (`voice.link` says so).
  const previewLink = macRec ? voice.link : null;
  useEffect(() => { setRecPreview(voice.paused ? voicePreview() : null); }, [voice.paused, voicePreview, previewLink]);

  // ── The keyboard half of push-to-talk ───────────────────────────────────────────────
  //
  // Window-level, because the owner's hands may be nowhere near the textarea — the whole
  // point of the mode. The default prevented, because every chord worth binding is one
  // something else already answers (the shipped ⌥Space types a non-breaking space).
  //
  // TWO WAYS TO OPERATE IT, and the second is not a luxury. HOLD is the safe default: the
  // microphone cannot be left open, because letting go closes it. TOGGLE exists because
  // holding a modifier chord through a whole sentence is unpleasant, and because a LATCH key
  // cannot do anything else — macOS reports Caps Lock as `keydown` when the light comes on
  // and `keyup` when it goes off, so there is no "held" state to read. Bound to Caps Lock the
  // take runs for exactly as long as the light is lit, which makes the keyboard itself the
  // recording indicator.
  //
  // The debounce is what makes toggle work across engines: a browser that reports Caps Lock
  // as a physical press sends `keyup` milliseconds after `keydown`, and without the window
  // that release would end the take instantly, every time.
  const lastFlipRef = useRef(0);
  /** The latch's light went on for a take: if that take ended another way (Esc, Send), the press
   *  that turns the light off belongs to it and starts nothing. */
  const latchLitRef = useRef(false);
  /** A key that acted on the held take is still down: its repeats type nothing. */
  const swallowRef = useRef<string | null>(null);
  /** This composer took the press and its base key is still down, so its repeats are ours. */
  const chordClaimedRef = useRef(false);
  // ── ONE composer answers the chord, not every mounted one ───────────────────────────
  //
  // A chat pane never unmounts while its session lives — AgentSurface portals EVERY live
  // session's pane, garaging the ones that are not on screen — so "window-level" used to mean
  // one press opening a microphone in every assistant session at once, including minimized
  // ones, ones behind a collapsed overlay, and ones in another project's window. The registry
  // picks a single owner at the moment of the press; see `pushToTalkScope.ts` for the order.
  useEffect(() => {
    if (!voiceEnabled) return;
    return registerPushToTalk(() => rootRef.current);
  }, [voiceEnabled]);

  useEffect(() => {
    if (!voiceEnabled) return;
    const chord = parseHotkey(pushToTalk) ?? parseHotkey(DEFAULT_PUSH_TO_TALK);
    if (!chord) return;
    const mode = effectiveMode(pushToTalk, pushToTalkMode);
    const latch = isLatchKey(chord.code);

    /** True when a take began. */
    const apply = (edge: 'pressed' | 'released', light?: TakeKeyEdge['light']): boolean => {
      const what = keyAct({ kind: latch ? 'light' : mode, edge, key: 'chord', summon: true, light });
      if (what === 'stop') endTake();
      return (what === 'start' || what === 'restart') && beginTake('chord', mode === 'toggle');
    };
    /** Toggle: start if idle, end if recording — ignoring anything inside the debounce. */
    const flip = (e: KeyboardEvent) => {
      const now = Date.now();
      if (now - lastFlipRef.current < 250) return;
      lastFlipRef.current = now;
      if (!latch) { apply('pressed'); return; }
      const light = { on: e.getModifierState('CapsLock'), mine: latchLitRef.current };
      latchLitRef.current = apply(e.type === 'keydown' ? 'pressed' : 'released', light);
    };

    const down = (e: KeyboardEvent) => {
      // A held chord's repeats: nothing to start, but each would still type into the field.
      if (e.repeat) {
        if (isHeldChordRepeat(e, chord, chordClaimedRef.current, () => ownsPushToTalk(rootRef.current))) e.preventDefault();
        return;
      }
      // A fresh press: a claim whose keyup never came (the window lost focus) ends here.
      if (e.code === chord.code) chordClaimedRef.current = false;
      // A latch key arrives with no modifiers of its own, so it is matched on the code alone;
      // an ordinary chord must match EXACTLY, or it would fire inside somebody else's binding.
      const hit = latch ? e.code === chord.code : matchesHotkey(e, chord);
      if (!hit) return;
      // Not ours: another pane is the one on screen, or nothing chat-shaped is. Returning
      // WITHOUT `preventDefault` matters — the owner is somewhere else entirely and the chord
      // should behave as it does everywhere else in the app.
      if (!ownsPushToTalk(rootRef.current)) return;
      e.preventDefault();
      chordClaimedRef.current = true;
      if (mode === 'toggle') flip(e);
      else if (phoneVoice) startTake();
      else apply('pressed');
    };

    const up = (e: KeyboardEvent) => {
      if (e.code === chord.code) chordClaimedRef.current = false;
      // Every composer hears a release, and that is deliberate: a take that started here must be
      // closeable even if the owner clicked into another pane while still holding the key. Whose
      // take it may end is the table's to say (`takeKeyAct`).
      if (mode === 'toggle') {
        // The latch's "off" press IS a keyup. Any other key's keyup ends nothing in toggle
        // mode — that is the entire difference from hold.
        if (latch && e.code === chord.code) flip(e);
        return;
      }
      // Released on the base key or on ANY of the chord's modifiers — letting go of ⌥ first
      // is common enough that not handling it would strand the recorder open.
      // A take that goes on without the hand, or was thrown away, hears no release.
      if (releasesHotkey(e, chord)) {
        if (phoneVoice) endTake(); else apply('released');
      }
    };

    // While the chord is down: the lock key. In the capture phase, or the box would read the arrow
    // as "the last prompt".
    const lockCode = lockKeyOf(chord).code;
    const held = (e: KeyboardEvent) => {
      if (swallowRef.current && e.code === swallowRef.current) {
        if (e.repeat) { e.preventDefault(); e.stopImmediatePropagation(); return; }
        swallowRef.current = null;
      }
      const r = recRef.current.take;
      if (!r || r.locked || r.by !== 'chord' || e.code !== lockCode) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      swallowRef.current = e.code;
      lockTake();
    };
    // Another window took the keyboard: the release will never be heard. The take goes hands free,
    // where he sees it, instead of an open microphone nobody holds.
    const blurred = () => { if (recRef.current.take?.by === 'chord') lockTake(); };

    window.addEventListener('keydown', held, true);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blurred);
    return () => {
      window.removeEventListener('keydown', held, true);
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blurred);
    };
  }, [voiceEnabled, phoneVoice, pushToTalk, pushToTalkMode, startTake, beginTake, endTake, lockTake, keyAct]);

  // Esc throws the take away and Return ends it, wherever the focus is in this composer. The
  // listener lives only while there is a take; which card a key is about, `escOwners.ts` says.
  const menuUpRef = useRef(false);
  const takeKeys = macRec && (takeOn !== null || (!!rec.take && !rec.take.locked));
  useEffect(() => {
    if (!takeKeys) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Enter') return;
      if (e.isComposing || composingRef.current) return;
      const r = recRef.current.take;
      const isHeld = !!r && !r.locked && faceRef.current !== 'paused';
      if (!isHeld && (menuUpRef.current || !rootRef.current?.contains(takeCardForKey()))) return;
      if (e.key === 'Escape') {
        if (!dropTake()) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        holdEsc();
        return;
      }
      // Return: from the box, or with the focus nowhere. A focused button keeps its own.
      if (isHeld || e.repeat || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return;
      if (document.activeElement !== taRef.current && document.activeElement !== document.body) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      endTake();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [takeKeys, dropTake, endTake]);

  // ── The global half: the dreamcontext Assistant's hotkey ─────────────────────────────
  // Rust owns that chord so it fires while another app is focused; the notch forwards its
  // edges here (`externalPushToTalk.ts`). Same takes, same ownership rule as the keyboard.
  useEffect(() => {
    if (!voiceEnabled) return;
    return onExternalPushToTalk((signal) => {
      const { paused } = liveNow();
      const what = keyAct({ kind: signal.mode, edge: signal.edge, key: 'global', summon: signal.summon });
      if (what === 'stop') {
        endTake();
        // The shell opened a new take at this very press; this one ends the paused one.
        if (paused) void cancelNativeTake().catch(() => {});
      } else if (what) beginTake('global', signal.mode === 'toggle');
      return what !== null;
    });
  }, [voiceEnabled, beginTake, endTake, keyAct, liveNow]);
  // The notch's keys and buttons. `recRef` answers for the take, not the last render. A chat behind
  // another tab hears none of them: its take is paused there, and an Esc is the notch's.
  useEffect(() => {
    if (!macRec) return undefined;
    return onTakeCommand((c) => {
      if (!onScreen(rootRef.current)) return false;
      const { take, dropped: gone, ending } = recRef.current;
      const live = faceRef.current === 'holding' || faceRef.current === 'locked' || faceRef.current === 'paused';
      if (gone || ending || (!take && !live)) return false;
      if (c === 'lock') lockTake();
      else if (c === 'cancel') dropTake();
      else if (c === 'pause') voice.pause();
      else endTake();
      return true;
    });
  }, [macRec, lockTake, dropTake, endTake, voice]);

  /**
   * A picture or file in his text that is not attached would go out as nothing (or, once its chip
   * was lost, as its name: owner report 2026-11-24). Every send press is refused while one is in
   * the box, with or without words, and he is told why; his words and the chip stay, so he
   * removes it or adds it again. 'wait': one is still on its way (the send waits for it).
   */
  const unattachedGate = (): 'ok' | 'refused' | 'wait' => {
    const u = unattachedInText(liveRef.current.draft, readScratch(convId).attachments);
    if (u.lost) {
      setPickNotice(t(u.lost === 1 ? 'chat.photo.notSentOne' : 'chat.photo.notSentMany').replace('{n}', String(u.lost)));
      return 'refused';
    }
    // Only an upload the send can wait on: a chip marked uploading with no job behind it never loops.
    return u.waiting && pendingUploads(convId).length > 0 ? 'wait' : 'ok';
  };

  /**
   * Send the box (or, `voiceOnly`, the words of a voice message sent first: owner 2026-12-07,
   * its bubble already in the chat; the box, its chips and its quote stay his). True when the
   * message was handed on (or is waiting on an upload or the chat coming back to this screen).
   */
  /** A held message as `commit` would have composed it from the box (the About of a filtered
   *  Super chat included). '' when nothing in it is sendable. */
  const composeHeld = (held: NonNullable<PendingVoice['held']>): string => {
    const out = composeOutgoing(held.draft, held.chips, held.quote, quotePath, { superView });
    if (!out.quoted.trim()) return '';
    // The About of the row it was SENT from (read at the press), as the box send would have.
    return superView
      ? withAbout(held.about, out.message, { slash: out.slash, ownAbout: held.chips.some((a) => a.kind === 'about' && !isChatReply(a) && !!a.text && out.message.includes(a.text)) })
      : out.message;
  };
  composeHeldRef.current = composeHeld;
  /**
   * The box goes out as a HELD message when a voice chip in it has no words yet, or a message
   * held before it still waits (so this one arrives after it). A slash command is never held.
   * True when the box was taken.
   */
  const holdIfVoicePending = (): boolean => {
    const draftNow = liveRef.current.draft;
    if (stripTokens(draftNow).trimStart().startsWith('/')) return false;
    const staged = readScratch(convId).attachments;
    const ahead = pendingVoiceRef.current.some((p) => !!p.held && p.status === 'transcribing');
    if (!staged.some(voicePending) && !ahead) return false;
    const quoteNow = liveRef.current.quote;
    spokenRef.current = false;
    voiceTakeRef.current = null;
    noteOwnerWrote();
    const chips = takeForHold(convId);
    const stays = new Set(readScratch(convId).attachments.map(refTokenId));
    const left = tokensOnly(draftNow, (sp) => stays.has(sp.id));
    const id = `hm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const about = superView ? threadFilterOf(session.claudeId)?.about : undefined;
    const waits: PendingVoice = { id, audio: { ms: 0 }, status: 'transcribing', at: Date.now(), retryable: false, held: { draft: draftNow, chips, quote: quoteNow, ...(about ? { about } : {}) } };
    addPendingVoice(session, waits);
    setVoiceBubbles((list) => [...list, waits]);
    prefilledRef.current = null;
    setDraft(left);
    session.syncDraft(left);
    setNavBoth(NO_HISTORY_NAV);
    setSlashQuery(null);
    onClearQuote();
    // Kept at once with the message he just sent folded in (the mirror effect keeps it so after).
    persistDraft(draftHome, convId, withHeld(
      { text: left, attachments: readScratch(convId).attachments, quote: readScratch(convId).quote },
      [...pendingVoiceRef.current.flatMap((p) => (p.held ? [p.held] : [])), { draft: draftNow, chips, quote: quoteNow }],
    ));
    onSent?.();
    return true;
  };

  const commit = (mode: SubmitMode, voiceOnly?: VoiceOnlySend): boolean => {
    /** A voice message's words are told whether the chat took them (once, now or later). */
    const done = (ok: boolean): boolean => { voiceOnly?.settle?.(ok); return ok; };
    if (!voiceOnly) {
      // Read before the spoken take and the dictation are consumed: a refused send keeps them.
      const gate = unattachedGate();
      if (gate === 'refused') return false;
      // A picture dropped while the send waited for an earlier upload: wait for it too.
      if (gate === 'wait') { submitRef.current(mode); return true; }
    }
    // SEND NEVER WAITS (owner 2026-12-12, rule 3z5qfkqose): a voice chip whose words are still
    // coming (or did not come) does not hold the box. The message leaves it at once as a held
    // bubble (his words, its chips) and goes to the agent, whole, once the words are there. A
    // message sent while one is held goes after it.
    if (!voiceOnly && holdIfVoicePending()) return true;
    const { busy: isBusy, connected: isConnected, parkable: parked } = liveRef.current;
    const text = voiceOnly ? voiceOnly.text : liveRef.current.draft;
    const liveQuote = voiceOnly ? null : liveRef.current.quote;
    /** What is staged in the box: none of it goes with a voice message sent first. */
    const scratch = voiceOnly ? [] : readScratch(convId).attachments;
    // A held message is typed words and chips, never a spoken take to read back.
    const spoken = voiceOnly ? !voiceOnly.composed : spokenRef.current;
    if (!voiceOnly) spokenRef.current = false;
    const take = voiceOnly ? (voiceOnly.take ? { text, ref: voiceOnly.take } : null) : voiceTakeRef.current;
    if (!isConnected && !parked) return done(false);
    if (!voiceOnly) voiceTakeRef.current = null;
    // A `ref` chip's path is a token the server matches (`dcref:wb/<board>/<id>`), not a
    // filesystem path: it goes out as written, never shell-quoted.
    // A message about an agenda line opens with its block (the About chip), before the quote.
    const out = voiceOnly?.composed ? { message: text, quoted: text, slash: false } : composeOutgoing(text, scratch, liveQuote, quotePath, { superView });
    const { quoted, slash } = out;
    if (!quoted.trim()) return done(false);
    // A Super chat filtered to an agenda row (ajanda-filtre, owner 2026-11-17): the message opens
    // with the row's About block, with no chip in the box; an About he staged himself wins.
    const message = superView && !voiceOnly?.composed
      ? withThreadAbout(session.claudeId, out.message, { slash, ownAbout: scratch.some((a) => a.kind === 'about' && !isChatReply(a) && !!a.text && out.message.includes(a.text)) })
      : out.message;
    // He wrote this, now, whatever happens to it next (sent, steered, queued by ⌥⏎ or behind an
    // open card, handed to a sleeping tab, a peer or a member): the one place the composer says
    // so (lib/ownerAtMac.ts). A slash command is not his words; a queue drain never passes here.
    if (!slash) noteOwnerWrote();
    // Every test below reads his words without the chips; every path that clears the box keeps
    // them for the next message (they were not sent) and never hands a token to a peer.
    const staged = scratch;
    // A card chip IS words on the wire (`@card:<id> “<title>”`): read them as he would have typed
    // them, as `composeBody` does, so a card before `@peer` or `/login` keeps the message his.
    const wire = expandCardChips(text, staged).text;
    const words = superView || parseRefTokens(wire).length ? stripTokens(wire) : wire;
    const kept = tokensOnly(text);
    const cardIds = new Set(staged.filter((a) => a.kind === 'card').map(refTokenId));
    // An inline attachment that did not go (no path: it failed, or is still on its way) keeps its chip.
    const unsent = new Set(staged.filter((a) => isMediaRef(a) && !wasSent(a)).map(refTokenId));
    // A chat's ↩ goes with the message wherever it goes (a peer too).
    const replies = staged.filter(isChatReply);
    const replyIds = new Set(replies.map(refTokenId));
    // A message to a peer takes the pictures and the ↩ with it: the About chips stay for the
    // next, and so does anything that could not be sent.
    const keptAbout = tokensOnly(text, (s) => (s.glyph !== GLYPH_IMAGE && !replyIds.has(s.id)) || unsent.has(s.id));

    // `/login` is the one command this surface must not forward. The headless engine replies
    // "/login isn't available in this environment." (verified on CLI 2.1.220) — a dead end for
    // the user typing exactly the right thing. Hand it to the terminal instead, and keep the
    // draft: if the sign-in tab isn't what they wanted, their text is still here.
    if (!voiceOnly && isSignInCommand(words)) { onSignIn(); return false; }

    // `/mcp` is the other one, and it fails worse: the engine ANSWERS it, with a result frame
    // whose text tells the user to use a terminal for the details. So it opens the MCP panel
    // instead of spending a turn to deliver that.
    if (!voiceOnly && mcpPicker && isMcpCommand(words)) {
      mcpSentRef.current = true;
      mcpOpenRef.current = true; setMcpOpen(true);
      // Cleared, unlike the sign-in above, and the difference is the message itself: `/login`
      // may be sitting in front of a half-written sentence worth keeping, while a draft that
      // IS the command has nothing left in it once the command has been obeyed. Leaving it
      // would mean the user's next message silently begins with `/mcp`.
      setDraft(kept);
      session.syncDraft(kept);
      setSlashQuery(null);
      setNavBoth(NO_HISTORY_NAV);
      return true;
    }

    // A message addressed to a peer is the OTHER thing this session must not send. It opens a
    // live session in that project instead (PeerSessionCard). The draft is cleared here rather
    // than in the handler because from the user's side this WAS a send — it just landed
    // somewhere else. A bare "@acme-payments" with nothing after it is someone mid-sentence, so it
    // falls through untouched rather than opening a session with an empty prompt.
    // Read on his words: a picture chip before `@peer` must not hide who the message is for.
    const toPeer = onPeerMessage ? addressedPeer(words, peers) : null;
    const addressed = toPeer && !addressedPeer(quoted, peers)
      ? { ...toPeer, body: quoted.replace(/(^|\n)@\S+[ \t]*/, '$1').trim() }
      : onPeerMessage ? addressedPeer(quoted, peers) : null;
    if (addressed && addressed.body) {
      onPeerMessage?.(addressed.peer, addressed.body);
      if (voiceOnly) return done(true);
      setDraft(keptAbout);
      session.syncDraft(keptAbout);
      setNavBoth(NO_HISTORY_NAV);
      setSlashQuery(null);
      setMentionQuery(null);
      dropSentAttachments(convId, { keepAbout: true });
      replies.forEach((a) => removeAttachment(convId, a.id));
      onClearQuote();
      return true;
    }

    // Three deliveries, one commit — and which one it is depends on the gesture, not on luck:
    //
    //   idle,  ⏎/↑  → send. Starts a turn.
    //   busy,  ⏎/↑  → STEER: written to the running turn now, folded in at the CLI's next tool
    //                 boundary. This is the terminal's own behaviour, and the thing this
    //                 surface was missing — ⏎ used to park the message until the whole turn
    //                 settled, which on a long turn is the difference between a ten-second
    //                 correction and a five-minute one.
    //   any,   queue → held as an editable row above (QueuedMessages.tsx) and sent when this
    //                 turn settles. ⌥⏎ asks for it (its disc left, owner 2026-11-07); a refused
    //                 steer lands here too.
    //
    // The steer can refuse (a card is open, the process is gone, the socket shut) and then the
    // message falls back into the queue — the one thing that must never happen is ⏎ eating the
    // text, which is what the original `if (busy) return` did.
    //
    // A host may also REFUSE (`send` returning false — the agents channel, for a message that
    // names no agent). Nothing was delivered, so NOTHING below runs: the draft, the chips and
    // the quote are all still the user's, untouched. Clearing them on a refusal would be the
    // composer taking the message away without sending it, which is the one failure mode the
    // steer fallback above also exists to prevent.
    // A spoken take is armed with the message as SENT (block and quote included), so the
    // server's match on its text arms the read-aloud.
    if (spoken) session.armSpoken?.(message);
    // The dictated take, only when the draft is still exactly what was heard.
    if (take && take.text === text) session.armVoiceTake?.(message, take.ref);
    // Its message is a voice bubble from its first frame: the audio the waiting bubble played
    // (this phone's copy, or a long take's file on the Mac) is known before the item is drawn.
    if (glass && take && take.text === text && takeAudioRef.current?.ref === take.ref) {
      const a = takeAudioRef.current;
      noteTakeSent({ ref: take.ref, ms: a.ms, ...(a.blob ? { blob: a.blob } : {}), ...(a.url ? { url: a.url } : {}) });
    }
    // The phone keeps the take's audio on this phone, found again by its ref or by this chat and
    // the message's text after a reload (C7). A failed write leaves the bubble showing text.
    if (glass && take && take.text === text && takeAudioRef.current?.ref === take.ref && takeAudioRef.current.blob && takeAudioRef.current.ms <= LOCAL_COPY_MAX_MS) {
      // A long take kept no copy here: its bubble plays the Mac's file (by its ref).
      const a = takeAudioRef.current as TakeAudio & { ref: string; blob: Blob };
      void putTake(take.ref, { blob: a.blob, ms: a.ms, conversationId: session.claudeId, text: message.trim() }).then((ok) => { if (ok) noteTakeStored(); });
    }
    // A slash command's card words went out with it (its chip is unstaged): its token leaves too.
    const left = slash ? tokensOnly(text, (s) => !cardIds.has(s.id)) : tokensOnly(text, (s) => unsent.has(s.id));
    const wasFresh = macFreshRef.current;
    const sent = () => {
      // The chat has a message now: only it may offer its unfinished recordings from here on.
      if (wasFresh && isDesktop()) settleMacTakes(vault, convId);
      // A voice message sent first took nothing from the box: the box is left as it is.
      if (voiceOnly) {
        if (superView) noteThreadSend(session.claudeId, message);
        if (phonePhotos && !slash) rememberPhoneChat(vault, session.claudeId, superView, session.getModel(), message);
        onSent?.();
        return;
      }
      // What an app prefilled went out with this message: the next draft is his again.
      prefilledRef.current = null;
      // A slash command carried no chip, so its chips stay in the box for the next message.
      setDraft(left);
      session.syncDraft(left);
      setNavBoth(NO_HISTORY_NAV);
      setSlashQuery(null);
      // Sent chips go (their previews with them); anything that could NOT be attached stays, so
      // the row keeps saying "not sent" instead of implying it went with the message. The rule is
      // "had a path" rather than "was not failed" — see `dropSentAttachments`, which also clears
      // the quote, so this conversation's staged state settles in one write. A slash command
      // carried no About block, so the About chip stays for the next message.
      // A voice chip that went: its kept recording is freed with it.
      if (!slash) for (const a of readScratch(convId).attachments) if (a.kind === 'voice' && wasSent(a)) forgetChip(a);
      dropSentAttachments(convId, { keepAbout: slash, keepInline: slash });
      onClearQuote();
      // A Super chat filtered to an agenda row (ajanda-filtre C3): a message sent without the
      // row's block (a slash command, his own About) still joins the row's thread.
      if (superView) noteThreadSend(session.claudeId, message);
      // The kept draft follows the box NOW, not in the mirror effect: a send can unmount this
      // composer in the same commit (a parked tab's first message swaps it for the live chat's),
      // and the effect then never runs, so the live composer would restore the sent message.
      persistDraft(draftHome, convId, { text: left, attachments: readScratch(convId).attachments, quote: readScratch(convId).quote });
      // The phone remembers the chat it last wrote in (C5): the off page's message goes there.
      if (phonePhotos && !slash) rememberPhoneChat(vault, session.claudeId, superView, session.getModel(), message);
      onSent?.();
    };
    // The Composer's own mark (C3, contract D): his own words, without any chip's block, quote or
    // path, beside the message, on all three deliveries below. Never for a host's own routing
    // (`sendVia`: a member channel), a slash command, or a draft that still holds an app's prefill.
    const prefill = prefilledRef.current;
    const own = slash || (prefill && text.includes(prefill)) ? '' : ownWords(text);
    const enqueue = (opts?: { steerWhenPossible: true; outbox?: true }): void | boolean => { const took = session.enqueue(message, opts); if (took !== false) onQueued?.(); return took; };
    const deliver = (fn: () => void): void => {
      if (own) armTypedSend(message, own);
      try { fn(); } finally { disarmTypedSend(); }
    };
    if (sendVia) { const ok = !!sendVia(message); if (ok) sent(); return done(ok); }
    // The socket is down on the phone (D13): parked and sent on reconnect, drawn meanwhile as his
    // sent bubble from this frame (`outbox`, sohbet-anlik-acilis), never a row of the queue strip.
    if (parked && !isConnected) {
      let waits = true;
      deliver(() => void (waits = enqueue({ steerWhenPossible: true, outbox: true }) !== false));
      if (!waits) return done(false);
      sent();
      return done(true);
    }
    let refused = false;
    deliver(() => {
      if (mode === 'queue') enqueue();
      else if (isBusy) { if (!session.steer(message)) enqueue({ steerWhenPossible: true }); }
      else if ((voiceOnly && session.sendApart ? session.sendApart(message) : session.send(message)) === false) refused = true;
    });
    if (refused) return done(false);
    sent();
    return done(true);
  };

  const submit = (mode: SubmitMode = 'auto') => {
    // A submit refused while an earlier one waits on its upload leaves that one's spoken take armed.
    if (sendingRef.current) return;
    // A box holding a picture that is not attached says so on every press, even with no words.
    if (canCompose && unattachedInText(liveRef.current.draft, readScratch(convId).attachments).lost) { unattachedGate(); return; }
    if (!canWrite || !hasSendableContent) { spokenRef.current = false; return; }
    // Nothing in flight — the common case, and it stays synchronous. Every upload (a paste, a
    // drop, a phone photo, a picked element's picture) is tracked per conversation in
    // composerScratch (`trackUpload`), so a respawned pane still waits for it.
    const jobs = pendingUploads(convId);
    if (jobs.length === 0) { commit(mode); return; }
    // A screenshot pasted and sent in the same breath: the message can only name the file
    // once the path exists, so hold the submit for the upload rather than sending a message
    // that references nothing. Loopback write of a clipboard image — milliseconds.
    sendingRef.current = true;
    setAwaitingUpload(true);
    onHold?.(true);
    void Promise.allSettled(jobs).then(() => {
      sendingRef.current = false;
      setAwaitingUpload(false);
      try { commit(mode); } finally { if (!sendingRef.current) onHold?.(false); }
    });
  };
  // Kept current so the voice path can submit from an effect without `submit` having to be
  // declared above the hook that needs it.
  submitRef.current = submit;
  commitRef.current = commit;

  // ONLY disconnection disables the textarea — it must stay focusable while Claude
  // works (a disabled textarea drops focus to <body>, killing surface-level chords).
  const disabled = !canWrite;
  // A chat on another tool whose list has not come names its tool, never an invented model.
  const modelLabel = (isOpenRouterModel(model) ? openRouterModelName(model) : modelLabelFor(modelConfig, model)) || toolLabel(session.tool, undefined, model);
  // This Mac's Eco Plus, live (Settings → Chat → Tasarruf modu): the chip's tag and the menu's line.
  const [ecoPlus, setEcoPlus] = useState(() => readAgentSettings().ecoPlus);
  useEffect(() => onAgentSettings((c) => setEcoPlus(c.ecoPlus)), []);
  // An OpenRouter model runs at its own level: the config's default is Codex's own model's.
  const effortValue = isOpenRouterModel(model) ? openRouterEffort(model, effort) : effort || modelConfig.defaultEffort;
  // The agent this chat speaks as, read live from the agent roster so a rename on the Agents
  // page shows here. Only a bound chat asks for the list; while it loads (or if the agent is
  // gone) the slug stands in.
  const { data: agentList } = useAgents({ enabled: !!agent });
  const agentSummary = agent ? findAgent(agentList, agent) ?? undefined : undefined;
  const agentName = agentSummary?.title ?? agent;

  // ── Toolbar menus (mode / model+effort / usage) ──────────────────────────────────
  // One open at a time, absolutely positioned inside `.chat-cmp` and opening upward — the
  // same escape `.chat-cmp-slash` makes from the card's `overflow: hidden`. See
  // useAnchoredMenu.ts for why these are not `Popover`s (the Attach menu still is: it clamps
  // to its trigger rather than spanning the card).
  const menu = useAnchoredMenu();
  menuUpRef.current = mentionOpen || slashOpen || !!refPop || menu.open !== null || micMenuOpen;
  // The phone's info sheet: its Model row opens this composer's model menu (its trigger is hidden).
  usePhonePaneEvent('model', session.claudeId, () => { if (showModel && menu.open !== 'model') menu.toggle('model'); });
  // "Saved as default" is a receipt, so it is only ever shown for a write that HAPPENED. Any
  // subsequent model/effort change clears it: a receipt next to a value you have since
  // changed is a false one.
  //
  // The write lands in `~/.dreamcontext/agent-ui.json` via `patchAgentSettings` — app-global,
  // like every other surface preference in that blob, and read back by the next chat spawn.
  // Done HERE rather than handed up as a prop because this component holds both values the
  // write needs and the settings module is a plain import; routing it through the pane would
  // add a hop that carries no decision. `onSetModelDefault` stays as an override seam for a
  // caller that needs to do something else with it.
  //
  // So the receipt waits for the write to LAND (the settings module holds a write made before
  // this window could read the saved settings, and sends it once they load), and shows only if
  // the model and effort are still the ones the click captured — a change in between wins.
  const [savedDefault, setSavedDefault] = useState(false);
  const pickRef = useRef({ model, effort: effortValue });
  pickRef.current = { model, effort: effortValue };
  // "Set as default" is offered where the setting can keep this chat's tool: the default tool, or
  // a saved tool whose own model list has arrived (a pane still on the fallback list has none).
  const canSaveDefault = isDefaultTool(session.tool) || (savesDefault(session.tool) && !!modelConfig.isToolList);
  const saveModelDefault = () => {
    if (onSetModelDefault) { onSetModelDefault(); setSavedDefault(true); return; }
    const at = { model, effort: effortValue };
    // The Super Agent keeps its own default (plan r4 D12): "Set as default" there writes it, not the
    // chat's, with the pane's tool when the setting can keep it (plan codex-her-yerde D12).
    const write = mode === 'super'
      ? patchAgentSettings(superDefaultPatch(session.tool, at.model, at.effort))
      // A saved tool's pair is its own: the default tool's stays what it was for its chats.
      : patchAgentSettings(chatDefaultPatch(session.tool, at.model, at.effort));
    void savedDefaultReceipt(write, at, () => pickRef.current).then((show) => { if (show) setSavedDefault(true); });
  };

  // ── Which controls this surface HAS ──────────────────────────────────────────────
  //
  // One rule: a control is drawn when there is something behind it.
  //
  // MODE + PERMISSION — a live process to brief and a permission gate to set. The agents
  // channel has neither: its agents are headless runs, briefed by the delivery path's own
  // prompt. `onModeChange` is the tell, and the peer panel passes an inert one deliberately
  // (see PeerSessionCard) rather than losing the trigger it has always shown.
  const showMode = !!onModeChange && !leadSlot;
  // ATTACH — a project to put bytes in. Every attachment reaches the agent as a PATH, and a
  // pasted image's bytes go to `uploadAgentFile(vault, …)` first; with no vault there is
  // nowhere to write them and nothing to name. So this follows the vault, not a flag: every
  // project window has one.
  const showAttach = !!vault;

  const isTight = !!ctx && (ctx.pct ?? 0) >= CONTEXT_TIGHT_PCT;
  // Nothing found on ANY of the three readings means there is nothing behind the button, so
  // it isn't drawn. An empty popover is worse than an absent one.
  const hasUsage = usageBars.length > 0 || costUsd != null;

  // Stable handlers for the memoized pieces above. An optional callback stays `undefined`
  // when absent — its absence is what drops a menu section or makes rows read-only.
  const toggleMode = useStableHandler(() => menu.toggle('mode'));
  const toggleModel = useStableHandler(() => menu.toggle('model'));
  const toggleUsage = useStableHandler(() => menu.toggle('usage'));
  const stableModeChange = useStableHandler((m: ChatMode) => onModeChange?.(m));
  const stablePermissionChange = useStableHandler((m: 'auto' | 'bypass') => onPermissionModeChange?.(m));
  const stableModelChange = useStableHandler((id: string) => { onModelChange(id); setSavedDefault(false); });
  const stableEffortChange = useStableHandler((lvl: string) => { onEffortChange(lvl); setSavedDefault(false); });
  const stableSaveDefault = useStableHandler(() => saveModelDefault());
  // The new shell (W2-C): the menu says what new chats start with now (re-read each open).
  const newShell = useIsNewShell();
  const newChatsLine = () => {
    const s = readAgentSettings();
    // Eco Plus (plan eco-plus): the Super and new chats run on Sonnet; a pick here is not silent.
    if (s.ecoPlus && !session.tool) return t(mode === 'super' ? 'shell.settings.eco.plus.superLive' : 'shell.settings.eco.plus.chat');
    const saved = savedChatDefault(s);
    const ownTool = mode === 'super' ? s.superTool : saved.tool;
    const codex = !!ownTool;
    const [m, e] = mode === 'super' ? [s.superModel, s.superEffort] : [saved.model, saved.effort];
    const value = [codex ? toolLabel(ownTool, undefined, m) : '', m ? (codex ? openRouterModelName(m) : modelLabelFor(modelConfig, m)) : t('shell.settings.models.inherit'), isOpenRouterModel(m) ? openRouterEffort(m, e) : e].filter(Boolean).join(' · ');
    return t('shell.composer.newChats').replace('{value}', value);
  };
  /** Who this box talks to: the agent, else the tool this chat runs on. */
  // A member's chat (the roster has the agent): its autonomy, read from the member, replaces the
  // permission control; not-yet-loaded keeps today's trigger rather than guessing a level.
  const memberKnown = !!agentSummary;
  const memberLabel = useMemo(() => (memberKnown ? <MemberAutonomy slug={agent} variant="composer" /> : undefined), [memberKnown, agent]);
  // The tool's own name from the registry (`/api/agent-runtime/tools`): "Gemini is working…".
  const speaker = agent ? agentName : toolLabel(isDefaultTool(session.tool) ? '' : session.tool, undefined, model);
  const stableAccountChange = useStableHandler((id: string) => { onAccountChange?.(id); menu.close(); });
  const stableHandoffChange = useStableHandler((enabled: boolean) => onContextHandoffChange?.(enabled));
  const stablePick = useStableHandler((kind: 'files' | 'folders', close: () => void) => { void pickPaths(kind, close); });
  const stablePhonePhotos = useStableHandler((files: File[]) => onPhonePhotos(files));
  // The phone's recorder over the card (PhoneRecorder), and the face it shows.
  const phoneRecOn = voiceEnabled && glass && voice.state === 'recording';
  const slideKeys = glassRec?.by === 'chord' ? parseHotkey(pushToTalk) ?? parseHotkey(DEFAULT_PUSH_TO_TALK) : null;
  /** A recording this chat lost, offered where Undo stands. */
  const unfinished = macRec && !takeOn && !dropped && voice.state !== 'recording' && voice.state !== 'transcribing' ? voice.recovered : null;
  const phoneRecFace = voice.paused ? 'paused' : glassRec && !glassRec.locked ? 'holding' : 'locked';

  return (
    <div
      className="chat-cmp"
      ref={rootRef}
      // An open menu hangs off this composer and something typed is about to be sent: neither
      // folds out from under the finger, whatever the transcript behind them does.
      data-folded={folded && menu.open === null && !hasSendableContent && !quote ? '' : undefined}
    >
      {/* Anchored to `.chat-cmp`, NOT to the row it belongs to: the card clips its own
          overflow (safe for the toolbar's menus, which are portaled — this one is not), so
          a menu opening upward out of the textarea would be cut off at the card's edge. */}
      {/* `@peer` picker — same anchoring and the same escape from the card's overflow as the
          slash menu below it. Two lines per row, because picking a project you have not
          touched in a month is a recall problem: the name alone does not tell you which one
          it is, and the one-liner underneath does. */}
      {mentionOpen && mentionGrouped && (
        <>
          <div className="chat-cmp-mention-under" aria-hidden />
          <div className="chat-cmp-slash chat-cmp-mention chat-cmp-mention--grouped" onMouseDown={(e) => e.preventDefault()}>
            <div className="chat-cmp-mention-list" role="listbox" id={mentionListId} aria-label={mentionsLabel} ref={mentionListRef}
              style={mentionFit ? { height: mentionFit.height } : undefined}>
              {mentionMatches.map((p, i) => (
                <Fragment key={p.vault}>
                  {p.group && p.group !== mentionMatches[i - 1]?.group && <div className="chat-cmp-mention-group" role="presentation">{p.group}</div>}
                  <button
                    id={`${mentionListId}-${i}`}
                    type="button"
                    role="option"
                    aria-selected={i === mentionIndex}
                    data-active={i === mentionIndex}
                    className="chat-cmp-slash-row chat-cmp-mention-row chat-cmp-mention-row--line"
                    onMouseDown={(e) => { e.preventDefault(); acceptMention(p.vault); }}
                    onMouseEnter={() => setMentionIndex(i)}
                  >
                    {renderMentionRow ? renderMentionRow(p) : `@${p.vault}`}
                    {i === mentionIndex && <span className="chat-cmp-mention-key" aria-hidden>↵</span>}
                  </button>
                </Fragment>
              ))}
            </div>
            {mentionFit?.more && mentionsMore && <div className="chat-cmp-mention-more">{mentionsMore}</div>}
          </div>
        </>
      )}
      {mentionOpen && !mentionGrouped && (
        <div className="chat-cmp-slash chat-cmp-mention" role="listbox" id={mentionListId} aria-label={mentionsLabel} ref={mentionListRef}>
          {mentionMatches.map((p, i) => (
            <button
              key={p.vault}
              id={`${mentionListId}-${i}`}
              type="button"
              role="option"
              aria-selected={i === mentionIndex}
              data-active={i === mentionIndex}
              className={`chat-cmp-slash-row chat-cmp-mention-row${renderMentionRow ? ' chat-cmp-mention-row--line' : ''}`}
              onMouseDown={(e) => { e.preventDefault(); acceptMention(p.vault); }}
              onMouseEnter={() => setMentionIndex(i)}
            >
              {renderMentionRow ? renderMentionRow(p) : <>
              <span className="chat-cmp-slash-name">
                {/* The peer's own face, when its vault ships one — picking a project you
                    have not touched in a month is a recall problem, and a logo answers it
                    faster than a name. The `◈` is the floor, never an empty gap. */}
                {renderMentionFace
                  ? <span className="chat-cmp-mention-face" aria-hidden>{renderMentionFace(p)}</span>
                  : p.logo
                    ? <img className="chat-cmp-mention-logo" src={p.logoUrl ?? peerLogoUrl(vault, p.vault)} alt="" aria-hidden />
                    : <span className="chat-cmp-mention-glyph" aria-hidden>◈</span>}
                @{p.vault}
              </span>
              {p.whatItIs && <span className="chat-cmp-mention-what">{p.whatItIs}</span>}
              </>}
            </button>
          ))}
        </div>
      )}

      {mcpOpen && asMcpHost(session) && <McpPicker session={asMcpHost(session)!} onClose={closeMcp} inputRef={taRef} />}

      {slashOpen && !mcpOpen && (
        <div className="chat-cmp-slash" role="listbox" id={slashListId} aria-label="Slash commands" ref={slashListRef}>
          {slashMatches.map((cmd, i) => (
            <button
              key={cmd}
              id={`${slashListId}-${i}`}
              type="button"
              role="option"
              aria-selected={i === slashIndex}
              data-active={i === slashIndex}
              className="chat-cmp-slash-row"
              // Pointer-DOWN, not click: the textarea must not lose focus first, which
              // would close the menu before the click ever lands.
              onMouseDown={(e) => { e.preventDefault(); acceptSlash(cmd); }}
              onMouseEnter={() => setSlashIndex(i)}
            >
              <span className="chat-cmp-slash-name">/{cmd}</span>
            </button>
          ))}
        </div>
      )}

      {/* The toolbar's three menus. Siblings of the CARD, not children: the card clips its own
          overflow, and these open upward out of it (see useAnchoredMenu.ts). */}
      {menu.open === 'mode' && showMode && (
        <div ref={menu.menuRef}>
          <MemoModeMenu
            mode={mode}
            onModeChange={stableModeChange}
            permission={permissionMode}
            projectPermission={projectPermissionMode}
            onPermissionChange={stablePermissionChange}
            bypassReloads={!session.tool && !idle}
            hidePermission={hidePermission || !!agent}
            close={menu.close}
            memoryVersion={memoryVersion}
          />
        </div>
      )}
      {menu.open === 'model' && showModel && (
        <div ref={menu.menuRef}>
          {toolPick && !modelMenu ? (
            <ComposerModelPicker
              pick={toolPick}
              model={model}
              effort={effortValue}
              onModelChange={stableModelChange}
              onEffortChange={stableEffortChange}
              accounts={accounts}
              activeAccountId={activeAccountId}
              onAccountChange={onAccountChange ? stableAccountChange : undefined}
              newChatsLine={newChatsLine()}
              // A Codex pane still on Claude's fallback list has no Codex model to save.
              onSetDefault={canSaveDefault ? stableSaveDefault : undefined}
              savedDefault={savedDefault}
              close={menu.close}
            />
          ) : <MemoModelMenu
            config={modelConfig}
            model={model}
            effort={effortValue}
            onModelChange={stableModelChange}
            onEffortChange={stableEffortChange}
            // A Codex pane still on Claude's fallback list has no Codex model to save.
            onSetDefault={canSaveDefault ? stableSaveDefault : undefined}
            savedDefault={savedDefault}
            close={menu.close}
            head={modelMenu?.head}
            foot={modelMenu?.foot}
            defaultId={modelMenu?.defaultId}
            defaultLine={(ecoPlus && !session.tool) || (newShell && !modelMenu?.foot && !onSetModelDefault) ? newChatsLine() : undefined}
          />}
        </div>
      )}
      {menu.open === 'usage' && (
        <div ref={menu.menuRef}>
          <MemoUsageMenu
            limits={usageBars}
            staleAsOf={staleAsOf}
            costUsd={costUsd}
            accounts={accounts}
            activeAccountId={activeAccountId}
            onAccountChange={onAccountChange ? stableAccountChange : undefined}
            contextHandoff={contextHandoff}
            onContextHandoffChange={onContextHandoffChange ? stableHandoffChange : undefined}
          />
        </div>
      )}

      {/* The Safari microphone hint, shown on the mic press: OUTSIDE the card, above it. The card
          clips its overflow and the recorder covers all of it while the take runs. */}
      {voiceEnabled && glass && micHint && (
        <div className="pg-mic-hint" data-testid="pg-mic-hint" role="status">
          <span>{t('phone.mic.hint')}</span>
          <button type="button" data-haptic="light" onClick={() => setMicHint(false)} data-testid="pg-mic-hint-ok">{t('phone.mic.hintOk')}</button>
        </div>
      )}

      {/* `data-voice` is the WHOLE state machine as far as the card is concerned: the left
          rail is an inset shadow keyed off it, so changing state costs no element, no
          layout and no re-flow of anything below the composer. */}
      {lockAt && <TakeLock at={lockAt} />}
      <div className={`chat-cmp-card${shelved ? ' is-shelved' : ''}`} data-voice={voiceEnabled ? voiceState : undefined}
        // The desktop's recorder row: its face, or its one line (Undo, an unfinished recording).
        data-take={takeOn ?? undefined}
        data-take-line={dropped || unfinished ? '' : undefined}
        // The phone recorder is up (`.pg-rec` below) and its streamed take's line under the clock.
        // Attributes, never `:has(.pg-rec)` in the CSS: a :has() rule here made every DOM change
        // in the app restyle the whole document (a Super switch: 4 x 1600 elements).
        data-rec={phoneRecOn ? '' : undefined}
        data-rec-link={phoneRecOn && recStatus && phoneRecFace !== 'holding' ? '' : undefined} data-glass-text={glass ? (hasSendableContent || !voiceEnabled ? '1' : '0') : undefined}>
      <div
        className="chat-cmp-handle"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize composer"
        tabIndex={0}
        onPointerDown={onHandlePointerDown}
        onPointerMove={onHandlePointerMove}
        onPointerUp={onHandlePointerUp}
        onPointerCancel={onHandlePointerUp}
        onKeyDown={onHandleKeyDown}
      >
        <span className="chat-cmp-handle-grip" aria-hidden />
      </div>

      {/* No `--chat-cmp-h` until the first measurement lands (a layout effect, so before
          paint) — composer.css's own two-line fallback holds the box until then, rather
          than a JS constant that would drift from the tokens the moment one moved. */}
      <div className="chat-cmp-body" ref={bodyRef} data-instant={instantH ? '1' : undefined} style={bodyHeight == null ? undefined : { ['--chat-cmp-h' as string]: `${bodyHeight}px` }}>
        <div className="chat-cmp-row" ref={rowRef}>
          <div className="chat-cmp-field">
          {hlActive && (
            <div className="chat-cmp-hl" ref={hlRef} aria-hidden>
              <RefRuns segments={hlSegments} flashing={flashing} />
              {refHint && <span className="chat-cmp-hl-hint">{draft.endsWith(' ') ? '' : ' '}{refHint}</span>}
              {MIRROR_TAIL}
            </div>
          )}
          {picPeek.node}
          {refPop && (() => {
            const att = attachments.find((a) => a.id === refPop.id);
            return att ? (
              <RefPopover
                att={att}
                slot={refPop.slot}
                left={refPop.left}
                bottom={refPop.bottom}
                onRemove={() => removeRef(att.id)}
                onGoTo={onRefJump}
                onOpenBoard={openBoard}
                onClose={closeRefPop}
                {...(att.kind === 'voice' && (att.voice?.state === 'failed' || att.voice?.state === 'garbled') && (chipAudio.has(att.id) || !!att.voice?.local || !!att.voice?.saved)
                  ? { onRetry: () => { retryChip(att.id); closeRefPop(); } }
                  : {})}
                {...(chipMedia(att) ? { media: chipMedia(att) } : {})}
                {...(isDefaultTool(session.tool) ? {} : { toolName: toolLabel(session.tool, undefined, model) })}
              />
            ) : null;
          })()}
          {/* IN THE SAME SLOT as the placeholder, overlaid rather than inserted: an element
              in the flow would grow the card on every mic press, which is the re-flow this
              whole direction exists to end. The textarea keeps its size, its value and its
              focus underneath — a take over existing text does not disturb it. */}
          {meterPhase && (
            <VoiceMeter
              className={`chat-cmp-meter${meterAway ? ' is-away' : ''}`}
              subscribe={subscribeLevel}
              phase={meterPhase}
              color={meterPhase === 'live' ? 'var(--color-accent)' : 'var(--color-warning, var(--color-accent))'}
            />
          )}
          <textarea
            ref={taRef}
            className="chat-cmp-input"
            // Still a textbox (a textarea permits no other role); these say which listbox it
            // drives and which option the arrows have highlighted, while one is open.
            aria-autocomplete="list"
            aria-controls={mentionOpen ? mentionListId : slashOpen ? slashListId : undefined}
            aria-activedescendant={activeOptionId}
            // The idle arm names the slash path, which is where skills now live: the Skills
            // popover is gone and the `/` menu (already here, already listing every command
            // this session reported) is the whole affordance. Only the IDLE arm — the other
            // two are saying something more urgent than where to find a feature.
            // Blank while the meter has the slot: two things in one place, one of them a
            // sentence about how to start something that has already started.
            // The phone's glass row (D15) is one line beside its buttons: the short forms, no key hints.
            // On the phone, and on the Mac while its chat connects, the box takes words with the socket
            // down (`parkable`), so it never says "Connecting…": a lost link is said once, over the chat.
            data-link={connected ? 'open' : 'down'}
            placeholder={meterPhase && !meterAway ? '' : !connected && !parkable ? 'Connecting…' : unavailable ? unavailable.reason : aboutOnly ? aboutPlaceholder : busy && (busyPlaceholder || !glass) ? busyPlaceholder ?? `${speaker} is working — ⏎ queues your next message…` : idlePlaceholder ?? (glass ? `Message ${speaker}…` : `Message ${speaker}…   ·   "/" for skills`)}
            value={draft}
            disabled={disabled}
            onChange={(e) => {
              // Cut, drag, autocorrect: the chips are read again from what is in the box (a
              // damaged one goes whole, a chip that left goes to `recent` for a paste back).
              let value = e.target.value;
              {
                const staged = readScratch(convId).attachments;
                const chips = superView
                  ? /[\u2068\u2069\u2061-\u2064]/.test(value) || staged.some((a) => isTokenRef(a) && !a.pending)
                  // A normal chat reads its chips only while one is staged or in the text.
                  : staged.some((a) => isTokenRef(a) && !a.pending) || parseRefTokens(value).length > 0;
                if (chips) {
                  const r = reconcileRefs(value, staged, e.target.selectionStart ?? value.length, { mint: nextAttachmentId, recent: readScratch(convId).recent });
                  restoreRefs(convId, r.restore);
                  if (r.lost.length) addAttachments(convId, r.lost);
                  let next = r.draft;
                  const at = r.caret;
                  if (r.dropped.length) {
                    dropRefs(convId, r.dropped.map((a) => a.id));
                    // A chip cut out leaves its two pads side by side: one goes (plan R2-6a),
                    // only there; spacing he typed elsewhere is his.
                    if (next[at - 1] === ' ' && next[at] === ' ') { next = next.slice(0, at) + next.slice(at + 1); }
                  }
                  if (next !== value) { value = next; pendingCaret.current = { pos: at }; }
                }
                lastCaretRef.current = e.target.selectionStart ?? value.length;
              }
              setDraft(value);
              session.syncDraft(value);
              // Editing a recalled prompt ends the walk: the text is the user's own draft from
              // here on, so ↓ must not silently discard the edit to go "forward" to it, and the
              // next ↑ re-stashes what is actually in the box. BEFORE `syncSlash`, which reads
              // the walk to decide whether a leading `/` may open the menu.
              if (navRef.current.index !== null) setNavBoth(NO_HISTORY_NAV);
              syncSlash(value, e.target.selectionStart ?? value.length);
            }}
            // Moving the caret with the mouse or arrows can carry it into (or out of) a
            // leading `/…`, so the menu is re-derived on selection changes too, not only on
            // typing. `selectionchange` on a textarea is React-unsupported; this is the
            // event that actually fires for both cases.
            onSelect={(e) => {
              const el = e.currentTarget;
              if (!composingRef.current) {
                // The caret never stops inside a chip: it goes to the far edge the way it was
                // travelling; a selection touching one grows to cover it.
                const a = el.selectionStart ?? 0;
                const b = el.selectionEnd ?? a;
                const snapped = snapSelection(el.value, a, b, prevCaretRef.current);
                if (snapped.start !== a || snapped.end !== b) el.setSelectionRange(snapped.start, snapped.end);
                prevCaretRef.current = snapped.start === snapped.end ? snapped.start : prevCaretRef.current;
                lastCaretRef.current = snapped.end;
              }
              syncSlash(el.value, el.selectionStart ?? el.value.length);
            }}
            onFocus={() => setFieldFocused(true)}
            onBlur={(e) => {
              setSlashQuery(null);
              setMentionQuery(null);
              setFieldFocused(false);
              lastCaretRef.current = e.currentTarget.selectionEnd ?? e.currentTarget.value.length;
            }}
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={() => { composingRef.current = false; }}
            onClick={(e) => { onFieldTap?.(); picPeek.hide(); openRefAt(e.clientX, e.clientY); }}
            onMouseMove={(e) => peekRefAt(e.clientX, e.clientY)}
            onMouseLeave={picPeek.hide}
            aria-describedby={srRefs.length ? srListId : undefined}
            onPaste={onPaste}
            onCopy={(e) => onCopyChips(e, false)}
            onCut={(e) => onCopyChips(e, true)}
            onKeyDown={(e) => {
              picPeek.hide();
              // The `@` arm sits FIRST and returns: the two menus are mutually exclusive by
              // construction (the caret is in at most one token), so order is about intent,
              // not conflict — an open picker owns ↑/↓/⏎ before anything else claims them.
              if (mentionOpen) {
                if (e.key === 'ArrowDown') { e.preventDefault(); setMentionIndex((i) => (i + 1) % mentionMatches.length); return; }
                if (e.key === 'ArrowUp') { e.preventDefault(); setMentionIndex((i) => (i - 1 + mentionMatches.length) % mentionMatches.length); return; }
                if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                  e.preventDefault();
                  acceptMention(mentionMatches[mentionIndex].vault);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setMentionQuery(null);
                  return;
                }
              }
              if (slashOpen) {
                if (e.key === 'ArrowDown') { e.preventDefault(); setSlashIndex((i) => (i + 1) % slashMatches.length); return; }
                if (e.key === 'ArrowUp') { e.preventDefault(); setSlashIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length); return; }
                if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                  // Enter COMPLETES while the menu is open — it must not also send the
                  // half-typed command underneath.
                  e.preventDefault();
                  acceptSlash(slashMatches[slashIndex]);
                  return;
                }
                if (e.key === 'Escape') {
                  // Dismiss the menu only; the surface's own Esc (collapse the overlay) must
                  // not fire in the same keystroke.
                  e.preventDefault();
                  e.stopPropagation();
                  setSlashQuery(null);
                  return;
                }
              }
              // A chip's popover is open: Esc closes it, and only it (never the surface too).
              if (refPop && e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setRefPop(null);
                return;
              }
              // Prompt history — AFTER the slash arm, which owns ↑/↓ while its menu is open.
              if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                const el = e.currentTarget;
                const caret = el.selectionStart ?? 0;
                const end = el.selectionEnd ?? caret;
                const recallable = e.key === 'ArrowDown'
                  // ↓ is only ever a history key while a walk is in progress — otherwise it is
                  // the caret moving down through a multi-line draft.
                  ? nav.index !== null
                  : canRecallHistory(draft, caret, end, nav, parseRefTokens(draft).length > 0);
                // `recall` returns false at the end of the history, and then the keystroke is
                // left to the textarea rather than swallowed.
                if (recallable && recall(e.key === 'ArrowUp' ? 'back' : 'forward')) {
                  e.preventDefault();
                  return;
                }
              }
              // A chip goes whole: Backspace at its end, Delete at its start (the native
              // `beforeinput` covers keyboards that send no key, a phone's).
              if ((e.key === 'Backspace' || e.key === 'Delete') && !e.nativeEvent.isComposing
                && deleteRefAt(e.key === 'Backspace' ? 'backward' : 'forward')) {
                e.preventDefault();
                return;
              }
              const n = e.nativeEvent;
              // ⌥⏎ while a turn runs: hold it for the NEXT turn. The keyboard home of the queue
              // since its disc left the toolbar (owner 2026-11-07), so "not this turn, the next
              // one" is still one gesture away.
              if (e.key === 'Enter' && e.altKey && busy && !(n.isComposing || composingRef.current)) {
                e.preventDefault(); submit('queue');
                return;
              }
              // ⏎ sends on a computer; on a phone it is a new line and only the button sends.
              if (enterSends({ key: e.key, shiftKey: e.shiftKey, keyCode: n.keyCode, isComposing: n.isComposing || composingRef.current })) {
                e.preventDefault(); submit();
              }
            }}
            // Keep the mirror aligned when the field scrolls (a draft past the height cap).
            onScroll={(e) => { if (hlRef.current) syncMirror(e.currentTarget, hlRef.current); }}
          />
          </div>
        </div>
        {/* Below the field row, not in it: reached by Tab, it shows on a line of its own and
            never squeezes the textarea its mirror is aligned to. */}
        <RefSrList id={srListId} refs={srRefs} onRemove={removeRef} />
        {pickNotice && <div className="chat-cmp-ref-notice" role="status" data-testid="chat-cmp-pick-notice">{pickNotice}</div>}
        {/* The hands-free phone's cap notice ("at most 6"), under the text, only while chips are on
            the row: the chips say their own count and upload. */}
        {photoMeta && <div className="chat-cmp-photo-meta" data-testid="phone-photo-meta">{photoMeta}</div>}
      </div>

      <div className="chat-cmp-toolbar">
        {takeOn && (
          <TakeLead
            face={takeOn}
            elapsed={voice.elapsed}
            limit={voice.limit}
            subscribeLevel={subscribeLevel}
            preview={recPreview}
            keys={slideKeys ? { lock: lockKeyOf(slideKeys).label, esc: escCancelsHeld(slideKeys) } : null}
            note={voice.error || undefined}
          />
        )}
        {dropped && (
          <TakeLine testid="take-deleted" words={t('voice.take.deleted')} short={t('voice.take.deletedShort')} act={t('voice.take.undo')} onAct={undoDrop} />
        )}
        {unfinished && (
          <TakeLine
            testid="take-unfinished"
            words={t('phone.rec.recovered').replace('{t}', clockOf(unfinished.ms))}
            short={clockOf(unfinished.ms)}
            onDelete={voice.dropRecovered}
            act={t('phone.chat.send')}
            onAct={() => { draftAtTakeRef.current = liveRef.current.draft; voice.sendRecovered(); }}
            busy={voice.busy}
          />
        )}
        {/* Leading control (owner 2026-10-30: the `+` sits on its right), and it answers two questions in one word each: how is this agent
            briefed to WORK, and what may it do without asking. Everything after it is about
            composing the message; this is about who you are talking to. Absent on a surface
            with no mode and no permission gate to set — see `showMode`. */}
        {leadSlot}
        {showMode && (
          <ModeTrigger
            mode={mode}
            agent={agent}
            agentName={agentName}
            hasPhoto={!!agentSummary?.hasPhoto}
            permissionMode={permissionMode}
            memberLabel={memberLabel}
            open={menu.open === 'mode'}
            onToggle={toggleMode}
            memoryVersion={memoryVersion}
          />
        )}

        {/* One control for every kind of attachment — files and folders. A bare `+` now that its labelled Skills neighbour is gone: it is
            the only icon control on this side of the row, so there is nothing for it to read
            as a loose part OF. Still a `Popover` (not one of the three panels above): its
            menu is a short list that clamps to its trigger rather than spanning the card.
            Drawn only inside a project (`showAttach`) — every attachment becomes a path, and
            a pasted image's bytes need that project's temp dir. */}
        {showAttach && (phonePhotos
          ? <PhotoButton onFiles={stablePhonePhotos} label={t('chat.photo.add')} />
          : <AttachButton onPick={stablePick} />
        )}
        {/* The checkout chip (`main`, a worktree), right after the `+` (owner 2026-11-07): the
            shelf row it stood on alone above the composer is gone. Supplied by the pane. */}
        {checkoutChip}
        {pageChip && <PageChip page={pageChip} convId={convId} />}
        <ChatTerminalButton />
        <ChatBrowserButton />

        <div className="chat-cmp-spacer" />

        {/* SPEAKING CONTROLS, and the placement is the whole trick: they live in the toolbar's
            flex SPACER, which is empty at every width. Nothing on the left moves, nothing on
            the right moves — the spacer simply gets narrower. Putting them beside the mic
            would have pushed the model trigger along, and a toolbar that reshuffles itself
            when the agent starts talking is the same defect as the notice rows this direction
            was chosen to end.

            "Hush" is NOT Stop. Stop (further right, while busy) kills the turn; this silences
            the speech and lets the work finish, which is the thing the owner actually wants
            when an answer is right but long. The capability already existed — the mic press
            barges in — but nothing on screen ever said so, so the only way to find it was to
            press a microphone in the middle of an answer. */}
        {voiceEnabled && speaking && (
          <span className="chat-cmp-speaking" role="status">
            <button
              type="button"
              className="chat-cmp-hush"
              onClick={() => session.bargeInSpeech?.()}
              title="Stop reading this answer aloud — the turn keeps running"
              aria-label="Stop reading aloud"
            >
              <HushIcon />
              <span>{t('voice.hush')}</span>
            </button>
            {/* The rate, WHERE IT APPLIES. It is a Settings row the rest of the time, and it
                spent weeks doing nothing at all without anything on screen to contradict it.
                Hidden at 1x: "1x" is not information. */}
            {speechRate !== 1 && (
              <span className="chat-cmp-rate" title="Playback speed, from Settings → Voice">
                {`${speechRate}×`}
              </span>
            )}
          </span>
        )}

        {/* The gauge, the two modifiers and Send travel together and never shrink: losing the
            Send button to a squeeze would be the single worst outcome of a narrow pane. */}
        <div className="chat-cmp-right">
        {/* The context meter, demoted to a ring. Its resting state is one mark — the full
            `X / Y · N%` is a hover away (`title`) and a click away (the usage popover), and
            `aria-valuetext` carries it for a screen reader. It ESCALATES on its own: past
            CONTEXT_TIGHT_PCT the ring goes amber and `/compact` appears beside it without
            hover or focus, because at that point the action is the point. */}
        {hasUsage && (
          <UsageRingButton
            ctx={ctx}
            edges={bandEdges}
            nudgeAt={contextHandoff?.enabled ? contextHandoff.nudgeAt : null}
            hardAt={contextHandoff?.enabled ? contextHandoff.hardAt : null}
            open={menu.open === 'usage'}
            onToggle={toggleUsage}
          />
        )}

        {isTight && (
          <button
            type="button"
            className="chat-cmp-compact-btn"
            onClick={runCompact}
            disabled={!canCompose}
            title={`Ask ${speaker} to compact the conversation`}
          >
            <span aria-hidden>⚠</span>
            <span className="chat-cmp-compact-label">/compact</span>
          </button>
        )}

        {/* Model and effort as ONE trigger: they are read together ("Opus, Xhigh") and set
            together, and two adjacent text pills for one decision was half this row's width. */}
        {modelSlot}
        {showModel && !modelSlot && (
          <ModelTrigger
            modelLabel={modelLabel}
            // A model with no effort levels (Haiku 4.5) names none.
            effortValue={isOpenRouterModel(model) || effortsForModel(modelConfig, model).length ? effortValue : ''}
            disabled={!canCompose}
            open={menu.open === 'model'}
            onToggle={toggleModel}
            temporary={modelMenu?.temporary}
            tag={ecoPlus && !session.tool && /sonnet/i.test(model) ? t('shell.settings.eco.plus.tag') : undefined}
          />
        )}

        {/* Round icon buttons, sized to sit level with the model/effort text beside them —
            a label would only repeat what ⏎ already does.

            While a turn runs, TWO: Stop ends the turn, ↑ hands the message to it (⏎ maps to ↑).
            "Not this turn, the next one" is ⌥⏎; its own disc left because a phone did not fit
            three (owner 2026-11-07). Send appears only once there is something to send, so an
            idle-handed Stop stays the single obvious control. */}
        {/* THE VOICE LINE: two to four words, one line, cut with an ellipsis — never a sentence
            (owner, 2026-10-21: the long ones overflowed the narrow composer). What it does not
            say, the mic's `title` does. It sits LEFT of the mic on purpose: its width changes
            with every state, and on the mic's right it slid the button out from under a
            holding pointer the moment a take began (pointerleave ended the take, which then
            read as "that was a tap"). On this side only the model trigger moves.
            Resting it says nothing (owner 2026-10-30): the binding lives in the mic's own
            tooltip ("Hold to talk · Shift+V"). */}
        {voiceEnabled && !voiceNotice && !bubbleSaysIt && voice.state !== 'error' && voice.state !== 'unconfigured'
          && voice.state !== 'idle' && !(macRec && voice.state === 'recording') && (
          <span className="chat-cmp-voice-note is-idle" data-garbled={voice.state === 'garbled' ? '' : undefined}
            title={voice.state === 'garbled' && voice.heard ? voice.heard
              : voice.state === 'no-signal' ? voice.error || undefined : undefined}>
            {voice.state === 'recording' ? t('voice.note.listening')
              : voice.state === 'transcribing'
                ? (voice.progress?.stage === 'uploading' && voice.progress.leftMs >= 1000 ? t('voice.note.uploading').replace('{t}', clockOf(voice.progress.leftMs))
                  : voice.progress?.stage === 'parts' ? t('voice.note.parts').replace('{done}', String(voice.progress.done)).replace('{n}', String(voice.progress.total))
                  : voice.attempt > 0 ? t('voice.note.retry').replace('{n}', String(voice.attempt)).replace('{max}', String(STT_RETRIES)) : t('voice.note.transcribing'))
                : voice.state === 'too-short' ? t('voice.note.tap')
                  : voice.state === 'silent' ? t('voice.note.silent')
                    : voice.state === 'no-signal' ? t('voice.note.noSignal')
                      : t('voice.note.garbled')}
          </span>
        )}
        {/* What whisper made of a take nobody could understand: dimmed, plain text (it is the
            model's output), and never sent. */}
        {voiceEnabled && !voiceNotice && !bubbleSaysIt && voice.state === 'garbled' && voice.heard && (
          <span className="chat-cmp-voice-heard" title={voice.heard}>{voice.heard}</span>
        )}
        {voiceEnabled && glass && !connected && linkLost && (
          <span className="chat-cmp-voice-note pg-mic-off" data-testid="pg-mic-off">{t('phone.chat.micOff')}</span>
        )}
        {/* A take this phone left unfinished (a reload, iOS closing the app): kept on the Mac,
            offered here. Nothing goes without his Send. */}
        {voiceEnabled && glass && voice.recovered && voice.state !== 'recording' && (
          <div className="pg-rec-recovered" data-testid="pg-rec-recovered" role="group">
            <span>{t('phone.rec.recovered').replace('{t}', clockOf(voice.recovered.ms))}</span>
            <button type="button" className="is-drop" onClick={voice.dropRecovered} data-testid="pg-rec-recovered-drop">{t('phone.rec.delete')}</button>
            <button type="button" className="is-send" onClick={voice.sendRecovered} disabled={voice.busy} data-testid="pg-rec-recovered-send">{t('phone.chat.send')}</button>
          </div>
        )}
        {phoneRecOn && (
          <PhoneRecorder
            face={phoneRecFace}
            elapsed={voice.elapsed}
            maxS={Math.floor(phoneMaxMs / 1000)}
            status={recStatus}
            subscribeLevel={subscribeLevel}
            preview={recPreview}
            onDelete={glassCancel}
            onPause={voice.pause}
            onResume={voice.resume}
            onSend={glassLockedSend}
            sendLabel={takeDictates ? t('phone.rec.addToMessage') : undefined}
          />
        )}
        {voiceEnabled && (voiceNotice || (voice.state === 'error' && !bubbleSaysIt) || voice.state === 'unconfigured') && (
          // Said in the row rather than only in a tooltip: a take that was refused looks
          // exactly like one that was never recorded, and the owner needs to know which. The
          // full reason rides on `title`.
          <span className="chat-cmp-voice-note" title={voiceNotice ? undefined : voice.error || undefined}>
            {voiceNotice ? t(voiceNotice)
              : voice.state === 'unconfigured' ? t('voice.note.unconfigured')
                : t('voice.note.error')}
          </span>
        )}
        {/* Push-to-talk. Hold it, speak, let go — see `useVoiceCapture` for why the take is
            gated on duration and RMS before a single byte is uploaded. A tap (too short) nudges
            the button and, where the device can, buzzes once: the word beside it is one word.
            THE MIC SPLIT (owner, 2026-11-08): the mic and a caret are one button; the caret's
            menu holds the missing setup steps, spoken replies (the one speech switch, shared by
            the notch and the Super Agent through `lib/voice/readAloud.ts`; off by default; never
            on the phone, which plays nothing) and Voice settings. See `MicSplit.tsx`. */}
        {voiceEnabled && (
          <MicSplit
            mic={(
              <button
                type="button"
                ref={micRef}
                className={`chat-cmp-iconbtn chat-cmp-mic${voice.state === 'recording' && !dropped ? ' is-recording' : ''}${micNudge ? ' is-nudged' : ''}`}
                // `onPointerDown`/`onPointerUp`, not `onClick`: press-and-hold has no click.
                // `onPointerLeave` and `onPointerCancel` close the take when the finger slides off
                // the button or the OS takes the pointer away, so the recorder cannot be left open
                // with the macOS mic indicator lit.
                // The phone's glass face and the desktop capture the pointer instead: a slide is a
                // gesture there, and letting go anywhere ends the take.
                onPointerDown={glass ? glassMicDown : macRec ? macMicDown : () => { startTake(); }}
                onPointerMove={glass ? glassMicMove : macRec ? macMicMove : undefined}
                onPointerUp={glass ? glassMicUp : macRec ? macMicUp : endTake}
                onPointerLeave={glass || macRec ? undefined : endTake}
                onPointerCancel={glass ? glassMicUp : macRec ? macMicUp : endTake}
                onClick={macRec ? macMicClick : undefined}
                // A real gesture is required for autoplay, and a context menu on a long press
                // would swallow the pointerup that ends the take.
                onContextMenu={(e) => e.preventDefault()}
                // A press control (lib/haptics.ts): on iOS the switch laid over it ticks when the
                // finger lifts, after a hold too (the take is sent), which a tap's label cannot.
                data-haptic="medium"
                data-haptic-press=""
                // Never disabled under a running take: a disabled button hears no release, and a
                // connection blip mid-hold left the recorder open with nothing to end it (2026-12-13).
                disabled={(!canCompose && voice.state !== 'recording') || voice.state === 'transcribing'}
                title={
                  micSteps.length > 0 && voice.state === 'idle' ? t('micmenu.mic.setup')
                  : voice.state === 'recording' && !dropped ? `${t(takeDictates ? 'voice.rec.paste' : 'voice.rec.send')} ${voice.elapsed}s`
                    : voice.state === 'transcribing' ? 'Transcribing…'
                          : voice.state === 'too-short' ? 'Hold the button while you speak.'
                            : voice.state === 'silent' ? 'Nothing was heard in that take.'
                            : voice.state === 'no-signal' ? (voice.error || 'No sound reached the app from the microphone.')
                              : voice.state === 'garbled' ? 'That take could not be understood, so nothing was sent. Say it again.'
                              : voice.state === 'unconfigured' ? (voice.error || 'Dictation is not installed — install it in Settings → Voice.')
                                : voice.state === 'error' ? (voice.error || 'That take did not go through.')
                                  : macRec ? t(effectiveMode(pushToTalk, pushToTalkMode) === 'toggle' ? 'micmenu.mic.toggle' : 'micmenu.mic.hold').replace('{key}', hotkeyLabel(pushToTalk))
                                  : effectiveMode(pushToTalk, pushToTalkMode) === 'toggle'
                                    ? `Press ${hotkeyLabel(pushToTalk)} to start, again to send`
                                    : `Hold to talk · ${hotkeyLabel(pushToTalk)}`
                }
                aria-label={macRec ? t('micmenu.mic.label') : 'Hold to speak'}
                aria-pressed={voice.state === 'recording' && !dropped}
              >
                {voice.state === 'transcribing' ? <span aria-hidden>…</span> : <MicIcon />}
                {micSteps.length > 0 && <span className="chat-cmp-micdot is-step" aria-hidden />}
              </button>
            )}
            steps={micSteps}
            permission={micPermission}
            takeMode={takeModeState}
            takeModeAvailable={isDesktop() && !dictate}
            onTakeMode={setTakeMode}
            readAloudAvailable={(mode === 'assistant' || mode === 'super') && !phoneVoice}
            readAloudOn={readAloud}
            readAloudLabel={mode === 'super' ? t('micmenu.replyWhenSpoken') : t('micmenu.readAloud')}
            settingsAvailable={micSettingsAvailable}
            open={micMenuOpen}
            onOpenChange={setMicMenuOpen}
            onToggleReadAloud={() => toggleReadAloud(!readAloud)}
            onOpenSettings={() => emitInstance(bus, 'dreamcontext-agent-open-page', { page: 'settings', id: 'voice' })}
          />
        )}
        {busy && (
          <button type="button" className="chat-cmp-send is-stop" title="Interrupt the in-flight turn (⌃C)" aria-label={glass ? t('phone.chat.stop') : 'Stop'} onClick={() => { session.bargeInSpeech?.(); session.interrupt(); }}>
            <span aria-hidden>■</span>
            {/* The phone's wide card draws Stop as a small labelled pill in its button row. */}
            {glass && <span className="pg-stop-label">{t('phone.chat.stop')}</span>}
          </button>
        )}
        {/* Two discs while a turn runs, Stop and Send: the hollow queue disc between them left
            (owner 2026-11-07, "on a phone it does not fit"). ⏎ and ↑ steer into the turn and
            fall back to the queue when the steer is refused, so nothing typed is lost. */}
        {(!busy || hasSendableContent || sendTapAt !== null) && (
          <button
            type="button"
            // Empty-handed it is an outline; with something to send it fills in — "can I send
            // this?" answered by the button's weight rather than by a disabled label.
            className={`chat-cmp-send${!canWrite || !hasSendableContent || awaitingUpload ? '' : ' is-enabled'}`}
            // Held (not dropped) while a pasted image finishes attaching — `submit` is
            // already waiting on it, so a second press would only be a double-send.
            disabled={(!canWrite || !hasSendableContent || awaitingUpload) && sendTapAt === null}
            // A press control (lib/haptics.ts): it sends on pointerup and the box moves at once, so
            // iOS never delivers the tap's click to a label; the switch's own click still comes.
            data-haptic-press=""
            onPointerUp={(e) => {
              if (e.pointerType !== 'touch' || sendTapAt !== null) return;
              if (!canWrite || !hasSendableContent || awaitingUpload) return;
              const r = e.currentTarget.getBoundingClientRect();
              if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
              setSendTapAt(Date.now());
              submit('auto');
              // The keyboard closes after a touch Send (owner 2026-12-11), and useAppViewport glides
              // the window down with it. The tap itself no longer moves the focus: it lands on the
              // haptic switch laid over this button, so the field is let go here (W4 Simulator:
              // the keys stayed up until an answer's tick stole the focus ~1 s later).
              taRef.current?.blur();
            }}
            onClick={() => { if (sendTapAt !== null) { setSendTapAt(null); return; } submit('auto'); }}
            title={awaitingUpload ? 'Attaching the pasted image…'
              : busy ? 'Send into the running turn (⏎), picked up at the next step · ⌥⏎ holds it for the next turn'
                : 'Send (⏎)'}
            aria-label={busy ? 'Send into the running turn' : 'Send'}
          >
            <span aria-hidden>↑</span>
          </button>
        )}
        </div>
        {(takeOn === 'locked' || takeOn === 'paused') && (
          <TakeActions
            paused={takeOn === 'paused'}
            atLimit={voice.atLimit}
            adds={takeDictates}
            wide={busy && hasSendableContent}
            focusSend={micByKey}
            onCancel={dropTake}
            onPause={voice.pause}
            onResume={voice.resume}
            onSend={rowSend}
          />
        )}
      </div>
      </div>
    </div>
  );
}
