import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe, hijriMonthName } from '@attome/base';
import { ComboComponent, type ComboOption } from '@attome/base/ui';
import { humanise } from '@attome/xrm/core/admin/data';
import { ExpressionEditorComponent } from '@attome/xrm/core/admin/expression-editor';
import { FieldPickerComponent, FieldsPickerComponent, RecordPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON } from '@attome/xrm/core/shipped-names';
import { ModelService } from '@attome/xrm/model';

import { type StepSetting, isNeeded } from '../flow-steps';
import { FlowWords } from '../flow-words';
import { FlowLists, type Listed, isListed } from './flow-lists';
import { MappingEditorComponent } from './mapping-editor.component';
import { type NamedValue, NamedValuesComponent } from './named-values.component';
import { OwnerRulesComponent } from './owner-rules.component';
import { RobotStepsComponent } from './robot-steps.component';
import { ScheduleEditorComponent } from './schedule-editor.component';
import { SharesEditorComponent } from './shares-editor.component';
import { SpanInputComponent, type SpanUnit } from './span-input.component';
import { TypedValueComponent, type ValueKind } from './typed-value.component';

/** What is around a setting: its step's words, its other settings, and what the flow knows at that point. */
export interface StepScene {
  /** The step's type, or the own key of a step that an app brings. */
  readonly step: string;
  readonly config: Readonly<Record<string, unknown>>;
  /** The record type the step is about. */
  readonly entity: string | null;
  /** The names known to come in. */
  readonly names: readonly ComboOption[];
  /** The fields of the record that its values are for. */
  readonly targets: readonly ComboOption[];
  /** The steps before it that send an email. */
  readonly mails: readonly ComboOption[];
}

/** A setting's new value; `typing` while somebody is still writing it. */
export interface SettingChange { readonly key: string; readonly value: unknown; readonly typing: boolean }

/** What is known by a name that can be typed; the others are ids. */
const NAMED: ReadonlySet<string> = new Set<Listed>(['template', 'system', 'purpose', 'action', 'event']);
const CHANGES = ['create', 'update', 'delete', 'restore', 'merge'] as const;
const KINDS: Readonly<Record<string, ValueKind>> = { string: 'text', text: 'text', uuid: 'text', date_time: 'text', integer: 'number', number: 'number', boolean: 'yes' };

type Row = Readonly<Record<string, unknown>>;
const objectOf = (value: unknown): Row => (value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {});
const linesOf = (typed: string): string[] => typed.split('\n').map(line => line.trim()).filter(Boolean);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** What an action (`input_schema`) or a business event (`attributes`) asks for. Pure. */
export function askedValues(doc: unknown): NamedValue[] {
  const { input_schema: schema, attributes } = objectOf(doc);
  const required = objectOf(schema)['required'];
  return Object.entries(objectOf(attributes ?? objectOf(schema)['properties'])).map(([name, one]) => {
    const { type, title, description, required: needed } = objectOf(one);
    return {
      name, label: typeof title === 'string' && title ? title : humanise(name), kind: KINDS[String(type)] ?? null, note: typeof description === 'string' ? description : '',
      required: needed === true || (Array.isArray(required) && required.includes(name)),
    };
  });
}

/** One setting of a step, asked for the way it is meant: a record type by its name, a time as people say it, a rule with its checks. */
@Component({
  selector: 'xrm-step-setting',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ComboComponent, ExpressionEditorComponent, FieldPickerComponent, FieldsPickerComponent, MappingEditorComponent, NamedValuesComponent, OwnerRulesComponent, RecordPickerComponent, RobotStepsComponent,
    ScheduleEditorComponent, SharesEditorComponent, SpanInputComponent, TranslatePipe, TypePickerComponent, TypedValueComponent,
  ],
  host: { '[attr.data-setting]': 'setting().key', '(focusout)': 'settled.emit()' },
  template: `
    @let one = setting();
    @let id = inputId();
    @if (one.as === 'yes') {
      <label class="checkbox-row"><input type="checkbox" role="switch" [id]="id" [checked]="(now() ?? one.default) === true" (change)="put($any($event.target).checked || (one.default === true ? false : undefined))" />{{ name() }}</label>
    } @else {
      <div class="field"><label [attr.for]="one.as === 'rule' && scene().entity ? null : id">{{ name() }}</label>
        @switch (one.as) {
          @case ('text') { <input type="text" dir="auto" autocomplete="off" [id]="id" [required]="needed()" [placeholder]="usual()" [value]="text()" (input)="write($event)" /> }
          @case ('code') { <input type="text" class="mono-input" dir="ltr" autocomplete="off" spellcheck="false" [id]="id" [required]="needed()" [placeholder]="usual()" [value]="text()" (input)="write($event)" /> }
          @case ('long') { <textarea #area rows="4" dir="auto" [id]="id" [required]="needed()" [value]="text()" (input)="write($event)"></textarea> }
          @case ('number') { <input type="number" step="1" [id]="id" [attr.min]="one.min" [attr.max]="one.max" [required]="needed()" [placeholder]="usual()" [value]="text()" (input)="count($event)" /> }
          @case ('time') { <input type="time" [id]="id" [required]="needed()" [value]="text() || usual()" (change)="put($any($event.target).value || undefined)" /> }
          @case ('moment') {
            <input type="datetime-local" [id]="id" [required]="needed()" [value]="format.toInput(text())" (change)="put(format.fromInput($any($event.target).value) ?? undefined)" />
            @if (text() && format.otherCalendar(text()); as other) { <span class="hint">{{ other }}</span> }
          }
          @case ('choice') {
            <select [id]="id" [required]="needed()" (change)="put($any($event.target).value || undefined)">
              @if (!chosen()) { <option value="" selected>{{ 'flowDesigner.choose' | translate }}</option> }
              @for (value of choices(); track value) { <option [value]="value" [selected]="value === chosen()">{{ words.choice(scene().step, one.key, value) }}</option> }
            </select>
          }
          @case ('month') {
            <select [id]="id" [required]="needed()" (change)="put(+$any($event.target).value || undefined)">
              @if (!now()) { <option value="" selected>{{ 'flowDesigner.choose' | translate }}</option> }
              @for (month of months(); track month.value) { <option [value]="month.value" [selected]="month.value === now()">{{ month.label }}</option> }
            </select>
          }
          @case ('words') { <textarea rows="3" dir="auto" [id]="id" [required]="needed()" [placeholder]="'flowDesigner.lines' | translate" [value]="written()" (input)="list($event)"></textarea> }
          @case ('span') { <xrm-span-input [of]="unit()" [inputId]="id" [default]="one.default" [value]="now()" (changed)="put($event, true)" /> }
          @case ('type') { <xrm-type-picker [inputId]="id" [required]="needed()" [value]="text() || null" (valueChange)="put($event ?? undefined)" /> }
          @case ('field') { <xrm-field-picker [inputId]="id" [required]="needed()" [entity]="scene().entity" [placeholder]="usual()" [value]="text() || null" (valueChange)="put($event ?? undefined)" /> }
          @case ('fields') { <xrm-fields-picker [inputId]="id" [required]="needed()" [entity]="scene().entity ?? ''" [names]="names()" (namesChange)="put($event.length ? $event : undefined)" /> }
          @case ('record') { <xrm-record-picker [inputId]="id" [required]="needed()" [entity]="one.of ?? person" [value]="text() || null" (valueChange)="put($event ?? undefined)" /> }
          @case ('path') { <base-combo free [inputId]="id" [required]="needed()" [options]="scene().names" [value]="text() || null" [placeholder]="'flowDesigner.pathName' | translate" (valueChange)="put($event ?? undefined)" /> }
          @case ('step') {
            <select [id]="id" [required]="needed()" (change)="put($any($event.target).value || undefined)">
              @if (!text()) { <option value="" selected>{{ 'flowDesigner.choose' | translate }}</option> }
              @for (mail of scene().mails; track mail.value) { <option [value]="mail.value" [selected]="mail.value === text()">{{ mail.label }}</option> }
              @if (text() && !isMail()) { <option selected [value]="text()">{{ 'flowDesigner.stepGone' | translate }}</option> }
            </select>
            @if (!scene().mails.length) { <span class="hint">{{ 'flowDesigner.noMail' | translate }}</span> }
          }
          @case ('rule') {
            @if (scene().entity; as entity) { <xrm-expression-editor [entity]="entity" [label]="name()" [value]="text()" (valueChange)="put($event.trim() ? $event : undefined, true)" /> }
            @else { <textarea #area rows="3" class="mono-input" dir="ltr" spellcheck="false" [id]="id" [required]="needed()" [value]="text()" (input)="write($event, true)"></textarea> }
          }
          @case ('schedule') { <xrm-schedule-editor [inputId]="id" [schedule]="now()" (changed)="put($event, true)" /> }
          @case ('match') {
            @if (scene().entity; as entity) {
              <xrm-record-picker [inputId]="id" [entity]="entity" [placeholder]="'flowDesigner.match.any' | translate" [value]="$any(match()['record_id']) || null" (valueChange)="rematch('record_id', $event)" />
              @if (scene().step === 'wait_for_event') {
                <select data-part="operation" [attr.aria-label]="'flowDesigner.match.what' | translate" (change)="rematch('operation', $any($event.target).value)">
                  <option value="" [selected]="!match()['operation']">{{ 'flowDesigner.match.anything' | translate }}</option>
                  @for (change of changes; track change) { <option [value]="change" [selected]="change === match()['operation']">{{ 'flowDesigner.match.' + change | translate }}</option> }
                </select>
              }
            } @else { <span class="hint">{{ 'flowDesigner.typeFirst' | translate }}</span> }
          }
          @case ('value') { <xrm-typed-value [inputId]="id" [value]="now()" (changed)="put($event, true)" /> }
          @case ('values') { <xrm-named-values [inputId]="id" [values]="$any(match())" [asked]="asked()" (changed)="put($event, true)" /> }
          @case ('mapping') { <xrm-mapping-editor [inputId]="id" [mapping]="now()" [names]="scene().names" [targets]="scene().targets" (changed)="put($event, true)" /> }
          @case ('owners') { <xrm-owner-rules [inputId]="id" [rules]="now()" [entity]="scene().entity" (changed)="put($event, true)" /> }
          @case ('shares') { <xrm-shares-editor [inputId]="id" [value]="now()" (changed)="put($event, true)" /> }
          @case ('robot') { <xrm-robot-steps [inputId]="id" [steps]="now()" [system]="system()" [hosts]="hosts()" [readonly]="readonly()" (changed)="put($event)" /> }
          @case ('json') {
            <textarea rows="5" class="mono-input" dir="ltr" spellcheck="false" [id]="id" [required]="needed()" [attr.aria-invalid]="broken() || null" [value]="json()" (input)="parse($event)"></textarea>
            @if (broken()) { <span class="field-error">{{ 'flowDesigner.badJson' | translate }}</span> }
          }
          @default {
            <base-combo [inputId]="id" [required]="needed()" [options]="offered() ?? []" [loading]="!offered() && !problem()" [free]="canType()" [value]="text() || null" [text]="nameOf(text())"
                        [placeholder]="usual()" (valueChange)="put($event ?? undefined)" />
            @if (problem()) { <span class="hint">{{ (canType() ? 'flowDesigner.typeIt' : 'flowDesigner.listFailed') | translate }}</span> }
          }
        }
        @if (chips().length) {
          <span class="chips" role="group" [attr.aria-label]="'flowDesigner.putIn' | translate"><span class="hint">{{ 'flowDesigner.putIn' | translate }}</span>
            @for (chip of chips(); track chip.value) { <button type="button" class="btn-sm" [attr.data-chip]="chip.value" (click)="insert(chip.value)">{{ chip.label }}</button> }
          </span>
        }
        @if (hint(); as said) { <span class="hint">{{ said }}</span> }
      </div>
    }
  `,
  styles: `
    :host { display: block; min-inline-size: 0; }
    .chips { display: flex; flex-wrap: wrap; align-items: center; gap: .375rem; }
  `,
})
export class StepSettingComponent {
  protected readonly words = inject(FlowWords);
  protected readonly format = inject(LocalFormat);
  private readonly lang = inject(LangService);
  private readonly lists = inject(FlowLists);
  private readonly model = inject(ModelService);

  readonly setting = input.required<StepSetting>();
  readonly scene = input.required<StepScene>();
  readonly inputId = input.required<string>();
  /** The flow is only looked at. */
  readonly readonly = input(false);
  readonly changed = output<SettingChange>();
  /** Somebody left the setting: what was typed is one step to undo. */
  readonly settled = output<void>();

  protected readonly person = PERSON;
  protected readonly changes = CHANGES;
  private readonly area = viewChild<ElementRef<HTMLTextAreaElement>>('area');

  protected readonly now = computed(() => this.scene().config[this.setting().key]);
  protected readonly name = computed(() => this.words.setting(this.scene().step, this.setting().key));
  protected readonly hint = computed(() => this.words.hint(this.scene().step, this.setting().key));
  protected readonly needed = computed(() => isNeeded(this.setting(), this.scene().config));
  protected readonly text = computed(() => { const now = this.now(); return now === undefined || now === null ? '' : typeof now === 'object' ? JSON.stringify(now) : String(now); });
  /** What counts while nothing is given. */
  protected readonly usual = computed(() => {
    const { as, default: usual } = this.setting();
    if (usual === undefined) return '';
    return as === 'field' || as === 'template' ? humanise(String(usual).replace(/\./g, ' ')) : String(usual);
  });

  protected put(value: unknown, typing = false): void {
    if (!same(value, this.now())) this.changed.emit({ key: this.setting().key, value, typing });
  }

  protected write(event: Event, whole = false): void {
    const { value } = event.target as HTMLInputElement;
    this.put((whole ? value.trim() : value) ? value : undefined, true);
  }

  protected count(event: Event): void {
    const { value } = event.target as HTMLInputElement;
    const { min = -Infinity, max = Infinity } = this.setting();
    this.put(value === '' || !Number.isFinite(Number(value)) ? undefined : Math.min(max, Math.max(min, Number(value))), true);
  }

  // ── One of a few ─────────────────────────────────────────────

  protected readonly chosen = computed(() => { const value = this.now() ?? this.setting().default; return value === undefined ? '' : String(value); });
  /** What can be chosen, with what is set now, also when it is not known here. */
  protected readonly choices = computed(() => { const { choices = [] } = this.setting(); return this.chosen() && !choices.includes(this.chosen()) ? [...choices, this.chosen()] : choices; });
  protected readonly months = computed(() => Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: hijriMonthName(i + 1, this.lang.current()) })));
  protected readonly unit = computed(() => (this.setting().of ?? 'second') as SpanUnit);
  protected readonly isMail = computed(() => this.scene().mails.some(mail => mail.value === this.text()));

  // ── From a list ──────────────────────────────────────────────

  private readonly what = computed(() => { const { as } = this.setting(); return isListed(as) ? as : null; });
  protected readonly offered = computed(() => { const what = this.what(); return what && this.lists.choices[what](); });
  protected readonly problem = computed(() => { const what = this.what(); return what && this.lists.errorOf(what); });
  /** Texts can go out by a template that no list holds, and a name can be typed when the list cannot be read. */
  protected readonly canType = computed(() => { const { as } = this.setting(); return as === 'template' || (NAMED.has(as) && !!this.problem()); });
  protected nameOf(value: string): string { const what = this.what(); return what && value ? this.lists.nameOf(what, value) : ''; }

  // ── What an action or an event asks for ──────────────────────

  private readonly made = computed(() => {
    if (this.setting().as !== 'values') return null;
    const kind = this.scene().step === 'events.raise' ? 'event' as const : 'action' as const;
    return { kind, name: String(this.scene().config[kind] ?? '') };
  });
  private readonly definition = answerTo(() => {
    const made = this.made();
    const one = made?.name ? this.lists.madeHere(made.kind, made.name) : null;
    return one && made ? { kind: made.kind === 'event' ? 'business_event' : 'custom_action', id: one.id } : null;
  }, ({ kind, id }) => this.model.object(kind, id));
  protected readonly asked = computed(() => (this.made()?.name ? askedValues(this.definition.value()?.doc) : []));

  constructor() {
    effect(() => {
      const needed = this.what() ?? this.made()?.kind;
      if (needed) untracked(() => this.lists.need(needed));
    });
  }

  // ── Several things in one ────────────────────────────────────

  protected readonly match = computed(() => objectOf(this.now()));
  protected readonly names = computed(() => { const now = this.now(); return Array.isArray(now) ? now.map(String) : []; });
  protected readonly system = computed(() => String(this.scene().config['system'] ?? ''));
  protected readonly hosts = computed(() => { const hosts = this.scene().config['allowed_hosts']; return Array.isArray(hosts) ? hosts.map(String) : []; });

  protected rematch(key: string, value: string | null): void {
    const { [key]: _, ...others } = this.match();
    const next = value ? { ...others, [key]: value } : others;
    this.put(Object.keys(next).length ? next : undefined);
  }

  // What was typed stays as it stands while it means what is set.
  private typedLines = '';
  protected readonly written = computed(() => (same(linesOf(this.typedLines), this.names()) ? this.typedLines : this.names().join('\n')));
  protected list(event: Event): void {
    this.typedLines = (event.target as HTMLTextAreaElement).value;
    const lines = linesOf(this.typedLines);
    this.put(lines.length ? lines : undefined, true);
  }

  private typedJson = '';
  protected readonly broken = signal(false);
  protected readonly json = computed(() => {
    const now = this.now();
    try { if (this.typedJson.trim() && same(JSON.parse(this.typedJson), now)) return this.typedJson; } catch { /* Still being written. */ }
    return now === undefined ? '' : JSON.stringify(now, null, 2);
  });
  protected parse(event: Event): void {
    this.typedJson = (event.target as HTMLTextAreaElement).value;
    try {
      const value: unknown = this.typedJson.trim() ? JSON.parse(this.typedJson) : undefined;
      this.broken.set(false);
      this.put(value, true);
    } catch { this.broken.set(true); }
  }

  // ── Names that can be put into a text ────────────────────────

  protected readonly chips = computed(() => {
    const { as } = this.setting();
    const { step, entity, names } = this.scene();
    return (as === 'long' && step === 'send_notification') || (as === 'rule' && !entity) ? names : [];
  });

  protected insert(name: string): void {
    const area = this.area()?.nativeElement;
    if (!area) return;
    const words = this.setting().as === 'rule' ? name : `{{${name}}}`;
    const [from, to] = [area.selectionStart, area.selectionEnd];
    this.put(area.value.slice(0, from) + words + area.value.slice(to));
    area.focus();
  }
}
