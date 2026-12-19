import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from '../api/client';
import { isMacPhoneSurface } from '../lib/phoneSurface';

type Theme = 'light' | 'dark' | 'system';
type ResolvedTheme = 'light' | 'dark';

interface ThemeContextValue {
  theme: Theme;
  resolved: ResolvedTheme;
  setTheme: (theme: Theme) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined') return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function resolveTheme(theme: Theme): ResolvedTheme {
  return theme === 'system' ? getSystemTheme() : theme;
}

/**
 * Paint the theme, and tell the phone what it is (owner 2026-12-12: a black strip under the
 * clock). WebKit draws the canvas, the form controls and the ^ v check pill above the keyboard
 * from the document's `color-scheme`, and the status bar from `theme-color`; index.html ships one
 * per system scheme for the first paint, and here BOTH follow the theme the app resolved (its own
 * pick may differ from the phone's), so neither falls back to the system's black or white.
 *
 * The keyboard's keys are NOT ours to colour: WebKit leaves the keyboard appearance at its
 * default, so the keys follow the iPhone's Light/Dark setting (measured 13 Dec, iOS 26.5; see
 * index.html). An app theme that differs from the iPhone's always gets the iPhone's keys.
 */
export function applyTheme(r: ResolvedTheme, doc: Document = document): void {
  const root = doc.documentElement;
  root.setAttribute('data-theme', r);
  root.style.colorScheme = r;
  doc.querySelector('meta[name="color-scheme"]')?.setAttribute('content', r);
  const bg = getComputedStyle(root).getPropertyValue('--color-bg').trim();
  if (bg) doc.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', bg));
}

/**
 * Where this surface keeps its theme pick. The phone has its OWN key (owner 2026-12-13: "Burada
 * uygulamanın teması neyse klavyenin teması da o olmalı"). Until 4 Dec the phone copied the
 * Mac's pick from the app-global file into `dreamcontext-theme`, so a Mac on Dark left the phone
 * pinned to Dark it never chose, and the iPhone's keys (which follow the iPhone's Light/Dark,
 * never the page: measured 13 Dec, iOS 26.5) came light under a dark app. The phone ignores that
 * old copy and starts on System: the app then follows the iPhone, and so do the keys.
 */
export const THEME_KEY = 'dreamcontext-theme';
export const PHONE_THEME_KEY = 'dreamcontext-phone-theme';

export function themeKey(phone: boolean): string {
  return phone ? PHONE_THEME_KEY : THEME_KEY;
}

/** True when a hand-picked theme differs from the iPhone's own Light/Dark: the keys then come in
 *  the iPhone's colour, not the app's, and the phone's Theme row says so. */
export function keysDifferFromTheme(theme: Theme, system: ResolvedTheme): boolean {
  return theme !== 'system' && theme !== system;
}

export { getSystemTheme };

/** The pick a surface opens on: its own stored pick, else System. */
export function initialTheme(storage: Pick<Storage, 'getItem'>, phone: boolean): Theme {
  const stored = storage.getItem(themeKey(phone));
  return stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'system';
}

export function ThemeProvider({ children, forced }: { children: ReactNode; /** An app's frame: its own theme, never the app-global file's, never written to it. */ forced?: Theme }) {
  const [theme, setThemeState] = useState<Theme>(() => {
    if (forced) return forced;
    return initialTheme(localStorage, isMacPhoneSurface());
  });

  const [resolved, setResolved] = useState<ResolvedTheme>(() => resolveTheme(theme));

  const setTheme = (newTheme: Theme) => {
    if (forced) return;
    setThemeState(newTheme);
    localStorage.setItem(themeKey(isMacPhoneSurface()), newTheme);
    // App-global too: the desktop app opens on a fresh port (an empty localStorage) every launch,
    // and dreamcontext App windows follow this file (src/server/routes/launcher.ts). The phone
    // keeps its own pick (the phone gate refuses this write: it is the Mac's setting).
    if (isMacPhoneSurface()) return;
    void api.post('/launcher/ui-settings', { theme: newTheme }).catch(() => { /* a server without it */ });
  };

  // Hydrate from the app-global file, only when it holds a theme (a fresh origin has none).
  useEffect(() => {
    // The phone keeps its own pick (its disc's Theme), so the Mac's file never overrides it.
    if (forced || isMacPhoneSurface()) return undefined;
    let live = true;
    api.get<{ theme?: unknown }>('/launcher/ui-settings').then((raw) => {
      const t = raw?.theme;
      if (live && (t === 'light' || t === 'dark' || t === 'system')) {
        setThemeState(t);
        localStorage.setItem(THEME_KEY, t);
      }
    }).catch(() => { /* offline or an older server */ });
    return () => { live = false; };
  }, [forced]);

  useEffect(() => {
    const r = resolveTheme(theme);
    setResolved(r);
    applyTheme(r);
  }, [theme]);

  useEffect(() => {
    if (theme !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => {
      const r = getSystemTheme();
      setResolved(r);
      applyTheme(r);
    };
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [theme]);

  return (
    <ThemeContext.Provider value={{ theme, resolved, setTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
}
