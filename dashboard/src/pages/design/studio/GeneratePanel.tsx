/**
 * Generate (plan studio-video C6, S3; criteria 12-16): Image | Video | Audio, a model, the prompt
 * and its references, then a COST CARD before anything is spent: unit price, how many, the total,
 * the worst case, a cheaper option, the reference thumbnails, how many files go to fal and the full
 * prompt. Its button names the total; pressing it is the one call that spends (owner key + the
 * card's hash). Claude's proposals wait here as "Claude suggests": Approve, Change, Dismiss.
 */
import { useEffect, useState } from 'react';
import { useApi, useVault } from '../../../context/VaultContext';
import { useI18n } from '../../../context/I18nContext';
import { handOff } from '../../../components/apps/askAgent';
import type { BoardComment } from '../../../hooks/useBoardComments';
import { fmt } from '../designModel';
import { regionOf } from './assetComments';
import { changeFields, changingOf, type Changing } from './genChange';
import { mediaUrl, useGen, useStudioRefresh, type AssetState, type Card, type ModelRow, type Region, type VersionRow } from './studioApi';
import { StateBlock } from './LibraryPage';

type GenTab = 'image' | 'video' | 'audio';
const usd = (n: number) => `$${n < 0.1 ? n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '') : n.toFixed(2)}`;

const modelsFor = (models: readonly ModelRow[], tab: GenTab, withRefs: boolean): ModelRow[] =>
  models.filter((m) => (tab === 'image' ? (withRefs ? m.kind === 'image-edit' : m.kind === 'image') : m.kind === tab));

export function GeneratePanel({ a, shown, focused, numberOf, onClose, narrow }: {
  a: AssetState; shown: VersionRow | null; focused: BoardComment | null; numberOf: Map<string, number>; onClose: () => void; narrow: boolean;
}) {
  const api = useApi();
  const { vault, bus } = useVault();
  const { t } = useI18n();
  const refresh = useStudioRefresh();
  const gen = useGen(a.slug, true);
  const g = gen.data;
  const versionRef = shown?.file ?? null;
  const [tab, setTab] = useState<GenTab>(a.kind === 'video' ? 'video' : 'image');
  const [useVersion, setUseVersion] = useState(a.kind === 'image' && !!versionRef);
  // The region an edit is about, with the comment and version it came from: taken when a region
  // comment is picked on the stage, or from the card being changed. Never read from whatever is
  // focused at the moment of the click, so Change keeps the region it changes.
  const [pick, setPick] = useState<{ comment: string | null; region: Region; on?: number } | null>(null);
  const [usePick, setUsePick] = useState(false);
  // The card being changed: its id, model and parameters in one value, read only by changeFields.
  const [changing, setChanging] = useState<Changing | null>(null);
  const [prompt, setPrompt] = useState('');
  const [modelId, setModelId] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  // A region comment picked on an image becomes the edit's region and instruction (C6). Keyed on the
  // comment's id: a refetch of the same comment (an agent reply) changes nothing the owner set.
  const focusedRegion = focused && a.kind === 'image' ? regionOf(focused) : null;
  const focusedId = focusedRegion ? focused!.id : null;
  useEffect(() => {
    if (!focusedId || !focused || !focusedRegion) return;
    setPick({ comment: focusedId, region: focusedRegion, ...(typeof focused.version === 'number' ? { on: focused.version } : {}) });
    setUsePick(true);
    setUseVersion(true);
    setTab('image');
    setPrompt((p) => p || focused.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedId]);
  const region: Region | null = usePick && pick ? pick.region : null;

  const withRefs = tab === 'image' && (useVersion || !!region);
  const models = g ? modelsFor(g.models, tab, withRefs) : [];
  const model = models.find((m) => m.id === modelId) ?? models[0] ?? null;
  const target = tab === 'audio' ? 'layer' : a.kind === 'video' && tab === 'image' ? 'new-asset' : a.kind === 'image' && tab !== 'image' ? 'new-asset' : 'new-version';
  const audioLayer = a.layers?.timeline?.layers.find((l) => l.kind === 'audio' && l.role === 'voice')?.id ?? null;

  const propose = async () => {
    if (!model || !prompt.trim() || busy) return;
    setBusy(true);
    setNote(null);
    try {
      await api.ownerPost('/studio/gen', {
        asset: a.slug, model: model.id, prompt: prompt.trim(), target,
        ...changeFields(changing, model.id),
        refs: withRefs && useVersion && versionRef ? [versionRef] : [],
        ...(region && pick ? { region, ...(pick.comment ? { comment: pick.comment } : {}), ...(typeof pick.on === 'number' ? { on: pick.on } : {}) } : {}),
        ...(target === 'layer' && audioLayer ? { layer: audioLayer } : {}),
      });
      setChanging(null);
      await gen.refetch();
    } catch (e) { setNote((e as Error).message); } finally { setBusy(false); }
  };

  const change = (c: Card) => {
    setChanging(changingOf(c));
    setPrompt(c.prompt);
    setModelId(c.model.id);
    setTab(c.model.kind === 'video' ? 'video' : c.model.kind === 'audio' ? 'audio' : 'image');
    setUseVersion(c.refs.some((r) => !r.ref.includes('-crop.png')));
    // The card's own region, comment and version: the re-priced edit is about the same box.
    if (c.region) { setPick({ comment: c.comment ?? null, region: c.region, ...(typeof c.on === 'number' ? { on: c.on } : {}) }); setUsePick(true); } else setUsePick(false);
  };

  const askKey = () => {
    if (!vault) return;
    void handOff(bus, vault, 'Studio: fal key', 'Show me a secret card for FAL_KEY (file: .env in the project root) so Studio can generate through fal. Do nothing else, and never read or print the key.');
  };

  const cards = g?.cards ?? [];
  const live = cards.filter((c) => c.state !== 'dismissed');
  return (
    <aside className="dsn-comments std-gen" data-testid="std-gen" data-sheet={narrow ? '' : undefined} data-open={narrow ? 'true' : undefined}>
      <div className="dsn-comments-head">
        <h3>{t('std.generate')}</h3>
        <button type="button" className="dsn-icon-btn" onClick={onClose} aria-label={t('std.close')}>×</button>
      </div>
      <div className="dsn-comments-list std-gen-body">
        {!g ? <p className="dsn-hint">{t('studio.loading')}</p> : g.phone ? <p className="dsn-hint" data-testid="std-gen-phone">{g.phone}</p> : (
          <>
            {/* A card waiting on the owner (Claude's proposal, a priced request) comes first: on a phone sheet it is what he opened the panel for. */}
            {live.map((c) => <CostCard key={c.id} c={c} slug={a.slug} vault={vault ?? null} canRun={g.hasKey} onChange={() => change(c)} onDone={() => { void gen.refetch(); void refresh(); }} />)}
            {!g.hasKey && <StateBlock copy={g.copy} onAction={(b) => { if (b.action === 'set-key') askKey(); }} testId="std-gen-no-key" />}
            {g.hasKey && g.view === 'idle' && <p className="dsn-hint" data-testid="std-gen-idle">{g.copy.body}</p>}
            {g.hasKey && (
              <form className="std-gen-form" onSubmit={(e) => { e.preventDefault(); void propose(); }} data-testid="std-gen-form">
                <div className="dsn-seg" role="tablist" aria-label={t('std.genKind')}>
                  {(['image', 'video', 'audio'] as const).map((k) => <button key={k} type="button" role="tab" className="dsn-seg-btn" aria-selected={tab === k} onClick={() => { setTab(k); setModelId(''); }} data-testid={`std-gen-${k}`}>{t(`std.genTab.${k}`)}</button>)}
                </div>
                <label className="std-field"><span>{t('std.model')}</span>
                  <select value={model?.id ?? ''} onChange={(e) => setModelId(e.target.value)} data-testid="std-gen-model">
                    {models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </select>
                </label>
                {model?.note && <p className="dsn-hint">{model.note}</p>}
                <label className="std-field"><span>{tab === 'audio' ? t('std.textToSay') : t('std.prompt')}</span>
                  <textarea rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={tab === 'image' && region ? t('std.regionPromptHint') : t('std.promptHint')} data-testid="std-gen-prompt" />
                </label>
                {tab === 'image' && (
                  <div className="std-refs">
                    {versionRef && <label className="std-check"><input type="checkbox" checked={useVersion} onChange={(e) => setUseVersion(e.target.checked)} />{fmt(t('std.useVersion'), { v: versionRef.replace(/\.[a-z0-9]+$/, '') })}</label>}
                    {pick && (
                      <label className="std-check"><input type="checkbox" checked={usePick} onChange={(e) => setUsePick(e.target.checked)} />
                        {fmt(t('std.useRegion'), { n: (pick.comment && numberOf.get(pick.comment)) || 0 })}</label>
                    )}
                  </div>
                )}
                <p className="dsn-meta">{t(`std.target.${target}`)}</p>
                {note && <p className="dsn-error" role="alert">{note}</p>}
                <button type="submit" className="dsn-btn dsn-btn--block" disabled={!model || !prompt.trim() || busy} data-testid="std-gen-price">{changing ? t('std.repriceIt') : t('std.priceIt')}</button>
              </form>
            )}
            {g.assetSpent > 0 && <p className="dsn-meta">{fmt(t('std.spentHere'), { usd: usd(g.assetSpent) })}</p>}
            <p className="dsn-meta">{fmt(t('std.pricesAsOf'), { date: g.pricesAsOf })}</p>
          </>
        )}
      </div>
    </aside>
  );
}

function CostCard({ c, slug, vault, canRun, onChange, onDone }: { c: Card; slug: string; vault: string | null; canRun: boolean; onChange: () => void; onDone: () => void }) {
  const api = useApi();
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await api.ownerPost(`/studio/gen/${encodeURIComponent(c.id)}/run`, { asset: slug, shown: c.shown }); } catch (e) { setError((e as Error).message); } finally { setBusy(false); onDone(); }
  };
  const dismiss = async () => {
    setBusy(true);
    try { await api.ownerPost(`/studio/gen/${encodeURIComponent(c.id)}/dismiss`, { asset: slug }); } catch (e) { setError((e as Error).message); } finally { setBusy(false); onDone(); }
  };
  const p = c.price;
  return (
    <article className="std-cost" data-state={c.state} data-by={c.by} data-testid={`std-card-${c.id}`}>
      <div className="std-cost-head">
        <b>{c.by === 'agent' ? t('std.claudeSuggests') : t('std.yourRequest')}</b>
        <span className="dsn-chip">{c.model.label}</span>
      </div>
      {c.refs.length > 0 && (
        <div className="std-cost-refs">
          {c.refs.map((r) => <img key={r.ref} src={mediaUrl(vault, r.url)} alt={r.ref} title={r.ref} loading="lazy" />)}
        </div>
      )}
      <dl className="std-cost-rows">
        <dt>{t('std.unitPrice')}</dt><dd>{usd(p.unit)}{p.unitLabel ? ` ${p.unitLabel}` : ''}</dd>
        <dt>{t('std.quantity')}</dt><dd>{p.qtyLabel}</dd>
        <dt>{t('std.total')}</dt><dd><b>{usd(p.total)}</b></dd>
        <dt>{t('std.worstCase')}</dt><dd>{usd(p.worst)}</dd>
        {p.cheaper && <><dt>{t('std.cheaper')}</dt><dd>{p.cheaper.label} · {usd(p.cheaper.total)}</dd></>}
      </dl>
      <p className="dsn-meta" data-testid="std-cost-uploads">{c.uploads}</p>
      <details className="std-cost-prompt"><summary>{t('std.fullPrompt')}</summary><p>{c.prompt}</p></details>
      {c.invalid && <p className="dsn-error" role="alert">{c.invalid}</p>}
      {c.error && c.state !== 'failed' && <p className="dsn-error" role="alert">{c.error}</p>}
      {error && <p className="dsn-error" role="alert">{error}</p>}
      {/* The card's state in the server's words (C8): running, done with its result, failed with fal's answer. */}
      {(c.state === 'running' || c.state === 'done' || c.state === 'failed') && (
        <div className="std-cost-state" data-state={c.state} data-testid={`std-card-${c.state}`} role={c.state === 'failed' ? 'alert' : undefined}>
          <b>{c.copy.title}</b> <span>{c.copy.body}</span>
          {c.copy.buttons.some((b) => b.action === 'change') && (
            <div className="std-cost-btns"><button type="button" className="dsn-btn" onClick={onChange} data-testid="std-card-change">{c.copy.buttons.find((b) => b.action === 'change')!.label}</button></div>
          )}
        </div>
      )}
      {c.state === 'proposed' && (
        <div className="std-cost-btns">
          <button type="button" className="dsn-btn dsn-btn--primary" disabled={busy || !!c.invalid || !canRun} onClick={() => void run()} data-testid="std-card-run">{fmt(t('std.generateFor'), { usd: usd(p.total) })}</button>
          <button type="button" className="dsn-btn" disabled={busy} onClick={onChange}>{t('std.change')}</button>
          <button type="button" className="dsn-btn" disabled={busy} onClick={() => void dismiss()} data-testid="std-card-dismiss">{t('std.dismiss')}</button>
        </div>
      )}
      {c.state === 'proposed' && <p className="dsn-meta">{c.copy.body}</p>}
    </article>
  );
}
