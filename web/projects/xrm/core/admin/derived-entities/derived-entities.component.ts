import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { ComboComponent, type ComboOption, type DataColumn, DataTableComponent, MenuComponent, ModalComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { apiName } from '@attome/xrm/core/admin/data';
import { ExpressionEditorComponent } from '@attome/xrm/core/admin/expression-editor';
import { RecordPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import type { Observable } from 'rxjs';

/** A derived record type as `/api/v1/admin/derived-entities` lists it. */
export interface DerivedEntityDef {
  name: string;
  anchor: string;
  condition: string;
  /** `live` or `stored`. */
  mode: string;
}

/** What a condition selects (`POST …/preview`). */
export interface DerivedPreview {
  matching: number;
  entering: number;
  leaving: number | null;
  sample: { id: string; name: string | null }[];
}

const DERIVED = '/api/v1/admin/derived-entities';
const at = (base: string, name: string, part = '') => `${base}/${encodeURIComponent(name)}${part}`;
const NEW: DerivedEntityDef = { name: '', anchor: '', condition: '', mode: 'live' };

/**
 * A26-T5: derived record types. Each is the records of another type that
 * match a condition over their own fields, under a name of its own and only
 * for reading (A26-T1). Builders write or change one beside what it would
 * select, do something with all of its records, and let one continue that
 * the surge guard paused.
 */
@Component({
  selector: 'xrm-derived-entities',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ComboComponent, DataTableComponent, ExpressionEditorComponent, MenuComponent, ModalComponent, PageHeaderComponent, RecordPickerComponent, RowActionsDirective, TranslatePipe,
    TypePickerComponent,
  ],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'derivedEntitiesPage.title' | translate" [lead]="'derivedEntitiesPage.intro' | translate">
        <button type="button" class="btn-primary" data-testid="new-derived" (click)="edit(null)"><i class="las la-plus" aria-hidden="true"></i>{{ 'derivedEntitiesPage.new' | translate }}</button>
      </base-page-header>
      @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }

      <base-data-table rowKey="name" sort="name" testId="derived" [columns]="columns()" [rows]="items.value()" [error]="items.error()" [label]="'derivedEntitiesPage.title' | translate"
                       [emptyHeading]="'derivedEntitiesPage.none' | translate" [emptyText]="'derivedEntitiesPage.noneText' | translate" (retry)="again()">
        <ng-template [baseRowActions]="items.value()" let-row>
          <button type="button" class="btn btn-sm" [attr.data-edit]="row.name" (click)="edit(row)">{{ 'derivedEntitiesPage.edit' | translate }}</button>
          <base-menu iconOnly icon="las la-ellipsis-h" align="end" buttonClass="icon-btn icon-btn-small" [testId]="'menu-' + row.name" [label]="'derivedEntitiesPage.more' | translate">
            <button type="button" role="menuitem" [attr.data-act]="row.name" (click)="act(row)">{{ 'derivedEntitiesPage.act' | translate }}</button>
            @if (row.mode === 'stored') { <button type="button" role="menuitem" [attr.data-resume]="row.name" (click)="resume(row)">{{ 'derivedEntitiesPage.resume' | translate }}</button> }
            <button type="button" role="menuitem" class="danger" [attr.data-delete]="row.name" (click)="remove(row)">{{ 'derivedEntitiesPage.delete' | translate }}</button>
          </base-menu>
        </ng-template>
      </base-data-table>

      <base-modal side wide testId="derived-form" [open]="draft() !== null" [heading]="(before() ? 'derivedEntitiesPage.editOne' : 'derivedEntitiesPage.new') | translate" (closed)="draft.set(null)">
        @if (draft(); as one) {
          <form id="derived-form" class="field-stack" (submit)="$event.preventDefault(); save()">
            <label class="field"><span>{{ 'derivedEntitiesPage.name' | translate }}</span>
              <input required dir="auto" data-part="name" [disabled]="before() !== null" [value]="one.name" (change)="set({ name: code($any($event.target).value) })" />
              <span class="hint">{{ 'derivedEntitiesPage.nameHint' | translate }}</span></label>
            <div class="field"><label for="derived-anchor">{{ 'derivedEntitiesPage.anchor' | translate }}</label>
              <xrm-type-picker required inputId="derived-anchor" testId="derived-anchor" [value]="one.anchor || null" (valueChange)="set({ anchor: $event ?? '' })" /></div>
            @if (one.anchor) {
              <div class="field"><span class="field-label">{{ 'derivedEntitiesPage.condition' | translate }}</span>
                <xrm-expression-editor [entity]="one.anchor" [preview]="false" [label]="'derivedEntitiesPage.condition' | translate" [placeholder]="'derivedEntitiesPage.example' | translate"
                                       [value]="one.condition" (valueChange)="set({ condition: $event })" />
              </div>
            }
            <fieldset class="choice-cards">
              <legend>{{ 'derivedEntitiesPage.mode' | translate }}</legend>
              @for (mode of modes; track mode) {
                <label><input type="radio" name="mode" [value]="mode" [checked]="one.mode === mode" (change)="set({ mode })" /><span>{{ 'derivedEntitiesPage.modes.' + mode | translate }}</span><span class="hint">{{ 'derivedEntitiesPage.cost.' + mode | translate }}</span></label>
              }
            </fieldset>
          </form>
          @if (fault(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
          @if (preview(); as seen) {
            <section class="card" data-testid="derived-preview" role="status">
              <h3>{{ 'derivedEntitiesPage.matching' | translate: { count: seen.matching, n: format.number(seen.matching) } }}</h3>
              @if (seen.leaving !== null) { <p>{{ 'derivedEntitiesPage.moves' | translate: { entering: format.number(seen.entering), leaving: format.number(seen.leaving) } }}</p> }
              @if (seen.sample.length) { <ul>@for (record of seen.sample; track record.id) { <li dir="auto">{{ record.name || ('derivedEntitiesPage.unnamed' | translate) }}</li> }</ul> }
            </section>
          }
        }
        <ng-container modalActions>
          @if (draft(); as one) {
            <button type="button" class="btn" data-testid="derived-try" [disabled]="busy() || !one.anchor || !one.condition.trim()" (click)="look(one)">{{ 'derivedEntitiesPage.preview' | translate }}</button>
            <button type="submit" form="derived-form" class="btn-primary" data-testid="derived-save" [disabled]="busy()">{{ 'derivedEntitiesPage.save' | translate }}</button>
          }
        </ng-container>
      </base-modal>

      <base-modal testId="derived-act" [open]="acting() !== null" [heading]="'derivedEntitiesPage.actOn' | translate: { name: acting()?.name ?? '' }" (closed)="acting.set(null)">
        <form id="derived-act-form" class="field-stack" (submit)="$event.preventDefault(); go()">
          <fieldset class="bare">
            <legend class="visually-hidden">{{ 'derivedEntitiesPage.act' | translate }}</legend>
            <label class="checkbox-row"><input type="radio" name="deed" value="team" [checked]="deed() === 'team'" (change)="deed.set('team')" />{{ 'derivedEntitiesPage.reassignTo' | translate }}</label>
            <label class="checkbox-row"><input type="radio" name="deed" value="flow" [checked]="deed() === 'flow'" (change)="deed.set('flow')" />{{ 'derivedEntitiesPage.startFlow' | translate }}</label>
          </fieldset>
          @if (deed() === 'team') {
            <xrm-record-picker entity="team" required testId="derived-team" [label]="'derivedEntitiesPage.team' | translate" (chosen)="team.set($event?.label ?? '')" />
          } @else {
            <base-combo required testId="derived-flow" [options]="flows()" [label]="'derivedEntitiesPage.flow' | translate" [placeholder]="'derivedEntitiesPage.flow' | translate" [(value)]="flow" />
          }
        </form>
        @if (fault(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        <ng-container modalActions>
          <button type="button" class="btn" (click)="acting.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="derived-act-form" class="btn-primary" data-testid="derived-go" [disabled]="busy() || !(deed() === 'team' ? team() : flow())">{{ 'derivedEntitiesPage.run' | translate }}</button>
        </ng-container>
      </base-modal>
    </section>
  `,
  styles: 'ul { margin: 0; padding-inline-start: 1.25rem; } h3 { margin: 0 0 .25rem; }',
})
export class DerivedEntitiesComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);
  private readonly names = inject(EntityNames);
  private readonly dialogs = inject(DialogService);
  private readonly destroyed = inject(DestroyRef);
  protected readonly format = inject(LocalFormat);
  protected readonly modes = ['live', 'stored'] as const;

  private readonly turn = signal(0);
  protected readonly items = answerTo(() => this.turn() + 1, () => this.sdk.getAllPages<DerivedEntityDef>(DERIVED));
  protected readonly columns = computed<DataColumn<DerivedEntityDef>[]>(() => [
    { key: 'name', label: this.say('name'), kind: 'code' },
    { key: 'anchor', label: this.say('anchor'), value: one => this.names.label(one.anchor), choose: this.say('everyType') },
    { key: 'condition', label: this.say('condition'), kind: 'code', sortable: false },
    { key: 'mode', label: this.say('mode'), value: one => this.say(`modes.${one.mode}`), wideOnly: true },
  ]);

  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);
  /** What went wrong in the open panel. */
  protected readonly fault = signal<string | null>(null);
  protected readonly busy = signal(false);

  /** The one that is written or changed, and how it was before. */
  protected readonly draft = signal<DerivedEntityDef | null>(null);
  protected readonly before = signal<DerivedEntityDef | null>(null);
  protected readonly preview = signal<DerivedPreview | null>(null);

  /** The one whose records something is done with. */
  protected readonly acting = signal<DerivedEntityDef | null>(null);
  protected readonly deed = signal<'team' | 'flow'>('team');
  protected readonly team = signal('');
  protected readonly flow = signal<string | null>(null);
  private readonly foundFlows = answerTo(() => (this.acting() && this.deed() === 'flow' ? 1 : null), () =>
    this.sdk.getAllPages<{ logicalname: string; name: string; is_active: boolean; published_version: number | null }>('/api/v1/workflow/definitions'));
  /** The published flows that are on. */
  protected readonly flows = computed<ComboOption[]>(() => (this.foundFlows.value() ?? [])
    .filter(flow => flow.is_active && flow.published_version !== null).map(flow => ({ value: flow.logicalname, label: flow.name })));

  protected again(): void { this.turn.update(turn => turn + 1); }

  /** The code a name written in words gives: "Big open deals" is `big_open_deals`. */
  protected code(written: string): string { return apiName(written); }

  protected edit(one: DerivedEntityDef | null): void {
    this.clear();
    this.before.set(one);
    this.draft.set(one ? { ...one } : NEW);
  }

  /** What was found for the old words says nothing about the new ones. */
  protected set(part: Partial<DerivedEntityDef>): void {
    this.draft.update(draft => draft && { ...draft, ...part });
    if (!part.mode) this.preview.set(null);
  }

  protected look({ name, anchor, condition }: DerivedEntityDef): void {
    this.ask(this.sdk.post<DerivedPreview>(`${DERIVED}/preview`, { body: { name: name || undefined, anchor, condition } }), seen => this.preview.set(seen));
  }

  protected save(): void {
    // Enter tells the name and saves at once, before the page has drawn the name.
    const { name, anchor, condition, mode } = this.draft() ?? NEW;
    if (!name || !anchor || !condition.trim()) { this.fault.set(this.say('missing')); return; }
    this.ask(this.sdk.put<DerivedEntityDef>(at(DERIVED, name), { body: { anchor, condition, mode } }), () => {
      this.draft.set(null);
      this.done.set(this.say('saved', { name }));
      this.again();
    });
  }

  protected act(one: DerivedEntityDef): void {
    this.clear();
    this.deed.set('team');
    this.team.set('');
    this.flow.set(null);
    this.acting.set(one);
  }

  /** Every record goes its usual way: to a team as a mass operation, or through a flow of its own. */
  protected go(): void {
    const one = this.acting();
    if (!one) return;
    const ended = (count: number) => {
      this.acting.set(null);
      this.done.set(this.say('started', { count, n: this.format.number(count) }));
    };
    if (this.deed() === 'team') {
      this.ask(this.sdk.post<{ operation: { rows_total?: number | null; rows_done: number } }>(at('/api/v1/derived-entities', one.name, '/mass'), {
        body: { kind: 'reassign', payload: { team_name: this.team() }, reason: `${one.name} members` },
      }), ({ operation }) => ended(operation.rows_total ?? operation.rows_done));
    } else {
      this.ask(this.sdk.post<{ started: number }>(at(DERIVED, one.name, '/start-flow'), { body: { definition: this.flow() } }), ({ started }) => ended(started));
    }
  }

  protected resume(one: DerivedEntityDef): void {
    this.clear();
    this.ask(this.sdk.post<{ entered: number; left: number }>(at(DERIVED, one.name, '/resume'), { body: null }), ({ entered, left }) =>
      this.done.set(this.say('resumed', { name: one.name, entering: this.format.number(entered), leaving: this.format.number(left) })), this.failed);
  }

  protected async remove(one: DerivedEntityDef): Promise<void> {
    this.clear();
    if (!await this.dialogs.confirm({ message: this.say('deleteAsk', { name: one.name }), confirmText: this.say('delete'), variant: 'danger' })) return;
    this.ask(this.sdk.delete(at(DERIVED, one.name)), () => { this.done.set(this.say('deleted', { name: one.name })); this.again(); }, this.failed);
  }

  private clear(): void {
    this.done.set(null);
    this.failed.set(null);
    this.fault.set(null);
    this.preview.set(null);
  }

  private ask<T>(request: Observable<T>, then: (answer: T) => void, fault = this.fault): void {
    this.busy.set(true);
    fault.set(null);
    request.pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: answer => { this.busy.set(false); then(answer); },
      error: (e: ApiError) => { this.busy.set(false); fault.set(this.lang.errorText(e)); },
    });
  }

  private say(key: string, args?: Record<string, string | number>): string { return this.lang.translate(`derivedEntitiesPage.${key}`, args); }
}
