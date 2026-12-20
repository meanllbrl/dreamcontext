/**
 * Layers (plan studio-video C4, P3; criteria 17-20): the video's layer map as rows (Video, Text,
 * Image, Voice, Music, Sound effects), each clip at its time, a playhead on the video's clock. Mute
 * and Solo are heard at once (Live mix); with a map the code reads (`drives: true`), Hide and Keep
 * muted write that one field; a describing map says "Ask Claude to change". No map: its state.
 */
import { useState } from 'react';
import { useApi } from '../../../context/VaultContext';
import { useI18n } from '../../../context/I18nContext';
import { fmt } from '../designModel';
import { timeLabel } from './assetComments';
import { useStudioRefresh, type AssetState, type Layer, type LayerState } from './studioApi';
import { StateBlock } from './LibraryPage';
import type { MixState } from './liveMix';

export type RowKey = 'video' | 'text' | 'image' | 'voice' | 'music' | 'sfx';
export const ROWS: RowKey[] = ['video', 'text', 'image', 'voice', 'music', 'sfx'];

/** The row a layer sits on: its kind, an audio layer by its role (sound effects when it has none). */
export function rowOf(l: Pick<Layer, 'kind' | 'role'>): RowKey {
  if (l.kind !== 'audio') return l.kind;
  return l.role === 'voice' ? 'voice' : l.role === 'music' ? 'music' : 'sfx';
}

export function LayersView({ a, layers, now, duration, selected, onSelect, mix, setMix, onSeek, onAsk }: {
  a: AssetState; layers: LayerState; now: number; duration: number; selected: string | null; onSelect: (id: string | null) => void;
  mix: MixState; setMix: (m: MixState) => void; onSeek: (s: number) => void; onAsk: (line: string) => void;
}) {
  const api = useApi();
  const { t } = useI18n();
  const refresh = useStudioRefresh();
  const [error, setError] = useState<string | null>(null);
  const tl = layers.timeline;
  if (!tl) {
    return <div className="std-layers" data-testid={`std-layers-${layers.view}`}><StateBlock copy={layers.copy} onAction={() => onAsk(layers.view === 'no-map' ? 'Add a layer map (timeline.json) for this video that its Remotion code reads (drives: true), so Studio can show and change its layers.' : `${layers.copy.title}. ${layers.copy.body}`)} /></div>;
  }
  const total = tl.durationInFrames / tl.fps || duration || 1;
  const pct = (frames: number) => `${Math.min(100, Math.max(0, (frames / tl.fps / total) * 100))}%`;
  const sel = tl.layers.find((l) => l.id === selected) ?? null;
  const writable = layers.view === 'writable' && !a.phone;
  const toggleSet = (which: 'muted' | 'solo', id: string) => {
    const next = new Set(mix[which]);
    if (next.has(id)) next.delete(id); else next.add(id);
    setMix({ ...mix, [which]: next });
  };
  const write = async (l: Layer, field: 'hidden' | 'muted', value: boolean) => {
    setError(null);
    try { await api.ownerPost(`/studio/assets/${encodeURIComponent(a.slug)}/layers/${encodeURIComponent(l.id)}`, { field, value }); await refresh(); } catch (e) { setError((e as Error).message); }
  };
  return (
    <div className="std-layers" data-testid={`std-layers-${layers.view}`}>
      {tl.unmappedAudio && <p className="std-warn" data-testid="std-unmapped">{t('std.unmappedAudio')}</p>}
      {layers.view === 'read-only' && <p className="dsn-hint" data-testid="std-layers-readonly">{layers.copy.title}: {layers.copy.body}</p>}
      {error && <p className="dsn-error" role="alert">{error}</p>}
      <div className="std-layers-body">
        <div className="std-tracks" onClick={(e) => { if (e.target === e.currentTarget) onSelect(null); }}>
          <div className="std-playhead" style={{ left: `calc(var(--std-name) + (100% - var(--std-name)) * ${Math.min(1, now / total)})` }} aria-hidden />
          {ROWS.map((r) => {
            const inRow = tl.layers.filter((l) => rowOf(l) === r);
            return (
              <div key={r} className="std-track" data-row={r} data-testid={`std-track-${r}`}>
                <span className="std-track-name">{t(`std.row.${r}`)}</span>
                <div className="std-track-lane">
                  {inRow.map((l) => {
                    const off = l.hidden || (l.kind === 'audio' && (l.muted || mix.muted.has(l.id) || (mix.solo.size > 0 && !mix.solo.has(l.id))));
                    return (
                      <button key={l.id} type="button" className="std-clip" data-on={selected === l.id ? '' : undefined} data-off={off ? '' : undefined}
                        style={{ left: pct(l.from), width: pct(l.dur) }} title={`${l.name} · ${timeLabel(l.from / tl.fps)}-${timeLabel((l.from + l.dur) / tl.fps)}`}
                        onClick={() => { onSelect(l.id); onSeek(l.from / tl.fps); }} data-testid={`std-clip-${l.id}`}>
                        {l.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
        {sel && (
          <aside className="std-layer-panel" data-testid="std-layer-panel">
            <h4>{sel.name}</h4>
            <p className="dsn-meta">{t(`std.row.${rowOf(sel)}`)} · {timeLabel(sel.from / tl.fps, true)} to {timeLabel((sel.from + sel.dur) / tl.fps, true)}</p>
            {sel.src && <p className="dsn-meta" title={sel.src}>{sel.src}</p>}
            {sel.text && <p className="std-layer-text">{sel.text}</p>}
            {sel.gen && <p className="dsn-meta">{sel.gen}</p>}
            <div className="std-layer-btns">
              {sel.kind === 'audio' && <>
                <button type="button" className="dsn-btn" aria-pressed={mix.muted.has(sel.id)} data-on={mix.muted.has(sel.id) ? '' : undefined} onClick={() => toggleSet('muted', sel.id)} data-testid="std-mute">{t('std.mute')}</button>
                <button type="button" className="dsn-btn" aria-pressed={mix.solo.has(sel.id)} data-on={mix.solo.has(sel.id) ? '' : undefined} onClick={() => toggleSet('solo', sel.id)} data-testid="std-solo">{t('std.solo')}</button>
              </>}
              {writable
                ? (sel.kind === 'audio'
                  ? <button type="button" className="dsn-btn" aria-pressed={!!sel.muted} onClick={() => void write(sel, 'muted', !sel.muted)} data-testid="std-keep-muted">{sel.muted ? t('std.unmuteInVideo') : t('std.keepMuted')}</button>
                  : <button type="button" className="dsn-btn" aria-pressed={!!sel.hidden} onClick={() => void write(sel, 'hidden', !sel.hidden)} data-testid="std-hide">{sel.hidden ? t('std.show') : t('std.hide')}</button>)
                : <button type="button" className="dsn-btn" onClick={() => onAsk(fmt(t('std.askChangeLayer'), { layer: sel.name }))} data-testid="std-ask-change">{t('std.askChange')}</button>}
            </div>
            {writable && <p className="dsn-hint">{t('std.writeNeedsRender')}</p>}
          </aside>
        )}
      </div>
    </div>
  );
}
