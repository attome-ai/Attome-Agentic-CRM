import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, MenuComponent, ModalComponent, RowActionsDirective } from '@attome/base/ui';
import { AdminService, ChangesetContextService } from '@attome/xrm/core/admin/data';
import { TypesPickerComponent } from '@attome/xrm/core/entity/pickers';
import { isLockedLayer } from '@attome/xrm/core/generic/components';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { firstValueFrom } from 'rxjs';

import { DomainWords } from './domain-words';
import { type DataDomain, type DomainReport, type DomainType, DomainsService } from './domains.service';

/** The record types of a data domain, and whether changes to them wait for its owner. */
@Component({
  selector: 'xrm-domain-types',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MenuComponent, ModalComponent, RowActionsDirective, TranslatePipe, TypesPickerComponent],
  host: { class: 'page-stack' },
  template: `
    @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (!adding() && failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (rows()?.length) {
      <div class="btn-row-inline"><button type="button" class="btn btn-primary" data-add-types (click)="begin()">{{ 'governanceDomains.addTypes' | translate }}</button></div>
    }
    <base-data-table rowKey="logicalname" testId="domain-types" sort="name" [columns]="columns()" [rows]="rows()" [error]="error()" (retry)="retry.emit()"
                     [label]="'governanceDomains.tab.types' | translate" [emptyHeading]="'governanceDomains.noTypes' | translate" [emptyText]="'governanceDomains.noTypesText' | translate">
      <ng-template [baseRowActions]="rows()" let-row>
        <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" [label]="'governanceDomains.more' | translate: { type: names.label(row.logicalname) }">
          <button type="button" role="menuitem" [attr.data-master]="row.logicalname" [disabled]="busy()" (click)="turnMaster(row)">{{ (row.is_master ? 'governanceDomains.masterOff' : 'governanceDomains.masterOn') | translate }}</button>
          <hr role="separator" />
          <button type="button" role="menuitem" class="danger" [attr.data-take-out]="row.logicalname" [disabled]="busy()" (click)="takeOut(row)">{{ 'governanceDomains.takeOut' | translate }}</button>
        </base-menu>
      </ng-template>
      <button emptyAction type="button" class="btn btn-primary" data-add-types (click)="begin()">{{ 'governanceDomains.addTypes' | translate }}</button>
    </base-data-table>
    <div class="card">
      <label class="checkbox-row"><input type="checkbox" role="switch" data-approval [checked]="domain().governed_change" [disabled]="busy() || (!domain().governed_change && !canDecide())" (change)="govern($any($event.target))" />
        <span class="row-text">{{ 'governanceDomains.approvalNeeded' | translate }}<span class="row-note">{{ (canDecide() ? 'governanceDomains.approvalText' : 'governanceDomains.approvalNobody') | translate }}</span></span></label>
    </div>

    <base-modal side testId="domain-types-form" [open]="adding()" [heading]="'governanceDomains.addTypes' | translate" (closed)="adding.set(false)">
      <form id="domain-types-form" class="field-stack" (submit)="$event.preventDefault(); add()">
        <div class="field"><label for="domain-types">{{ 'governanceDomains.tab.types' | translate }}</label>
          <xrm-types-picker required inputId="domain-types" testId="domain-add-type" [only]="offered()" [(names)]="types" /></div>
        <p class="hint">{{ 'governanceDomains.typesHint' | translate }}</p>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="adding.set(false)">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="domain-types-form" class="btn btn-primary" data-types-save [disabled]="busy() || !types().length">{{ 'governanceDomains.addThem' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class DomainTypesComponent {
  private readonly service = inject(DomainsService);
  private readonly admin = inject(AdminService);
  private readonly changesets = inject(ChangesetContextService);
  private readonly dialogs = inject(DialogService);
  protected readonly names = inject(EntityNames);
  private readonly words = inject(DomainWords);

  readonly domain = input.required<DataDomain>();
  /** The domain's report, once it is here. */
  readonly report = input.required<DomainReport | null>();
  readonly error = input<string | null | undefined>(null);
  readonly changed = output();
  readonly retry = output();

  protected readonly rows = computed(() => this.report()?.entities ?? null);
  /** Somebody is there who can approve a change. */
  protected readonly canDecide = computed(() => this.domain().owners.length + this.domain().stewards.length > 0);
  protected readonly adding = signal(false);
  protected readonly types = signal<readonly string[]>([]);
  /** The record types a domain can take: one that belongs to the platform itself is not changed here. */
  protected readonly offered = signal<readonly string[] | null>(null);
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<DomainType>[]>(() => [
    { key: 'name', label: this.words.say('name'), value: row => this.names.label(row.logicalname), link: row => `/xrm/admin/entity-settings?entity=${row.logicalname}` },
    { key: 'personal_attributes', label: this.words.say('personalFields'), kind: 'number' },
    { key: 'is_master', label: this.words.say('master'), kind: 'yes-no' },
  ]);

  protected begin(): void {
    this.types.set([]);
    this.failed.set(null);
    this.adding.set(true);
    this.admin.listEntities().subscribe({
      next: all => this.offered.set(all.filter(type => !isLockedLayer(this.changesets, type.owner_layer)).map(type => type.logicalname)),
      // The picker says itself that the list could not be read.
      error: () => this.offered.set(null),
    });
  }

  protected add(): void {
    const types = this.types();
    if (!types.length) return;
    void this.send(async () => {
      await firstValueFrom(this.service.addTypes(this.domain().id, types));
      this.adding.set(false);
    });
  }

  /** Whether one trusted version is kept of what several systems send (docs/master-data.md). */
  protected async turnMaster(row: DomainType): Promise<void> {
    const [way, type] = [row.is_master ? 'masterOff' : 'masterOn', this.names.label(row.logicalname)];
    if (!await this.dialogs.confirm({ title: this.words.say(`${way}Ask`, { type }), message: this.words.say(`${way}Text`), confirmText: this.words.say(way) })) return;
    void this.send(() => firstValueFrom(this.admin.updateEntity(row.id, { master_data: { is_master: !row.is_master, hub_style: null } })));
  }

  protected async takeOut(row: DomainType): Promise<void> {
    if (!await this.dialogs.confirm({
      title: this.words.say('takeOutAsk', { type: this.names.label(row.logicalname), domain: this.domain().name }), message: this.words.say('takeOutText'), confirmText: this.words.say('takeOut'),
    })) return;
    void this.send(() => firstValueFrom(this.service.removeType(this.domain().id, row.logicalname), { defaultValue: undefined }));
  }

  /** The switch saves at once; it shows what the server says, not the click. */
  protected govern(field: HTMLInputElement): void {
    const on = field.checked;
    field.checked = !on;
    void this.send(() => firstValueFrom(this.service.govern(this.domain().id, on)));
  }

  private async send(ask: () => Promise<unknown>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.done.set(null);
    this.failed.set(null);
    try {
      await ask();
      this.done.set(this.words.say('saved'));
      this.changed.emit();
    } catch (error) {
      this.failed.set(this.words.fault(error, 'notNow'));
    } finally {
      this.busy.set(false);
    }
  }
}
