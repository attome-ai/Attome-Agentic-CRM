import { describe, expect, it } from 'vitest';
import { changeValue, changeWord, editorOf } from './changes';

describe('what changed in a definition', () => {
  it('is said in a word', () => {
    expect(['add', 'remove', 'replace', 'move', 'copy'].map(changeWord)).toEqual(['added', 'removed', 'changed', 'moved', 'changed']);
  });

  it('shows the start of what was written', () => {
    expect(changeValue({ op: 'replace', path: '/name', value: 'Contact' })).toBe('Contact');
    expect(changeValue({ op: 'add', path: '/sections/0', value: { label: 'Main' } })).toBe('{"label":"Main"}');
    expect(changeValue({ op: 'remove', path: '/name' })).toBe('');
    expect(changeValue({ op: 'add', path: '/text', value: 'x'.repeat(500) })).toHaveLength(161);
  });

  it('leads to the page that edits it, where there is one', () => {
    expect(editorOf('option_set', 's1')).toBe('/xrm/model/option-sets?id=s1');
    expect(editorOf('navigation', 'a1')).toBe('/xrm/admin/apps/a1/design');
    expect(editorOf('entity', 'e1')).toBeNull();
  });
});
