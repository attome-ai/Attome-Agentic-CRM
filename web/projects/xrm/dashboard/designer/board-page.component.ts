import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ComboComponent, ModalComponent } from '@attome/base/ui';
import { timeZoneOptions } from '@attome/xrm/core/entity/shared';
import { SharingPanelComponent } from '@attome/xrm/core/entity/sharing-panel';

import { DashboardDesign } from './dashboard-design';

/** How often a page can ask for its numbers again, in minutes. */
const EVERY: readonly number[] = [1, 5, 15, 30, 60];

/** A page of the dashboard: its names, whether people see it, how often it asks for its numbers again, whose clock counts, and who may open it. */
@Component({
  selector: 'xrm-board-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, ModalComponent, SharingPanelComponent, TranslatePipe],
  host: { class: 'field-stack' },
  template: `
    @if (design.chosenPage()?.props; as page) {
      <h2>{{ 'dashboardDesigner.page' | translate }}</h2>
      <label class="field"><span>{{ 'dashboardDesigner.nameEn' | translate }}</span>
        <input type="text" lang="en" dir="auto" maxlength="200" required data-testid="page-name" [value]="page.name" (input)="design.changePage({ name: $any($event.target).value }, true)" (blur)="design.endTyping()" /></label>
      <label class="field"><span>{{ 'dashboardDesigner.nameAr' | translate }}</span>
        <input type="text" lang="ar" dir="auto" maxlength="200" data-testid="page-name-ar" [value]="page.name_ar" (input)="design.changePage({ name_ar: $any($event.target).value }, true)" (blur)="design.endTyping()" /></label>
      <label class="checkbox-row"><input type="checkbox" role="switch" data-testid="page-hidden" [checked]="!page.is_visible" (change)="design.changePage({ is_visible: !$any($event.target).checked })" />{{ 'dashboardDesigner.hidePage' | translate }}</label>
      <label class="field"><span>{{ 'dashboardDesigner.asksAgain' | translate }}</span>
        <select data-testid="page-refresh" (change)="set('refresh_interval_minutes', +$any($event.target).value || null)">
          <option value="0" [selected]="!minutes()">{{ 'dashboardDesigner.never' | translate }}</option>
          @for (one of every(); track one) { <option [value]="one" [selected]="one === minutes()">{{ 'dashboardDesigner.everyMinutes' | translate: { count: one, n: one } }}</option> }
        </select></label>
      @for (zone of [zone()]; track zone) {
        <div class="field"><label for="page-zone">{{ 'dashboardDesigner.zone' | translate }}</label>
          <base-combo inputId="page-zone" testId="page-zone" [options]="zones" [placeholder]="'dashboardDesigner.ownZone' | translate" [value]="zone || null" [text]="zone.replaceAll('_', ' ')" (chosen)="set('timezone', $event?.value ?? null)" />
          <span class="hint">{{ 'dashboardDesigner.zoneHint' | translate }}</span></div>
      }
      @if (record(); as id) {
        <button type="button" class="btn-link" data-testid="page-access" (click)="sharing.set(true)"><i class="las la-user-shield" aria-hidden="true"></i>{{ 'dashboardDesigner.whoSeesPage' | translate }}</button>
        <base-modal side [open]="sharing()" [heading]="design.nameIn(page)" [lead]="'dashboardDesigner.whoSeesPage' | translate" (closed)="sharing.set(false)">
          <xrm-sharing-panel entityName="dashboard_page" [recordId]="id" />
        </base-modal>
      }
      <p class="hint">{{ 'dashboardDesigner.pageHint' | translate }}</p>
    }
  `,
  styles: `
    h2, p { margin: 0; }
    h2 { font-size: var(--text-section); }
    .btn-link { justify-self: start; }
  `,
})
export class BoardPageComponent {
  protected readonly design = inject(DashboardDesign);
  /** The stored record of the page; none before it was saved. */
  readonly record = input<string | null>(null);

  protected readonly zones = timeZoneOptions();
  protected readonly sharing = signal(false);
  private readonly settings = computed(() => this.design.chosenPage()?.props.settings ?? {});
  protected readonly minutes = computed(() => Number(this.settings()['refresh_interval_minutes']) || 0);
  protected readonly zone = computed(() => String(this.settings()['timezone'] ?? ''));
  protected readonly every = computed(() => (!this.minutes() || EVERY.includes(this.minutes()) ? EVERY : [...EVERY, this.minutes()].sort((a, b) => a - b)));

  protected set(key: 'refresh_interval_minutes' | 'timezone', value: string | number | null): void {
    if ((value ?? '') === (this.settings()[key] ?? '')) return;
    this.design.changePage({ settings: Object.fromEntries(Object.entries({ ...this.settings(), [key]: value }).filter(([, one]) => one !== null)) });
  }
}
