import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal, WritableSignal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { catchError, forkJoin, map, of } from 'rxjs';

import {
  AdminService, APP_KEPT_SETTINGS, SettingsService, SettingValueView, closeValue, openValue, plainDescription, settingHelp, settingMatches, settingName,
  shapeOf, valueName, type SettingShape,
} from '@attome/xrm/core/admin/data';
import { type ApiComponents, ApiError, LangService, MomentPipe, TranslatePipe, absentAs } from '@attome/base';
import { MessageComponent, ModalComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { SettingValueComponent, type NamedValue } from './setting-value.component';

/** The control a setting is edited with. */
export type SettingControlKind =
  | 'boolean' | 'number' | 'select' | 'text'
  /** A feature flag: `{"deployment": true, ...}`, edited as one switch. */
  | 'flag'
  /** A country, currency, language or time zone, picked by name. */
  | 'word'
  /** A list or structure, edited as rows and fields and saved together. */
  | 'value';

type SettingChange = ApiComponents['schemas']['AuditSearchRow'];

interface SettingRow {
  view: SettingValueView;
  kind: SettingControlKind;
  /** The `enum` choices, only when `kind === 'select'`. */
  options: string[] | null;
  shape: SettingShape;
  /** The edited value as its control holds it. */
  draft: WritableSignal<unknown>;
  /** Only for `value`: changed and not saved. */
  dirty: WritableSignal<boolean>;
  status: WritableSignal<'idle' | 'saving' | 'saved' | 'error'>;
  error: WritableSignal<string | null>;
}

export function controlKindFor(key: string, schema: Record<string, unknown>): { kind: SettingControlKind; options: string[] | null } {
  const enumValues = schema['enum'];
  if (Array.isArray(enumValues) && enumValues.every(v => typeof v === 'string')) {
    return { kind: 'select', options: enumValues as string[] };
  }
  const declared = schema['type'];
  const types = Array.isArray(declared) ? declared as string[] : [declared];
  if (types.includes('boolean')) return { kind: 'boolean', options: null };
  if (types.includes('integer') || types.includes('number')) return { kind: 'number', options: null };
  if (types.includes('object')) return { kind: key.startsWith('feature.') ? 'flag' : 'value', options: null };
  if (types.includes('array')) return { kind: 'value', options: null };
  return { kind: shapeOf(schema, key).is === 'choice' ? 'word' : 'text', options: null };
}

/** `value` as the control for `kind` shows it. */
export function toDraft(kind: SettingControlKind, value: unknown, shape: SettingShape): unknown {
  if (kind === 'value') return openValue(shape, value);
  if (kind === 'flag') return (value as { deployment?: unknown } | null)?.deployment === true;
  return value;
}

/** The value to save for what the control holds. */
export function fromDraft(kind: SettingControlKind, draft: unknown, view: SettingValueView): unknown {
  if (kind === 'value') return closeValue(shapeOf(view.schema, view.key), draft);
  const type = view.schema['type'];
  const nullable = Array.isArray(type) && type.includes('null');
  if (kind === 'flag') return { ...(view.value as object | null), deployment: draft === true };
  if (kind === 'text' && nullable && draft === '') return null;
  return draft;
}

function toRow(view: SettingValueView): SettingRow {
  const { kind, options } = controlKindFor(view.key, view.schema);
  const shape = shapeOf(view.schema, view.key);
  return { view, kind, options, shape, draft: signal(toDraft(kind, view.value, shape)), dirty: signal(false), status: signal('idle'), error: signal(null) };
}

/**
 * Every setting of this deployment by area, and above them the ones the person
 * may set for themselves. Each is changed in its place and saved at once; a
 * list is saved with its button. `?q=` arrives with the search filled in.
 */
@Component({
  selector: 'xrm-system-settings',
  standalone: true,
  imports: [FormsModule, MessageComponent, ModalComponent, MomentPipe, NgTemplateOutlet, PageHeaderComponent, SettingValueComponent, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./system-settings.component.css'],
  templateUrl: './system-settings.component.html',
})
export class SystemSettingsComponent {
  private readonly settingsApi = inject(SettingsService);
  private readonly lang = inject(LangService);
  private readonly admin = inject(AdminService);

  /** What to search for, from the address. */
  readonly q = input<string>();
  readonly query = linkedSignal(() => this.q() ?? '');
  /** The one area shown; null for all. */
  readonly area = signal<string | null>(null);
  /** Whether each setting also shows the key it has in the API. */
  readonly showKeys = signal(false);
  /** The record types a setting may name. */
  readonly entities = signal<NamedValue[]>([]);

  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => this.turn() + 1, () => forkJoin({
    mine: this.settingsApi.listMySettings(),
    // Whoever may not see the deployment's settings has only their own here.
    all: this.settingsApi.listAdminSettings().pipe(absentAs({ items: [] })),
  }).pipe(map(({ mine, all }) => {
    const rows = (items: readonly SettingValueView[]): SettingRow[] => items.filter(view => !APP_KEPT_SETTINGS.has(view.key)).map(toRow);
    return { mine: rows(mine.items), all: rows(all.items) };
  })));
  /** Settings the person may set for themselves (`/api/v1/settings/me`). */
  readonly mySettings = computed(() => this.found.value()?.mine ?? []);
  /** Deployment-wide defaults (`/api/v1/admin/settings`). */
  readonly deploymentSettings = computed(() => this.found.value()?.all ?? []);
  /** The setting whose changes are shown, and those changes once they came. */
  readonly historyOf = signal<SettingValueView | null>(null);
  readonly history = signal<SettingChange[] | null>(null);
  readonly historyError = signal<string | null>(null);

  readonly allAreas = computed(() => [...new Set(this.deploymentSettings().map(row => row.view.area ?? 'other'))]);
  readonly shownMine = computed(() => this.area() ? [] : this.mySettings().filter(row => settingMatches(row.view, this.query())));
  /** The matching deployment settings by area, areas in the order they arrive. */
  readonly areas = computed(() => {
    const groups = new Map<string, SettingRow[]>();
    for (const row of this.deploymentSettings()) {
      const area = row.view.area ?? 'other';
      if ((this.area() && this.area() !== area) || !settingMatches(row.view, this.query())) continue;
      groups.set(area, [...(groups.get(area) ?? []), row]);
    }
    return [...groups].map(([area, rows]) => ({ area, rows }));
  });

  constructor() {
    this.admin.listEntities().pipe(
      map(all => all.map(e => ({ value: e.logicalname, label: e.name || e.logicalname }))
        .sort((a, b) => a.label.localeCompare(b.label, this.lang.current()))),
      catchError(() => of([])),
    ).subscribe(all => this.entities.set(all));
  }

  name(view: SettingValueView): string {
    return settingName(view.key, this.lang.current());
  }

  /** U10-T1: a setting's description in the interface language. */
  describe(view: SettingValueView): string {
    if (view.key.startsWith('feature.')) return this.lang.translate('systemSettings.flagHint');
    const help = settingHelp(view.key, this.lang.current());
    return help ?? plainDescription(this.lang.current() === 'ar' && view.description_ar ? view.description_ar : view.description);
  }

  /** One choice's name, the same one the personal settings page shows. */
  optionName(option: string): string {
    const key = `settingsPage.option.${option.replace(/[^a-z0-9]/gi, '_')}`;
    const text = this.lang.translate(key);
    return text && text !== key ? text : valueName(option, this.lang.current());
  }

  /** Who changed a setting, in a panel beside it. */
  showChanges(view: SettingValueView): void {
    this.historyOf.set(view);
    this.history.set(null);
    this.historyError.set(null);
    if (!view.id) { this.history.set([]); return; }
    this.settingsApi.changes(view.id).subscribe({
      next: page => this.history.set(page.items),
      error: (e: ApiError) => this.historyError.set(this.lang.errorText(e)),
    });
  }

  save(row: SettingRow, mine: boolean): void {
    row.error.set(null);
    const value = fromDraft(row.kind, row.draft(), row.view);
    row.status.set('saving');
    const saved = mine
      ? this.settingsApi.putMySetting(row.view.key, value)
      : this.settingsApi.putAdminSetting(row.view.key, 'deployment', value);
    saved.subscribe({
      next: view => {
        row.view = view;
        row.draft.set(toDraft(row.kind, view.value, row.shape));
        row.dirty.set(false);
        row.status.set('saved');
        setTimeout(() => row.status.set('idle'), 1500);
      },
      error: (e: ApiError) => {
        row.status.set('error');
        row.error.set(this.lang.errorText(e));
      },
    });
  }

  /** A structured value changes in place and is saved with its button; a single word at once. */
  edit(row: SettingRow, value: unknown, mine: boolean): void {
    row.draft.set(value);
    if (row.kind === 'value') row.dirty.set(true);
    else this.save(row, mine);
  }

  undo(row: SettingRow): void {
    row.draft.set(toDraft(row.kind, row.view.value, row.shape));
    row.dirty.set(false);
    row.error.set(null);
    row.status.set('idle');
  }
}
