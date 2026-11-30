/**
 * Design mode presets (D8): the starter themes, frames and atoms `design init` places, so an agent
 * never starts a design board from scratch. Token-only on the standard vocabulary: every colour,
 * radius, space, type style and motion value is a `var(--token)`, so a theme change restyles them
 * all. Interactive atoms declare their states (D20) with the selector pair on their root element
 * (`.x:hover, [data-dc-state~=hover] > .x`), use motion tokens only and carry a UX note.
 *
 * A project overrides a preset by upserting a master of the same name (`design master`).
 */

import type { DesignLevel, DesignMaster, DesignTheme } from './design.js';

/** The standard token vocabulary (presets and the skill). */
export const STANDARD_TOKENS = [
  'primary', 'on-primary', 'primary-soft', 'bg', 'surface', 'surface-2', 'text', 'text-muted', 'line', 'line-strong',
  'success', 'warning', 'danger', 'info',
  'radius-s', 'radius-m', 'radius-l',
  'space-1', 'space-2', 'space-3', 'space-4', 'space-5', 'space-6', 'space-7', 'space-8',
  'shadow-1', 'shadow-2',
  'font-body', 'font-display', 'text-h1', 'text-h2', 'text-h3', 'text-body', 'text-small', 'text-label',
  'dur-instant', 'dur-fast', 'dur-base', 'dur-slow', 'ease-standard', 'ease-emphasized', 'ease-exit', 'ease-linear',
  'press-scale', 'press-depth',
] as const;

export const PRESET_LIGHT: Record<string, string> = {
  primary: '#4f46e5',
  'on-primary': '#ffffff',
  'primary-soft': '#eef2ff',
  bg: '#f7f7f9',
  surface: '#ffffff',
  'surface-2': '#f1f2f5',
  text: '#16181d',
  'text-muted': '#5d6472',
  line: '#e3e5ea',
  'line-strong': '#c9cdd6',
  success: '#16a34a',
  warning: '#d97706',
  danger: '#dc2626',
  info: '#2563eb',
  'radius-s': '6px',
  'radius-m': '10px',
  'radius-l': '16px',
  'space-1': '4px',
  'space-2': '8px',
  'space-3': '12px',
  'space-4': '16px',
  'space-5': '20px',
  'space-6': '24px',
  'space-7': '32px',
  'space-8': '48px',
  'shadow-1': '0 1px 2px rgba(16,24,40,.06), 0 1px 3px rgba(16,24,40,.08)',
  'shadow-2': '0 8px 24px rgba(16,24,40,.12), 0 2px 6px rgba(16,24,40,.08)',
  'font-body': 'Inter, system-ui, sans-serif',
  'font-display': 'Plus Jakarta Sans, Inter, system-ui, sans-serif',
  'text-h1': '800 28px/1.2 Plus Jakarta Sans, Inter, system-ui, sans-serif',
  'text-h2': '700 20px/1.3 Plus Jakarta Sans, Inter, system-ui, sans-serif',
  'text-h3': '600 16px/1.35 Inter, system-ui, sans-serif',
  'text-body': '400 14px/1.5 Inter, system-ui, sans-serif',
  'text-small': '400 12px/1.4 Inter, system-ui, sans-serif',
  'text-label': '600 12px/1.2 Inter, system-ui, sans-serif',
  'dur-instant': '60ms',
  'dur-fast': '120ms',
  'dur-base': '200ms',
  'dur-slow': '700ms',
  'ease-standard': 'cubic-bezier(.2,0,0,1)',
  'ease-emphasized': 'cubic-bezier(.3,0,0,1.25)',
  'ease-exit': 'cubic-bezier(.4,0,1,1)',
  'ease-linear': 'linear',
  'press-scale': '0.97',
  'press-depth': '2px',
};

/** The dark preset: only what differs from light (it `extends` light). */
export const PRESET_DARK: Record<string, string> = {
  primary: '#818cf8',
  'on-primary': '#0f1020',
  'primary-soft': '#25264a',
  bg: '#0f1115',
  surface: '#171a21',
  'surface-2': '#1f232c',
  text: '#eceef3',
  'text-muted': '#9aa2b1',
  line: '#2a2f3a',
  'line-strong': '#3a4150',
  success: '#22c55e',
  warning: '#f59e0b',
  danger: '#f87171',
  info: '#60a5fa',
  'shadow-1': '0 1px 2px rgba(0,0,0,.5)',
  'shadow-2': '0 10px 30px rgba(0,0,0,.55)',
};

export function presetTheme(scheme: 'light' | 'dark'): DesignTheme {
  return scheme === 'light'
    ? { name: 'light', scheme: 'light', default: true, tokens: { ...PRESET_LIGHT } }
    : { name: 'dark', scheme: 'dark', extends: 'light', tokens: { ...PRESET_DARK } };
}

/** Every standard key of a scheme (dark = light + its overrides): the fill source for theme files. */
export function presetTokens(scheme: 'light' | 'dark'): Record<string, string> {
  return scheme === 'light' ? { ...PRESET_LIGHT } : { ...PRESET_LIGHT, ...PRESET_DARK };
}

/** The shared CSS on the default theme card: text-style classes on the tokens. */
export const PRESET_SHARED_CSS = [
  '.h1{font:var(--text-h1);margin:0}',
  '.h2{font:var(--text-h2);margin:0}',
  '.h3{font:var(--text-h3);margin:0}',
  '.small{font:var(--text-small)}',
  '.label{font:var(--text-label)}',
  '.muted{color:var(--text-muted)}',
  'button,input,select{font:inherit;color:inherit}',
].join('\n');

export interface PresetMaster {
  master: DesignMaster;
  html: string;
}

const m = (name: string, level: DesignLevel, html: string, meta: Omit<DesignMaster, 'name' | 'level'> = {}): PresetMaster => ({
  master: { name, level, ...meta },
  html: html.trim(),
});

const PRESS_UX = 'Press: scales to press-scale in dur-fast with ease-standard and springs back on release; hover lifts the fill slightly; focus shows a 3px primary-soft ring. Disabled stays flat, no hover. Loading keeps the width, swaps the label for a spinner and ignores taps.';

// ─── frames ───────────────────────────────────────────────────────────────

const FRAMES: PresetMaster[] = [
  m('frame-desktop', 'frame', `
<style>
.fr-desk{display:flex;flex-direction:column;height:100%;background:var(--bg);color:var(--text)}
.fr-desk__bar{height:32px;flex:none;display:flex;align-items:center;gap:var(--space-2);padding:0 var(--space-3);background:var(--surface-2);border-bottom:1px solid var(--line)}
.fr-desk__bar i{width:11px;height:11px;border-radius:50%;background:var(--line-strong)}
.fr-desk__bar span{margin-left:var(--space-3);font:var(--text-label);color:var(--text-muted)}
.fr-desk__body{flex:1;min-height:0;position:relative;overflow:hidden}
</style>
<div class="fr-desk"><div class="fr-desk__bar"><i></i><i></i><i></i><span>{{title}}</span></div><div class="fr-desk__body"><dc-slot></dc-slot></div></div>`,
  { size: [1440, 900], props: { title: 'App' } }),
  m('frame-browser', 'frame', `
<style>
.fr-web{display:flex;flex-direction:column;height:100%;background:var(--bg);color:var(--text)}
.fr-web__bar{height:44px;flex:none;display:flex;align-items:center;gap:var(--space-3);padding:0 var(--space-4);background:var(--surface-2);border-bottom:1px solid var(--line)}
.fr-web__dots{display:flex;gap:6px}.fr-web__dots i{width:11px;height:11px;border-radius:50%;background:var(--line-strong)}
.fr-web__url{flex:1;height:28px;border-radius:var(--radius-m);background:var(--surface);border:1px solid var(--line);display:flex;align-items:center;padding:0 var(--space-3);font:var(--text-small);color:var(--text-muted)}
.fr-web__body{flex:1;min-height:0;position:relative;overflow:hidden}
</style>
<div class="fr-web"><div class="fr-web__bar"><div class="fr-web__dots"><i></i><i></i><i></i></div><div class="fr-web__url">{{url}}</div></div><div class="fr-web__body"><dc-slot></dc-slot></div></div>`,
  { size: [1440, 900], props: { url: 'app.example.com' } }),
  m('frame-phone', 'frame', `
<style>
.fr-ph{display:flex;flex-direction:column;height:100%;background:var(--bg);color:var(--text)}
.fr-ph__status{height:44px;flex:none;display:flex;align-items:center;justify-content:space-between;padding:0 var(--space-6);font:var(--text-label)}
.fr-ph__status b{font-weight:700}.fr-ph__icons{display:flex;gap:5px;align-items:center}.fr-ph__icons i{width:16px;height:9px;border-radius:2px;background:var(--text)}
.fr-ph__body{flex:1;min-height:0;position:relative;overflow:hidden}
.fr-ph__home{height:28px;flex:none;display:flex;align-items:center;justify-content:center}.fr-ph__home i{width:134px;height:5px;border-radius:3px;background:var(--text)}
</style>
<div class="fr-ph"><div class="fr-ph__status"><b>{{time}}</b><span class="fr-ph__icons"><i></i><i></i></span></div><div class="fr-ph__body"><dc-slot></dc-slot></div><div class="fr-ph__home"><i></i></div></div>`,
  { size: [390, 844], props: { time: '9:41' } }),
  m('frame-tablet', 'frame', `
<style>
.fr-tab{display:flex;flex-direction:column;height:100%;background:var(--bg);color:var(--text)}
.fr-tab__status{height:28px;flex:none;display:flex;align-items:center;justify-content:space-between;padding:0 var(--space-5);font:var(--text-label)}
.fr-tab__body{flex:1;min-height:0;position:relative;overflow:hidden}
</style>
<div class="fr-tab"><div class="fr-tab__status"><b>{{time}}</b><span>100%</span></div><div class="fr-tab__body"><dc-slot></dc-slot></div></div>`,
  { size: [834, 1194], props: { time: '9:41' } }),
];

// ─── atoms ────────────────────────────────────────────────────────────────

const ATOMS: PresetMaster[] = [
  m('button', 'atom', `
<style>
.dc-btn{display:inline-flex;align-items:center;justify-content:center;gap:var(--space-2);height:40px;padding:0 var(--space-4);border-radius:var(--radius-m);border:1px solid transparent;font:var(--text-label);font-size:14px;cursor:pointer;white-space:nowrap;position:relative;transition:transform var(--dur-fast) var(--ease-standard),background-color var(--dur-fast) var(--ease-standard),box-shadow var(--dur-fast) var(--ease-standard)}
.dc-btn--primary{background:var(--primary);color:var(--on-primary)}
.dc-btn--secondary{background:var(--surface);color:var(--text);border-color:var(--line-strong)}
.dc-btn--ghost{background:transparent;color:var(--primary)}
.dc-btn--danger{background:var(--danger);color:var(--on-primary)}
.dc-btn:hover,[data-dc-state~=hover] > .dc-btn{filter:brightness(1.06)}
.dc-btn--ghost:hover,[data-dc-state~=hover] > .dc-btn--ghost{background:var(--primary-soft)}
.dc-btn:active,[data-dc-state~=pressed] > .dc-btn{transform:scale(var(--press-scale))}
.dc-btn:focus-visible,[data-dc-state~=focus] > .dc-btn{outline:none;box-shadow:0 0 0 3px var(--primary-soft)}
.dc-btn:disabled,[data-dc-state~=disabled] > .dc-btn{opacity:.45;cursor:not-allowed;transform:none;filter:none}
[data-dc-state~=loading] > .dc-btn{color:transparent;pointer-events:none}
[data-dc-state~=loading] > .dc-btn::after{content:"";position:absolute;width:16px;height:16px;border-radius:50%;border:2px solid var(--on-primary);border-right-color:transparent;animation:dc-spin var(--dur-slow) var(--ease-linear) infinite}
@keyframes dc-spin{to{transform:rotate(360deg)}}
</style>
<button class="dc-btn dc-btn--{{tone}}" type="button">{{label}}</button>`, {
    props: { label: 'Kaydet', tone: 'primary' },
    variants: { primary: { tone: 'primary' }, secondary: { tone: 'secondary' }, ghost: { tone: 'ghost' }, danger: { tone: 'danger' } },
    states: ['default', 'hover', 'pressed', 'focus', 'disabled', 'loading'],
    ux: PRESS_UX,
  }),
  m('icon-button', 'atom', `
<style>
.dc-ib{width:40px;height:40px;display:inline-flex;align-items:center;justify-content:center;border-radius:var(--radius-m);border:1px solid var(--line);background:var(--surface);color:var(--text);font:var(--text-h3);cursor:pointer;transition:transform var(--dur-fast) var(--ease-standard),background-color var(--dur-fast) var(--ease-standard)}
.dc-ib:hover,[data-dc-state~=hover] > .dc-ib{background:var(--surface-2)}
.dc-ib:active,[data-dc-state~=pressed] > .dc-ib{transform:scale(var(--press-scale))}
.dc-ib:focus-visible,[data-dc-state~=focus] > .dc-ib{outline:none;box-shadow:0 0 0 3px var(--primary-soft)}
.dc-ib:disabled,[data-dc-state~=disabled] > .dc-ib{opacity:.45;cursor:not-allowed}
</style>
<button class="dc-ib" type="button" aria-label="{{label}}">{{icon}}</button>`, {
    props: { icon: '+', label: 'Ekle' },
    states: ['default', 'hover', 'pressed', 'focus', 'disabled'],
    ux: 'Press: scales to press-scale in dur-fast; hover tints with surface-2. Always has an aria label.',
  }),
  m('chip', 'atom', `
<style>
.dc-chip{display:inline-flex;align-items:center;gap:var(--space-1);height:28px;padding:0 var(--space-3);border-radius:999px;border:1px solid var(--line-strong);background:var(--surface);color:var(--text);font:var(--text-label);cursor:pointer;transition:background-color var(--dur-fast) var(--ease-standard),transform var(--dur-fast) var(--ease-standard)}
.dc-chip:hover,[data-dc-state~=hover] > .dc-chip{background:var(--surface-2)}
.dc-chip:active,[data-dc-state~=pressed] > .dc-chip{transform:scale(var(--press-scale))}
[data-dc-state~=selected] > .dc-chip{background:var(--primary-soft);border-color:var(--primary);color:var(--primary)}
.dc-chip:disabled,[data-dc-state~=disabled] > .dc-chip{opacity:.45}
</style>
<button class="dc-chip" type="button">{{label}}</button>`, {
    props: { label: 'Bu hafta' },
    states: ['default', 'hover', 'pressed', 'selected', 'disabled'],
    ux: 'Toggles on tap: selected fills with primary-soft in dur-fast. Press scales to press-scale.',
  }),
  m('badge', 'atom', `
<style>
.dc-badge{display:inline-flex;align-items:center;height:22px;padding:0 var(--space-2);border-radius:999px;font:var(--text-label);font-size:11px;background:var(--surface-2);color:var(--text-muted)}
.dc-badge--success{background:var(--success);color:var(--on-primary)}
.dc-badge--warning{background:var(--warning);color:var(--on-primary)}
.dc-badge--danger{background:var(--danger);color:var(--on-primary)}
.dc-badge--info{background:var(--info);color:var(--on-primary)}
</style>
<span class="dc-badge dc-badge--{{tone}}">{{label}}</span>`, {
    props: { label: 'Yeni', tone: 'neutral' },
    variants: { neutral: { tone: 'neutral' }, success: { tone: 'success' }, warning: { tone: 'warning' }, danger: { tone: 'danger' }, info: { tone: 'info' } },
  }),
  m('input', 'atom', `
<style>
.dc-in{display:flex;flex-direction:column;gap:var(--space-1);width:260px}
.dc-in label{font:var(--text-label);color:var(--text-muted)}
.dc-in input{height:40px;padding:0 var(--space-3);border-radius:var(--radius-m);border:1px solid var(--line-strong);background:var(--surface);color:var(--text);outline:none;transition:border-color var(--dur-fast) var(--ease-standard),box-shadow var(--dur-fast) var(--ease-standard)}
.dc-in input:hover,[data-dc-state~=hover] > .dc-in input{border-color:var(--text-muted)}
.dc-in input:focus,[data-dc-state~=focus] > .dc-in input{border-color:var(--primary);box-shadow:0 0 0 3px var(--primary-soft)}
[data-dc-state~=error] > .dc-in input{border-color:var(--danger)}
[data-dc-state~=error] > .dc-in small{color:var(--danger)}
[data-dc-state~=disabled] > .dc-in input{opacity:.5}
.dc-in small{font:var(--text-small);color:var(--text-muted)}
</style>
<div class="dc-in"><label>{{label}}</label><input placeholder="{{placeholder}}" value="{{value}}"><small>{{hint}}</small></div>`, {
    props: { label: 'Öğrenci adı', placeholder: 'Ad Soyad', value: '', hint: '' },
    states: ['default', 'hover', 'focus', 'error', 'disabled'],
    ux: 'Focus draws a primary ring in dur-fast; an error turns the border and the hint danger and stays until the value changes.',
  }),
  m('select', 'atom', `
<style>
.dc-sel{display:inline-flex;align-items:center;justify-content:space-between;gap:var(--space-3);min-width:200px;height:40px;padding:0 var(--space-3);border-radius:var(--radius-m);border:1px solid var(--line-strong);background:var(--surface);color:var(--text);cursor:pointer;transition:border-color var(--dur-fast) var(--ease-standard)}
.dc-sel:hover,[data-dc-state~=hover] > .dc-sel{border-color:var(--text-muted)}
.dc-sel:focus-visible,[data-dc-state~=focus] > .dc-sel{outline:none;border-color:var(--primary);box-shadow:0 0 0 3px var(--primary-soft)}
.dc-sel i{font-style:normal;color:var(--text-muted)}
</style>
<button class="dc-sel" type="button"><span>{{value}}</span><i>▾</i></button>`, {
    props: { value: 'Tüm öğretmenler' },
    states: ['default', 'hover', 'focus'],
    ux: 'Opens its list on tap; the chevron stays put. Focus draws the primary ring.',
  }),
  m('checkbox', 'atom', `
<style>
.dc-cb{display:inline-flex;align-items:center;gap:var(--space-2);font:var(--text-body);cursor:pointer}
.dc-cb i{width:18px;height:18px;border-radius:var(--radius-s);border:1.5px solid var(--line-strong);background:var(--surface);display:inline-flex;align-items:center;justify-content:center;color:var(--on-primary);font-style:normal;font-size:12px;transition:background-color var(--dur-fast) var(--ease-standard),border-color var(--dur-fast) var(--ease-standard)}
.dc-cb:hover i,[data-dc-state~=hover] > .dc-cb i{border-color:var(--primary)}
[data-dc-state~=selected] > .dc-cb i{background:var(--primary);border-color:var(--primary)}
[data-dc-state~=disabled] > .dc-cb{opacity:.45}
</style>
<label class="dc-cb"><i>✓</i><span>{{label}}</span></label>`, {
    props: { label: 'Haftalık tekrar' },
    states: ['default', 'hover', 'selected', 'disabled'],
    ux: 'Checks on tap: fills with primary in dur-fast.',
  }),
  m('toggle', 'atom', `
<style>
.dc-tg{display:inline-flex;align-items:center;gap:var(--space-2);font:var(--text-body);cursor:pointer}
.dc-tg i{width:40px;height:24px;border-radius:999px;background:var(--line-strong);position:relative;transition:background-color var(--dur-base) var(--ease-standard)}
.dc-tg i::after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:var(--surface);box-shadow:var(--shadow-1);transition:transform var(--dur-base) var(--ease-emphasized)}
[data-dc-state~=selected] > .dc-tg i{background:var(--primary)}
[data-dc-state~=selected] > .dc-tg i::after{transform:translateX(16px)}
[data-dc-state~=disabled] > .dc-tg{opacity:.45}
</style>
<label class="dc-tg"><i></i><span>{{label}}</span></label>`, {
    props: { label: 'Bildirimler' },
    states: ['default', 'selected', 'disabled'],
    ux: 'The knob slides in dur-base with ease-emphasized (a small overshoot); the track fills with primary.',
  }),
  m('segmented', 'atom', `
<style>
.dc-seg{display:inline-flex;padding:3px;gap:2px;border-radius:var(--radius-m);background:var(--surface-2);border:1px solid var(--line)}
.dc-seg span{padding:0 var(--space-3);height:30px;display:inline-flex;align-items:center;border-radius:calc(var(--radius-m) - 3px);font:var(--text-label);color:var(--text-muted);cursor:pointer;transition:background-color var(--dur-fast) var(--ease-standard),color var(--dur-fast) var(--ease-standard)}
.dc-seg span:first-child{background:var(--surface);color:var(--text);box-shadow:var(--shadow-1)}
.dc-seg:hover span:not(:first-child),[data-dc-state~=hover] > .dc-seg span:not(:first-child){color:var(--text)}
.dc-seg:active,[data-dc-state~=pressed] > .dc-seg{transform:scale(var(--press-scale))}
</style>
<div class="dc-seg"><span>{{a}}</span><span>{{b}}</span><span>{{c}}</span></div>`, {
    props: { a: 'Gün', b: 'Hafta', c: 'Liste' },
    states: ['default', 'hover', 'pressed'],
    ux: 'The selected segment is a raised surface; switching moves it in dur-fast. The first segment shows as selected.',
  }),
  m('avatar', 'atom', `
<style>
.dc-av{width:36px;height:36px;border-radius:50%;background:var(--primary-soft);color:var(--primary);display:inline-flex;align-items:center;justify-content:center;font:var(--text-label);font-size:13px}
</style>
<span class="dc-av">{{initials}}</span>`, { props: { initials: 'AY' } }),
  m('card', 'component', `
<style>
.dc-card{width:320px;padding:var(--space-4);border-radius:var(--radius-l);background:var(--surface);border:1px solid var(--line);box-shadow:var(--shadow-1);display:flex;flex-direction:column;gap:var(--space-2)}
.dc-card h3{font:var(--text-h3);margin:0}
.dc-card p{font:var(--text-body);color:var(--text-muted);margin:0}
</style>
<div class="dc-card"><h3>{{title}}</h3><p>{{body}}</p><dc-slot></dc-slot></div>`, { props: { title: 'Kart başlığı', body: 'Kısa bir açıklama.' } }),
  m('list-row', 'atom', `
<style>
.dc-row{display:flex;align-items:center;gap:var(--space-3);width:340px;padding:var(--space-3) var(--space-4);background:var(--surface);border-bottom:1px solid var(--line);cursor:pointer;transition:background-color var(--dur-fast) var(--ease-standard)}
.dc-row:hover,[data-dc-state~=hover] > .dc-row{background:var(--surface-2)}
[data-dc-state~=selected] > .dc-row{background:var(--primary-soft)}
.dc-row b{font:var(--text-h3);display:block}.dc-row small{font:var(--text-small);color:var(--text-muted)}
.dc-row i{margin-left:auto;font-style:normal;color:var(--text-muted)}
</style>
<div class="dc-row"><div><b>{{title}}</b><small>{{meta}}</small></div><i>›</i></div>`, {
    props: { title: 'Ayşe Yılmaz', meta: 'Matematik · 14:00' },
    states: ['default', 'hover', 'selected'],
    ux: 'The whole row is the tap target; hover tints it with surface-2 in dur-fast.',
  }),
  m('dialog', 'component', `
<style>
.dc-dlg{width:440px;border-radius:var(--radius-l);background:var(--surface);box-shadow:var(--shadow-2);border:1px solid var(--line);overflow:hidden}
.dc-dlg header{padding:var(--space-4) var(--space-5);border-bottom:1px solid var(--line);font:var(--text-h2)}
.dc-dlg section{padding:var(--space-5)}
</style>
<div class="dc-dlg"><header>{{title}}</header><section><dc-slot></dc-slot></section></div>`, { props: { title: 'Ders ekle' } }),
  m('sheet', 'component', `
<style>
.dc-sheet{width:390px;border-radius:var(--radius-l) var(--radius-l) 0 0;background:var(--surface);box-shadow:var(--shadow-2);padding:var(--space-2) var(--space-5) var(--space-6)}
.dc-sheet__grab{width:40px;height:4px;border-radius:2px;background:var(--line-strong);margin:0 auto var(--space-4)}
.dc-sheet h3{font:var(--text-h2);margin:0 0 var(--space-3)}
</style>
<div class="dc-sheet"><div class="dc-sheet__grab"></div><h3>{{title}}</h3><dc-slot></dc-slot></div>`, { props: { title: 'Seçenekler' } }),
  m('toast', 'atom', `
<style>
.dc-toast{display:inline-flex;align-items:center;gap:var(--space-3);padding:var(--space-3) var(--space-4);border-radius:var(--radius-m);background:var(--text);color:var(--bg);font:var(--text-body);box-shadow:var(--shadow-2)}
.dc-toast b{color:var(--primary-soft);font:var(--text-label)}
</style>
<div class="dc-toast"><span>{{message}}</span><b>{{action}}</b></div>`, { props: { message: 'Ders kaydedildi', action: 'Geri al' } }),
  m('empty-state', 'component', `
<style>
.dc-empty{width:320px;padding:var(--space-7) var(--space-5);display:flex;flex-direction:column;align-items:center;gap:var(--space-2);text-align:center;border:1px dashed var(--line-strong);border-radius:var(--radius-l);background:var(--surface)}
.dc-empty b{font:var(--text-h3)}.dc-empty p{margin:0;font:var(--text-body);color:var(--text-muted)}
</style>
<div class="dc-empty"><b>{{title}}</b><p>{{body}}</p><dc-slot></dc-slot></div>`, { props: { title: 'Henüz ders yok', body: 'İlk dersini ekleyerek başla.' } }),
];

export const PRESET_FRAMES = FRAMES;
export const PRESET_ATOMS = ATOMS;

/** Section titles by language (`design init --lang`). */
export const SECTION_TITLES: Record<'en' | 'tr', Record<'theme' | 'atoms' | 'frames' | 'components' | 'screens', string>> = {
  en: { theme: 'Theme', atoms: 'Atoms', frames: 'Frames', components: 'Components', screens: 'Screens' },
  tr: { theme: 'Tema', atoms: 'Atomlar', frames: 'Çerçeveler', components: 'Bileşenler', screens: 'Ekranlar' },
};

/** The "how this board works" note `design init` places beside the theme. */
export function howItWorksNote(lang: 'en' | 'tr'): { title: string; markdown: string } {
  if (lang === 'tr') {
    return {
      title: 'Bu tasarım panosu nasıl çalışır',
      markdown: [
        '- **Tema** kartları renkleri, yazıları ve hareket sürelerini tutar. Koyu tema açık temanın kopyasıdır, yalnız farklı olanı değiştirir.',
        '- **Ana bileşen** (Master) bir kez yazılır; tahtadaki her **kopya** (Instance) onu çağırır. Ana bileşen düzelince her kopya düzelir.',
        '- Ekranlar yalnız kopyalardan kurulur. Düzeltmeyi ajana söyle ya da karta yorum bırak: ajan doğru seviyede (tema, ana bileşen, kopya) düzeltir.',
        '- Bir kartın basış hissini görmek için karta tıkla, sonra üstüne gel ya da bas.',
      ].join('\n'),
    };
  }
  return {
    title: 'How this design board works',
    markdown: [
      '- **Theme** cards hold colours, type and motion timings. The dark theme copies the light one and overrides only what differs.',
      '- A **master** is written once; every **instance** on the board calls it. Fix the master and every instance changes.',
      '- Screens are built from instances only. Tell the agent what to change, or leave a comment on a card: it fixes it at the right level (theme, master, instance).',
      '- To feel a press, click a card, then hover or press it.',
    ].join('\n'),
  };
}
