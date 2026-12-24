import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { beforeEach, describe, expect, it } from 'vitest';

import { CanvasComponent, CanvasNode, flatten, moveCommand } from './canvas.component';
import { CommandStack } from './command-stack';
import { EditCommand, applyCommand, inverseOf } from './commands';

const DOC = {
  page_type: 'custom',
  root: {
    id: 'main', type: 'container', children: [
      { id: 'a', type: 'text', props: { text_en: 'A' } },
      { id: 'b', type: 'text', props: { text_en: 'B', size: 2 } },
      { id: 'box', type: 'container', children: [{ id: 'c', type: 'text', props: { text_en: 'C' } }] },
    ],
  },
};

const canvasUnchanged = (canvas: CanvasComponent) => !canvas.stack().dirty();
const ids = (doc: unknown) => flatten(doc, '/root', 'children').map(p => p.node['id']);

describe('edit commands (Y14-T1)', () => {
  it('every command undoes back to where it started', () => {
    const commands: EditCommand[] = [
      { op: 'add', path: '/root/children/-', value: { id: 'd', type: 'text' } },
      { op: 'remove', path: '/root/children/0' },
      { op: 'set', path: '/root/children/1/props/text_en', value: 'Bee' },
      { op: 'set', path: '/root/children/1/props/new_prop', value: true },
      { op: 'move', from: '/root/children/0', to: '/root/children/1/children/0' },
      { op: 'move', from: '/root/children/2', to: '/root/children/0' },
    ];
    for (const c of commands) {
      const after = applyCommand(DOC, c);
      expect(applyCommand(after, inverseOf(DOC, c))).toEqual(DOC);
    }
    expect(DOC.root.children).toHaveLength(3);
  });

  // regression: every letter typed copied the whole document, so every part of a page was drawn, and its records read, again.
  it('leaves what it does not touch as the same object', () => {
    const [text, , box] = DOC.root.children;
    const typed = applyCommand(DOC, { op: 'set', path: '/root/children/1/props/text_en', value: 'Bee' });
    expect(typed.root.children[1]).not.toBe(DOC.root.children[1]);
    expect(typed.root.children[0]).toBe(text);
    expect(typed.root.children[2]).toBe(box);
    const moved = applyCommand(DOC, { op: 'move', from: '/root/children/0', to: '/root/children/1/children/0' });
    expect(moved.root.children[1].children?.[0]).toBe(text);
    expect(box.children).toHaveLength(1);
  });
});

describe('moveCommand (Y14-T1)', () => {
  it('names the destination as it reads after the removal', () => {
    // Into a later sibling container: the container moves up by one.
    expect(moveCommand('/root/children/0', '/root/children', 0, '/root/children/2/children', 1))
      .toEqual({ op: 'move', from: '/root/children/0', to: '/root/children/1/children/1' });
    // Down within the same list.
    expect(moveCommand('/root/children/0', '/root/children', 0, '/root/children', 2))
      .toEqual({ op: 'move', from: '/root/children/0', to: '/root/children/1' });
    // Into an earlier container: nothing shifts.
    expect(moveCommand('/root/children/2/children/0', '/root/children/2/children', 0, '/root/children', 0))
      .toEqual({ op: 'move', from: '/root/children/2/children/0', to: '/root/children/0' });
  });
});

describe('CommandStack (Y14-T1)', () => {
  it('records what to send, including undos as their inverses', () => {
    const stack = new CommandStack(DOC);
    expect(stack.exec({ op: 'remove', path: '/root/children/0' })).toBe(true);
    expect(stack.exec({ op: 'remove', path: '/root/children/9' })).toBe(false);
    stack.undo();
    expect(stack.doc()).toEqual(DOC);
    stack.redo();
    expect(ids(stack.doc())).toEqual(['main', 'b', 'box', 'c']);
    const sent = stack.takeUnsaved();
    expect(sent.map(c => c.op)).toEqual(['remove', 'add', 'remove']);
    expect(stack.dirty()).toBe(false);
    expect(stack.canUndo()).toBe(true);
  });

  it('takes a typed word back in one step', () => {
    const stack = new CommandStack(DOC);
    const type = (value: string) => stack.exec({ op: 'set', path: '/root/children/0/props/text_en', value }, true);
    type('H'); type('Hi');
    expect(stack.pending()).toEqual([{ op: 'set', path: '/root/children/0/props/text_en', value: 'Hi' }]);
    type('Hi!');
    stack.undo();
    expect(stack.doc().root.children[0].props?.text_en).toBe('Hi');
    stack.undo();
    expect(stack.doc()).toEqual(DOC);
  });

  it('takes back together what was changed together', () => {
    const stack = new CommandStack(DOC);
    expect(stack.exec([{ op: 'set', path: '/page_type', value: 'record' }, { op: 'set', path: '/entity', value: 't1' }])).toBe(true);
    expect(stack.pending()).toHaveLength(2);
    stack.undo();
    expect(stack.doc()).toEqual(DOC);
    stack.redo();
    expect(stack.doc()).toMatchObject({ page_type: 'record', entity: 't1' });
    // One of them does not apply: none does.
    expect(stack.exec([{ op: 'set', path: '/page_type', value: 'custom' }, { op: 'remove', path: '/no_such' }])).toBe(false);
    expect(stack.doc()).toMatchObject({ page_type: 'record' });
  });

  // regression: a save that failed took the changes with it.
  it('counts only what the server took as saved', () => {
    const stack = new CommandStack(DOC);
    stack.exec({ op: 'remove', path: '/root/children/0' });
    const sent = stack.pending().length;
    expect(stack.dirty()).toBe(true);
    // Changed while the save was under way.
    stack.exec({ op: 'remove', path: '/root/children/0' });
    stack.saved(sent);
    expect(stack.pending()).toHaveLength(1);
    expect(stack.dirty()).toBe(true);
  });
});

describe('CanvasComponent (Y14-T1)', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [CanvasComponent],
      providers: [{ provide: LangService, useValue: { translate: (k: string) => k } }],
    });
  });

  function render() {
    const fixture = TestBed.createComponent(CanvasComponent);
    fixture.componentRef.setInput('doc', DOC);
    fixture.detectChanges();
    TestBed.flushEffects();
    fixture.detectChanges();
    return fixture;
  }

  const node = (root: HTMLElement, path: string) => root.querySelector(`[data-path="${path}"]`) as HTMLElement;
  const key = (root: HTMLElement, k: string, init: KeyboardEventInit = {}) =>
    (root.querySelector('[data-testid="canvas-tree"]') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...init }));

  it('selects with a click and the keyboard', () => {
    const fixture = render();
    const root: HTMLElement = fixture.nativeElement;
    node(root, '/root/children/1').click();
    fixture.detectChanges();
    expect(node(root, '/root/children/1').getAttribute('aria-selected')).toBe('true');
    expect(node(root, '/root/children/1').querySelector('[data-testid="canvas-tools"]')).not.toBeNull();
    key(root, 'ArrowDown');
    fixture.detectChanges();
    expect(fixture.componentInstance.selected()).toEqual(['/root/children/2']);
    node(root, '/root/children/0').dispatchEvent(new MouseEvent('click', { ctrlKey: true, bubbles: true }));
    expect(fixture.componentInstance.selected()).toEqual(['/root/children/2', '/root/children/0']);
    // The background is no part of its own.
    node(root, '/root').click();
    expect(fixture.componentInstance.selected()).toEqual([]);
  });

  it('moves by drag and drop and by the keyboard', () => {
    const fixture = render();
    const root: HTMLElement = fixture.nativeElement;
    // Drop "a" into the container "box".
    node(root, '/root/children/0').dispatchEvent(new Event('dragstart'));
    node(root, '/root/children/2').dispatchEvent(new Event('drop', { cancelable: true }));
    fixture.detectChanges();
    expect(ids(fixture.componentInstance.stack().doc())).toEqual(['main', 'b', 'box', 'c', 'a']);
    // Alt+ArrowUp moves "box" above "b".
    node(root, '/root/children/1').click();
    key(root, 'ArrowUp', { altKey: true });
    fixture.detectChanges();
    expect(ids(fixture.componentInstance.stack().doc())).toEqual(['main', 'box', 'c', 'a', 'b']);
    expect(fixture.componentInstance.selected()).toEqual(['/root/children/0']);
  });

  it('undoes and redoes by the keyboard, and keeps what a save has to send', () => {
    const fixture = render();
    const root: HTMLElement = fixture.nativeElement;
    const canvas = fixture.componentInstance;
    node(root, '/root/children/0').click();
    key(root, 'Delete');
    fixture.detectChanges();
    expect(ids(canvas.stack().doc())).toEqual(['main', 'b', 'box', 'c']);
    key(root, 'z', { ctrlKey: true });
    expect(canvas.stack().doc()).toEqual(DOC);
    key(root, 'y', { ctrlKey: true });
    expect(ids(canvas.stack().doc())).toEqual(['main', 'b', 'box', 'c']);
    expect(canvas.stack().pending().map(c => c.op)).toEqual(['remove', 'add', 'remove']);
  });

  it('moves and removes with the buttons on the chosen part', () => {
    const fixture = render();
    const root: HTMLElement = fixture.nativeElement;
    node(root, '/root/children/0').click();
    fixture.detectChanges();
    const tools = () => Array.from(root.querySelectorAll<HTMLButtonElement>('[data-testid="canvas-tools"] button'));
    expect(tools()[0].disabled).toBe(true);
    tools()[1].click();
    fixture.detectChanges();
    expect(ids(fixture.componentInstance.stack().doc())).toEqual(['main', 'b', 'a', 'box', 'c']);
    expect(fixture.componentInstance.selected()).toEqual(['/root/children/1']);
    tools()[2].click();
    expect(ids(fixture.componentInstance.stack().doc())).toEqual(['main', 'b', 'box', 'c']);
  });

  it('puts a new part where it fits, and says when nothing takes it', () => {
    const fixture = render();
    const canvas = fixture.componentInstance;
    const part = (id: string): CanvasNode => ({ id, type: 'text' });
    // Into the chosen container, after the chosen part, at the end without a choice.
    canvas.select('/root/children/2');
    expect(canvas.insert(part('in'))).toBe(true);
    canvas.select('/root/children/0');
    canvas.insert(part('after'));
    canvas.select(null);
    canvas.insert(part('end'));
    expect(ids(canvas.stack().doc())).toEqual(['main', 'a', 'after', 'b', 'box', 'c', 'in', 'end']);
    // The last container that takes it: here the box, at its end.
    expect(canvas.selected()).toEqual(['/root/children/3/children/2']);
    // While nothing is chosen, what is open takes it.
    canvas.select(null);
    fixture.componentRef.setInput('open', '/root/children/3');
    canvas.insert(part('open'));
    expect(ids(canvas.stack().doc())).toEqual(['main', 'a', 'after', 'b', 'box', 'c', 'in', 'end', 'open']);
    fixture.componentRef.setInput('allows', () => false);
    expect(canvas.insert(part('nowhere'))).toBe(false);
  });

  // negative: nothing lands where it cannot be saved.
  it('drops only where a part may go', () => {
    const fixture = render();
    const root: HTMLElement = fixture.nativeElement;
    const canvas = fixture.componentInstance;
    // Containers stay on the first level.
    fixture.componentRef.setInput('allows', (child: CanvasNode, parent: CanvasNode) => child['type'] !== 'container' || parent['id'] === 'main');
    fixture.detectChanges();
    expect(canvas.homesOf(canvas.placed()[3]).map(h => h.node['id'])).toEqual(['main']);
    expect(canvas.homesOf(canvas.placed()[1]).map(h => h.node['id'])).toEqual(['main', 'box']);
    canvas.dragNew({ id: 'box2', type: 'container', children: [] });
    node(root, '/root/children/2/children/0').dispatchEvent(new Event('drop', { cancelable: true }));
    fixture.detectChanges();
    // Beside the container the pointer was in, not inside it.
    expect(ids(canvas.stack().doc())).toEqual(['main', 'a', 'b', 'box2', 'box', 'c']);
  });

  it('moves a part to another place without dragging', () => {
    const fixture = render();
    const canvas = fixture.componentInstance;
    const [, first, , box] = canvas.placed();
    canvas.moveInto(first, box);
    expect(ids(canvas.stack().doc())).toEqual(['main', 'b', 'box', 'c', 'a']);
    expect(canvas.selected()).toEqual(['/root/children/1/children/1']);
  });

  it('takes out everything that is chosen, in one step', () => {
    const fixture = render();
    const root: HTMLElement = fixture.nativeElement;
    const canvas = fixture.componentInstance;
    canvas.select('/root/children/0');
    canvas.select('/root/children/2/children/0', true);
    canvas.select('/root/children/2', true);
    fixture.detectChanges();
    key(root, 'Delete');
    expect(ids(canvas.stack().doc())).toEqual(['main', 'b']);
    expect(canvas.selected()).toEqual([]);
    canvas.undo();
    expect(canvas.stack().doc()).toEqual(DOC);
  });

  it('says which way a part that has no order is pushed', () => {
    const fixture = render();
    const root: HTMLElement = fixture.nativeElement;
    const pushed: [string, number, number, boolean][] = [];
    fixture.componentRef.setInput('ordered', (part: CanvasNode) => part['type'] === 'container');
    fixture.componentInstance.nudged.subscribe(({ part, across, down, size }) => pushed.push([String(part.node['id']), across, down, size]));
    node(root, '/root/children/0').click();
    fixture.detectChanges();
    // It is neither earlier nor later than the others, and is not dragged into a list.
    expect(node(root, '/root/children/0').querySelectorAll('[data-testid="canvas-tools"] button')).toHaveLength(1);
    expect(node(root, '/root/children/0').draggable).toBe(false);
    key(root, 'ArrowRight', { altKey: true });
    key(root, 'ArrowUp', { altKey: true, shiftKey: true });
    // Where lines begin on the right, the same key goes towards their beginning.
    root.style.direction = 'rtl';
    key(root, 'ArrowRight', { altKey: true });
    expect(pushed).toEqual([['a', 1, 0, false], ['a', 0, -1, true], ['a', -1, 0, false]]);
    expect(canvasUnchanged(fixture.componentInstance)).toBe(true);
  });

  it('tells what is being dragged until it is let go', () => {
    const canvas = render().componentInstance;
    canvas.dragNew({ id: 'new', type: 'text' });
    expect(canvas.dragging()).toMatchObject({ node: { id: 'new' }, from: null });
    canvas.dragEnd();
    expect(canvas.dragging()).toBeNull();
  });

  it('shows where other editors are', () => {
    const fixture = TestBed.createComponent(CanvasComponent);
    fixture.componentRef.setInput('doc', DOC);
    fixture.componentRef.setInput('presence', [{ name: 'Huda', path: '/root/children/2' }]);
    fixture.detectChanges();
    TestBed.flushEffects();
    fixture.detectChanges();
    const badge = (fixture.nativeElement as HTMLElement).querySelector('[data-path="/root/children/2"] [data-testid="canvas-presence"]');
    expect(badge?.textContent).toContain('Huda');
  });
});
