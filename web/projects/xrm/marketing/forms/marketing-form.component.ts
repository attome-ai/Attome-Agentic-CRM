import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { type FormGroup, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ATTOME_CONFIG, LocalFormat, TranslatePipe } from '@attome/base';
import { ComboComponent, type ComboOption } from '@attome/base/ui';
import type { FieldSchema } from '@attome/xrm';
import { AccessService } from '@attome/xrm/core/access/data';
import { EngineFormBase, FormSectionComponent, XrmBaseFormComponent, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';
import { choicesOf } from '@attome/xrm/core/entity/shared';
import { QueryService, answerTo } from '@attome/xrm/core/query/data';
import { map } from 'rxjs';
import { WebsiteCodeComponent } from './website-code.component';
import { type AskedQuestion, type FormQuestion, type Purpose, type WebsiteForm, fieldMapOf, ownName, purposesOf, questionsOf } from './website-form';

/** The fields a visitor can fill: what a browser sends is always a text. */
const ASKABLE: readonly string[] = ['text', 'choice', 'date'];

/**
 * E10-T2: a form for a website (`marketing_form`): what it asks, where each
 * answer goes, what visitors may agree to and what they see afterwards; and,
 * once it is saved, the code that puts it on a web page.
 */
@Component({
  selector: 'xrm-marketing-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, FormSectionComponent, ReactiveFormsModule, RouterLink, TranslatePipe, WebsiteCodeComponent, XrmBaseFormComponent, XrmTabDirective],
  templateUrl: './marketing-form.component.html',
})
export class MarketingFormComponent extends EngineFormBase {
  private readonly queries = inject(QueryService);
  private readonly format = inject(LocalFormat);
  private readonly access = inject(AccessService);
  private readonly config = inject(ATTOME_CONFIG);
  private readonly viewDestroyRef = inject(DestroyRef);

  /** What the form holds now, saved or not. */
  private readonly now = signal<Record<string, unknown>>({});
  protected readonly target = computed(() => (this.now()['target_entity'] === 'contact' ? 'contact' : 'lead'));
  protected readonly published = computed(() => this.now()['is_published'] === true);
  protected readonly questions = computed(() => questionsOf(this.now()['field_map']));
  protected readonly agreed = computed(() => purposesOf(this.now()['consent_purposes']));

  protected readonly schemaOf = answerTo(() => this.target(), target => this.svc.getSchema(target));
  protected readonly fields = computed<readonly FieldSchema[]>(() => this.schemaOf.value()?.fields ?? []);
  protected readonly offered = computed<ComboOption[]>(() => this.fields()
    .filter(field => ASKABLE.includes(field.field_type) && !several(field) && !field.is_read_only && !this.questions().some(one => one.attribute === field.name))
    .map(field => ({ value: field.name, label: field.display_name || field.name })));

  /** The purposes people are asked to agree to; whoever may not read them types their keys. */
  protected readonly known = answerTo(() => 'audit_consent_purpose', entity => this.queries.execute({ entity, page_size: 100 }).pipe(map(answer => answer.data.records as Record<string, unknown>[])));
  protected readonly purposes = computed<readonly Purpose[] | null>(() => {
    const known = this.known.value();
    if (!known) return null;
    const all = known.flatMap(row => (typeof row['key'] === 'string' ? [{ key: row['key'], label: String(row['description'] || '') || inWords(row['key']) }] : []));
    // One that was taken out of the list since stays visible, or nobody could untick it.
    return [...all, ...this.agreed().filter(key => !all.some(one => one.key === key)).map(key => ({ key, label: inWords(key) }))];
  });

  // ── what is still missing ──────────────────────────────────────────────
  protected readonly asksForEmail = computed(() => this.questions().some(one => one.attribute === 'email'));
  /** Fields without which nobody new can be saved; a lead without a name is named by the email address. */
  protected readonly missing = computed(() => this.format.list(this.fields()
    .filter(field => field.is_required && !field.is_read_only && ASKABLE.includes(field.field_type) && !['email', 'is_active'].includes(field.name) && !(this.target() === 'lead' && field.name === 'name') && !this.questions().some(one => one.attribute === field.name))
    .map(field => field.display_name || field.name)));

  // ── the code for a website ─────────────────────────────────────────────
  protected readonly website = computed<WebsiteForm | null>(() => {
    const id = this.id();
    const all = this.purposes() ?? this.agreed().map(key => ({ key, label: inWords(key) }));
    return id ? {
      origin: this.config.apiUrl || location.origin, id, utm: this.now()['capture_utm'] !== false,
      questions: this.questions().map(one => this.asked(one)), purposes: all.filter(one => this.agreed().includes(one.key)),
      texts: { send: this.lang.translate('marketingForm.send'), thanks: this.lang.translate('marketingForm.thanks'), failed: this.lang.translate('marketingForm.failed') },
    } : null;
  });
  private readonly settled = toSignal(this.access.ready().pipe(map(() => true)), { initialValue: false });
  protected readonly mayAdminister = computed(() => this.settled() && this.access.hasPrivilege('system.admin'));

  constructor() {
    super();
    // The controls are there once the schema is, and the record is written into them later still.
    effect(() => {
      const form = this.form();
      untracked(() => this.follow(form));
    });
  }

  protected override defineTabs(): XrmFormTabDef[] {
    const say = (key: string) => this.lang.translate(key);
    return [
      { id: 'details', label: say('xrmForm.tabs.details'), icon: 'las la-list-alt' },
      ...(this.isEdit() ? [{ id: 'website', label: say('marketingForm.website'), icon: 'las la-code' }] : []),
      ...recordTabDefs(this.name(), say),
    ];
  }

  protected goesTo(attribute: string): string {
    const field = this.fields().find(one => one.name === attribute);
    if (field) return this.lang.translate('marketingForm.goesTo', { field: field.display_name || field.name });
    return this.fields().length ? this.lang.translate('marketingForm.gone', { field: attribute }) : '';
  }

  protected add(option: ComboOption | null): void {
    if (option) this.write([...this.questions(), { name: ownName(option.label, this.questions()), attribute: option.value }]);
  }
  /** An emptied question gets its old words back: visitors need some. */
  protected rename(at: number, box: HTMLInputElement): void {
    const all = this.questions();
    if (box.value.trim()) this.write(all.map((one, i) => (i === at ? { ...one, name: ownName(box.value, all.filter((_, other) => other !== at)) } : one)));
    box.value = this.questions()[at].name;
  }
  protected moveUp(at: number): void {
    const all = [...this.questions()];
    [all[at - 1], all[at]] = [all[at], all[at - 1]];
    this.write(all);
  }
  protected drop(at: number): void { this.write(this.questions().filter((_, i) => i !== at)); }

  protected agree(key: string, on: boolean): void {
    const rest = this.agreed().filter(one => one !== key);
    this.put('consent_purposes', (on ? [...rest, key] : rest).join(',') || null);
  }

  private asked({ name, attribute }: FormQuestion): AskedQuestion {
    const field = this.fields().find(one => one.name === attribute);
    const kind = attribute === 'email' ? 'email' : field?.field_type === 'choice' ? 'choice' : field?.field_type === 'date' ? 'date' : 'text';
    return { name, kind, required: kind === 'email' || !!field?.is_required, choices: field && kind === 'choice' ? choicesOf(field, this.lang.current()) : [] };
  }

  private write(questions: readonly FormQuestion[]): void { this.put('field_map', fieldMapOf(questions)); }
  /** `markAsDirty()` first: the form reads whether it was changed when the value changes. */
  private put(name: string, value: string | null): void {
    const control = this.form().get(name);
    control?.markAsDirty();
    control?.setValue(value);
  }

  private follow(form: FormGroup): void {
    const read = () => this.now.set(form.getRawValue() as Record<string, unknown>);
    read();
    form.valueChanges.pipe(takeUntilDestroyed(this.viewDestroyRef)).subscribe(read);
  }
}

const several = (field: FieldSchema): boolean => (field.options as { multi?: boolean } | null)?.multi === true;
/** `product_news` → "Product news". */
const inWords = (key: string): string => { const words = key.replace(/[_-]+/g, ' ').trim(); return words.charAt(0).toUpperCase() + words.slice(1); };
