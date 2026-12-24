import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ComboComponent } from '@attome/base/ui';
import { type ConditionGroup, ConditionGroupComponent, ruleFields } from '@attome/xrm/core/admin/conditions';
import { type Device, PageContext, type PageNode, type PageVisibility } from '@attome/xrm/core/page-runtime';
import { EntityNames } from '@attome/xrm/core/shipped-names';

import type { PartChange } from './page-doc';
import { PageSources } from './page-sources';

const SCREENS: readonly Device[] = ['desktop', 'tablet', 'phone'];

/** Who sees a part of a page: which roles, on which screens, and for which records. */
@Component({
  selector: 'xrm-page-who',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, ConditionGroupComponent, TranslatePipe],
  template: `
    <fieldset class="field-stack">
      <legend>{{ 'pageDesigner.who' | translate }}</legend>
      @if (!onPortal() || roles().length) {
        @if (roles().length) {
          <ul class="chip-list" data-testid="part-roles">
            @for (role of roles(); track role) {
              <li class="chip"><span dir="auto">{{ names.shipped(role) }}</span>
                <button type="button" class="chip-remove" [attr.aria-label]="'queryBuilder.takeOut' | translate: { name: names.shipped(role) }" (click)="limit(role, false)"><i class="las la-times" aria-hidden="true"></i></button></li>
            }
          </ul>
        } @else { <p class="muted">{{ 'pageDesigner.everybody' | translate }}</p> }
        @if (!onPortal()) {
          @for (turn of [roles().length]; track turn) {
            <base-combo adds [options]="rolesLeft()" [label]="'pageDesigner.onlyRole' | translate" [placeholder]="'pageDesigner.onlyRole' | translate" testId="part-role" (chosen)="$event && limit($event.value, true)" />
          }
        }
      }
      <div role="group" [attr.aria-label]="'pageDesigner.screens' | translate">
        <span class="field-label">{{ 'pageDesigner.screens' | translate }}</span>
        @for (screen of screens; track screen) {
          <label class="checkbox-row"><input type="checkbox" [attr.data-screen]="screen" [checked]="shown().includes(screen)" [disabled]="shown().length === 1 && shown().includes(screen)" (change)="toggle(screen)" />{{ 'canvas.device.' + screen | translate }}</label>
        }
      </div>
      @if (fields().length || when()) {
        <details data-testid="part-when" [open]="!!when()">
          <summary>{{ 'pageDesigner.when' | translate }}</summary>
          <xrm-condition-group [group]="group()" [fields]="fields()" [entity]="ctx.entity() ?? ''" [formulas]="false" (groupChange)="only($event)" />
        </details>
      }
      <p class="hint">{{ 'pageDesigner.whoHint' | translate }}</p>
    </fieldset>
  `,
  styles: `
    p { margin: 0; }
    details { display: grid; gap: .75rem; }
    summary { font-size: var(--text-label); }
    [role='group'] { display: grid; gap: .25rem; }
  `,
})
export class PageWhoComponent {
  protected readonly ctx = inject(PageContext);
  protected readonly names = inject(EntityNames);
  private readonly sources = inject(PageSources);
  protected readonly screens = SCREENS;

  readonly node = input.required<PageNode>();
  /** The page is on a web portal, whose people hold no roles. */
  readonly onPortal = input(false);
  readonly changed = output<PartChange>();

  private readonly visible = computed<PageVisibility>(() => this.node().props?.visible ?? {});
  protected readonly roles = computed(() => this.visible().roles ?? []);
  protected readonly rolesLeft = computed(() => (this.sources.roles.all() ?? []).filter(({ name }) => !this.roles().includes(name))
    .map(({ name }) => ({ value: name, label: this.names.shipped(name) })));
  protected readonly shown = computed(() => { const { devices } = this.visible(); return devices?.length ? devices : SCREENS; });
  protected readonly when = computed(() => this.visible().when ?? null);
  /** The fields of the page's record: only a page about one has conditions. */
  protected readonly fields = computed(() => (this.ctx.entity() ? ruleFields(this.ctx.schema()) : []));
  protected readonly group = computed<ConditionGroup>(() => {
    const when = this.when();
    if (!when) return { all: [] };
    return 'all' in when || 'any' in when ? when : { all: [when] };
  });

  constructor() { this.sources.roles.need(); }

  protected limit(role: string, only: boolean): void {
    const others = this.roles().filter(one => one !== role);
    this.put({ roles: only ? [...others, role] : others });
  }

  protected toggle(screen: Device): void {
    const devices = SCREENS.filter(one => this.shown().includes(one) !== (one === screen));
    this.put({ devices: devices.length === SCREENS.length ? [] : devices });
  }

  protected only(when: ConditionGroup): void { this.put({ when: ('all' in when ? when.all : when.any).length ? when : undefined }); }

  private put(change: PageVisibility): void {
    const { roles, devices, when } = { ...this.visible(), ...change };
    const visible = { ...(roles?.length ? { roles } : {}), ...(devices?.length ? { devices } : {}), ...(when ? { when } : {}) };
    this.changed.emit({ props: { visible } });
  }
}
