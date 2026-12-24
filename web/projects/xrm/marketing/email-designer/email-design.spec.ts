import { applyCommand } from '@attome/xrm/canvas';
import { describe, expect, it } from 'vitest';

import {
  type Email, type EmailBlock, type EmailNode, type Reader, UNSUBSCRIBE, checkEmail, contrastWithWhite, fits, fromDoc, isReady, linkOk, newPart, piecesOf, readDesign, toDoc,
} from './email-design';
import { STARTERS, starterBlocks } from './email-starters';

const DYNAMIC: EmailBlock = { type: 'dynamic', id: 'gift', variants: [{ id: 'big', condition: 'city = "Riyadh"', blocks: [{ type: 'text', text: 'For Riyadh' }] }], default: [{ type: 'text', text: 'For all' }] };
const BLOCKS: EmailBlock[] = [
  { type: 'heading', text: 'Hello {{ full_name }}', level: 2 },
  { type: 'image', src: 'https://pictures.example/a.png', alt: 'A sofa', width: 200 },
  { type: 'image', src: 'https://pictures.example/b.png', alt: 'A bed', href: 'https://shop.example' },
  { type: 'columns', columns: [[{ type: 'text', text: 'Left' }], [{ type: 'button', label: 'Go', href: 'https://shop.example' }]] },
  DYNAMIC,
  { type: 'divider' },
  { type: 'spacer', height: 12 },
  { type: 'button', label: 'Stop', href: UNSUBSCRIBE, plain: true },
];
const email = (blocks: EmailBlock[], more: Partial<Email> = {}): Email => ({
  name: 'Spring', subject: 'New sofas', language: 'en', design: { blocks, dir: 'ltr', width: 600, primary_colour: '#1a56db' }, ...more,
});
const KNOWN = new Map<string, Reader[]>([['full_name', ['contact']], ['company_name', ['lead']], ['city', ['contact', 'lead']]]);
const found = (blocks: EmailBlock[], more: Partial<Email> = {}, known: typeof KNOWN | null = KNOWN) => checkEmail(toDoc(email(blocks, more)), known).map(({ key }) => key);
const STOP: EmailBlock = { type: 'button', label: 'Stop', href: UNSUBSCRIBE, plain: true };

describe('an email design (E2-T1)', () => {
  it('comes back just as it was read', () => {
    expect(fromDoc(toDoc(email(BLOCKS)))).toEqual(email(BLOCKS));
  });

  it('reads from right to left in Arabic, and falls back to what the server uses', () => {
    const { root } = toDoc({ name: 'A', subject: '', language: 'ar', design: { blocks: [], width: 5000, primary_colour: 'red' } });
    expect(root.props).toEqual({ name: 'A', subject: '', language: 'ar', width: 800, colour: '#1a56db' });
    expect(fromDoc({ root }).design).toEqual({ blocks: [], dir: 'rtl', width: 800, primary_colour: '#1a56db' });
  });

  it('keeps a picture as wide as the email while nobody makes it smaller', () => {
    const [node] = toDoc(email([{ type: 'image', src: 'https://a.example/a.png', alt: 'A' }])).root.children!;
    expect(node.props).toMatchObject({ full: true });
    expect(fromDoc({ root: { type: 'email', children: [node] } }).design.blocks[0]).not.toHaveProperty('width');
    // As wide as the room it has is the same as full.
    expect(toDoc(email([{ type: 'image', src: 'https://a.example/a.png', alt: 'A', width: 552 }])).root.children![0].props).toMatchObject({ full: true });
  });

  it('says when a saved design cannot be read', () => {
    expect(readDesign('{"blocks":[]}')).toEqual({ blocks: [] });
    expect(readDesign(null)).toEqual({ blocks: [] });
    expect(readDesign('not json')).toBeNull();
    expect(readDesign('{"rows":[]}')).toBeNull();
  });

  it('lets columns stand in the email only, and a part in the email or a column', () => {
    const [columns, column, text] = (['columns', 'column', 'text'] as const).map(type => newPart(type));
    const root: EmailNode = { type: 'email' };
    expect([fits(columns, root), fits(columns, column), fits(column, columns), fits(column, root), fits(text, root), fits(text, column), fits(text, columns)])
      .toEqual([true, false, true, false, true, true, false]);
  });

  it('takes a text apart at the values in it', () => {
    expect(piecesOf('Dear {{ full_name }}, from {{city|upper}}')).toEqual([
      { text: 'Dear ' }, { text: '{{ full_name }}', value: 'full_name' }, { text: ', from ' }, { text: '{{city|upper}}', value: 'city' },
    ]);
    expect(piecesOf('Plain')).toEqual([{ text: 'Plain' }]);
    expect(piecesOf('')).toEqual([]);
  });

  it('knows which addresses the server takes', () => {
    expect(['https://a.example', 'http://a.example', 'mailto:a@b.example', 'tel:+966500000000', UNSUBSCRIBE].map(linkOk)).toEqual([true, true, true, true, true]);
    expect(['www.a.example', 'javascript:alert(1)', 'https://', 'data:text/html,x'].map(linkOk)).toEqual([false, false, false, false]);
  });

  it('measures how well white words can be read', () => {
    expect(contrastWithWhite('#000000')).toBeCloseTo(21, 1);
    expect(contrastWithWhite('#ffffff')).toBeCloseTo(1, 1);
  });
});

describe('what is left to do in an email', () => {
  it('finds nothing in one that is finished', () => {
    expect(found(BLOCKS.filter(block => block.type !== 'heading'))).toEqual([]);
    expect(isReady(email(BLOCKS))).toBe(true);
  });

  it('needs a subject, and something in it', () => {
    expect(found([], { subject: ' ' })).toEqual(['noSubject', 'nothing']);
    expect(isReady(email([], { subject: 'Hello' }))).toBe(false);
  });

  // regression: the subject goes out as it is written, so a value in it would reach the reader as `{{ full_name }}`.
  it('says that a value in the subject is not filled in', () => {
    const [check] = checkEmail(toDoc(email([STOP], { subject: 'Hi {{ full_name }}' })), KNOWN);
    expect(check).toEqual({ key: 'valueInSubject', level: 'warning', path: null, value: '{{ full_name }}' });
  });

  it('finds what the server would refuse', () => {
    expect(found([{ type: 'image', src: '', alt: '' }, { type: 'button', label: '', href: '' }, { type: 'button', label: 'Go', href: 'shop.example' }, STOP]))
      .toEqual(['noPicture', 'noAlt', 'noLabel', 'noLink', 'badLink']);
    expect(isReady(email([{ type: 'button', label: 'Go', href: 'javascript:alert(1)' }]))).toBe(false);
  });

  // regression: one unknown value stopped a whole send, message by message.
  it('knows which values are about whom', () => {
    const text = (value: string): EmailBlock => ({ type: 'text', text: `{{ ${value} }}` });
    const checks = checkEmail(toDoc(email([text('full_name'), text('company_name'), text('city'), text('nickname'), text('created_at'), text('unsubscribe_url')])), KNOWN);
    expect(checks.map(({ key, level, value, path }) => [key, level, value, path])).toEqual([
      ['contactOnly', 'warning', 'full_name', '/root/children/0'], ['leadOnly', 'warning', 'company_name', '/root/children/1'], ['unknownValue', 'error', 'nickname', '/root/children/3'],
    ]);
    // Without the fields of the two types nothing can be said about values.
    expect(found([text('nickname'), STOP], {}, null)).toEqual([]);
  });

  it('asks for a way to unsubscribe, also inside columns', () => {
    expect(found([{ type: 'text', text: 'Hi' }])).toEqual(['noUnsubscribe']);
    expect(found([{ type: 'columns', columns: [[{ type: 'text', text: 'Hi' }], [STOP]] }])).toEqual([]);
  });

  it('says when white words cannot be read on the colour, while a button is filled with it', () => {
    const design = (blocks: EmailBlock[]) => ({ design: { blocks, primary_colour: '#fde047' } });
    const go: EmailBlock = { type: 'button', label: 'Go', href: 'https://a.example' };
    expect(found([], design([go, STOP]))).toEqual(['paleColour']);
    expect(found([], design([{ type: 'text', text: 'Hi' }, STOP]))).toEqual([]);
  });
});

describe('the ready designs', () => {
  it.each(STARTERS)('%s only waits for where its buttons lead', starter => {
    const blocks = starterBlocks(starter, key => key);
    expect([...new Set(found(blocks))]).toEqual(['noLink']);
    // No value of the reader stands in them: they suit contacts and leads alike.
    expect(JSON.stringify(blocks).replaceAll(UNSUBSCRIBE, '')).not.toContain('{{');
  });

  it('can be changed like any other email', () => {
    const doc = toDoc(email(starterBlocks('newsletter', key => key)));
    const at = doc.root.children!.findIndex(({ type }) => type === 'columns');
    const changed = applyCommand(doc, { op: 'add', path: `/root/children/${at}/children/2`, value: newPart('column') }) as typeof doc;
    expect(fromDoc(changed).design.blocks[at]).toMatchObject({ type: 'columns', columns: { length: 3 } });
  });
});
