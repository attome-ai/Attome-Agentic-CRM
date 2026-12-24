import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, output, untracked } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ComboComponent, type ComboOption } from '@attome/base/ui';
import type { PageEvent, PageNode } from '@attome/xrm/core/page-runtime';

import { type PartChange, eventsOf, isAddress, triggerOf } from './page-doc';
import { PageSources, opensRecord } from './page-sources';

/** What an event can set off, in menu order. */
const DOES: readonly PageEvent['do'][] = ['navigate', 'start_flow', 'run_action'];

/** What happens when somebody presses a button of a page, or chooses a row of a list: another page, a flow or an action. */
@Component({
  selector: 'xrm-page-does',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, TranslatePipe],
  template: `
    <fieldset class="field-stack">
      <legend>{{ (ofRows() ? 'pageDesigner.onRow' : 'pageDesigner.onPress') | translate }}</legend>
      <select data-testid="part-does" [attr.aria-label]="(ofRows() ? 'pageDesigner.onRow' : 'pageDesigner.onPress') | translate" (change)="become($any($event.target).value)">
        <option value="" [selected]="!does()">{{ (ofRows() && !onPortal() ? 'pageDesigner.does.record' : 'pageDesigner.does.nothing') | translate }}</option>
        @for (one of kinds(); track one) { <option [value]="one" [selected]="one === does()">{{ 'pageDesigner.does.' + one | translate }}</option> }
      </select>
      @if (does(); as what) {
        @for (chosen of [what + target()]; track chosen) {
          <div class="field"><label for="part-target">{{ 'pageDesigner.target.' + what | translate }}</label>
            <base-combo required inputId="part-target" testId="part-target" [free]="what === 'navigate'" [options]="offered() ?? []" [loading]="!offered()"
                        [value]="target() || null" [text]="name()" (valueChange)="aim($event)" />
            @if (what === 'navigate') {
              @if (target() && !isAddress(target())) { <span class="field-error">{{ 'pageDesigner.badAddress' | translate }}</span> }
              <span class="hint">{{ (ofRows() ? 'pageDesigner.rowAddress' : 'pageDesigner.address') | translate: { example: onPortal() ? '/p/-/portal-home' : '/xrm/my-work', id: '{id}' } }}</span>
            }
            @if (sources.errorOf(what); as words) { <span class="field-error">{{ words }}</span> }
          </div>
        }
      }
      @if (parts().others.length) {
        <ul class="others">
          @for (event of parts().others; track $index) {
            <li><span dir="auto">{{ 'pageDesigner.also.' + event.on | translate: { what: sources.nameOf(event.do, event.target) || event.target } }}</span>
              <button type="button" class="icon-btn icon-btn-small" [attr.aria-label]="'canvas.remove' | translate" (click)="takeOut(event)"><i class="las la-times" aria-hidden="true"></i></button></li>
          }
        </ul>
      }
    </fieldset>
  `,
  styles: `
    .others { display: grid; gap: .25rem; margin: 0; padding: 0; list-style: none; font-size: var(--text-label); }
    .others li { display: flex; align-items: center; gap: .5rem; }
    .others span { flex: 1; min-inline-size: 0; overflow-wrap: anywhere; }
  `,
})
export class PageDoesComponent {
  protected readonly sources = inject(PageSources);
  protected readonly isAddress = isAddress;

  readonly node = input.required<PageNode>();
  /** The page is on a web portal, whose people start no flows and run no actions. */
  readonly onPortal = input(false);
  /** The record type of the rows, by its API name. */
  readonly entity = input<string | null>(null);
  readonly changed = output<PartChange>();

  protected readonly ofRows = computed(() => triggerOf(this.node().type) === 'select');
  protected readonly parts = computed(() => eventsOf(this.node()));
  /** What somebody wants to happen, before they said with what. */
  private readonly wanted = linkedSignal<string, PageEvent['do'] | null>({
    source: () => `${this.node().id} ${JSON.stringify(this.node().events ?? null)}`, computation: () => null,
  });
  /** What happens now; a row that opens its own record does what every row does. */
  private readonly main = computed(() => { const { main } = this.parts(); return main && !opensRecord(main.target, this.entity()) ? main : null; });
  protected readonly does = computed(() => this.wanted() ?? this.main()?.do ?? null);
  protected readonly target = computed(() => { const main = this.main(); return main?.do === this.does() ? main?.target ?? '' : ''; });
  protected readonly kinds = computed(() => (this.onPortal() ? DOES.filter(one => one === 'navigate' || one === this.main()?.do) : DOES));
  protected readonly offered = computed<readonly ComboOption[] | null>(() => {
    const does = this.does();
    if (!does) return null;
    return does === 'navigate' ? this.sources.addresses(this.onPortal(), this.ofRows() ? this.entity() : null) : this.sources.choices[does]();
  });
  protected readonly name = computed(() => { const does = this.does(); return does && this.target() ? this.sources.nameOf(does, this.target()) || this.target() : ''; });

  constructor() {
    effect(() => {
      const kinds = new Set([this.does(), ...this.parts().others.map(event => event.do)]);
      untracked(() => kinds.forEach(kind => { if (kind) this.sources.need(kind); }));
    });
  }

  protected become(does: string): void {
    this.wanted.set((does || null) as PageEvent['do'] | null);
    if (!does) this.changed.emit({ events: [...this.parts().others] });
  }

  protected aim(target: string | null): void {
    const [does, on] = [this.does(), triggerOf(this.node().type)];
    if (does && on && target && target !== this.target()) this.changed.emit({ events: [{ on, do: does, target }, ...this.parts().others] });
  }

  protected takeOut(event: PageEvent): void { this.changed.emit({ events: (this.node().events ?? []).filter(one => one !== event) }); }
}
