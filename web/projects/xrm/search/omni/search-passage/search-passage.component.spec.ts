import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { beforeEach, describe, expect, it } from 'vitest';
import { SearchPassage } from '../search.service';
import { SearchPassageComponent, passagePieces, passageSource } from './search-passage.component';

describe('passagePieces', () => {
  const pieces = (text: string, ...marks: [number, number][]) =>
    passagePieces({ text, marks: marks.map(([start, length]) => ({ start, length })) })
      .map((piece) => (piece.found ? `[${piece.text}]` : piece.text))
      .join('');

  it('cuts a text at its marks and loses nothing of it', () => {
    expect(pieces('The roof leaked again', [4, 4], [9, 6])).toBe('The [roof] [leaked] again');
    expect(pieces('roof', [0, 4])).toBe('[roof]');
    expect(pieces('Nothing marked')).toBe('Nothing marked');
    expect(passagePieces({ text: 'As a model gets it' })).toEqual([{ text: 'As a model gets it', found: false }]);
  });

  it('counts as the server does, in UTF-16 units', () => {
    expect(pieces('🙂 roof السقف', [3, 4], [8, 5])).toBe('🙂 [roof] [السقف]');
  });
});

describe('passageSource', () => {
  it('says what a passage is from', () => {
    const from = (source_entity?: string, source_kind?: string, page?: number) =>
      passageSource({ text: '', source_entity, source_kind, page })?.replace('omniSearch.source.', '') ?? null;
    expect(from('note')).toBe('note');
    expect(from('note_reply')).toBe('reply');
    expect(from('communication', 'email')).toBe('email');
    expect(from('communication', 'call')).toBe('call');
    expect(from('communication', 'whatsapp')).toBe('message');
    expect(from('activity', 'phone_call')).toBe('call');
    expect(from('activity', 'visit')).toBe('visit');
    expect(from('activity', 'something new')).toBe('activity');
    expect(from(undefined, undefined, 3)).toBe('page');
    expect(from()).toBeNull();
  });
});

describe('SearchPassageComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [SearchPassageComponent],
      providers: [
        {
          provide: LangService,
          useValue: {
            translate: (key: string, params?: { page?: number }) => (params?.page ? `${key} ${params.page}` : key),
            intlLocale: () => 'en-US',
          },
        },
      ],
    });
  });

  function show(passage: SearchPassage): HTMLElement {
    const fixture = TestBed.createComponent(SearchPassageComponent);
    fixture.componentRef.setInput('passage', passage);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const read = (el: Element | null) => el?.textContent?.replace(/\s+/g, ' ').trim();

  it('shows an email with its date, and the words that were typed', () => {
    const el = show({
      text: 'Roof — The roof leaked.',
      marks: [{ start: 0, length: 4 }, { start: 11, length: 4 }],
      source_entity: 'communication',
      source_kind: 'email',
      written_at: '2026-03-12T12:00:00Z',
    });
    expect(read(el.querySelector('bdi'))).toBe('omniSearch.source.email · Mar 12, 2026');
    expect(Array.from(el.querySelectorAll('mark')).map((mark) => mark.textContent)).toEqual(['Roof', 'roof']);
    expect(read(el)).toBe('omniSearch.source.email · Mar 12, 2026 Roof — The roof leaked.');
  });

  it('names the page of a file, and nothing for a field of the record', () => {
    const file = show({ text: 'Exempt payee', page: 2 });
    expect(read(file)).toBe('omniSearch.source.page 2 Exempt payee');
    const field = show({ text: 'Zebra scanners', field: 'description' });
    expect(field.querySelector('bdi')).toBeNull();
    expect(read(field)).toBe('Zebra scanners');
  });

  it('follows the direction of the text, not of the interface', () => {
    const el = show({ text: 'تسرب السقف مرة أخرى' });
    expect(el.getAttribute('dir')).toBe('auto');
  });

  it('shows what somebody wrote as text, never as markup', () => {
    const el = show({ text: '<img src=x onerror=alert(1)> roof', marks: [{ start: 29, length: 4 }] });
    expect(el.querySelector('img')).toBeNull();
    expect(read(el)).toBe('<img src=x onerror=alert(1)> roof');
    expect(el.querySelector('mark')?.textContent).toBe('roof');
  });
});
