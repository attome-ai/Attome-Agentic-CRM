import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { type ApiError, LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, ModalComponent, RowActionsDirective } from '@attome/base/ui';
import { AdminService, type CalendarAdminItem, type CalendarAssignment } from '@attome/xrm/core/admin/data';
import { PeoplePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { catchError, firstValueFrom, map, of, throwError } from 'rxjs';

import { CalendarWords } from './calendar-words';

type Kind = 'user' | 'team';

/** The people and teams who work to a calendar. */
@Component({
  selector: 'xrm-calendar-people',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, ModalComponent, PeoplePickerComponent, RecordNameComponent, RowActionsDirective, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (calendar().is_default) { <p class="notice" data-everybody><i class="las la-users" aria-hidden="true"></i>{{ 'calendarManager.everybodyElse' | translate }}</p> }
    @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (!adding() && failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    <div class="btn-row-inline"><button type="button" class="btn btn-primary" data-add-people (click)="begin()">{{ 'calendarManager.addPeople' | translate }}</button></div>
    <base-data-table rowKey="subject_id" testId="calendar-people" sort="who" [columns]="columns()" [rows]="given.value()" [error]="given.error()" (retry)="reload()"
                     [label]="'calendarManager.tab.people' | translate" [emptyHeading]="'calendarManager.noPeople' | translate" [emptyText]="'calendarManager.noPeopleText' | translate">
      <ng-template [baseCell]="given.value()" column="who" let-row><xrm-record-name [entity]="typeOf(row)" [id]="row.subject_id" link avatar /></ng-template>
      <ng-template [baseRowActions]="given.value()" let-row>
        <button type="button" class="btn btn-sm" [attr.data-take-off]="row.subject_id" [disabled]="busy()" (click)="takeOff(row)">{{ 'calendarManager.remove' | translate }}</button>
      </ng-template>
    </base-data-table>

    <base-modal side testId="people-form" [open]="adding()" [heading]="'calendarManager.addPeople' | translate" (closed)="adding.set(false)">
      <form id="people-form" class="field-stack" (submit)="$event.preventDefault(); add()">
        <div class="field"><label for="calendar-people">{{ 'calendarManager.people' | translate }}</label>
          <xrm-people-picker inputId="calendar-people" testId="calendar-add-person" [(ids)]="people" /></div>
        <div class="field"><label for="calendar-teams">{{ 'calendarManager.teams' | translate }}</label>
          <xrm-people-picker entity="team" inputId="calendar-teams" testId="calendar-add-team" [(ids)]="teams" /></div>
        <p class="hint">{{ 'calendarManager.peopleHint' | translate }}</p>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="adding.set(false)">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="people-form" class="btn btn-primary" data-people-save [disabled]="busy() || !(people().length + teams().length)">{{ 'calendarManager.addThem' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class CalendarPeopleComponent {
  private readonly service = inject(AdminService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly dialogs = inject(DialogService);
  private readonly words = inject(CalendarWords);

  readonly calendar = input.required<CalendarAdminItem>();

  private readonly turn = signal(0);
  protected readonly given = answerTo(() => `${this.calendar().id} ${this.turn()}`, () => this.service.listAssignments(this.calendar().id));
  protected readonly adding = signal(false);
  protected readonly people = signal<readonly string[]>([]);
  protected readonly teams = signal<readonly string[]>([]);
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<CalendarAssignment>[]>(() => {
    const say = (key: string) => this.lang.translate(`calendarManager.${key}`);
    return [
      { key: 'who', label: say('name'), value: row => this.nameOf(row) },
      { key: 'kind', label: say('columns.kind'), value: row => say(`kind.${row.subject_type}`) },
    ];
  });

  protected typeOf(row: CalendarAssignment): string { return row.subject_type === 'team' ? 'team' : PERSON; }
  protected reload(): void { this.turn.update(turn => turn + 1); }
  private nameOf(row: CalendarAssignment): string { return this.names.record(this.typeOf(row), row.subject_id) || this.lang.translate('names.record'); }

  protected begin(): void {
    this.people.set([]);
    this.teams.set([]);
    this.failed.set(null);
    this.adding.set(true);
  }

  protected add(): void {
    const chosen: [Kind, string][] = [...this.people().map((id): [Kind, string] => ['user', id]), ...this.teams().map((id): [Kind, string] => ['team', id])];
    if (!chosen.length) return;
    void this.send(async () => {
      for (const [kind, id] of chosen) {
        // Whoever works to another calendar already is moved, which the server only does for the version it has.
        const version = await firstValueFrom(this.service.getAssignment(kind, id).pipe(
          map(found => found.row_version), catchError((error: ApiError) => (error.kind === 'not_found' ? of(null) : throwError(() => error)))));
        await firstValueFrom(this.service.putAssignment(kind, id, this.calendar().id, version));
      }
      this.adding.set(false);
    });
  }

  protected async takeOff(row: CalendarAssignment): Promise<void> {
    if (!await this.dialogs.confirm({
      title: this.lang.translate('calendarManager.takeOffAsk', { name: this.nameOf(row) }), message: this.lang.translate(`calendarManager.takeOff.${row.subject_type}`),
      confirmText: this.lang.translate('calendarManager.remove'),
    })) return;
    void this.send(() => firstValueFrom(this.service.deleteAssignment(row.subject_type as Kind, row.subject_id), { defaultValue: undefined }));
  }

  private async send(ask: () => Promise<unknown>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.done.set(null);
    this.failed.set(null);
    try {
      await ask();
      this.done.set(this.lang.translate('calendarManager.saved'));
    } catch (error) {
      this.failed.set(this.words.fault(error, 'peopleMoved'));
    } finally {
      // Some may be on the calendar already when a later one was refused.
      this.reload();
      this.busy.set(false);
    }
  }
}
