import { ChangeDetectionStrategy, Component, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LangService, apiErrorOf } from '@attome/base';

import { pageProviders } from '../testing/page-providers';
import { CanvasComponent } from './canvas.component';
import { DesignerComponent, designError, plainFaults } from './designer.component';
import { PartField, PartSettingsComponent } from './part-settings.component';
import { Tool, ToolListComponent } from './tool-list.component';

const DOC = {
  root: {
    type: 'box', props: { name: 'Main' }, children: [
      { type: 'text', props: { name: 'Hello', size: 2 } },
      { type: 'box', props: { name: 'Inner' }, children: [] },
    ],
  },
};

/** A designer as each of them is put together. */
@Component({
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CanvasComponent, DesignerComponent, PartSettingsComponent, ToolListComponent],
  template: `
    <xrm-designer heading="Welcome" lead="A page" back="/list" backLabel="All pages" [canvas]="canvas()" state="draft" [dirty]="!!canvas()?.stack()?.dirty()"
                  [busy]="busy()" [version]="3" [error]="error()" [publishable]="true" [devices]="['desktop', 'phone']" [(device)]="device"
                  [(language)]="language" [(preview)]="preview" (save)="saved()" (publish)="published()">
      <xrm-tool-list designerParts [tools]="tools" [canvas]="canvas()" searchLabel="Find" refusal="Nowhere to go" />
      <xrm-canvas [doc]="doc" [allows]="allows()" />
      <xrm-part-settings designerSettings [canvas]="canvas()" heading="Part" [fields]="fields" />
    </xrm-designer>
  `,
})
class HostComponent {
  readonly canvas = viewChild(CanvasComponent);
  readonly doc = DOC;
  readonly allows = signal<(child: unknown, parent: unknown) => boolean>(() => true);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly device = signal<'desktop' | 'tablet' | 'phone'>('desktop');
  readonly language = signal<'en' | 'ar' | null>('en');
  readonly preview = signal<boolean | null>(false);
  readonly saved = vi.fn();
  readonly published = vi.fn();
  readonly tools: Tool[] = [{ key: 'text', label: 'Text', icon: 'las la-font', make: () => ({ type: 'text', props: { name: 'New' } }) }];
  readonly fields: PartField[] = [
    { key: 'name', label: 'Name' },
    { key: 'size', label: 'Size', kind: 'choice', choices: [{ value: 1, label: 'One' }, { value: 2, label: 'Two' }] },
    { key: 'width', label: 'Width', kind: 'number', min: 1, max: 12 },
    { key: 'bold', label: 'Bold', kind: 'switch' },
  ];
}

describe('the designer frame', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [HostComponent], providers: pageProviders({}) }));

  function render() {
    const fixture = TestBed.createComponent(HostComponent);
    const draw = () => { fixture.detectChanges(); TestBed.flushEffects(); fixture.detectChanges(); };
    draw();
    const root: HTMLElement = fixture.nativeElement;
    const find = <T extends HTMLElement>(id: string) => root.querySelector<T>(id.startsWith('[') ? id : `[data-testid="${id}"]`);
    return { page: fixture.componentInstance, root, draw, find };
  }

  it('says what is designed and whether it is saved', () => {
    const { page, root, draw, find } = render();
    expect(root.querySelector('h1')?.textContent).toContain('Welcome');
    expect(find('designer-status')?.textContent).toBe('A page · canvas.savedAs 3');
    expect(find<HTMLButtonElement>('designer-save')?.disabled).toBe(true);
    page.canvas()?.setProp('/root/children/0', 'name', 'Hi');
    draw();
    expect(find('designer-status')?.textContent).toBe('A page · canvas.unsaved');
    find('designer-save')?.click();
    find('designer-publish')?.click();
    expect(page.saved).toHaveBeenCalledOnce();
    expect(page.published).toHaveBeenCalledOnce();
    page.busy.set(true);
    page.error.set('It did not work');
    draw();
    expect(find('designer-status')?.textContent).toBe('A page · canvas.saving');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('It did not work');
  });

  it('undoes, redoes, and saves with the keyboard', () => {
    const { page, draw, find, root } = render();
    page.canvas()?.setProp('/root/children/0', 'name', 'Hi');
    draw();
    root.querySelector('xrm-designer')?.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
    expect(page.saved).toHaveBeenCalledOnce();
    find('canvas-undo')?.click();
    draw();
    expect(page.canvas()?.stack().doc()).toEqual(DOC);
    find('canvas-redo')?.click();
    draw();
    expect(find<HTMLButtonElement>('canvas-redo')?.disabled).toBe(true);
  });

  it('switches the screen, the language and the preview', () => {
    const { page, root, draw, find } = render();
    find('[data-device="phone"]')?.click();
    root.querySelector<HTMLButtonElement>('[lang="ar"]')?.click();
    find('designer-preview')?.click();
    draw();
    expect([page.device(), page.language(), page.preview()]).toEqual(['phone', 'ar', true]);
    expect(root.querySelector('.dz-stage')?.getAttribute('data-device')).toBe('phone');
  });

  it('adds what is clicked, and says when it has nowhere to go', () => {
    const { page, root, draw } = render();
    root.querySelector<HTMLButtonElement>('[data-add="text"]')?.click();
    draw();
    expect(page.canvas()?.placed().length).toBe(4);
    page.allows.set(() => false);
    draw();
    root.querySelector<HTMLButtonElement>('[data-add="text"]')?.click();
    draw();
    expect(root.querySelector('xrm-tool-list [role="alert"]')?.textContent).toBe('Nowhere to go');
  });

  it('shows the settings of the chosen part and changes them', () => {
    const { page, root, draw } = render();
    const settings = () => root.querySelector('xrm-part-settings') as HTMLElement;
    expect(settings().textContent).toContain('canvas.pick');
    page.canvas()?.select('/root/children/0');
    draw();
    const set = (key: string, value: string, event: string) => {
      const box = settings().querySelector<HTMLInputElement | HTMLSelectElement>(`[data-prop="${key}"]`);
      if (!box) throw new Error(`no ${key}`);
      box.value = value;
      box.dispatchEvent(new Event(event));
      draw();
    };
    set('name', 'Hi', 'input');
    set('size', '1', 'change');
    // Kept within what is allowed.
    set('width', '40', 'change');
    settings().querySelector<HTMLInputElement>('[data-prop="bold"]')?.click();
    draw();
    expect(page.canvas()?.focus()?.node['props']).toEqual({ name: 'Hi', size: 1, width: 12, bold: true });
    const place = settings().querySelector<HTMLSelectElement>('[data-testid="part-place"]');
    expect(Array.from(place?.options ?? []).map(o => o.textContent)).toEqual(['Main', 'Inner']);
    if (place) { place.value = '1'; place.dispatchEvent(new Event('change')); }
    expect(page.canvas()?.selected()).toEqual(['/root/children/0/children/0']);
  });
});

describe('why a definition could not be saved', () => {
  // regression: the page showed places and codes: `/values/0/code invalid: …`.
  it('is said without the places and codes the server puts before each fault', () => {
    expect(plainFaults('/values/0/code invalid: the code is empty; /values/1/code duplicate: the code is used twice')).toBe('The code is empty. The code is used twice.');
    expect(plainFaults(' unknown_field: there is no field "x"; there is another; /a b_c: gone')).toContain('There is no field "x"; there is another');
    // The same fault at two places is one sentence.
    expect(plainFaults('/a empty: say something; /b empty: say something')).toBe('Say something.');
  });

  it('is left as it is when it is a sentence already', () => {
    expect(plainFaults('This needs a name; the other one: too.')).toBe('This needs a name; the other one: too.');
  });

  it('names somebody else\'s save and a name that is taken', () => {
    TestBed.configureTestingModule({ providers: pageProviders({}) });
    const lang = TestBed.inject(LangService);
    const conflict = (code: string) => apiErrorOf(409, { error: code, message: '' }, null);

    expect(designError(lang, conflict('version_conflict'), true)).toBe('canvas.conflict');
    expect(designError(lang, conflict('conflict'), true)).toBe('canvas.nameTaken');
    expect(designError(lang, conflict('conflict'))).toBe('words for the error');
  });
});
