import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, ModalComponent, RowActionsDirective } from '@attome/base/ui';
import { type HeldVersion, MasterDataService } from '@attome/xrm/core/admin/governance/master-data';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { firstValueFrom, type Observable } from 'rxjs';

const PAGE = 50;

/** What other systems sent that did not pass the checks here, the newest first: check it again, or refuse it with a reason. */
@Component({
  selector: 'xrm-held-versions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, ModalComponent, RowActionsDirective, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (!refusing() && failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    <base-data-table testId="held" [columns]="columns()" [rows]="held.value()?.items" [error]="held.error()" (retry)="reload()"
                     [total]="held.value()?.total ?? 0" [at]="page()" [pageSize]="size" (turned)="page.set($event)"
                     [label]="'masterPage.waiting' | translate" [emptyHeading]="'masterPage.nothing' | translate" [emptyText]="'masterPage.nothingText' | translate">
      <ng-template [baseRowActions]="held.value()?.items" let-row>
        <button type="button" class="btn btn-sm" data-again [disabled]="busy()" (click)="again(row)">{{ 'masterPage.again' | translate }}</button>
        <button type="button" class="btn btn-sm" data-refuse [disabled]="busy()" (click)="ask(row)">{{ 'masterPage.refuse' | translate }}</button>
      </ng-template>
    </base-data-table>

    <base-modal testId="refuse" [open]="refusing() !== null" [heading]="'masterPage.refuseAsk' | translate" (closed)="refusing.set(null)">
      @if (refusing(); as version) {
        <form id="refuse-form" class="field-stack" (submit)="$event.preventDefault(); refuse(version)">
          <p>{{ 'masterPage.refuseText' | translate: { number: version.external_id, system: version.source_system } }}</p>
          <label class="field"><span>{{ 'masterPage.reason' | translate }}</span>
            <textarea rows="3" required maxlength="1000" data-testid="refuse-reason" [value]="reason()" (input)="reason.set($any($event.target).value)"></textarea></label>
          @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        </form>
      }
      <ng-container modalActions>
        <button type="button" class="btn" (click)="refusing.set(null)">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="refuse-form" class="btn btn-danger-fill" data-testid="refuse-go" [disabled]="busy() || !reason().trim()">{{ 'masterPage.refuse' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class HeldVersionsComponent {
  private readonly lang = inject(LangService);
  private readonly names = inject(EntityNames);
  private readonly master = inject(MasterDataService);

  protected readonly size = PAGE;
  protected readonly page = signal(1);
  private readonly turn = signal(0);
  protected readonly held = answerTo(() => ({ page: this.page(), turn: this.turn() }), one => this.master.held(one.page, PAGE));
  /** The version somebody is refusing. */
  protected readonly refusing = signal<HeldVersion | null>(null);
  protected readonly reason = signal('');
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<HeldVersion>[]>(() => {
    const say = (key: string) => this.lang.translate(key);
    return [
      { key: 'entity', label: say('masterPage.type'), value: row => this.names.label(row.entity) },
      { key: 'source_system', label: say('masterData.system') },
      { key: 'external_id', label: say('masterData.number'), kind: 'code' },
      { key: 'held_reason', label: say('masterPage.wrong') },
      { key: 'received_at', label: say('masterData.arrived'), kind: 'ago' },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected again(version: HeldVersion): void {
    void this.send(version, this.master.release(version.entity, version.id), 'masterPage.taken');
  }

  protected ask(version: HeldVersion): void {
    this.reason.set('');
    this.failed.set(null);
    this.refusing.set(version);
  }

  protected refuse(version: HeldVersion): void {
    const reason = this.reason().trim();
    if (reason) void this.send(version, this.master.reject(version.entity, version.id, reason), 'masterPage.refused');
  }

  private async send(version: HeldVersion, request: Observable<unknown>, done: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.done.set(null);
    this.failed.set(null);
    try {
      await firstValueFrom(request, { defaultValue: null });
      this.refusing.set(null);
      this.done.set(this.lang.translate(done, { number: version.external_id, system: version.source_system }));
      // The last one of a page is gone: the page before it is shown.
      if (this.page() > 1 && this.held.value()?.items.length === 1) this.page.update(page => page - 1);
      this.reload();
    } catch (error) {
      this.failed.set(this.lang.errorText(error as ApiError));
    } finally {
      this.busy.set(false);
    }
  }
}
