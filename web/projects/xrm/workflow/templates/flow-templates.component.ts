import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe, newId } from '@attome/base';
import { MessageComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, pageWork } from '@attome/base/ui';
import { apiName, humanise } from '@attome/xrm/core/admin/data';
import { FieldPickerComponent, PeoplePickerComponent, RecordPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { shippedArabic } from '@attome/xrm/core/shipped-names';
import { type Observable, catchError, from, map, mergeMap, of, switchMap, throwError, toArray } from 'rxjs';

import { type VersionDetail, WorkflowAdminService } from '../services/workflow-admin.service';
import { type FlowTemplate, type TemplateParameter, askedAs, isBlank, startValues } from './flow-template';

const TEMPLATES = '/api/v1/admin/model/flow_template';
/** From how many templates on they can be searched. */
const MANY = 9;

/**
 * Flow templates (M6-T4): ready flows that ask for what differs, a record
 * type, a person, an amount, and become a flow of one's own. A flow can be
 * kept as a template as well.
 */
@Component({
  selector: 'xrm-flow-templates',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FieldPickerComponent, MessageComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, PeoplePickerComponent, RecordPickerComponent, TranslatePipe, TypePickerComponent,
  ],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'flowTemplates.title' | translate" [lead]="'flowTemplates.lead' | translate">
        @if (flows.value()?.length) { <button type="button" class="btn" data-act="keep" (click)="keep()">{{ 'flowTemplates.keep' | translate }}</button> }
      </base-page-header>
      @if (!chosen() && !keeping()) { <base-outcome [work]="work" /> }

      @if (templates.value(); as all) {
        @if (all.length >= many) {
          <input type="search" class="search" data-testid="template-search" [attr.aria-label]="'flowTemplates.search' | translate" [placeholder]="'flowTemplates.search' | translate"
                 [value]="wanted()" (input)="wanted.set($any($event.target).value)">
        }
        <ul class="card-grid" data-testid="flow-templates">
          @for (one of shown(); track one.id) {
            <li class="card field-stack">
              <h2 dir="auto">{{ nameOf(one) }}</h2>
              @if (textOf(one); as text) { <p class="muted" dir="auto">{{ text }}</p> }
              <button type="button" class="btn" [attr.data-template]="one.id" [attr.aria-label]="'flowTemplates.useNamed' | translate: { name: nameOf(one) }" (click)="open(one)">{{ 'flowTemplates.use' | translate }}</button>
            </li>
          }
        </ul>
        @if (!all.length) { <base-message kind="empty" icon="las la-project-diagram" [heading]="'flowTemplates.none' | translate" [text]="'flowTemplates.noneText' | translate" /> }
        @else if (!shown().length) { <base-message kind="empty" [heading]="'ui.nothingFound' | translate" /> }
      } @else if (templates.error(); as error) {
        <base-message kind="error" [text]="error" (retry)="turn.set(turn() + 1)" />
      } @else {
        <base-message kind="loading" />
      }
    </section>

    @if (chosen(); as template) {
      <base-modal side testId="use-template" [open]="true" [heading]="nameOf(template)" [lead]="textOf(template)" (closed)="chosen.set(null)">
        <form id="use-template" class="field-stack" (submit)="$event.preventDefault(); start()">
          <base-outcome [work]="work" />
          <label class="field"><span>{{ 'flowTemplates.flowName' | translate }}</span>
            <input #title type="text" dir="auto" required maxlength="200" autocomplete="off" data-testid="flow-name" [value]="flowName()" (input)="flowName.set(title.value)">
          </label>
          <label class="field"><span>{{ 'workflowForm.logicalName' | translate }}</span>
            <input #own type="text" dir="ltr" class="mono-input" required maxlength="63" pattern="[a-z][a-z0-9_]*" autocomplete="off" spellcheck="false" data-testid="flow-code" [value]="code()" (input)="ownCode.set(own.value)">
            <span class="hint">{{ 'workflowForm.logicalNameHelp' | translate }}</span>
          </label>
          @for (one of asked(); track one.name) {
            <div class="field">
              <label [for]="'given-' + one.name" dir="auto">{{ one.label }}</label>
              @switch (one.as) {
                @case ('entity') { <xrm-type-picker required [inputId]="'given-' + one.name" [value]="text(one.name)" (valueChange)="give(one.name, $event)" /> }
                @case ('attribute') { <xrm-field-picker required [entity]="text(one.of)" [inputId]="'given-' + one.name" [value]="text(one.name)" (valueChange)="give(one.name, $event)" /> }
                @case ('user') { <xrm-record-picker required [inputId]="'given-' + one.name" [value]="text(one.name)" (valueChange)="give(one.name, $event)" /> }
                @case ('record') { <xrm-record-picker required [entity]="one.entity" [inputId]="'given-' + one.name" [value]="text(one.name)" (valueChange)="give(one.name, $event)" /> }
                @case ('users') { <xrm-people-picker [inputId]="'given-' + one.name" [ids]="people(one.name)" (idsChange)="give(one.name, $event)" /> }
                @case ('number') { <input type="number" step="any" required [id]="'given-' + one.name" [value]="given()[one.name] ?? ''" (input)="count(one.name, $any($event.target))"> }
                @case ('seconds') {
                  <input type="number" min="0" step="1" required [id]="'given-' + one.name" [value]="given()[one.name] ?? ''" (input)="count(one.name, $any($event.target))">
                  @if (span(one.name); as span) { <span class="hint" data-testid="wait">{{ span }}</span> }
                }
                @default { <input type="text" dir="auto" required [id]="'given-' + one.name" [value]="given()[one.name] ?? ''" (input)="give(one.name, $any($event.target).value)"> }
              }
              @if (wrong()[one.name]; as text) { <span class="field-error" role="alert">{{ text }}</span> }
            </div>
          }
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="chosen.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="use-template" class="btn btn-primary" [disabled]="work.busy()">{{ 'flowTemplates.start' | translate }}</button>
        </ng-container>
      </base-modal>
    }

    @if (keeping()) {
      <base-modal testId="keep-template" [open]="true" [heading]="'flowTemplates.keep' | translate" [lead]="'flowTemplates.keepLead' | translate" (closed)="keeping.set(false)">
        <form id="keep-template" class="field-stack" (submit)="$event.preventDefault(); save(flow.value, name.value, about.value)">
          <base-outcome [work]="work" />
          <label class="field"><span>{{ 'flowTemplates.fromFlow' | translate }}</span>
            <select #flow required data-testid="from-flow">
              <option value="">{{ 'flowTemplates.chooseFlow' | translate }}</option>
              @for (one of flows.value() ?? []; track one.id) { <option [value]="one.id">{{ one.name }}</option> }
            </select>
          </label>
          <label class="field"><span>{{ 'flowTemplates.templateName' | translate }}</span>
            <input #name type="text" dir="auto" required maxlength="63" autocomplete="off" data-testid="template-name" (input)="badName.set(false)">
            @if (badName()) { <span class="field-error" role="alert">{{ 'flowTemplates.latin' | translate }}</span> } @else { <span class="hint">{{ 'flowTemplates.latin' | translate }}</span> }
          </label>
          <label class="field"><span>{{ 'flowTemplates.about' | translate }}</span>
            <textarea #about dir="auto" rows="3" maxlength="500" data-testid="template-about"></textarea>
          </label>
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="keeping.set(false)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="keep-template" class="btn btn-primary" [disabled]="work.busy()">{{ 'flowTemplates.save' | translate }}</button>
        </ng-container>
      </base-modal>
    }
  `,
})
export class FlowTemplatesComponent {
  private readonly sdk = inject(SdkService);
  private readonly flowsOf = inject(WorkflowAdminService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly router = inject(Router);

  protected readonly many = MANY;
  protected readonly turn = signal(0);
  protected readonly work = pageWork();
  protected readonly templates = answerTo(() => this.turn() + 1, () => this.all());
  protected readonly flows = answerTo(() => true, () => this.flowsOf.listDefinitions(true));

  protected readonly wanted = signal('');
  protected readonly shown = computed(() => {
    const wanted = this.wanted().trim().toLowerCase();
    return (this.templates.value() ?? []).filter(one => `${this.nameOf(one)} ${this.textOf(one)}`.toLowerCase().includes(wanted))
      .sort((a, b) => this.nameOf(a).localeCompare(this.nameOf(b)));
  });

  /** The template that is being filled in, and what was given so far. */
  protected readonly chosen = signal<FlowTemplate | null>(null);
  protected readonly given = signal<Record<string, unknown>>({});
  protected readonly wrong = signal<Record<string, string>>({});
  protected readonly flowName = signal('');
  /** The name for programs, once it was typed; before that it follows the name. */
  protected readonly ownCode = signal<string | null>(null);
  protected readonly code = computed(() => this.ownCode() ?? apiName(this.flowName()));
  protected readonly asked = computed(() => {
    const template = this.chosen();
    return (template?.parameters ?? []).map(one => ({
      name: one.name, label: this.labelOf(one), of: null, entity: '', ...askedAs(one, template as FlowTemplate),
    }));
  });

  protected readonly keeping = signal(false);
  protected readonly badName = signal(false);

  protected nameOf(one: FlowTemplate): string {
    const name = humanise(one.name);
    return (this.lang.current() === 'ar' && shippedArabic(name)) || name;
  }
  protected textOf(one: FlowTemplate): string {
    return (this.lang.current() === 'ar' ? one.description_ar || one.description_en : one.description_en || one.description_ar) ?? '';
  }

  protected open(template: FlowTemplate): void {
    this.work.clear();
    this.given.set(startValues(template));
    this.wrong.set({});
    this.flowName.set(this.nameOf(template));
    this.ownCode.set(this.lang.current() === 'ar' ? apiName(template.name) : null);
    this.chosen.set(template);
  }

  protected text(name: string | null): string | null {
    const value = name === null ? null : this.given()[name];
    return typeof value === 'string' && value ? value : null;
  }
  protected people(name: string): readonly string[] {
    const value = this.given()[name];
    return Array.isArray(value) ? value : [];
  }
  protected give(name: string, value: unknown): void {
    this.given.update(given => ({ ...given, [name]: value }));
    this.wrong.update(({ [name]: _, ...others }) => others);
  }
  protected count(name: string, field: HTMLInputElement): void { this.give(name, field.value === '' ? null : field.valueAsNumber); }
  /** A wait of 259,200 seconds is three days. */
  protected span(name: string): string {
    const seconds = this.given()[name];
    return typeof seconds === 'number' && seconds >= 60 ? this.format.duration(seconds * 1000) : '';
  }

  protected async start(): Promise<void> {
    const template = this.chosen();
    if (!template || this.work.busy()) return;
    const args = Object.fromEntries(Object.entries(this.given()).filter(([, value]) => !isBlank(value)));
    const missing = this.asked().filter(one => !(one.name in args)).map(one => [one.name, this.say('missing')]);
    this.wrong.set(Object.fromEntries(missing));
    if (missing.length) return;
    const made = await this.work.run(this.make(template.id, args), undefined, this.say('taken'));
    if (!made) return;
    const { flow, version, issues } = made.answer;
    if (issues.length) {
      this.wrong.set(Object.fromEntries(issues.map(issue => [issue.path.split('/').at(-1) ?? '', this.say(issue.code === 'missing' ? 'missing' : 'unfit')])));
      return;
    }
    // A flow whose first version could not be made is there all the same; its own page offers to make one.
    void (version
      ? this.router.navigate(['/xrm/admin/workflow/definitions', flow, 'versions', version.id, 'design'])
      : this.router.navigate(['/xrm/entity/workflow_definition/form'], { queryParams: { id: flow } }));
  }

  protected keep(): void {
    this.work.clear();
    this.badName.set(false);
    this.keeping.set(true);
  }

  /** Keeps the newest version of a flow as a template that asks for nothing. */
  protected async save(flow: string, typed: string, about: string): Promise<void> {
    const [id, name] = [newId(), apiName(typed)];
    this.badName.set(!name);
    if (!name || this.work.busy()) return;
    const kept = await this.work.run(this.newest(flow).pipe(
      switchMap(({ graph }) => this.sdk.post(`${TEMPLATES}/${id}/commands`, { body: { base_hash: '', name, commands: [
        { op: 'set', path: `/description_${this.lang.current() === 'ar' ? 'ar' : 'en'}`, value: about.trim() || typed.trim() },
        { op: 'set', path: '/parameters', value: [] },
        { op: 'set', path: '/graph', value: graph },
      ] } })),
      switchMap(() => this.sdk.post(`${TEMPLATES}/${id}/publish`, { body: {} })),
    ), this.lang.translate('flowTemplates.kept', { name: humanise(name) }), this.say('templateTaken'));
    if (!kept) return;
    this.keeping.set(false);
    this.turn.update(turn => turn + 1);
  }

  /** Every template that is in use, with what it asks for. */
  private all(): Observable<FlowTemplate[]> {
    return this.sdk.get<{ items: { id: string; name: string; state: string }[] }>(TEMPLATES, { query: { page_size: '200' } }).pipe(
      switchMap(page => from(page.items.filter(one => one.state === 'published'))),
      mergeMap(({ id, name }) => this.sdk.get<{ doc: Omit<FlowTemplate, 'id' | 'name'> }>(`${TEMPLATES}/${id}`).pipe(map(({ doc }) => ({ ...doc, id, name }))), 6),
      toArray(),
    );
  }

  private make(template: string, args: Record<string, unknown>): Observable<{ flow: string; version: VersionDetail | null; issues: { path: string; code: string }[] }> {
    return this.sdk.post<{ graph: unknown; issues: { path: string; code: string }[] }>(`${TEMPLATES}/${template}/instantiate`, { body: { args } }).pipe(
      switchMap(({ graph, issues }) => issues.length ? of({ flow: '', version: null, issues })
        : this.flowsOf.createDefinition({ logicalname: this.code(), name: this.flowName().trim() }).pipe(
          switchMap(({ id: flow }) => this.flowsOf.createVersion(flow, { graph }).pipe(
            map(version => ({ flow, version, issues })), catchError(() => of({ flow, version: null, issues })),
          )),
        )),
    );
  }

  private newest(flow: string): Observable<VersionDetail> {
    return this.flowsOf.getDefinition(flow).pipe(switchMap(({ versions }) => {
      const newest = versions.reduce<(typeof versions)[number] | null>((best, one) => (best && best.version_number > one.version_number ? best : one), null);
      return newest ? this.flowsOf.getVersion(flow, newest.id)
        : throwError((): ApiError => ({ kind: 'validation', status: 422, message: this.say('noSteps') }));
    }));
  }

  private labelOf(one: TemplateParameter): string {
    return (this.lang.current() === 'ar' ? one.label_ar || one.label_en : one.label_en || one.label_ar) || humanise(one.name);
  }
  private say(key: string): string { return this.lang.translate(`flowTemplates.${key}`); }
}
