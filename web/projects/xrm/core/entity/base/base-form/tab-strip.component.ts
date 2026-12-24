import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { ScreenService, TranslatePipe } from '@attome/base';
import { MenuComponent } from '@attome/base/ui';
import type { XrmFormTabDef } from '@attome/xrm/core/entity/data';

/** How many tabs stand side by side before the rest go under "More". */
const SHOWN = 5;
const SHOWN_ON_PHONE = 3;

/**
 * A record's tabs: the first few side by side, the others under "More". One
 * chosen there stands beside the first few for as long as it is open. A
 * record with a single tab has no strip.
 */
@Component({
  selector: 'xrm-tab-strip',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MenuComponent, TranslatePipe],
  host: { '[hidden]': 'tabs().length < 2' },
  template: `
    <div role="tablist" [attr.aria-label]="label()">
      @for (tab of shown(); track tab.id) {
        <button type="button" role="tab" [id]="idPrefix() + '-tab-' + tab.id" [attr.aria-controls]="idPrefix() + '-panel-' + tab.id"
                [attr.aria-selected]="tab.id === active()" [tabIndex]="tab.id === active() ? 0 : -1" (click)="chosen.emit(tab.id)" (keydown)="move($event)">
          {{ tab.label }}
          @if (unsaved() && tab.id === tabs()[0].id) {
            <span class="dot" aria-hidden="true" data-testid="unsaved-dot"></span>
            <span class="visually-hidden">{{ 'xrmForm.unsavedChanges' | translate }}</span>
          }
        </button>
      }
    </div>
    @if (rest().length) {
      <base-menu testId="more-tabs" buttonClass="btn-text" [label]="'xrmForm.moreTabs' | translate">
        @for (tab of rest(); track tab.id) {
          <button type="button" role="menuitem" [attr.data-tab]="tab.id" (click)="chosen.emit(tab.id)">
            <i [class]="tab.icon" aria-hidden="true"></i>{{ tab.label }}
          </button>
        }
      </base-menu>
    }
  `,
  styles: `
    :host { display: flex; align-items: center; gap: .25rem; border-block-end: 1px solid var(--color-border); }
    :host([hidden]) { display: none; }
    [role='tablist'] { flex: 0 1 auto; min-inline-size: 0; margin-block-end: -1px; border: 0; }
    .dot { flex: none; inline-size: .4375rem; block-size: .4375rem; margin-inline-start: .375rem; border-radius: 50%; background: var(--color-accent); }
  `,
})
export class TabStripComponent {
  private readonly screen = inject(ScreenService);

  readonly tabs = input.required<readonly XrmFormTabDef[]>();
  readonly active = input.required<string>();
  readonly label = input('');
  /** Prefix of the tabs' own ids and of the panels they open. */
  readonly idPrefix = input('entity');
  /** The first tab holds the fields, so it carries the mark of unsaved work. */
  readonly unsaved = input(false);
  readonly chosen = output<string>();

  /** The tabs side by side: "More" never hides a single one. */
  readonly shown = computed(() => {
    const tabs = this.tabs();
    const room = this.screen.phone() ? SHOWN_ON_PHONE : SHOWN;
    return tabs.length <= room + 1 ? tabs : tabs.filter((tab, at) => at < room || tab.id === this.active());
  });
  readonly rest = computed(() => {
    const shown = this.shown();
    return this.tabs().filter(tab => !shown.includes(tab));
  });

  protected move(event: KeyboardEvent): void {
    const strip = (event.currentTarget as HTMLElement).parentElement!;
    const tabs = this.shown();
    const onward = getComputedStyle(strip).direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
    const back = onward === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
    const at = tabs.findIndex(tab => tab.id === this.active());
    const to = event.key === 'Home' ? 0
      : event.key === 'End' ? tabs.length - 1
      : event.key === onward ? (at + 1) % tabs.length
      : event.key === back ? (at + tabs.length - 1) % tabs.length
      : -1;
    if (to < 0) return;
    event.preventDefault();
    strip.querySelectorAll<HTMLElement>('[role=tab]')[to]?.focus();
    this.chosen.emit(tabs[to].id);
  }
}
