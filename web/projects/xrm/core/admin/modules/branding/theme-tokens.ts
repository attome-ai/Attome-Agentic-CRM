import { contrast, lookOf } from '@attome/base';

export const COLOUR_TOKENS = ['primary', 'accent', 'surface', 'text', 'surface_dark', 'text_dark', 'success', 'warning', 'danger', 'info'] as const;
export type ColourToken = typeof COLOUR_TOKENS[number];

/** `attome_core::theme_tokens::ThemeTokens`: whatever a theme leaves out stays as the product has it. */
export interface ThemeTokens extends Partial<Record<ColourToken, string | null>> {
  font_latin?: string | null;
  font_arabic?: string | null;
  arabic_line_height?: number | null;
  radius_px?: number | null;
  density?: 'comfortable' | 'compact' | null;
  hide_vendor_name?: boolean | null;
  app_name?: string | null;
}

/** The variable each colour is given to the page as; `--dark-…` counts in the dark look. */
const VARIABLES: Record<ColourToken, string> = {
  primary: '--color-primary', accent: '--color-accent', surface: '--color-bg-alt', text: '--color-text-primary',
  surface_dark: '--dark-color-bg-alt', text_dark: '--dark-color-text-primary',
  success: '--color-success', warning: '--color-warning', danger: '--color-danger', info: '--color-info',
};

/** The product's own colours, for whatever a theme leaves out. */
const OWN = Object.fromEntries(COLOUR_TOKENS.map(token =>
  [token, lookOf(token.endsWith('_dark'))[VARIABLES[token].replace('--dark-', '--')]])) as Record<ColourToken, string>;

export const HEX = /^#[0-9a-f]{6}$/i;
/** The largest radius a theme may ask for, and the product's own. */
export const MAX_RADIUS = 24;
export const OWN_RADIUS = 8;

/** The colour a token shows: its own, for links the company's, else the product's. */
export function colourOf(tokens: ThemeTokens, token: ColourToken): string {
  return tokens[token] ?? (token === 'accent' ? tokens.primary : null) ?? OWN[token];
}

/** What a theme gives the page, as `attome_core::theme_tokens::to_css_variables` writes it. */
export function variablesOf(tokens: ThemeTokens): Record<string, string> {
  const colours = COLOUR_TOKENS.filter(token => tokens[token] || (token === 'accent' && tokens.primary)).map(token => [VARIABLES[token], colourOf(tokens, token)]);
  const radius = tokens.radius_px ?? null;
  return {
    ...Object.fromEntries(colours),
    ...(radius === null ? {} : { '--radius': `${radius}px`, '--radius-card': `${Math.min(radius + Math.floor(radius / 2), MAX_RADIUS)}px` }),
    ...(tokens.font_latin ? { '--brand-font-latin': `"${tokens.font_latin}"` } : {}),
    ...(tokens.font_arabic ? { '--brand-font-arabic': `"${tokens.font_arabic}"` } : {}),
  };
}

/** Only what a theme really sets, in one order: two themes that look the same are the same. */
export function trimmed(tokens: ThemeTokens): ThemeTokens {
  return Object.fromEntries(Object.entries(tokens).filter(([, value]) => value !== null && value !== undefined && value !== '' && value !== false)
    .sort(([a], [b]) => a.localeCompare(b))) as ThemeTokens;
}

/** The nearest shade of `colour` that can be read on `behind`. */
export function readable(colour: string, behind: string, needed: number): string {
  const end = contrast('#000000', behind) > contrast('#ffffff', behind) ? 0 : 255;
  const parts = [1, 3, 5].map(at => parseInt(colour.slice(at, at + 2), 16));
  const shades = Array.from({ length: 51 }, (_, step) =>
    `#${parts.map(part => Math.round(part + (end - part) * step / 50).toString(16).padStart(2, '0')).join('')}`);
  return shades.find(shade => contrast(shade, behind) >= needed) ?? shades[shades.length - 1];
}
