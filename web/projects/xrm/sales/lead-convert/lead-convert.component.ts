import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { ConfirmService } from '@attome/base/dialog';
import { MessageComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { FieldNames, FieldText, RECORD_PAGE, fieldShape } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { forkJoin, map } from 'rxjs';

import { DuplicateMatch, LeadConvertApiService, LeadConvertBody, LeadTarget } from '../lead-convert-api';

/** What one record is to be: a new one, one the duplicate rules found, one that was picked, or none. */
export interface TargetChoice {
  how: 'create' | 'match' | 'pick' | 'skip';
  /** The record to link, with `match` and `pick`. */
  id: string | null;
}

type Choices = Readonly<Record<LeadTarget, TargetChoice>>;

const NEW: TargetChoice = { how: 'create', id: null };
const TARGETS: readonly { type: LeadTarget; icon: string }[] = [
  { type: 'account', icon: 'las la-building' },
  { type: 'contact', icon: 'las la-user' },
  { type: 'opportunity', icon: 'las la-handshake' },
];

/** What a set of choices sends. Pure. */
export function convertBody(choices: Choices): LeadConvertBody {
  const sent = ({ how, id }: TargetChoice) => (id ? { mode: 'link', id } : { mode: how === 'skip' ? 'skip' : 'create' });
  return { account: sent(choices.account), contact: sent(choices.contact), opportunity: sent(choices.opportunity) };
}

/**
 * D3-T3: a lead's Convert tab. For the account, the contact and the
 * opportunity it shows what a new one would hold (the server's conversion map,
 * D3-T2) and the ones there are already that the duplicate rules say it would
 * repeat; the person makes a new one, links one of those or any other, or
 * leaves the contact or the opportunity out. Afterwards it shows what the lead
 * became, and whoever converted it can undo that for a day.
 */
@Component({
  selector: 'xrm-sales-lead-convert',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, OutcomeComponent, RecordNameComponent, RecordPickerComponent, TranslatePipe],
  host: { class: 'page-stack', 'data-lead-convert': '' },
  template: `
    @if (asked.problem(); as problem) {
      <base-message [kind]="problem.kind === 'forbidden' ? 'denied' : 'error'" [text]="problem.kind === 'forbidden' ? '' : asked.error()" (retry)="again()" />
    } @else if (!known()) {
      <base-message kind="loading" [rows]="3" />
    } @else {
      <base-outcome [work]="work" />
      @if (status() === 'converted') {
        <section class="card" data-lead-converted>
          <h3>{{ 'leadConvert.became' | translate }}</h3>
          <ul class="row-list">
            @for (one of became(); track one.type) {
              <li><i [class]="one.icon" aria-hidden="true"></i>
                <span class="row-text"><xrm-record-name [entity]="one.type" [id]="one.id" link /><span class="row-note">{{ types.label(one.type) }}</span></span></li>
            } @empty { <li class="muted">{{ 'leadConvert.nothingLinked' | translate }}</li> }
          </ul>
          @if (known()!.preview.undoable; as conversion) {
            <p class="hint">{{ 'leadConvert.undoHint' | translate }}</p>
            <button type="button" class="btn" data-lead-undo [disabled]="work.busy()" (click)="undo(conversion)"><i class="las la-undo" aria-hidden="true"></i>{{ 'leadConvert.undo' | translate }}</button>
          }
        </section>
      } @else if (status() !== 'qualified') {
        <base-message kind="empty" icon="las la-arrow-right" data-lead-not-convertible
          [heading]="(status() === 'disqualified' ? 'leadConvert.turnedDown' : 'leadConvert.qualifyFirst') | translate"
          [text]="(status() === 'disqualified' ? 'leadConvert.turnedDownText' : 'leadConvert.qualifyFirstText') | translate" />
      } @else {
        <form class="page-stack" (submit)="$event.preventDefault(); convert()">
          <p class="hint">{{ 'leadConvert.lead' | translate }}</p>
          <div class="card-grid">
            @for (one of targets(); track one.type) {
              <section class="card" [attr.data-target]="one.type" [attr.aria-labelledby]="'convert-' + one.type">
                <h3 [id]="'convert-' + one.type"><i [class]="one.icon" aria-hidden="true"></i> {{ types.label(one.type) }}</h3>
                <div class="field-stack">
                  <div class="choice-cards" role="radiogroup" [attr.aria-labelledby]="'convert-' + one.type">
                    <label><input type="radio" data-choice="create" [name]="'convert-' + one.type" [checked]="one.how === 'create'" (change)="choose(one.type, 'create')" />
                      <strong>{{ 'leadConvert.createNew' | translate }}</strong></label>
                    @for (match of one.matches; track match.record_id) {
                      <label><input type="radio" [attr.data-link]="match.record_id" [name]="'convert-' + one.type" [checked]="one.how === 'match' && one.id === match.record_id" (change)="choose(one.type, 'match', match.record_id)" />
                        <strong dir="auto">{{ 'leadConvert.linkTo' | translate: { name: names.record(one.type, match.record_id) ?? '…' } }}</strong>
                        <span class="hint" dir="auto">{{ 'leadConvert.alike' | translate: { rule: types.shipped(match.rule_name), percent: format.percent(match.score) } }}</span></label>
                    }
                    <label><input type="radio" data-choice="pick" [name]="'convert-' + one.type" [checked]="one.how === 'pick'" (change)="choose(one.type, 'pick')" />
                      <strong>{{ 'leadConvert.pick' | translate }}</strong></label>
                    @if (one.type !== 'account') {
                      <label><input type="radio" data-choice="skip" [name]="'convert-' + one.type" [checked]="one.how === 'skip'" (change)="choose(one.type, 'skip')" />
                        <strong>{{ 'leadConvert.skip' | translate }}</strong></label>
                    }
                  </div>
                  @if (one.how === 'pick') {
                    <xrm-record-picker [entity]="one.type" [label]="types.label(one.type)" [testId]="'convert-pick-' + one.type" [value]="one.id" (valueChange)="choose(one.type, 'pick', $event)" />
                  } @else if (one.how === 'create') {
                    @if (one.nameless) { <p class="field-error" data-nameless>{{ 'leadConvert.noCompany' | translate }}</p> }
                    <dl class="facts">
                      @for (value of one.values; track value.name) { <dt>{{ value.label }}</dt><dd dir="auto">{{ value.text }}</dd> }
                    </dl>
                  }
                </div>
              </section>
            }
          </div>
          @if (known()!.preview.hidden_matches; as count) { <p class="hint" data-hidden-matches>{{ 'leadConvert.hiddenMatches' | translate: { count, n: format.number(count) } }}</p> }
          <div class="btn-row">
            <button type="submit" class="btn btn-primary" data-lead-confirm [disabled]="work.busy() || changing() || !complete()">{{ 'leadConvert.confirm' | translate }}</button>
            @if (changing()) { <span class="hint" data-save-first>{{ 'leadConvert.saveFirst' | translate }}</span> }
          </div>
        </form>
      }
    }
  `,
})
export class LeadConvertComponent {
  private readonly leads = inject(LeadConvertApiService);
  private readonly lang = inject(LangService);
  private readonly ask = inject(ConfirmService);
  private readonly fields = inject(FieldNames);
  private readonly words = inject(FieldText);
  protected readonly names = inject(RecordNames);
  protected readonly types = inject(EntityNames);
  protected readonly format = inject(LocalFormat);
  private readonly page = (page => computed(() => page?.() ?? null))(inject(RECORD_PAGE, { optional: true }));

  readonly entityName = input('lead');
  readonly recordId = input.required<string>();

  private readonly turn = signal(0);
  protected readonly asked = answerTo(
    // Whoever qualifies the lead at the top of the page can convert it here at once.
    () => ({ id: this.recordId(), turn: this.turn(), version: this.page()?.loadedVersion() }),
    ({ id }) => forkJoin({ lead: this.leads.lead(id), preview: this.leads.preview(id) }).pipe(map(answer => ({ id, ...answer }))),
  );
  /** What is known of this lead; nothing while the answer is still another's. */
  protected readonly known = computed(() => {
    const answer = this.asked.value();
    return answer?.id === this.recordId() ? answer : null;
  });
  protected readonly status = computed(() => this.known()?.lead.status ?? null);
  protected readonly became = computed(() => TARGETS.flatMap(({ type, icon }) => {
    const id = this.known()?.lead.became[type];
    return id ? [{ type, icon, id }] : [];
  }));

  protected readonly work = pageWork(() => { this.again(); this.page()?.refresh(); });
  /** Somebody is changing the lead: what they typed would be lost or refused. */
  protected readonly changing = computed(() => this.page()?.reading() === false);
  private readonly choices = linkedSignal<string, Choices>({ source: () => this.recordId(), computation: () => ({ account: NEW, contact: NEW, opportunity: NEW }) });

  protected readonly targets = computed(() => TARGETS.map(({ type, icon }) => {
    const values = this.known()?.preview[type] ?? {};
    return {
      type, icon, ...this.choices()[type], matches: this.matches(type),
      values: Object.entries(values).flatMap(([name, value]) => {
        const field = this.fields.field(type, name);
        const text = field ? this.words.of(value, fieldShape(field), values) : String(value ?? '');
        return text ? [{ name, label: this.fields.of(type, name), text }] : [];
      }),
      /** A company cannot be made without its name. */
      nameless: type === 'account' && !values['name'],
    };
  }));
  protected readonly complete = computed(() => this.targets().every(({ how, id, nameless }) => (how === 'create' ? !nameless : how === 'skip' || !!id)));

  private matches(type: LeadTarget): readonly DuplicateMatch[] {
    const preview = this.known()?.preview;
    return (type === 'account' ? preview?.account_matches : type === 'contact' ? preview?.contact_matches : null) ?? [];
  }

  protected again(): void {
    this.turn.update(turn => turn + 1);
  }

  protected choose(type: LeadTarget, how: TargetChoice['how'], id: string | null = null): void {
    this.choices.update(choices => ({ ...choices, [type]: { how, id } }));
  }

  protected convert(): void {
    const lead = this.known()?.lead;
    if (!lead || this.changing() || !this.complete()) return;
    void this.work.run(this.leads.convert(lead.id, convertBody(this.choices()), lead.row_version),
      ({ moved }) => this.lang.translate('leadConvert.done', { count: moved, n: this.format.number(moved) }));
  }

  protected async undo(conversion: string): Promise<void> {
    const sure = await this.ask.confirm({
      title: this.lang.translate('leadConvert.undoAsk'), message: this.lang.translate('leadConvert.undoText'), confirmText: this.lang.translate('leadConvert.undo'),
    });
    if (sure) void this.work.run(this.leads.undo(conversion), this.lang.translate('leadConvert.undone'));
  }
}
