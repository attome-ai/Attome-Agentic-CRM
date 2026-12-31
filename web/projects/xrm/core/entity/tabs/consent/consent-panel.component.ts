import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { entityFormRoute, entityListRoute } from '@attome/xrm/core/entity/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';
import { map } from 'rxjs';

import { type ConsentChange, type ConsentStatus, ConsentWords, LOOKS, type PurposeConsent, groupsOf } from './consent-data';
import { WriteConsentComponent } from './write-consent.component';

/**
 * A record's Consent tab (M24, E27): what its person, or the company, allows
 * today for every purpose, by the rule every sender asks, and what was said
 * when. What somebody says is written down here; nothing is ever changed or
 * taken off the list, a withdrawal is the next entry.
 */
@Component({
  selector: 'xrm-consent-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MessageComponent, RouterLink, TranslatePipe, WriteConsentComponent],
  host: { class: 'page-stack' },
  template: `
    @if (asked.problem(); as problem) {
      <base-message [kind]="problem.kind === 'forbidden' ? 'denied' : 'error'" [text]="problem.kind === 'forbidden' ? '' : asked.error()" (retry)="again()" />
    } @else if (!status()) {
      <base-message kind="loading" [rows]="3" />
    } @else {
      @if (said(); as text) { <p class="notice" data-tone="good" role="status" data-said><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (status()!.restricted) { <p class="notice" data-tone="warning" data-restricted><i class="las la-ban" aria-hidden="true"></i>{{ 'consents.restricted' | translate }}</p> }
      <section class="card" aria-labelledby="consent-now">
        <h3 id="consent-now">{{ 'consents.heading' | translate }}</h3>
        <p class="hint">{{ (entityName() === 'account' ? 'consents.leadCompany' : 'consents.lead') | translate }}</p>
        @if (purposes().length) {
          <ul class="row-list">
            @for (row of purposes(); track row.purpose.id) {
              <li [attr.data-purpose]="row.purpose.key">
                <div class="row-text">
                  <span dir="auto">{{ words.purpose(row.purpose.key) }}</span>
                  @if (row.purpose.description; as text) { <span class="row-note" dir="auto">{{ text }}</span> }
                  <ul class="chip-list">
                    @for (group of row.groups; track group.text) {
                      <li class="chip" [attr.data-tone]="group.tone">@if (group.icon) { <i [class]="group.icon" aria-hidden="true"></i> }{{ group.text }}</li>
                    }
                  </ul>
                </div>
                @if (mayWrite()) {
                  @if (row.missing) { <button type="button" class="btn btn-sm" data-record (click)="open(row.purpose, true)">{{ 'consents.record' | translate }}</button> }
                  @if (row.allowed) { <button type="button" class="btn btn-sm" data-withdraw (click)="open(row.purpose, false)">{{ 'consents.withdraw' | translate }}</button> }
                }
              </li>
            }
          </ul>
        } @else {
          <base-message kind="empty" icon="las la-check-circle" [heading]="'consents.none' | translate" [text]="'consents.noneText' | translate">
            @if (access.hasPrivilege('audit_consent_purpose.create')) { <a class="btn" [routerLink]="toPurposes">{{ 'consents.purposes' | translate }}</a> }
          </base-message>
        }
      </section>
      <section aria-labelledby="consent-history">
        <div class="section-header"><h3 id="consent-history">{{ 'consents.history' | translate }}</h3></div>
        <base-data-table testId="consent-history" [label]="'consents.history' | translate" [columns]="columns()" [rows]="status()!.history" [emptyHeading]="'consents.nothing' | translate" [emptyText]="'consents.nothingText' | translate" />
        @if (status()!.history_total > status()!.history.length) {
          <p class="hint">{{ 'consents.newest' | translate: { shown: format.number(status()!.history.length), total: format.number(status()!.history_total) } }}</p>
        }
      </section>
      @if (writing(); as what) {
        <xrm-write-consent [purpose]="what.purpose" [grant]="what.grant" [entity]="entityName()" [recordId]="recordId()" (written)="wrote(what.grant)" (closed)="writing.set(null)" />
      }
    }
  `,
})
export class ConsentPanelComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  protected readonly access = inject(AccessService);
  protected readonly format = inject(LocalFormat);
  protected readonly words = inject(ConsentWords);

  readonly entityName = input.required<string>();
  readonly recordId = input.required<string>();

  private readonly turn = signal(0);
  protected readonly asked = answerTo(
    () => ({ entity: this.entityName(), id: this.recordId(), turn: this.turn() }),
    ({ entity, id }) => this.sdk.get<ConsentStatus>('/api/v1/consents/status', { query: { entity, id } }).pipe(map(status => ({ id, status }))),
  );
  /** What this record's person allows; nothing while the answer is still another's. */
  protected readonly status = computed(() => {
    const answer = this.asked.value();
    return answer?.id === this.recordId() ? answer.status : null;
  });

  protected readonly mayWrite = computed(() => this.access.hasPrivilege('audit_consent.create'));
  protected readonly toPurposes = entityListRoute('audit_consent_purpose');
  protected readonly purposes = computed(() => (this.status()?.purposes ?? []).map(purpose => {
    const groups = groupsOf(purpose.channels, moment => this.format.dayOf(moment));
    return {
      purpose,
      groups: groups.map(group => ({ ...LOOKS[group.state], text: this.words.group(group, groups.length === 1) })),
      allowed: groups.some(group => group.state === 'allowed'),
      missing: groups.some(group => group.state !== 'allowed'),
    };
  }));

  /** What is being written down; another record's page starts without. */
  protected readonly writing = linkedSignal<string, { purpose: PurposeConsent; grant: boolean } | null>({ source: () => this.recordId(), computation: () => null });
  protected readonly said = linkedSignal<string, string | null>({ source: () => this.recordId(), computation: () => null });

  protected readonly columns = computed<readonly DataColumn<ConsentChange>[]>(() => [
    { key: 'occurred_at', label: this.lang.translate('consents.when'), kind: 'day', sortable: false,
      link: row => row.consent_id && `${entityFormRoute('audit_consent').join('/')}?id=${row.consent_id}` },
    { key: 'granted', label: this.lang.translate('consents.what'), kind: 'status', sortable: false,
      value: row => this.lang.translate(row.granted ? 'consents.given' : 'consents.taken'), tone: row => LOOKS[row.granted ? 'allowed' : 'withdrawn'].tone },
    { key: 'purpose_key', label: this.lang.translate('consents.forWhat'), sortable: false, value: row => this.words.purpose(row.purpose_key) },
    { key: 'channel', label: this.lang.translate('consents.byWay'), sortable: false, value: row => this.words.way(row.channel) },
    { key: 'source', label: this.lang.translate('consents.how'), sortable: false, value: row => this.words.source(row.source),
      note: row => row.recorded_by && this.names.record(PERSON, row.recorded_by) },
  ]);

  constructor() {
    this.access.ready().subscribe();
  }

  protected again(): void {
    this.turn.update(turn => turn + 1);
  }

  protected open(purpose: PurposeConsent, grant: boolean): void {
    this.said.set(null);
    this.writing.set({ purpose, grant });
  }

  protected wrote(grant: boolean): void {
    this.writing.set(null);
    this.said.set(this.lang.translate(grant ? 'consents.recorded' : 'consents.withdrawn'));
    this.again();
  }
}
