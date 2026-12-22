import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal, WritableSignal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { catchError, map, of } from 'rxjs';

import {
  AdminService, APP_KEPT_SETTINGS, closeValue, openValue, shapeOf, SidebarPreferencesService, valueName, type SettingShape, type SidebarStyle,
} from '@attome/xrm/core/admin/data';
import { SettingsService, SettingValueView } from '@attome/xrm/core/admin/data';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { plainDescription, settingHelp, settingName } from '@attome/xrm/core/admin/data';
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

@Component({
  selector: 'xrm-system-settings',
  standalone: true,
  imports: [FormsModule, NgTemplateOutlet, SettingValueComponent, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./system-settings.component.css'],
  templateUrl: './system-settings.component.html',
})
export class SystemSettingsComponent {
  readonly preferences = inject(SidebarPreferencesService);
  private readonly settingsApi = inject(SettingsService);
  private readonly lang = inject(LangService);
  private readonly admin = inject(AdminService);

  readonly styles: readonly SidebarStyle[] = ['classic', 'rail'];
  readonly query = signal('');
  /** Whether each setting also shows the key it has in the API. */
  readonly showKeys = signal(false);
  /** The record types a setting may name. */
  readonly entities = signal<NamedValue[]>([]);

  /** Settings the person may set for themselves (`/api/v1/settings/me`). */
  readonly mySettings = signal<SettingRow[]>([]);
  /** Deployment-wide defaults (`/api/v1/admin/settings`); empty for someone
   * who may not see them, where a 403 is no failure of the page. */
  readonly deploymentSettings = signal<SettingRow[]>([]);

  readonly shownMine = computed(() => this.mySettings().filter(r => this.matches(r)));
  /** The matching deployment settings by area, areas in the order they arrive. */
  readonly areas = computed(() => {
    const groups = new Map<string, SettingRow[]>();
    for (const row of this.deploymentSettings()) {
      if (!this.matches(row)) continue;
      const area = row.view.area ?? 'other';
      groups.set(area, [...(groups.get(area) ?? []), row]);
    }
    return [...groups].map(([area, rows]) => ({ area, rows }));
  });

  constructor() {
    this.settingsApi.listMySettings().pipe(catchError(() => of({ items: [] })))
      .subscribe(res => this.mySettings.set(res.items.filter(v => !APP_KEPT_SETTINGS.has(v.key)).map(toRow)));
    this.settingsApi.listAdminSettings().pipe(catchError(() => of({ items: [] })))
      .subscribe(res => this.deploymentSettings.set(res.items.filter(v => !APP_KEPT_SETTINGS.has(v.key)).map(toRow)));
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

  selectStyle(style: SidebarStyle): void {
    this.preferences.setStyle(style);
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

  private matches(row: SettingRow): boolean {
    const q = this.query().trim().toLowerCase();
    if (!q) return true;
    const { view } = row;
    return [view.key, settingName(view.key, 'en'), settingName(view.key, 'ar'), view.description, view.description_ar ?? '']
      .some(t => t.toLowerCase().includes(q));
  }
}
