import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslatePipe } from '@attome/base';

import type { CanvasComponent, PlacedNode } from './canvas.component';

/** One thing a part can be set to, kept under its `props`. The words are ready to show. */
export interface PartField {
  key: string;
  label: string;
  /** `text` unless said otherwise; `long` is a text of several lines. */
  kind?: 'text' | 'long' | 'number' | 'choice' | 'switch';
  choices?: readonly { value: string | number; label: string }[];
  hint?: string;
  min?: number;
  max?: number;
  /** An address or a code: written left to right in Arabic too. */
  ltr?: boolean;
}

/**
 * The settings of the part chosen in a designer: the fields the designer
 * names, and where the part sits, so moving one never needs dragging. What
 * else a part can be set to goes inside; `partFirst` puts it before the
 * fields.
 */
@Component({
  selector: 'xrm-part-settings',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @if (canvas()?.focus(); as part) {
      <header>
        <h2 dir="auto">{{ heading() }}</h2>
        @if (note()) { <p class="muted" dir="auto">{{ note() }}</p> }
      </header>
      <ng-content select="[partFirst]" />
      @for (f of fields(); track f.key) {
        @switch (f.kind) {
          @case ('switch') {
            <label class="checkbox-row">
              <input type="checkbox" role="switch" [attr.data-prop]="f.key" [checked]="value(part, f) === true" (change)="setSwitch(part, f, $event)" />{{ f.label }}
            </label>
          }
          @case ('choice') {
            <label class="field"><span>{{ f.label }}</span>
              <select [attr.data-prop]="f.key" (change)="setChoice(part, f, $event)">
                @for (c of f.choices ?? []; track c.value) { <option [value]="c.value" [selected]="c.value === value(part, f)">{{ c.label }}</option> }
              </select>
              @if (f.hint) { <span class="hint">{{ f.hint }}</span> }
            </label>
          }
          @case ('long') {
            <label class="field"><span>{{ f.label }}</span>
              <textarea rows="4" dir="auto" [attr.data-prop]="f.key" [value]="text(part, f)" (input)="setText(part, f, $event, true)" (blur)="canvas()?.stack()?.endTyping()"></textarea>
              @if (f.hint) { <span class="hint">{{ f.hint }}</span> }
            </label>
          }
          @case ('number') {
            <label class="field"><span>{{ f.label }}</span>
              <input type="number" [attr.data-prop]="f.key" [min]="f.min ?? null" [max]="f.max ?? null" [value]="text(part, f)" (change)="setNumber(part, f, $event)" />
              @if (f.hint) { <span class="hint">{{ f.hint }}</span> }
            </label>
          }
          @default {
            <label class="field"><span>{{ f.label }}</span>
              <input type="text" [attr.dir]="f.ltr ? 'ltr' : 'auto'" [attr.data-prop]="f.key" [value]="text(part, f)" (input)="setText(part, f, $event, true)" (blur)="canvas()?.stack()?.endTyping()" />
              @if (f.hint) { <span class="hint">{{ f.hint }}</span> }
            </label>
          }
        }
      }
      <ng-content />
      @if (homes(); as places) {
        @if (places.length > 1) {
          <label class="field"><span>{{ 'canvas.placedIn' | translate }}</span>
            <select data-testid="part-place" (change)="moveTo(part, places, $event)">
              @for (h of places; track h.path; let i = $index) { <option [value]="i" [selected]="h.path === canvas()?.parentOf(part)?.path">{{ homeName(h) }}</option> }
            </select>
          </label>
        }
      }
    } @else {
      <p class="muted">{{ 'canvas.pick' | translate }}</p>
    }
  `,
  styles: [`
    :host { display: grid; gap: 1rem; align-content: start; }
    h2 { margin: 0; font-size: var(--text-section); overflow-wrap: anywhere; }
    header p { margin: .125rem 0 0; }
  `],
})
export class PartSettingsComponent {
  readonly canvas = input<CanvasComponent | undefined>();
  /** What kind of part it is, or its own name. */
  readonly heading = input('');
  readonly note = input('');
  readonly fields = input<readonly PartField[]>([]);

  protected readonly homes = computed(() => {
    const canvas = this.canvas();
    const part = canvas?.focus();
    return canvas && part ? canvas.homesOf(part) : [];
  });

  protected homeName(home: PlacedNode): string {
    return this.canvas()?.nameOf()(home.node) ?? '';
  }

  protected value(part: PlacedNode, field: PartField): unknown {
    return (part.node['props'] as Record<string, unknown> | undefined)?.[field.key];
  }

  protected text(part: PlacedNode, field: PartField): string {
    const value = this.value(part, field);
    return value === null || value === undefined ? '' : String(value);
  }

  protected setText(part: PlacedNode, field: PartField, event: Event, typing: boolean): void {
    this.canvas()?.setProp(part.path, field.key, (event.target as HTMLInputElement | HTMLTextAreaElement).value, typing);
  }

  protected setNumber(part: PlacedNode, field: PartField, event: Event): void {
    const box = event.target as HTMLInputElement;
    const typed = box.valueAsNumber;
    if (Number.isNaN(typed)) return;
    const value = Math.min(field.max ?? typed, Math.max(field.min ?? typed, typed));
    box.value = String(value);
    this.canvas()?.setProp(part.path, field.key, value);
  }

  protected setSwitch(part: PlacedNode, field: PartField, event: Event): void {
    this.canvas()?.setProp(part.path, field.key, (event.target as HTMLInputElement).checked);
  }

  protected setChoice(part: PlacedNode, field: PartField, event: Event): void {
    const chosen = (event.target as HTMLSelectElement).value;
    const choice = field.choices?.find(c => String(c.value) === chosen);
    if (choice) this.canvas()?.setProp(part.path, field.key, choice.value);
  }

  protected moveTo(part: PlacedNode, homes: readonly PlacedNode[], event: Event): void {
    const home = homes[Number((event.target as HTMLSelectElement).value)];
    if (home) this.canvas()?.moveInto(part, home);
  }
}
