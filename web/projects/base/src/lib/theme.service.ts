import { inject, Injectable, PLATFORM_ID, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { DOCUMENT } from '@angular/common';
import { ATTOME_CONFIG } from './config';

export interface ColorScheme {
  bg:           string;
  bgAlt:        string;
  /** A table's heading row, a locked field: one step off `bgAlt`. */
  surfaceMuted: string;
  textPrimary:  string;
  textSecondary:string;
  primary:      string;
  primaryHover: string;
  border:       string;
  /** The line between two rows of one card, lighter than `border`. */
  line:         string;
  accent:       string;
  accentHover:  string;
  shadow:       string;
  /** What dims the page behind a dialog. */
  overlay:      string;
  rangeThumb:   string;
  rangeTrack:   string;
  /** Text/icon colour on an `accent` fill — white in light, near-black in dark (the dark accent is light). */
  onAccent:     string;
  /** A selected row, a chosen filter. Mixed from the accent, so a brand's own accent carries over. */
  accentSoft:   string;
  /** The four states, each readable as text on `bg`, `bgAlt` and its own soft background. */
  danger:       string;
  dangerSoft:   string;
  success:      string;
  successSoft:  string;
  warning:      string;
  warningSoft:  string;
  info:         string;
  infoSoft:     string;
}

export interface ColorPalette {
  name:  string;
  light: ColorScheme;
  dark:  ColorScheme;
}

export type ThemeMode = 'light' | 'dark' | 'auto';

/** Runtime check for the one string union this service persists (NGB-F13). */
export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'auto';
}

/**
 * The token set this service publishes as `--color-*` on `<html>`. OD-7
 * deleted the palette *API* (seven selectable palettes, `setPalette`,
 * `nextPalette`, `getAvailablePalettes`, `currentPalette$`) — it had zero
 * consumers outside this file — so one scheme pair remains.
 */
const SCHEME: ColorPalette = {
  name: 'Default Purple',
  light: {
    bg: '#f5f6fb', bgAlt: '#ffffff', surfaceMuted: '#f9fafd', textPrimary: '#0d1117', textSecondary: '#5b6170',
    border: '#dde1ef', line: '#e9ecf5', shadow: 'rgba(13,17,23,0.10)', overlay: 'rgba(13,17,23,0.45)',
    // Hover shades are mixed from the colour itself, so a brand's own colour gets a matching one.
    primary: '#6d28d9', primaryHover: 'color-mix(in srgb, var(--color-primary) 82%, #000000)',
    accent: '#6d28d9', accentHover: 'color-mix(in srgb, var(--color-accent) 82%, #000000)', onAccent: '#ffffff',
    accentSoft: 'color-mix(in srgb, var(--color-accent) 10%, #ffffff)',
    rangeTrack: '#dde1ef', rangeThumb: 'var(--color-accent)',
    danger: '#b91c1c', dangerSoft: '#fdecec', success: '#166534', successSoft: '#e6f6ec',
    warning: '#8a3f0b', warningSoft: '#fdf2da', info: '#1d4ed8', infoSoft: '#e8effd',
  },
  dark: {
    bg: '#0d0f1e', bgAlt: '#141728', surfaceMuted: '#181c30', textPrimary: '#e8eaf6', textSecondary: '#a1a6c8',
    border: '#2e3150', line: '#242844', shadow: 'rgba(0,0,0,0.5)', overlay: 'rgba(0,0,0,0.6)',
    primary: '#a78bfa', primaryHover: 'color-mix(in srgb, var(--color-primary) 66%, #ffffff)',
    accent: '#a78bfa', accentHover: 'color-mix(in srgb, var(--color-accent) 66%, #ffffff)', onAccent: '#0d0f1e',
    accentSoft: 'color-mix(in srgb, var(--color-accent) 16%, #141728)',
    rangeTrack: '#2e3150', rangeThumb: 'var(--color-accent)',
    danger: '#fca5a5', dangerSoft: '#3b1a25', success: '#86efac', successSoft: '#15311f',
    warning: '#fcd34d', warningSoft: '#38290e', info: '#a5c1ff', infoSoft: '#1c2b50',
  },
};

/** The CSS variable each colour is published as. */
const VARIABLES: Record<keyof ColorScheme, string> = {
  bg: '--color-bg', bgAlt: '--color-bg-alt', surfaceMuted: '--color-surface-muted', textPrimary: '--color-text-primary', textSecondary: '--color-text-secondary',
  primary: '--color-primary', primaryHover: '--color-primary-hover', border: '--color-border', line: '--color-line',
  shadow: '--color-card-shadow', overlay: '--color-overlay',
  accent: '--color-accent', accentHover: '--color-accent-hover', onAccent: '--color-on-accent', accentSoft: '--color-accent-soft',
  rangeTrack: '--range-track-color', rangeThumb: '--range-thumb-color',
  danger: '--color-danger', dangerSoft: '--color-danger-soft', success: '--color-success', successSoft: '--color-success-soft',
  warning: '--color-warning', warningSoft: '--color-warning-soft', info: '--color-info', infoSoft: '--color-info-soft',
};

/** How light a colour is, 0 to 1 (WCAG's relative luminance of `#rrggbb`). */
function luminance(colour: string): number {
  const [red, green, blue] = [1, 3, 5].map(at => {
    const share = parseInt(colour.slice(at, at + 2), 16) / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** How well two colours stand apart, 1 to 21 (WCAG 2.2); small text needs 4.5. */
export function contrast(one: string, other: string): number {
  const [dark, light] = [luminance(one), luminance(other)].sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
}

/**
 * Every variable of the light or the dark look with a brand's values laid
 * over it (B13-T8), as `/api/v1/branding/*` sends them: `--color-*` for the
 * light look, `--dark-color-*` for the dark one, corners and fonts for both.
 * The dark look shows the company's own colours a shade lighter, and the
 * words on a button are white or dark, whichever can be read.
 */
export function lookOf(dark: boolean, brand: Record<string, string> = {}): Record<string, string> {
  const colours = SCHEME[dark ? 'dark' : 'light'];
  const look = Object.fromEntries(Object.entries(VARIABLES).map(([name, variable]) => [variable, colours[name as keyof ColorScheme]]));
  for (const [name, value] of Object.entries(brand)) {
    if (name.startsWith('--dark-')) {
      if (dark) look[`--${name.slice(7)}`] = value;
    } else if (!dark || !name.startsWith('--color-')) look[name] = value;
    else if (name === '--color-primary' || name === '--color-accent') look[name] = `color-mix(in oklab, ${value} 55%, #ffffff)`;
  }
  const accent = brand['--color-accent'];
  if (accent && !dark && contrast('#ffffff', accent) < 4.5) look['--color-on-accent'] = SCHEME.light.textPrimary;
  return look;
}

/**
 * NGB-4.1 — the theme is one reactivity model: signals for state (`mode()`,
 * `isDark()`); the deprecated Observable/getter accessors were deleted
 * (D-790). `isDark()` is what a template or an `effect` should read: reading it
 * is what makes an effect re-run, which the old `void this.theme.isDarkMode$;`
 * in the login page did not do (NGB-F15).
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly doc        = inject(DOCUMENT);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly config     = inject(ATTOME_CONFIG);

  // Per-portal localStorage key — portals never overwrite each other
  private readonly keys = {
    mode: `${this.config.portalKey ?? 'attome'}-theme-mode`,
  };

  private readonly modeSignal   = signal<ThemeMode>('auto');
  private readonly isDarkSignal = signal(false);
  /** B13-T8: the deployment's published brand, by CSS variable. */
  private brand: Record<string, string> = {};
  /** The variables on the page now. */
  private applied: readonly string[] = [];

  readonly mode   = this.modeSignal.asReadonly();
  readonly isDark = this.isDarkSignal.asReadonly();

  constructor() {
    if (!isPlatformBrowser(this.platformId)) return;
    this.load();
    this.watchSystemScheme();
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  setMode(mode: ThemeMode): void {
    this.modeSignal.set(mode);
    this.save(this.keys.mode, mode);
    this.apply();
  }

  cycleMode(): void {
    const modes: ThemeMode[] = ['light', 'dark', 'auto'];
    const next = (modes.indexOf(this.modeSignal()) + 1) % modes.length;
    this.setMode(modes[next]);
  }

  /**
   * B13-T8: the published brand (`/api/v1/branding/*`'s `variables`), see
   * `lookOf`. A variable a newer brand no longer sets is removed.
   */
  setBrand(variables: Record<string, string> | null): void {
    this.brand = Object.fromEntries(Object.entries(variables ?? {}).filter(([name, value]) => isBrandVariable(name, value)));
    if (isPlatformBrowser(this.platformId)) this.apply();
  }

  /** Back to the OS preference. The palette reset went with the palette API (OD-7). */
  resetTheme(): void { this.setMode('auto'); }

  // ── Private ────────────────────────────────────────────────────────────────

  private load(): void {
    // NGB-F13: with site data blocked (Safari private browsing, a
    // cookie-blocking extension, an embedded webview) the first
    // `localStorage.getItem` throws `SecurityError`; unguarded it escaped the
    // service constructor and took the whole shell down with it. A blocked
    // store is a missing preference, not a fatal condition — the same posture
    // `LangService` already takes for its own storage read.
    const m = this.read(this.keys.mode);
    // NGB-F13/F20: the stored mode was cast to `ThemeMode` unchecked, so any
    // other string (a hand-edited key, a portal's older format) reached
    // `apply()` and fell through the system-scheme branch as if it were
    // `auto`. Validate it instead of casting.
    this.modeSignal.set(isThemeMode(m) ? m : 'auto');
    this.apply();
  }

  /** A storage read that cannot fail the caller — `null` when blocked. */
  private read(key: string): string | null {
    try { return localStorage.getItem(key); } catch { return null; }
  }

  private watchSystemScheme(): void {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    mq.addEventListener('change', () => {
      if (this.modeSignal() === 'auto') this.apply();
    });
  }

  private apply(): void {
    const mode = this.modeSignal();
    const isDark =
      mode === 'dark' ? true :
      mode === 'light' ? false :
      (window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false);

    this.isDarkSignal.set(isDark);

    const root = this.doc.documentElement;
    const look = lookOf(isDark, this.brand);
    for (const name of this.applied) if (!(name in look)) root.style.removeProperty(name);
    for (const [name, value] of Object.entries(look)) root.style.setProperty(name, value);
    this.applied = Object.keys(look);

    // The browser's own parts (date pickers, lists, scroll bars) follow too.
    root.style.colorScheme = isDark ? 'dark' : 'light';

    if (isDark) {
      if (!root.classList.replace('light', 'dark')) root.classList.add('dark');
    } else {
      if (!root.classList.replace('dark', 'light')) root.classList.add('light');
    }
  }

  private save(key: string, value: string): void {
    try { localStorage.setItem(key, value); } catch { /* SSR / private browsing */ }
  }
}

/** The brand variables `setBrand` accepts, each with the value shape the server sends. */
export function isBrandVariable(name: string, value: string): boolean {
  if (/^--(dark-)?color-[a-z-]+$/.test(name)) return /^#[0-9a-fA-F]{6}$/.test(value);
  if (name === '--radius' || name === '--radius-card') return /^\d{1,2}px$/.test(value);
  if (name === '--brand-font-latin' || name === '--brand-font-arabic') return /^"[\p{L}\p{N} -]{1,64}"$/u.test(value);
  if (name === '--brand-arabic-line-height') return /^[12](\.\d+)?$/.test(value);
  return false;
}
