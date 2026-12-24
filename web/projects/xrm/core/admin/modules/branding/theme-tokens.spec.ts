import { contrast } from '@attome/base';
import { describe, expect, it } from 'vitest';

import { colourOf, readable, trimmed, variablesOf } from './theme-tokens';

describe('theme tokens', () => {
  it('gives buttons and links the company colour until they have their own', () => {
    expect([colourOf({}, 'accent'), colourOf({}, 'surface_dark')]).toEqual(['#6d28d9', '#141728']);
    expect(colourOf({ primary: '#0b4f6c' }, 'accent')).toBe('#0b4f6c');
    expect(variablesOf({ primary: '#0b4f6c' })).toEqual({ '--color-primary': '#0b4f6c', '--color-accent': '#0b4f6c' });
    expect(variablesOf({ primary: '#0b4f6c', accent: '#112233' })['--color-accent']).toBe('#112233');
  });

  it('writes the dark look, corners and fonts as the server does', () => {
    expect(variablesOf({ text_dark: '#eeeeee', radius_px: 20, font_latin: 'Inter' }))
      .toEqual({ '--dark-color-text-primary': '#eeeeee', '--radius': '20px', '--radius-card': '24px', '--brand-font-latin': '"Inter"' });
    expect(variablesOf({ radius_px: 0 })).toEqual({ '--radius': '0px', '--radius-card': '0px' });
  });

  it('keeps only what a theme sets, in one order', () => {
    expect(JSON.stringify(trimmed({ text: '#111111', app_name: '', hide_vendor_name: false, accent: null, radius_px: 0 }))).toBe('{"radius_px":0,"text":"#111111"}');
  });

  it('finds the nearest shade that can be read', () => {
    const darker = readable('#f5c518', '#ffffff', 4.5);
    expect(contrast(darker, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(darker, '#ffffff')).toBeLessThan(5);
    const lighter = readable('#333333', '#141728', 4.5);
    expect(contrast(lighter, '#141728')).toBeGreaterThanOrEqual(4.5);
    expect(readable('#111111', '#ffffff', 4.5)).toBe('#111111');
  });
});
