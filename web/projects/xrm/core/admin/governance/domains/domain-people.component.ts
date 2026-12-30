import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, ModalComponent, RowActionsDirective } from '@attome/base/ui';
import { PeoplePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { firstValueFrom } from 'rxjs';

import { DomainWords } from './domain-words';
import { DOMAIN_PARTS, type DataDomain, type DomainPart, type DomainRole, DomainsService } from './domains.service';

interface PersonRow extends DomainRole { key: string }

/** Who looks after a data domain, and the part each of them has. */
@Component({
  selector: 'xrm-domain-people',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, ModalComponent, PeoplePickerComponent, RecordNameComponent, RowActionsDirective, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (!adding() && failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (rows()?.length) {
      @if (!answers()) { <p class="notice" data-tone="warning" data-no-owner><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'governanceDomains.noOwner' | translate }}</p> }
      <div class="btn-row-inline"><button type="button" class="btn btn-primary" data-add-people (click)="begin()">{{ 'governanceDomains.addPeople' | translate }}</button></div>
    }
    <base-data-table rowKey="key" testId="domain-people" [columns]="columns()" [rows]="rows()" [error]="given.error()" (retry)="reload()"
                     [label]="'governanceDomains.tab.people' | translate" [emptyHeading]="'governanceDomains.noPeople' | translate" [emptyText]="'governanceDomains.noPeopleText' | translate">
      <ng-template [baseCell]="rows()" column="who" let-row><xrm-record-name [entity]="person" [id]="row.user_id" link avatar /></ng-template>
      <ng-template [baseRowActions]="rows()" let-row>
        <button type="button" class="btn btn-sm" [attr.data-take-off]="row.key" [disabled]="busy()" (click)="takeOff(row)">{{ 'governanceDomains.remove' | translate }}</button>
      </ng-template>
      <button emptyAction type="button" class="btn btn-primary" data-add-people (click)="begin()">{{ 'governanceDomains.addPeople' | translate }}</button>
    </base-data-table>

    <base-modal side testId="domain-people-form" [open]="adding()" [heading]="'governanceDomains.addPeople' | translate" (closed)="adding.set(false)">
      <form id="domain-people-form" class="field-stack" (submit)="$event.preventDefault(); add()">
        <div class="field"><label for="domain-people">{{ 'governanceDomains.tab.people' | translate }}</label>
          <xrm-people-picker required inputId="domain-people" testId="domain-add-person" [(ids)]="people" /></div>
        <fieldset class="choice-cards"><legend>{{ 'governanceDomains.theirPart' | translate }}</legend>
          @for (one of parts; track one) {
            <label [attr.data-part]="one"><input type="radio" name="domain-part" [value]="one" [checked]="part() === one" (change)="part.set(one)" />
              <strong>{{ 'governanceDomains.part.' + one | translate }}</strong><span class="hint">{{ 'governanceDomains.partHint.' + one | translate }}</span></label>
          }
        </fieldset>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="adding.set(false)">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="domain-people-form" class="btn btn-primary" data-people-save [disabled]="busy() || !people().length">{{ 'governanceDomains.addThem' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class DomainPeopleComponent {
  private readonly service = inject(DomainsService);
  private readonly dialogs = inject(DialogService);
  protected readonly words = inject(DomainWords);

  readonly domain = input.required<DataDomain>();
  readonly changed = output();

  protected readonly person = PERSON;
  protected readonly parts = DOMAIN_PARTS;
  private readonly turn = signal(0);
  protected readonly given = answerTo(() => `${this.domain().id} ${this.turn()}`, () => this.service.roles(this.domain().id));
  /** Whoever answers for the domain first, then by name. */
  protected readonly rows = computed<PersonRow[] | null>(() => this.given.value()
    ?.map(one => ({ ...one, key: `${one.role}-${one.user_id}` }))
    .sort((a, b) => DOMAIN_PARTS.indexOf(a.role) - DOMAIN_PARTS.indexOf(b.role) || this.words.person(a.user_id).localeCompare(this.words.person(b.user_id))) ?? null);
  protected readonly answers = computed(() => this.rows()?.some(one => one.role === 'owner') ?? true);

  protected readonly adding = signal(false);
  protected readonly people = signal<readonly string[]>([]);
  protected readonly part = signal<DomainPart>('owner');
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<PersonRow>[]>(() => [
    { key: 'who', label: this.words.say('name'), value: row => this.words.person(row.user_id) },
    { key: 'role', label: this.words.say('theirPart'), value: row => this.words.say(`part.${row.role}`), note: row => this.words.say(`partHint.${row.role}`) },
  ]);

  protected reload(): void { this.turn.update(turn => turn + 1); }

  /** Opens the form on the part that is still missing. */
  protected begin(): void {
    const taken = new Set(this.rows()?.map(one => one.role));
    this.part.set(DOMAIN_PARTS.find(one => !taken.has(one)) ?? 'steward');
    this.people.set([]);
    this.failed.set(null);
    this.adding.set(true);
  }

  protected add(): void {
    const [people, role] = [this.people(), this.part()];
    if (!people.length) return;
    void this.send(async () => {
      for (const user_id of people) await firstValueFrom(this.service.giveRole(this.domain().id, { user_id, role }));
      this.adding.set(false);
    });
  }

  protected async takeOff(row: PersonRow): Promise<void> {
    const deciders = this.rows()?.filter(one => one.role === 'owner' || one.role === 'steward') ?? [];
    const last = this.domain().governed_change && deciders.length === 1 && deciders[0].key === row.key;
    if (!await this.dialogs.confirm({
      title: this.words.say('takeOffAsk', { name: this.words.person(row.user_id), part: this.words.say(`part.${row.role}`) }),
      message: this.words.say(last ? 'takeOffLast' : 'takeOffText'), confirmText: this.words.say('remove'),
    })) return;
    void this.send(() => firstValueFrom(this.service.takeRole(this.domain().id, { user_id: row.user_id, role: row.role }), { defaultValue: undefined }));
  }

  private async send(ask: () => Promise<unknown>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.done.set(null);
    this.failed.set(null);
    try {
      await ask();
      this.done.set(this.words.say('saved'));
    } catch (error) {
      this.failed.set(this.words.fault(error, 'notNow'));
    } finally {
      // Some may have their part already when a later one was refused.
      this.reload();
      this.changed.emit();
      this.busy.set(false);
    }
  }
}
