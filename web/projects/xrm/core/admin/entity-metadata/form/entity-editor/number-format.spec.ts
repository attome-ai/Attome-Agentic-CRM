import { describe, expect, it } from 'vitest';
import { renderFormat } from './number-format';

// Cross-language contract: these are the same cases attome-metadata's autovalue.rs
// asserts for `render_format`. The preview is presentation-only, but an admin
// who sees AVG-0001-26-08-07 here and gets something else on the record has
// been actively misled — so the two implementations are pinned to each other.
describe('renderFormat (mirror of autovalue.rs render_format)', () => {
  // 2026-08-07T13:04:05Z — the same instant the Rust tests use.
  const at = new Date(Date.UTC(2026, 7, 7, 13, 4, 5));

  it('renders the motivating example', () => {
    expect(renderFormat('AVG-{DDDD}-{YY-MM-DD}', 1, at)).toBe('AVG-0001-26-08-07');
  });

  it('pads the sequence to the token width and overflows rather than truncating', () => {
    expect(renderFormat('{DD}', 7, at)).toBe('07');
    expect(renderFormat('{####}', 42, at)).toBe('0042');
    expect(renderFormat('{SEQ:6}', 42, at)).toBe('000042');
    expect(renderFormat('{SEQ}', 42, at)).toBe('42');
    expect(renderFormat('{DDD}', 123456, at)).toBe('123456');
  });

  it('renders date pattern units and passes literals through', () => {
    expect(renderFormat('{YYYY}', 1, at)).toBe('2026');
    expect(renderFormat('{YYYY/MM/DD}', 1, at)).toBe('2026/08/07');
    // MM is month, mm is minute.
    expect(renderFormat('{HH:mm:ss}', 1, at)).toBe('13:04:05');
    expect(renderFormat('{MM}-{mm}', 1, at)).toBe('08-04');
  });

  it('keeps literal text, escaped braces, and an unterminated brace', () => {
    expect(renderFormat('INV', 1, at)).toBe('INV');
    expect(renderFormat('{{x}}', 1, at)).toBe('{x}');
    // A typo must not swallow the rest of the format.
    expect(renderFormat('A-{DDD', 1, at)).toBe('A-{DDD');
  });
});
