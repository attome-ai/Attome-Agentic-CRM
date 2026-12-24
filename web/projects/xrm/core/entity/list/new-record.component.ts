import { ChangeDetectionStrategy, Component, booleanAttribute, computed, effect, inject, input, output, signal } from '@angular/core';
import { Router } from '@angular/router';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import type { Page } from '@attome/base';
import { MenuComponent, ModalComponent } from '@attome/base/ui';
import { entityFormRoute } from '@attome/xrm/core/entity/data';
import { catchError, forkJoin, map, of } from 'rxjs';

/** A kind of this record the person may add (`GET /api/v1/{entity}/record-types`, A27-T4). */
export interface RecordTypeOption {
  code: string;
  label_en: string;
  label_ar: string | null;
  form: string | null;
  is_default: boolean;
}

/** A question a template asks before it fills a record (`TemplatePrompt`). */
export interface TemplatePrompt {
  field: string;
  label_en: string;
  label_ar: string | null;
  required: boolean;
}

/** A ready-made record the person may start from (`OfferedTemplate`, B8-T3). */
export interface OfferedTemplate {
  id: string;
  label_en: string;
  label_ar: string | null;
  prompts: TemplatePrompt[];
  children: number;
}

/** The questions a template needs an answer to and has none for. Pure. */
export function missingAnswers(template: OfferedTemplate, answers: Readonly<Record<string, string>>): string[] {
  return template.prompts.filter(prompt => prompt.required && !(answers[prompt.field] ?? '').trim()).map(prompt => prompt.field);
}

/**
 * "New …": one button that adds the usual kind of record. Where there are
 * other kinds or ready-made ones, a second button beside it lists them.
 */
@Component({
  selector: 'xrm-new-record',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MenuComponent, ModalComponent, TranslatePipe],
  template: `
    <span class="btn-split">
      <button type="button" [class]="look()" data-testid="new-record" [disabled]="busy()" (click)="create.emit(usual()?.code ?? null)">
        <i class="las la-plus" aria-hidden="true"></i><span dir="auto">{{ label() }}</span>
      </button>
      @if (others().length || templates().length) {
        <base-menu testId="new-record-other" icon="las la-angle-down" iconOnly [label]="'recordList.new.other' | translate" [buttonClass]="look() + ' btn-more'" [disabled]="busy()">
          @for (type of others(); track type.code) {
            <button type="button" role="menuitem" [attr.data-record-type]="type.code" (click)="create.emit(type.code)">{{ named(type) }}</button>
          }
          @if (templates().length) {
            <p class="menu-title">{{ 'recordList.new.template' | translate }}</p>
            @for (template of templates(); track template.id) {
              <button type="button" role="menuitem" [attr.data-template]="template.id" (click)="choose(template)">{{ named(template) }}</button>
            }
          }
        </base-menu>
      }
    </span>
    <base-modal testId="new-from-template" [open]="!!asking()" [heading]="heading()" [lead]="lead()" (closed)="stop()">
      @if (asking(); as template) {
        <form id="new-from-template" class="field-stack" novalidate (submit)="$event.preventDefault(); start(template)">
          @for (prompt of template.prompts; track prompt.field) {
            <label class="field">
              <span>{{ named(prompt) }}</span>
              <input type="text" dir="auto" [required]="prompt.required" [attr.data-prompt]="prompt.field" [value]="answers()[prompt.field] ?? ''"
                     [attr.aria-invalid]="missing().includes(prompt.field) || null" (input)="answer(prompt.field, $any($event.target).value)" />
              @if (missing().includes(prompt.field)) { <span class="field-error">{{ 'xrmForm.fieldError.required' | translate }}</span> }
            </label>
          }
          @if (error(); as text) {
            <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p>
          }
        </form>
      }
      <ng-container modalActions>
        <button type="button" class="btn" [disabled]="busy()" (click)="stop()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="new-from-template" class="btn btn-primary" data-testid="template-create" [disabled]="busy()">
          {{ 'xrmForm.create' | translate }}
        </button>
      </ng-container>
    </base-modal>
  `,
  styles: ':host { display: contents; }',
})
export class NewRecordComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly router = inject(Router);

  readonly entity = input.required<string>();
  readonly label = input.required<string>();
  /** Whether it is the page's main button. */
  readonly main = input(false, { transform: booleanAttribute });
  /** The chosen kind; `null` where there are none, and the server then takes the usual one. */
  readonly create = output<string | null>();

  readonly types = signal<readonly RecordTypeOption[]>([]);
  readonly templates = signal<readonly OfferedTemplate[]>([]);
  protected readonly look = computed(() => (this.main() ? 'btn btn-primary' : 'btn'));
  protected readonly usual = computed(() => this.types().find(type => type.is_default) ?? this.types().at(0) ?? null);
  protected readonly others = computed(() => this.types().filter(type => type !== this.usual()));

  /** The template whose questions are open. */
  protected readonly asking = signal<OfferedTemplate | null>(null);
  protected readonly answers = signal<Readonly<Record<string, string>>>({});
  protected readonly missing = signal<readonly string[]>([]);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly heading = computed(() => {
    const template = this.asking();
    return template ? this.named(template) : '';
  });
  protected readonly lead = computed(() => {
    const count = this.asking()?.children ?? 0;
    return count ? this.lang.translate('recordList.new.children', { count, n: this.format.number(count) }) : '';
  });

  constructor() {
    effect(onCleanup => {
      const entity = this.entity();
      this.types.set([]);
      this.templates.set([]);
      // Nothing to offer, or no right to see it: the plain button.
      const list = <T>(path: string, query?: Record<string, string>) => this.sdk.get<Page<T>>(path, query ? { query } : undefined)
        .pipe(map(page => page.items ?? []), catchError(() => of<T[]>([])));
      const reading = forkJoin([
        list<RecordTypeOption>(`/api/v1/${entity}/record-types`),
        list<OfferedTemplate>('/api/v1/record-templates', { entity }),
      ]).subscribe(([types, templates]) => {
        this.types.set(types);
        this.templates.set(templates);
      });
      onCleanup(() => reading.unsubscribe());
    });
  }

  protected named({ label_en, label_ar }: { label_en: string; label_ar: string | null }): string {
    return this.lang.current() === 'ar' && label_ar ? label_ar : label_en;
  }

  protected choose(template: OfferedTemplate): void {
    this.answers.set({});
    this.missing.set([]);
    this.error.set(null);
    this.asking.set(template);
    if (!template.prompts.length && !template.children) this.start(template);
  }

  protected answer(field: string, text: string): void {
    this.answers.update(answers => ({ ...answers, [field]: text }));
    this.missing.update(fields => fields.filter(each => each !== field));
  }

  protected stop(): void {
    if (!this.busy()) this.asking.set(null);
  }

  protected start(template: OfferedTemplate): void {
    if (this.busy()) return;
    this.missing.set(missingAnswers(template, this.answers()));
    if (this.missing().length) return;
    const answers = Object.fromEntries(Object.entries(this.answers()).map(([field, text]) => [field, text.trim()]).filter(([, text]) => text));
    this.busy.set(true);
    this.error.set(null);
    this.sdk.post<{ entity: string; id: string }>(`/api/v1/record-templates/${template.id}/create`, { body: { answers } }).subscribe({
      next: made => {
        this.busy.set(false);
        this.asking.set(null);
        void this.router.navigate(entityFormRoute(made.entity), { queryParams: { id: made.id } });
      },
      error: (error: ApiError) => {
        this.busy.set(false);
        this.error.set(this.lang.errorText(error));
      },
    });
  }
}
