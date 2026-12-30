import { ChangeDetectionStrategy, Component, computed, inject, input, OnInit, signal } from '@angular/core';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe, absentAs, newId } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, MessageComponent, ModalComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { ModelService } from '@attome/xrm/model';
import type { ModelCommand, ObjectSummary } from '@attome/xrm/model';
import { forkJoin, map, of, switchMap } from 'rxjs';
import type { Observable } from 'rxjs';

import { AdminService } from '../data/services/admin.service';
import type { AttributeMeta, EntityMeta } from '../data/services/admin.service';

/** The on/off switches (attome_model::kinds::entity_settings::BOOL_SWITCHES). */
export const BOOL_SWITCHES = [
  'activities', 'notes', 'attachments', 'attribute_history', 'search', 'duplicate_detection', 'offline', 'ai',
] as const;
export type BoolSwitch = typeof BOOL_SWITCHES[number];
export const AUDIT_LEVELS = ['off', 'changes', 'full'] as const;
export const PRESETS = ['light', 'standard', 'full'] as const;

/** One entity's settings document (the `entity_settings` kind). */
export interface EntitySettingsDoc {
  entity?: string;
  preset?: string;
  switches?: Record<string, boolean | string>;
}

export interface EffectiveSetting { value: boolean | string; source: 'preset' | 'set_here' }

/**
 * A preset's value for every switch — the same table as the server's
 * `preset_values`. Pure.
 */
export function presetValues(preset: string): Record<string, boolean | string> {
  const on: readonly string[] = preset === 'light'
    ? ['notes', 'search']
    : preset === 'full'
      ? BOOL_SWITCHES
      : ['activities', 'notes', 'attachments', 'search', 'duplicate_detection'];
  const out: Record<string, boolean | string> = {};
  for (const name of BOOL_SWITCHES) out[name] = on.includes(name);
  out['audit_level'] = preset === 'light' ? 'off' : preset === 'full' ? 'full' : 'changes';
  return out;
}

/** Every switch's value and where it came from, as the server's `effective`. Pure. */
export function effective(doc: EntitySettingsDoc | null): Record<string, EffectiveSetting> {
  const out: Record<string, EffectiveSetting> = {};
  for (const [name, value] of Object.entries(presetValues(doc?.preset ?? 'standard'))) {
    out[name] = { value, source: 'preset' };
  }
  for (const [name, value] of Object.entries(doc?.switches ?? {})) {
    if (name in out) out[name] = { value, source: 'set_here' };
  }
  return out;
}

/** The edit commands that turn `before` into `after` (a new object starts from `{}`). Pure. */
export function settingsCommands(entityId: string, before: EntitySettingsDoc | null, after: EntitySettingsDoc): ModelCommand[] {
  const commands: ModelCommand[] = [];
  if (!before) commands.push({ op: 'set', path: '/entity', value: entityId });
  if ((before?.preset ?? null) !== (after.preset ?? null)) {
    commands.push({ op: 'set', path: '/preset', value: after.preset ?? 'standard' });
  }
  const switches = after.switches ?? {};
  if (JSON.stringify(before?.switches ?? {}) !== JSON.stringify(switches)) {
    commands.push({ op: 'set', path: '/switches', value: switches });
  }
  return commands;
}

/** Attribute counts per sensitivity label, most sensitive first. Pure. */
export function labelCounts(attributes: AttributeMeta[]): { label: string; count: number }[] {
  const order = ['secret', 'health', 'financial', 'personal', 'internal', 'public'];
  const counts = new Map<string, number>();
  for (const a of attributes) {
    const label = String((a as { sensitivity?: string }).sensitivity ?? 'internal');
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((x, y) => order.indexOf(x.label) - order.indexOf(y.label));
}

interface SettingsObject { id: string; hash: string; doc: EntitySettingsDoc }
interface RetentionRule { name: string; entity_logicalname: string; period_days: number; action: string; is_active: boolean }
interface LegalHold { id: string; entity_logicalname: string; matter_reference: string }

/** One record type in the table. */
interface SettingsRow { id: string; name: string; logicalname: string; preset: string; values: Record<string, EffectiveSetting> }

/**
 * A31-T5: which features each record type uses. The table compares all of
 * them; a row opens its settings (a preset, what differs from it and what
 * each feature costs) with how the type's data is protected.
 */
@Component({
  selector: 'xrm-entity-settings',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, MessageComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack" data-entity-settings>
      <base-page-header [heading]="'entitySettings.title' | translate" [lead]="'entitySettings.intro' | translate" />
      @if (saved(); as name) {
        <p class="notice" data-tone="good" role="status" data-testid="settings-saved"><i class="las la-check-circle" aria-hidden="true"></i>{{ 'entitySettings.saved' | translate: { name } }}</p>
      }
      <base-data-table [columns]="columns()" [rows]="rows()" [error]="loadError()" [label]="'entitySettings.title' | translate" [searchLabel]="'entitySettings.search' | translate"
                       sort="name" testId="entity-settings" [selected]="selected()" (retry)="load()">
        @for (feature of boolSwitches; track feature) {
          <ng-template [baseCell]="rows()" [column]="feature" let-row>
            @if (row.values[feature].value === true) {
              <i class="las la-check" aria-hidden="true"></i><span class="visually-hidden">{{ 'entitySettings.on' | translate }}</span>
            } @else {
              <span class="muted" aria-hidden="true">–</span><span class="visually-hidden">{{ 'entitySettings.off' | translate }}</span>
            }
          </ng-template>
        }
        <ng-template [baseRowActions]="rows()" let-row>
          <button type="button" class="btn btn-sm" data-testid="settings-change" [attr.aria-label]="'entitySettings.changeOf' | translate: { name: row.name }" (click)="select(row.id)">{{ 'entitySettings.change' | translate }}</button>
        </ng-template>
      </base-data-table>
    </section>

    @if (chosen(); as type) {
      <base-modal side [open]="true" [heading]="'entitySettings.of' | translate: { name: type.name }" testId="settings-panel" (closed)="select('')">
        <form id="record-type-settings" class="field-stack" (submit)="$event.preventDefault(); save(type.id)">
          <label class="field">
            <span>{{ 'entitySettings.preset' | translate }}</span>
            <select data-testid="settings-preset" (change)="setPreset($any($event.target).value)">
              @for (preset of presets; track preset) {
                <option [value]="preset" [selected]="preset === (draft().preset ?? 'standard')">{{ 'entitySettings.presets.' + preset | translate }}</option>
              }
            </select>
            <span class="hint">{{ 'entitySettings.presetHint' | translate }}</span>
          </label>
          <ul class="row-list" [attr.aria-label]="'entitySettings.switches' | translate">
            @for (feature of boolSwitches; track feature) {
              <li [attr.data-switch]="feature">
                <label class="checkbox-row">
                  <input type="checkbox" role="switch" [checked]="draftEffective()[feature].value === true" (change)="setSwitch(feature, $any($event.target).checked)" />
                  <span class="row-text">{{ 'entitySettings.names.' + feature | translate }}<span class="row-note">{{ 'entitySettings.costs.' + feature | translate }}</span></span>
                </label>
                @if (draftEffective()[feature].source === 'set_here') { <span class="badge" data-tone="info" data-set-here>{{ 'entitySettings.setHere' | translate }}</span> }
              </li>
            }
          </ul>
          <label class="field" data-switch="audit_level">
            <span>{{ 'entitySettings.names.audit_level' | translate }}</span>
            <select data-testid="settings-audit" (change)="setSwitch('audit_level', $any($event.target).value)">
              @for (level of auditLevels; track level) {
                <option [value]="level" [selected]="level === draftEffective()['audit_level'].value">{{ 'entitySettings.audit.' + level | translate }}</option>
              }
            </select>
            <span class="hint">{{ 'entitySettings.costs.audit_level' | translate }}</span>
          </label>
          @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
        </form>

        <h3>{{ 'entitySettings.protection' | translate }}</h3>
        @if (protection.value(); as kept) {
        <dl class="facts" data-protection>
          <dt>{{ 'entitySettings.labels' | translate }}</dt>
          <dd>
            @for (label of kept.labels; track label.label) {
              <span class="badge" [attr.data-label]="label.label">{{ 'sensitivity.' + label.label | translate }} {{ format.number(label.count) }}</span>
            } @empty { — }
          </dd>
          <dt>{{ 'entitySettings.retention' | translate }}</dt>
          <dd>
            @let rules = kept.retention;
            @if (rules === null) {
              <span class="muted" data-retention-hidden>{{ 'entitySettings.notVisible' | translate }}</span>
            } @else {
              @for (rule of rules; track rule.name) {
                <div data-retention-rule>{{ 'entitySettings.retentionRule.' + rule.action | translate: { days: format.number(rule.period_days) } }} <span class="muted">{{ rule.name }}</span></div>
              } @empty {
                <span data-retention-none>{{ 'entitySettings.noRetention' | translate }}</span>
              }
            }
          </dd>
          <dt>{{ 'entitySettings.holds' | translate }}</dt>
          <dd>
            @let active = kept.holds;
            @if (active === null) {
              <span class="muted">{{ 'entitySettings.notVisible' | translate }}</span>
            } @else {
              <span data-holds>{{ 'entitySettings.holdCount' | translate: { count: active.length, n: format.number(active.length) } }}</span>
            }
          </dd>
        </dl>
        } @else if (protection.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" />
        } @else { <base-message kind="loading" [rows]="3" /> }
        <p class="hint">{{ 'entitySettings.encryptionNote' | translate }}</p>

        <ng-container modalActions>
          <button type="button" class="btn" (click)="select('')">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="record-type-settings" class="btn-primary" data-testid="settings-save" [disabled]="busy() || !dirty()">{{ 'entitySettings.save' | translate }}</button>
        </ng-container>
      </base-modal>
    }
  `,
})
export class EntitySettingsComponent implements OnInit {
  private readonly admin = inject(AdminService);
  private readonly model = inject(ModelService);
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  /** `?entity=`: the record type whose settings open with the page. */
  readonly entity = input<string>();

  readonly boolSwitches = BOOL_SWITCHES;
  readonly auditLevels = AUDIT_LEVELS;
  readonly presets = PRESETS;

  readonly busy = signal(false);
  /** The record type that was saved last, by name. */
  readonly saved = signal<string | null>(null);
  readonly loadError = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  /** `null` until they are here. */
  readonly entities = signal<EntityMeta[] | null>(null);
  /** Settings objects by entity id. */
  readonly objects = signal<Record<string, SettingsObject>>({});
  readonly selected = signal<string | null>(null);
  readonly draft = signal<EntitySettingsDoc>({});
  protected readonly turn = signal(0);
  /** How the chosen record type is protected: `null` stands for rules and holds this person may not see. */
  protected readonly protection = answerTo(() => {
    const id = this.selected();
    return id ? { id, turn: this.turn() } : null;
  }, ({ id }) => {
    const type = this.entities()?.find(one => one.id === id)?.logicalname;
    return forkJoin({
      labels: this.admin.getEntity(id).pipe(map(({ attributes }) => labelCounts(attributes))),
      retention: this.sdk.getAllPages<RetentionRule>('/api/v1/admin/retention/rules').pipe(map(rules => rules.filter(rule => rule.entity_logicalname === type)), absentAs(null)),
      holds: this.sdk.getAllPages<LegalHold>('/api/v1/admin/legal-holds').pipe(map(holds => holds.filter(hold => hold.entity_logicalname === type)), absentAs(null)),
    });
  });

  readonly draftEffective = computed(() => effective(this.draft()));
  readonly dirty = computed(() => {
    const id = this.selected();
    if (!id) return false;
    return settingsCommands(id, this.objects()[id]?.doc ?? null, this.draft()).length > 0;
  });
  readonly rows = computed<SettingsRow[] | null>(() => this.entities()?.map(e => {
    const doc = this.objects()[e.id]?.doc ?? null;
    return { id: e.id, name: e.name, logicalname: e.logicalname, preset: doc?.preset ?? 'standard', values: effective(doc) };
  }) ?? null);
  readonly chosen = computed(() => this.rows()?.find(row => row.id === this.selected()) ?? null);
  readonly columns = computed<DataColumn<SettingsRow>[]>(() => {
    const t = (key: string) => this.lang.translate(`entitySettings.${key}`);
    return [
      { key: 'name', label: t('entity') },
      { key: 'preset', label: t('preset'), value: row => t(`presets.${row.preset}`) },
      ...BOOL_SWITCHES.map((name): DataColumn<SettingsRow> => ({
        key: name, label: t(`names.${name}`), kind: 'yes-no', wideOnly: true, value: row => row.values[name].value === true,
      })),
      { key: 'audit_level', label: t('names.audit_level'), wideOnly: true, value: row => t(`audit.${row.values['audit_level'].value}`) },
    ];
  });

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.loadError.set(null);
    forkJoin({
      entities: this.admin.listEntities(),
      objects: this.loadObjects(),
    }).subscribe({
      next: ({ entities, objects }) => {
        this.objects.set(objects);
        this.entities.set(entities);
        const asked = entities.find(e => e.logicalname === this.entity());
        if (asked) this.select(asked.id);
      },
      error: (e: ApiError) => this.loadError.set(this.lang.errorText(e)),
    });
  }

  /** Every published or draft settings object, keyed by the entity it names. */
  private loadObjects(): Observable<Record<string, SettingsObject>> {
    return this.sdk.getAllPages<ObjectSummary>('/api/v1/admin/model/entity_settings').pipe(
      switchMap(summaries => summaries.length
        ? forkJoin(summaries.map(s => this.model.object('entity_settings', s.id).pipe(
          map(v => ({ id: s.id, hash: v.content_hash, doc: (v.doc ?? {}) as EntitySettingsDoc })),
        )))
        : of([] as SettingsObject[])),
      map(list => {
        const out: Record<string, SettingsObject> = {};
        for (const o of list) if (o.doc.entity) out[o.doc.entity] = o;
        return out;
      }),
    );
  }

  select(id: string): void {
    this.error.set(null);
    this.selected.set(id || null);
    if (!id) return;
    this.saved.set(null);
    const doc = this.objects()[id]?.doc;
    this.draft.set(doc ? { ...doc, switches: { ...(doc.switches ?? {}) } } : {});
  }

  setPreset(preset: string): void {
    this.draft.update(d => ({ ...d, preset }));
  }

  /** A switch set here; set back to its preset's value, it is dropped. */
  setSwitch(name: string, value: boolean | string): void {
    this.draft.update(d => {
      const switches = { ...(d.switches ?? {}) };
      if (presetValues(d.preset ?? 'standard')[name] === value) delete switches[name];
      else switches[name] = value;
      return { ...d, switches };
    });
  }

  save(entityId: string): void {
    const existing = this.objects()[entityId] ?? null;
    const commands = settingsCommands(entityId, existing?.doc ?? null, this.draft());
    if (!commands.length || this.busy()) return;
    const objectId = existing?.id ?? newId();
    const type = this.entities()?.find(e => e.id === entityId);
    const name = type?.logicalname ?? entityId;
    this.busy.set(true);
    this.error.set(null);
    this.model.saveDraft('entity_settings', objectId, existing?.hash ?? '', existing ? null : name, commands).pipe(
      switchMap(draft => this.model.publish('entity_settings', objectId).pipe(map(() => draft))),
    ).subscribe({
      next: draft => {
        const doc = { ...this.draft(), entity: entityId };
        this.objects.update(o => ({ ...o, [entityId]: { id: objectId, hash: draft.content_hash, doc } }));
        this.busy.set(false);
        this.selected.set(null);
        this.saved.set(type?.name ?? name);
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }
}
