import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy, Component, Directive, ElementRef, Injector, OnDestroy, OnInit, afterNextRender, computed, effect, inject, input,
  signal, untracked, viewChild,
} from '@angular/core';
import { AbstractControl, ControlContainer, FormGroup, FormGroupDirective, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Subscription, from } from 'rxjs';
import {
  CurrencyService, HijriParts, LangService, LocalFormat, TranslatePipe, UserPreferencesService, fromHijri, hijriMonthName, toHijri,
} from '@attome/base';
import { NativeService } from '@attome/base/native';
import { ScanService } from '@attome/base/scan';
import { AmountComponent, ComboComponent, type ComboOption } from '@attome/base/ui';
import {
  choiceText, dayOf, isDayField, ChoiceOptions, DateOptions, FieldSchema, FileOptions, FormulaOptions,
} from '@attome/xrm';
import { TextKind, isLongText, targetOf, textKind } from '@attome/xrm/core/entity/data';
import { AnyRecordPickerComponent, RecordPickerComponent, type RecordRef } from '@attome/xrm/core/entity/pickers';
import { XRM_FIELD_POLICY } from '@attome/xrm/core/entity/rules';
import { checkFailure, holdsCurrency, holdsTimeZone, timeZoneOptions } from '@attome/xrm/core/entity/shared';
import { RecordNames } from '@attome/xrm/core/shipped-names';
import { AttachmentComponent } from '../attachment/attachment.component';
import { FieldHistoryComponent } from '../field-history/field-history.component';
import { FieldSuggestionService, suggestedValue } from '../field-suggestion.service';
import { FieldValueComponent } from '../field-value/field-value.component';
import { ImageUploadComponent } from '../image-upload/image-upload.component';
import { ReadTextService, captureFrame } from '../read-text.service';
import { RichTextEditorComponent } from '../rich-text-editor/rich-text-editor.component';
import { JsonBoxDirective } from './json-box.directive';
import { RollupExplainComponent } from './rollup-explain.component';
import { ScanFieldOptions, scanToValues } from './scan-to-values';

/** A list this long is searched, not scrolled. */
const LONG_LIST = 12;

/** What the box of a field tells a screen reader: that it must be filled in, that it is not accepted, and why. */
@Directive({
  selector: '[xrmFieldBox]',
  standalone: true,
  host: {
    '[id]': 'of.field().name',
    '[attr.aria-required]': 'of.field().is_required || null',
    '[attr.aria-invalid]': 'of.isRefused() || null',
    '[attr.aria-describedby]': 'of.describedBy()',
  },
})
export class FieldBoxDirective {
  readonly of = inject(FieldInputComponent);
}

@Component({
  selector: 'attome-field-input',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AmountComponent, AnyRecordPickerComponent, AttachmentComponent, ComboComponent, FieldBoxDirective, FieldHistoryComponent, FieldValueComponent, ImageUploadComponent,
    JsonBoxDirective, NgTemplateOutlet, ReactiveFormsModule, RecordPickerComponent,
    RichTextEditorComponent, RollupExplainComponent, RouterLink, TranslatePipe,
  ],
  viewProviders: [{ provide: ControlContainer, useExisting: FormGroupDirective }],
  // The grid item is this host element, not the .xf-field inside it, so the
  // full-width class has to land here for `grid-column: 1 / -1` to take.
  host: {
    '[class.xf-field-wide]':          'isWideField()',
    // D-789 section 5: a field a business rule hides takes no grid cell.
    '[style.display]':                "policyHidden() ? 'none' : null",
    // B17-T9: a sensitive field, whose value an MDM's `block_copy` keeps
    // from being copied in the phone app (`<app-device-lock>`).
    '[attr.data-sensitive]':          'field().is_sensitive ? "" : null',
  },
  // Shares the form design language with the rest of the platform's forms, so
  // a generic metadata-driven field looks the same as a hand-written one.
  styleUrl: './field-input.component.css',
  templateUrl: './field-input.component.html',
})
export class FieldInputComponent implements OnInit, OnDestroy {
  readonly field      = input.required<FieldSchema>();
  // Only needed for the 'file' case (the upload-session routes are scoped to
  // an existing record) — other field types ignore these.
  readonly entityName = input<string | null>(null);
  readonly recordId   = input<string | null>(null);
  /** What helps to fill it in, under the box. */
  readonly hint       = input('');

  private readonly scanVideoRef = viewChild<ElementRef<HTMLVideoElement>>('scanVideo');

  private readonly cc       = inject(ControlContainer);
  private readonly currency = inject(CurrencyService);
  private readonly lang     = inject(LangService);
  private readonly format   = inject(LocalFormat);
  private readonly prefs    = inject(UserPreferencesService);
  private readonly scanner  = inject(ScanService);
  private readonly readTextApi = inject(ReadTextService);
  private readonly native   = inject(NativeService);
  private readonly names    = inject(RecordNames);
  private readonly suggestions = inject(FieldSuggestionService);
  private readonly injector = inject(Injector);

  constructor() {
    // Another record is open, or this one is only being read now: nothing asked for before may land in it.
    effect(() => {
      this.recordId();
      this.locked();
      this.policyHidden();
      untracked(() => this.forget());
    });
  }

  /** The field's name as people read it. */
  readonly caption = computed(() => this.field().display_name || this.field().name);
  readonly long = computed(() => isLongText(this.field()));
  readonly longList = LONG_LIST;
  /** A time zone is chosen from the browser's list of them. */
  readonly zone = computed(() => holdsTimeZone(this.field()));
  readonly zones = timeZoneOptions();
  /** A currency is chosen from the deployment's list, its own first. */
  readonly ofCurrency = computed(() => holdsCurrency(this.field()));
  readonly currencyChoices = computed<ComboOption[]>(() => {
    if (!this.ofCurrency()) return [];
    const names = new Intl.DisplayNames([this.lang.intlLocale()], { type: 'currency' });
    const own = this.currency.baseCurrency();
    return this.currencies().map(({ code }) => ({ value: code, label: `${code}, ${names.of(code) ?? code}` }))
      .sort((one, other) => Number(other.value === own) - Number(one.value === own));
  });

  // ── What this person may do with it ───────────────────────────────────────
  // Provided by the enclosing `<xrm-base-form>`; absent outside one. Only what
  // the form shows: the server refuses a write that changes a locked field.
  private readonly policy = inject(XRM_FIELD_POLICY, { optional: true });

  /** The lock on this field for the signed-in person: a rule's, or their own rights. */
  readonly lock = computed(() => this.policy?.lock(this.field().name) ?? null);
  /** `hidden`: draw nothing. */
  readonly policyHidden = computed(() => this.lock()?.effect === 'hidden');
  /** Calculated by the server, so nobody types it. */
  readonly calculated = computed(() => ['formula', 'rollup'].includes(this.field().field_type));
  /** Shown as its value, with a note saying why. */
  readonly locked = computed(() => this.lock()?.effect === 'disabled' && !this.calculated());
  readonly lockNote = computed(() => {
    const lock = this.lock();
    if (!lock || !this.locked() || lock.whole) return '';
    return lock.ruleName
      ? this.lang.translate('fieldPolicy.lockedBy', { rule: lock.ruleName })
      : this.lang.translate('fieldPolicy.viewOnly');
  });
  /** The record is being read, and this field is one that may be changed. */
  readonly offersEdit = computed(() => this.locked() && !!this.lock()?.whole && (this.policy?.reading?.() ?? false));
  /** A rule's messages about the values as they are now. */
  readonly ruleMessages = computed(() => this.policy?.ruleErrors(this.field().name) ?? []);
  /** The last save's refusal naming this field. */
  readonly serverError = computed(() => this.policy?.serverError(this.field().name) ?? null);
  /** Required, locked and empty: the save will be refused. */
  readonly requiredLocked = computed(() => !this.lock()?.whole && (this.policy?.requiredLocked(this.field().name) ?? false));
  /** The record's values, for what one field needs of another. */
  readonly row = computed(() => this.policy?.record?.() ?? null);
  /** The value to read, of a field nobody types into here. */
  readonly shownValue = computed(() => this.calculated() ? this.formulaCtrlValue() : this.policy?.value(this.field().name));

  startEdit(): void { this.policy?.edit?.(this.field().name); }

  captionId(): string { return `${this.field().name}-name`; }
  lockNoteId(): string { return `${this.field().name}-lock`; }
  hintId(): string { return `${this.field().name}-hint`; }
  faultId(): string { return `${this.field().name}-fault`; }

  // ── A suggestion from the assistant ───────────────────────────────────────
  readonly suggesting = signal(false);
  /** What came of asking: why there is none, or what was put in the field and what stood there before. */
  private readonly suggestionNote = signal<{ text: string; put?: { value: unknown; before: unknown; dirty: boolean } } | null>(null);
  /** It is called a suggestion for as long as it stands there as it came, unsaved. */
  readonly shownNote = computed(() => {
    const note = this.suggestionNote();
    this.turn();
    return !note?.put || (this.ctrl.dirty && this.ctrl.value === note.put.value) ? note : null;
  });
  /** What was asked for and has not answered: a suggestion, the device's place. */
  private asked = new Subscription();
  /** The field's builder wrote how the assistant is to fill it. */
  readonly canSuggest = computed(() => {
    const prompt = (this.field().options as { ai?: { prompt?: string } | null } | null)?.ai?.prompt;
    return !!prompt && !!this.entityName() && !!this.recordId();
  });

  private forget(): void {
    this.asked.unsubscribe();
    this.asked = new Subscription();
    this.suggesting.set(false);
    this.suggestionNote.set(null);
    this.locating.set(false);
    this.checkInFailed.set(false);
    this.closeScan();
    this.scanError.set(null);
  }

  /** Puts what the assistant proposes in the field, unsaved, for the person to check. */
  suggest(): void {
    const [entity, id, field] = [this.entityName(), this.recordId(), this.field()];
    if (!entity || !id || this.suggesting()) return;
    this.suggesting.set(true);
    this.suggestionNote.set(null);
    this.asked.add(this.suggestions.suggest(entity, id, field.name).subscribe({
      next: text => {
        this.suggesting.set(false);
        const value = text === null ? undefined : suggestedValue(field, text);
        if (value === undefined) {
          this.suggestionNote.set({ text: this.lang.translate('fieldInput.suggestNothing') });
          return;
        }
        const { value: before, dirty } = this.ctrl;
        this.restoreValue(value);
        this.suggestionNote.set({ text: this.lang.translate('fieldInput.suggested'), put: { value, before, dirty } });
      },
      error: error => {
        this.suggesting.set(false);
        this.suggestionNote.set({ text: this.lang.errorText(error) });
      },
    }));
  }

  /** Puts back what stood in the field when the suggestion came, also what was typed while the assistant was thinking. */
  undoSuggestion(): void {
    const put = this.suggestionNote()?.put;
    this.suggestionNote.set(null);
    if (!put) return;
    this.restoreValue(put.before);
    if (!put.dirty) this.ctrl.markAsPristine();
  }

  // ── Scanning (B16-T4) ─────────────────────────────────────────────────────
  /** The field's `options.scan`, when it has one. */
  readonly scanOpts = computed(() =>
    ((this.field().options as { scan?: ScanFieldOptions } | null)?.scan) ?? null);
  /** A scan button shows for a text or number field whose scan setting is on. */
  readonly canScan = computed(() => {
    const scan = this.scanOpts();
    return !!scan && scan.enabled !== false && ['text', 'number'].includes(this.field().field_type);
  });
  readonly scanOpen  = signal(false);
  readonly scanError = signal<string | null>(null);
  /** The camera while it is open, with the text that is being read from its picture. */
  private camera: Subscription | null = null;
  /** B16-T14: whether this deployment can read text from an image (asked when the camera opens). */
  readonly readTextAvailable = signal(false);
  readonly readingText = signal(false);

  /** Opens the camera under the field; the first code read fills it. */
  openScan(): void {
    this.scanError.set(null);
    this.scanOpen.set(true);
    // B16-T14: the "Read text" button shows only where reading text is on;
    // only a text field takes the text.
    if (this.field().field_type === 'text') {
      this.readTextApi.available().subscribe(available => this.readTextAvailable.set(available));
    }
    const camera = this.camera = new Subscription();
    // Once its picture is drawn.
    afterNextRender(() => {
      const video = this.scanVideoRef()?.nativeElement;
      if (!video || camera.closed) return;
      camera.add(this.scanner.startCamera(video, { continuous: false }).subscribe({
        next: r => this.applyScan(r.rawValue, r.format),
        error: () => { this.scanError.set('fieldInput.scan.cameraDenied'); this.closeScan(); },
      }));
    }, { injector: this.injector });
  }

  closeScan(): void {
    this.camera?.unsubscribe();
    this.camera = null;
    this.readingText.set(false);
    this.scanOpen.set(false);
  }

  /**
   * B16-T14: when there is no code to scan, the person can ask for the
   * text in view instead: the current frame goes to the deployment's own
   * vision model only on this click, and the text it reads fills the field.
   */
  readText(): void {
    const video = this.scanVideoRef()?.nativeElement;
    const frame = video ? captureFrame(video, document) : null;
    if (!frame) {
      this.scanError.set('fieldInput.scan.readTextFailed');
      return;
    }
    this.scanError.set(null);
    this.readingText.set(true);
    this.camera?.add(this.readTextApi.read(frame, 'image/jpeg').subscribe({
      next: read => {
        this.closeScan();
        const text = read.text.trim();
        if (!text) {
          this.scanError.set('fieldInput.scan.noTextFound');
          return;
        }
        this.ctrl.setValue(text);
        this.ctrl.markAsDirty();
      },
      error: () => {
        this.readingText.set(false);
        this.scanError.set('fieldInput.scan.readTextFailed');
      },
    }));
  }

  /** Puts one scan into the form: the value, and GS1 batch and expiry into their fields. */
  applyScan(raw: string, format: string): void {
    const fill = scanToValues(raw, format, this.field().field_type, this.scanOpts());
    this.closeScan();
    if (fill.error) {
      this.scanError.set(fill.error);
      return;
    }
    this.scanError.set(null);
    const value = this.field().field_type === 'number' ? Number(fill.value) : fill.value;
    this.ctrl.setValue(value);
    this.ctrl.markAsDirty();
    const form = this.cc.control as FormGroup;
    for (const [name, v] of Object.entries(fill.siblings)) {
      const sibling = form.get(name);
      if (!sibling) continue;
      sibling.setValue(v);
      sibling.markAsDirty();
    }
  }

  // ── Hijri entry (AG1-T8) ──────────────────────────────────────────────────
  /** Hijri day, month and year inputs beside a date field, when the field's
   *  own option or the person's calendar setting asks for Hijri. */
  readonly hijriEntry = computed(() => {
    if (this.field().field_type !== 'date') return false;
    const own = (this.field().options as DateOptions | null)?.display_calendar;
    const calendar = own ?? this.prefs.calendar();
    return calendar === 'hijri' || calendar === 'both';
  });
  readonly hijriMonths = Array.from({ length: 12 }, (_, i) => i + 1);

  /** B2-T3: fields whose past values the history popover can put back. */
  readonly hasHistory = computed(() =>
    !!this.recordId() && !!this.entityName()
    && !['file', 'image', 'formula', 'rollup'].includes(this.field().field_type));

  /** Puts a past value back into the control; saving the form writes it. */
  restoreValue(value: unknown): void {
    this.ctrl.setValue(value);
    this.ctrl.markAsDirty();
  }

  /** Y2-T1: the control's moment for the `datetime-local` input. */
  localDateTime(): string {
    return this.format.toInput(this.ctrl.value);
  }

  /** Y2-T1: writes the moment the `datetime-local` input holds. */
  setDateTime(raw: string): void {
    const value = this.format.fromInput(raw);
    if (raw && !value) return;
    this.ctrl.setValue(value);
    this.ctrl.markAsDirty();
  }

  /** Whether this date-and-time field holds a day (`due_date`): it is
   * entered without a time, unless a stored value already carries one. */
  holdsDay(): boolean {
    const value: unknown = this.ctrl.value;
    return isDayField(this.field().name) && (!value || dayOf(value) !== null);
  }

  dayValue(): string {
    return dayOf(this.ctrl.value) ?? '';
  }

  setDay(raw: string): void {
    this.ctrl.setValue(raw ? `${raw}T00:00:00Z` : null);
    this.ctrl.markAsDirty();
  }

  /** A2-T3: the control's point as `lat,lng` text. */
  geoText(): string {
    const value: unknown = this.ctrl.value;
    if (value && typeof value === 'object' && 'lat' in value && 'lng' in value) {
      return `${(value as { lat: number }).lat},${(value as { lng: number }).lng}`;
    }
    return typeof value === 'string' ? value : '';
  }

  /** A2-T3: writes `lat,lng` text; the server stores it as `{lat, lng}`. */
  setGeo(raw: string): void {
    this.ctrl.setValue(raw.trim() === '' ? null : raw.trim());
    this.ctrl.markAsDirty();
  }

  /** B17-T7: the device is asked where it is, which can take a while; it could not say. */
  readonly locating = signal(false);
  readonly checkInFailed = signal(false);

  /** B17-T7: writes the device's position as the field's `lat,lng`. */
  checkIn(): void {
    this.locating.set(true);
    this.checkInFailed.set(false);
    this.asked.add(from(this.native.getPosition()).subscribe(position => {
      this.locating.set(false);
      this.checkInFailed.set(!position);
      if (position) this.setGeo(`${position.latitude.toFixed(6)},${position.longitude.toFixed(6)}`);
    }));
  }

  /** The Hijri date the control holds, if any. */
  hijriValue(): HijriParts | null {
    const value: unknown = this.ctrl.value;
    return typeof value === 'string' && value ? toHijri(value) : null;
  }

  hijriMonthName(month: number): string {
    return hijriMonthName(month, this.lang.current());
  }

  /** Writes the control from one changed Hijri part; a 30th that does not
   *  exist in that month becomes the 29th. */
  setHijriPart(part: keyof HijriParts, raw: string): void {
    const value = Number(raw);
    if (!Number.isInteger(value)) return;
    const today = toHijri(new Date().toISOString().slice(0, 10));
    const current = this.hijriValue() ?? today ?? { year: 1447, month: 1, day: 1 };
    const next = { ...current, [part]: value };
    const iso = fromHijri(next) ?? fromHijri({ ...next, day: Math.min(next.day, 29) });
    if (!iso) return;
    this.ctrl.setValue(iso);
    this.ctrl.markAsDirty();
  }

  // ── Formula state (U9, D-604) ─────────────────────────────────────────────
  // A formula's control is disabled (`EngineFormBase.buildFormGroup`), so it is
  // never submitted; its value is mirrored into a signal for the same OnPush
  // reason `currencyCtrlValue` is.
  private readonly formulaCtrlValue = signal<unknown>(null);
  private formulaCtrlValueSub?: Subscription;

  // ── Money state (A19-T5) ──────────────────────────────────────────────────
  // A money amount is stored in its own currency, the companion field
  // `<name>_currency`, and rounded to that currency's decimals; nothing is
  // converted here. A field with the `fx` option also has `<name>_base`, its
  // amount in the base currency, shown as a hint.
  readonly currencies = this.currency.currencies;
  private readonly currencyCodeValue = signal<string | null>(null);
  private currencyCodeSub?: Subscription;

  // ── A8-T5: a polymorphic id field ───────────────────────────────────────
  /** The field's polymorphic pair and the entities it may point at, if it is one. */
  readonly polymorphic = computed(() => {
    const options = this.field().options as unknown as { polymorphic?: { pair?: string; targets?: string[]; extends?: string } } | null;
    const poly = options?.polymorphic;
    if (!poly?.pair) return null;
    return { pair: poly.pair, targets: poly.targets?.length ? poly.targets : poly.extends ? [poly.extends] : [] };
  });

  /** The pair as the picker shows it. */
  polyValue(): RecordRef | null {
    const poly = this.polymorphic();
    if (!poly) return null;
    const form = this.cc.control as FormGroup;
    const id = form.get(this.field().name)?.value;
    const entity = form.get(poly.pair)?.value;
    return typeof id === 'string' && id && typeof entity === 'string' && entity ? { entity, id } : null;
  }

  /** Writes both attributes of the pair. */
  onPolyPicked(value: RecordRef | null): void {
    const poly = this.polymorphic();
    if (!poly) return;
    const form = this.cc.control as FormGroup;
    form.get(this.field().name)?.setValue(value?.id ?? null);
    form.get(poly.pair)?.setValue(value?.entity ?? null);
    form.markAsDirty();
  }

  // ── Form control access ───────────────────────────────────────────────────
  /** B17-T7: dials the field's number. */
  callPhone(): void {
    this.native.openTel(String(this.ctrl.value ?? ''));
  }

  /** B17-T7: opens a WhatsApp chat with the field's number. */
  whatsAppPhone(): void {
    this.native.openWhatsApp(String(this.ctrl.value ?? ''));
  }

  get ctrl(): AbstractControl {
    return (this.cc.control as FormGroup).get(this.field().name)!;
  }

  // ── Field-type helpers ────────────────────────────────────────────────────
  /** The record type a lookup finds its records in. */
  readonly target = computed(() => targetOf(this.field()) ?? '');

  private get choiceOpts(): ChoiceOptions | null {
    return this.field().field_type === 'choice'
      ? (this.field().options as ChoiceOptions | null)
      : null;
  }

  private get fileOpts(): FileOptions | null {
    return this.field().field_type === 'file'
      ? (this.field().options as FileOptions | null)
      : null;
  }

  isMulti():     boolean  { return !!(this.choiceOpts?.multi); }
  isFileMulti(): boolean  { return !!(this.fileOpts?.multi); }
  /** The choices, limited to what the record's rules allow now (A6-T2). */
  choices(): string[] {
    const all = this.choiceOpts?.choices ?? [];
    const allowed = this.policy?.allowedValues?.(this.field().name);
    return allowed ? all.filter(c => allowed.includes(c)) : all;
  }

  choiceOptions(): ComboOption[] {
    return this.choices().map(code => ({ value: code, label: this.choiceLabel(code) }));
  }

  /** A6-T2: the value a rule just cleared from this field, while it can be undone. */
  readonly clearedNote = computed(() => this.policy?.clearedValue?.(this.field().name) ?? null);

  undoClear(): void {
    this.policy?.undoClear?.(this.field().name);
  }

  /** M05/D-426 — `c`'s resolved label, falling back to the stored code
   * written as words when no translation exists (`choiceText`). The submitted form value stays the raw choice value either
   * way — only the on-screen text changes. */
  choiceLabel(c: string): string {
    return choiceText(c, this.choiceOpts?.option_labels, this.lang.current());
  }

  isSelected(c: string): boolean {
    const v = this.ctrl?.value;
    return Array.isArray(v) ? v.includes(c) : v === c;
  }

  /** Counts what happens to the control, which is no signal: somebody left it, its value changed, a save looked at it. */
  private readonly turn = signal(0);
  private turnSub?: Subscription;

  /** What is wrong with the value (A3-T7), once somebody was here or tried to save; null while nothing is.
   * An empty field nobody here can fill in says so in words of its own (`requiredLocked`). */
  readonly fault = computed((): { key: string; params: Record<string, unknown> } | null => {
    this.turn();
    const control = this.ctrl as AbstractControl | null;
    if (control?.touched && control.hasError('required')) {
      return this.locked() ? null : { key: 'fieldInput.isRequired', params: { field: this.caption() } };
    }
    // JSON is no JSON until its last bracket: that is said once somebody has left the box.
    return control?.touched || (control?.dirty && !control.hasError('json')) ? checkFailure(control.errors) : null;
  });
  /** What stands in the field is not accepted, here or by the server; the text below it says why. */
  readonly isRefused = computed(() => !!this.fault() || !!this.serverError());
  /** The lines under the box that are read out with it. */
  readonly describedBy = computed(() => [this.hint() && this.hintId(), this.fault() && this.faultId()].filter(Boolean).join(' ') || null);

  toggleChoice(c: string): void {
    if (!this.isMulti()) { this.ctrl.setValue(c); return; }
    const v: string[] = Array.isArray(this.ctrl.value) ? [...this.ctrl.value] : [];
    const idx = v.indexOf(c);
    if (idx >= 0) v.splice(idx, 1); else v.push(c);
    this.ctrl.setValue(v);
    this.ctrl.markAsDirty();
  }

  /** A2-T5: an encrypted text field (`options.encryption`) is shown masked until revealed. */
  encrypted(): boolean {
    const options = this.field().options as { encryption?: unknown } | null;
    return this.field().field_type === 'text' && !!options?.encryption;
  }

  /** Whether the person chose to see an encrypted value. */
  readonly revealed = signal(false);

  toggleReveal(): void {
    this.revealed.update(r => !r);
  }

  textType(): TextKind | 'password' {
    return this.encrypted() && !this.revealed() ? 'password' : textKind(this.field());
  }

  textPlaceholder(): string {
    switch (this.textType()) {
      case 'email': return 'name@example.com';
      case 'tel':   return this.lang.translate('fieldInput.phonePlaceholder');
      case 'url':   return 'https://...';
      default:      return '';
    }
  }

  // ── Money methods (A19-T5) ────────────────────────────────────────────────
  /** A companion of this money field (`_currency`, `_base`), if the form has it. */
  private moneyCompanion(suffix: string): AbstractControl | null {
    return (this.cc.control as FormGroup).get(`${this.field().name}${suffix}`) ?? null;
  }

  /** Whether the amount's currency can be picked here. */
  hasCurrencyPicker(): boolean { return this.moneyCompanion('_currency') !== null; }

  /** The amount's currency: its own, or the record's when it has none of its own to choose; else the base currency. */
  currencyCode(): string {
    const ofRecord = this.hasCurrencyPicker() ? null : this.row()?.['currency'];
    return this.currencyCodeValue() || (typeof ofRecord === 'string' && ofRecord) || this.currency.baseCurrency();
  }

  currencyDecimals(): number { return this.currency.decimals(this.currencyCode()); }

  /** The currencies to pick from; the amount's own is always among them. */
  currencyCodes(): string[] {
    const codes = this.currencies().map(c => c.code);
    const own = this.currencyCode();
    return codes.includes(own) ? codes : [own, ...codes];
  }

  /** The base amount hint, when the field converts and the base differs. */
  currencyBaseHint(): string | null {
    const base = this.moneyCompanion('_base')?.value;
    if (base === null || base === undefined || base === '') return null;
    const n = Number(base);
    if (!Number.isFinite(n) || this.currencyCode() === this.currency.baseCurrency()) return null;
    return this.lang.translate('fieldInput.baseAmount', {
      amount: this.currency.format(n, this.currency.baseCurrency()),
    });
  }

  /** Sets the amount's currency (the `_currency` companion). */
  onCurrencyCodeChange(code: string): void {
    const companion = this.moneyCompanion('_currency');
    if (!companion) return;
    companion.setValue(code);
    companion.markAsDirty();
    this.currencyCodeValue.set(code);
  }

  /** Several controls, or none a label can point at: its name heads the group. */
  readonly holdsParts = computed(() => this.field().field_type === 'rich_text'
    || (this.field().field_type === 'choice' && this.isMulti()));

  /** A field with much in it takes the whole row of the form. */
  isWideField(): boolean {
    const type = this.field().field_type;
    return type === 'file' || type === 'rich_text' || type === 'json' || (type === 'choice' && this.isMulti()) || this.long();
  }

  // ── Formula methods (U9, D-604) ───────────────────────────────────────────
  /** A10-T6: the rollup's explain list is open. */
  readonly rollupExplainOpen = signal(false);

  /** How the value comes about, for a field the server calculates. */
  computedNote(): string {
    if (this.field().field_type === 'formula') return this.lang.translate('fieldInput.formulaHint');
    if (this.field().field_type !== 'rollup') return '';
    const options = this.field().options as { function?: string; path?: { entity?: string }[] } | null;
    const entity = options?.path?.at(-1)?.entity;
    const records = entity ? this.names.type(entity)?.name ?? '' : '';
    return this.lang.translate('fieldInput.rollupHint', { records: records || 'none', function: options?.function ?? 'other' });
  }

  /** The formula as its builder wrote it, on pointing. */
  formulaExpression(): string { return (this.field().options as Partial<FormulaOptions> | null)?.expression ?? ''; }

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  ngOnInit(): void {
    this.turnSub = this.ctrl?.events.subscribe(() => this.turn.update(n => n + 1));
    const value = this.ctrl?.value;
    if (this.field().field_type === 'currency') {
      const companion = this.moneyCompanion('_currency');
      if (companion) {
        const code = companion.value;
        this.currencyCodeValue.set(typeof code === 'string' && code ? code : null);
        this.currencyCodeSub = companion.valueChanges.subscribe(v =>
          this.currencyCodeValue.set(typeof v === 'string' && v ? v : null));
      }
    }
    if (this.field().field_type === 'formula' || this.field().field_type === 'rollup') {
      this.formulaCtrlValue.set(value ?? null);
      this.formulaCtrlValueSub = this.ctrl.valueChanges.subscribe(v => this.formulaCtrlValue.set(v));
    }
  }

  ngOnDestroy(): void {
    this.forget();
    this.turnSub?.unsubscribe();
    this.currencyCodeSub?.unsubscribe();
    this.formulaCtrlValueSub?.unsubscribe();
  }
}
