import type { Mentioned } from '@attome/base/ui';
import { describe, expect, it } from 'vitest';

import { applyMark, newMentions, readNoteText, renderNoteText, titleOf } from './note-format';

const nameOf = (m: Mentioned) => ({ u1: 'Ana <Smith>', t1: 'Ops', r1: 'Najd Cooling' })[m.id] ?? 'Unknown person';

describe('the text of a note', () => {
  it('escapes markup before formatting the marks', () => {
    expect(renderNoteText('<img src=x onerror=alert(1)> **ok**', nameOf)).toBe('&lt;img src=x onerror=alert(1)&gt; <strong>ok</strong>');
  });

  it('formats bold, italic, code, lists, quotes and links', () => {
    const html = renderNoteText('Call _today_ about `PO-7`\n- first\n- second\n> quoted\nsee https://example.com/a.', nameOf);
    expect(html).toContain('<em>today</em>');
    expect(html).toContain('<code>PO-7</code>');
    expect(html).toContain('<ul><li>first</li><li>second</li></ul>');
    expect(html).toContain('<blockquote>quoted</blockquote>');
    expect(html).toContain('<a href="https://example.com/a" target="_blank" rel="noopener noreferrer">https://example.com/a</a>.');
    expect(renderNoteText('snake_case_name stays', nameOf)).toBe('snake_case_name stays');
    expect(renderNoteText(null, nameOf)).toBe('');
  });

  // regression: a saved note said "@user" and "@team" for whoever was named
  it('says whom it names; a record is a link to it', () => {
    expect(renderNoteText('Ask @[user:u1] or @[team:t1]', nameOf)).toBe('Ask <strong>@Ana &lt;Smith&gt;</strong> or <strong>@Ops</strong>');
    expect(renderNoteText('See @[record:account/r1]', nameOf)).toBe('See <a href="/xrm/entity/account/form?id=r1">@Najd Cooling</a>');
    expect(renderNoteText('@[role:x]', nameOf)).toBe('@[role:x]');
    expect(readNoteText('Ask @[user:u1] **now**', nameOf)).toBe('Ask @Ana <Smith> **now**');
  });

  it('takes its title from the first words', () => {
    expect(titleOf('\n- **Call** back tomorrow\nmore')).toBe('Call back tomorrow');
    expect(titleOf('@[user:u1] please check the price')).toBe('please check the price');
    expect(titleOf('a'.repeat(200))).toHaveLength(120);
    expect(titleOf('---')).toBe('');
  });

  it('tells only the people a change adds', () => {
    expect(newMentions('Hi @[user:u1]', 'Hi @[user:u1]!', nameOf)).toBe('');
    expect(newMentions('Hi @[user:u1]', 'Hi @[user:u1] and @[team:t1]', nameOf)).toBe('Hi @Ana <Smith> and @[team:t1]');
  });

  it('puts a mark around the selection or at the start of each line', () => {
    expect(applyMark('make this bold', 5, 9, 'bold')).toEqual({ text: 'make **this** bold', start: 7, end: 11 });
    expect(applyMark('one\ntwo', 1, 6, 'list').text).toBe('- one\n- two');
    expect(applyMark('- one', 0, 5, 'list').text).toBe('- one');
  });
});
