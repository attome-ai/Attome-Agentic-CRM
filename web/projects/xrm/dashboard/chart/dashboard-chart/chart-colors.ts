import type { ChartOption } from '../registry/chart-registry';

/** How many parts of a chart have a colour of their own. */
const COLORS = 8;

/** Whatever a chart does not tell apart: the server's "Other", and every part after the eighth. */
export const REST_COLOR = 'var(--chart-rest)';

/**
 * The colour of a chart's part at `index`. The colours and their order
 * (`--chart-1` … `--chart-8` in the shared stylesheet) are checked for
 * colour-blind readers against the light and the dark card, so a chart takes
 * them in this order and never starts over: two parts in one colour would
 * read as the same thing.
 */
export function chartColor(index: number): string {
  return index < COLORS ? `var(--chart-${index + 1})` : REST_COLOR;
}

/** The text that can be read on a part's own colour. */
export function inkOn(color: string): string {
  return color === chartColor(0) || color === chartColor(5) ? 'var(--chart-ink-strong)' : 'var(--chart-ink)';
}

const TOKEN = /^var\((--[\w-]+)\)$/;

/**
 * An option with every `var(--x)` replaced by the colour it stands for now.
 * ECharts mixes and lightens colours itself, so it needs them written out.
 * The records behind a value (`bucket`) pass through untouched.
 */
export function withColors(option: ChartOption, read: (token: string) => string): ChartOption {
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') {
      const token = TOKEN.exec(value)?.[1];
      return (token && read(token)) || value;
    }
    if (Array.isArray(value)) return value.map(walk);
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, key === 'bucket' ? part : walk(part)]));
  };
  return walk(option) as ChartOption;
}
