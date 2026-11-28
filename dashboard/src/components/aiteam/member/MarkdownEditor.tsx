import { useRef, useState, type KeyboardEvent } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { MarkdownPreview } from '../../core/MarkdownPreview';
import type { EditorControls } from './FieldSection';
import { applyMdTool, type MdTool } from './profileModel';

/**
 * The familiar markdown editor (plan uye-profil A, item 2): Write and Preview tabs, a small
 * toolbar, a monospace text, and a foot with Cancel and Save. ⌘S (Ctrl+S) saves, Esc cancels.
 */
export function MarkdownEditor({ value, onChange, disabled, ctl, label, rows = 16, section }: {
  value: string;
  onChange(next: string): void;
  disabled?: boolean;
  ctl: EditorControls;
  label: string;
  rows?: number;
  /** The section it saves (the Save button's `data-save`). */
  section?: string;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const area = useRef<HTMLTextAreaElement | null>(null);
  const tool = (k: MdTool) => {
    const el = area.current;
    if (!el || disabled) return;
    const r = applyMdTool(value, el.selectionStart, el.selectionEnd, k);
    onChange(r.text);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(r.start, r.end); });
  };
  const onKey = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); ctl.save(); return; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); ctl.cancel(); }
  };
  const TOOLS: Array<{ k: MdTool; glyph: string; name: string }> = [
    { k: 'h', glyph: 'H', name: t('memberProfile.md.heading') },
    { k: 'b', glyph: 'B', name: t('memberProfile.md.bold') },
    { k: 'i', glyph: 'I', name: t('memberProfile.md.italic') },
    { k: 'list', glyph: '•', name: t('memberProfile.md.list') },
    { k: 'code', glyph: '</>', name: t('memberProfile.md.code') },
  ];
  return (
    <div className="mpe" data-testid="md-editor" onKeyDown={onKey}>
      <div className="mpe-bar">
        <div className="mpe-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'write'} className={`mpe-tab${tab === 'write' ? ' is-on' : ''}`} onClick={() => setTab('write')}>{t('memberProfile.md.write')}</button>
          <button type="button" role="tab" aria-selected={tab === 'preview'} className={`mpe-tab${tab === 'preview' ? ' is-on' : ''}`} data-testid="md-preview-tab" onClick={() => setTab('preview')}>{t('memberProfile.md.preview')}</button>
        </div>
        {tab === 'write' && (
          <div className="mpe-tools">
            {TOOLS.map((x) => (
              <button key={x.k} type="button" className={`mpe-tool mpe-tool--${x.k}`} title={x.name} aria-label={x.name} disabled={disabled}
                onMouseDown={(e) => e.preventDefault()} onClick={() => tool(x.k)}>{x.glyph}</button>
            ))}
          </div>
        )}
      </div>
      {tab === 'write' ? (
        <textarea ref={area} className="mpe-area" rows={rows} spellCheck={false} aria-label={label} value={value} disabled={disabled} autoFocus
          data-testid="md-editor-input" onChange={(e) => onChange(e.target.value)} />
      ) : (
        <div className="mpe-preview mp-md"><MarkdownPreview content={value} /></div>
      )}
      <div className="mpe-foot">
        <span className="mpe-hint">{t('memberProfile.md.hint')}</span>
        <button type="button" className="mpe-btn" onClick={ctl.cancel} disabled={ctl.saving}>{t('agents.identity.cancel')}</button>
        <button type="button" className="mpe-btn mpe-btn--pri" onClick={ctl.save} disabled={!ctl.canSave} data-testid="md-editor-save" data-save={section}>
          {ctl.saving ? t('agents.identity.saving') : t('agents.identity.save')}
        </button>
      </div>
    </div>
  );
}
