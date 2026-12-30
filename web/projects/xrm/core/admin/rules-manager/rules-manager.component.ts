import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, type WritableSignal, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { CellDirective, DataColumn, DataTableComponent, MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { AdminService, AudienceRoleOption, BusinessRule, BusinessRulesService, EntityMeta, PolicyType } from '@attome/xrm/core/admin/data';
import { OwnerLayerBadgeComponent } from '@attome/xrm/core/generic/components';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import type { Observable } from 'rxjs';

import { BusinessRuleEditorComponent } from './business-rule-editor/business-rule-editor.component';
import { EFFECTS } from './business-rule-editor/rule-draft';
import { stateOf, toneOf } from './rule-state';

/** How often a rule does each thing it does, in the order the things are offered. Pure. */
export function effectCounts({ policies }: Pick<BusinessRule, 'policies'>): { type: PolicyType; count: number }[] {
  return EFFECTS.map(type => ({ type, count: policies.filter(one => one.type === type).length })).filter(one => one.count);
}

/** The rules of every record type; `?id=` opens one of them, `?id=new` begins another. */
@Component({
  selector: 'xrm-rules-manager',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BusinessRuleEditorComponent, CellDirective, DataTableComponent, MessageComponent, OwnerLayerBadgeComponent, PageHeaderComponent, RouterLink, TranslatePipe],
  template: `
    @if (id(); as open) {
      @if (open === 'new' || rule()) {
        @if (partsFailed()) {
          <p class="notice" data-tone="warning" role="alert" data-testid="parts-failed"><i class="las la-exclamation-triangle" aria-hidden="true"></i>
            <span>{{ 'businessRules.partsFailed' | translate }}</span><button type="button" class="btn btn-sm" (click)="readParts()">{{ 'ui.tryAgain' | translate }}</button></p>
        }
        <xrm-business-rule-editor [rule]="rule()" [entities]="entities()" [staffRoles]="staffRoles()" [portalRoles]="portalRoles()" (saved)="saved($event)" />
      } @else {
        <div class="page-stack">
          <base-page-header [heading]="'businessRules.title' | translate" [crumb]="'businessRules.title' | translate" crumbLink="/xrm/admin/rules" />
          @if (fault(); as text) { <base-message kind="error" [text]="text" (retry)="read(open)" /> } @else { <base-message kind="loading" /> }
        </div>
      }
    } @else {
      <div class="page-stack">
        <base-page-header [heading]="'businessRules.title' | translate" [lead]="'businessRules.lead' | translate">
          <a class="btn-primary" data-testid="new-rule" [routerLink]="[]" [queryParams]="{ id: 'new' }"><i class="las la-plus" aria-hidden="true"></i>{{ 'businessRules.add' | translate }}</a>
        </base-page-header>
        <base-data-table testId="rules" sort="name" [label]="'businessRules.title' | translate" [searchLabel]="'businessRules.search' | translate" [columns]="columns()" [rows]="rules()"
                         [error]="fault()" (retry)="load()" [emptyHeading]="'businessRules.empty' | translate" [emptyText]="'businessRules.emptyText' | translate">
          <ng-template [baseCell]="rules()" column="layer" let-row><xrm-owner-layer-badge [layer]="row.owner_layer" /></ng-template>
        </base-data-table>
      </div>
    }
  `,
})
export class RulesManagerComponent implements OnInit {
  private readonly service = inject(BusinessRulesService);
  private readonly admin = inject(AdminService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(EntityNames);
  private readonly router = inject(Router);
  private readonly destroyed = inject(DestroyRef);

  /** The rule that is open, or `new`. */
  readonly id = input<string>();
  readonly rules = signal<readonly BusinessRule[] | null>(null);
  readonly rule = signal<BusinessRule | null>(null);
  protected readonly entities = signal<readonly EntityMeta[]>([]);
  protected readonly staffRoles = signal<readonly AudienceRoleOption[]>([]);
  protected readonly portalRoles = signal<readonly AudienceRoleOption[]>([]);
  protected readonly partsFailed = signal(false);
  protected readonly fault = signal('');

  protected readonly columns = computed<DataColumn<BusinessRule>[]>(() => {
    const say = (key: string) => this.lang.translate(`businessRules.${key}`);
    return [
      { key: 'name', label: say('columns.name'), value: rule => this.names.shipped(rule.display_name?.trim() || rule.name), note: rule => rule.description, link: rule => `/xrm/admin/rules?id=${rule.id}` },
      { key: 'type', label: say('columns.type'), value: rule => this.names.label(rule.entity_logicalname), choose: say('columns.everyType') },
      { key: 'audience', label: say('columns.audience'), value: rule => this.audience(rule) },
      { key: 'effects', label: say('columns.effects'), value: rule => this.effects(rule), sortable: false },
      { key: 'state', label: say('columns.state'), kind: 'status', value: rule => say(`state.${stateOf(rule)}`), tone: toneOf },
      { key: 'layer', label: say('columns.layer'), value: rule => rule.owner_layer, wideOnly: true },
    ];
  });

  constructor() {
    effect(() => {
      const id = this.id();
      untracked(() => {
        if (this.rule()?.id === id) return;
        this.rule.set(null);
        if (id && id !== 'new') this.read(id);
      });
    });
  }

  ngOnInit(): void {
    this.load();
    this.readParts();
  }

  /** What a rule's page lets somebody choose from. It opens without it too, and says what is missing. */
  protected readParts(): void {
    this.partsFailed.set(false);
    const read = <T>(asked: Observable<T>, into: WritableSignal<T>) => asked.pipe(takeUntilDestroyed(this.destroyed))
      .subscribe({ next: found => into.set(found), error: () => this.partsFailed.set(true) });
    read(this.admin.listEntities(), this.entities);
    read(this.service.staffRoles(), this.staffRoles);
    read(this.service.portalRoles(), this.portalRoles);
  }

  protected load(): void {
    this.fault.set('');
    this.service.list().pipe(takeUntilDestroyed(this.destroyed)).subscribe({ next: rules => this.rules.set(rules), error: (e: ApiError) => this.fault.set(this.lang.errorText(e)) });
  }

  /** Reads one rule by itself: only then the server says what to watch out for. */
  protected read(id: string): void {
    this.fault.set('');
    this.service.get(id).pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: rule => { if (this.id() === id) this.rule.set(rule); },
      error: (e: ApiError) => this.fault.set(this.lang.errorText(e)),
    });
  }

  protected saved(rule: BusinessRule): void {
    this.rule.set(rule);
    this.rules.update(rules => rules && [...rules.filter(one => one.id !== rule.id), rule]);
    if (this.id() !== rule.id) void this.router.navigate([], { queryParams: { id: rule.id }, replaceUrl: true });
  }

  /** Everybody, or the roles by name; a portal's role with its portal. */
  private audience({ kind, applies_to, roles }: BusinessRule): string {
    if (kind !== 'business' || applies_to === 'all') return this.lang.translate('businessRules.everybody');
    const names = roles.filter(role => role.live).map(role => (role.portal ? `${role.portal}: ${role.name}` : this.names.shipped(role.name, 'role')));
    return names.length ? this.format.list(names) : this.lang.translate('businessRules.nobody');
  }

  private effects(rule: BusinessRule): string {
    if (rule.kind !== 'business') return this.lang.translate(`businessRules.kinds.${rule.kind}`);
    const does = effectCounts(rule).map(({ type, count }) => this.lang.translate(`businessRules.says.${type}`, { count, n: this.format.number(count) }));
    if (!does.length) return this.lang.translate('businessRules.says.nothing');
    const all = this.format.list(does);
    return all.charAt(0).toUpperCase() + all.slice(1);
  }
}
