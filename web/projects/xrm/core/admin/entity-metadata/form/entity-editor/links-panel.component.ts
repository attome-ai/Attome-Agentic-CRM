import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, MenuComponent, ModalComponent, RowActionsDirective } from '@attome/base/ui';
import { AdminService, isApiName, type RelationshipDef } from '@attome/xrm/core/admin/data';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { EntityNames } from '@attome/xrm/core/shipped-names';

/** What happens to a link when one of its two records is deleted, as the server spells it. */
export const LINK_RULES = ['orphan', 'restrict', 'cascade-deactivate'] as const;
export type LinkRule = typeof LINK_RULES[number];

/** The record type at the other end of `link`, seen from `entity`. */
export function otherEnd(link: RelationshipDef, entity: string): { type: string; heading: string } {
  return link.entity_a === entity ? { type: link.entity_b, heading: link.role_b } : { type: link.entity_a, heading: link.role_a };
}

/** The links that join many records of this type with many of another (D-455): to read, to add and to delete. */
@Component({
  selector: 'xrm-links-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MenuComponent, ModalComponent, RowActionsDirective, TranslatePipe, TypePickerComponent],
  host: { class: 'page-stack' },
  template: `
    <div class="section-header">
      <p class="muted">{{ 'recordType.links.hint' | translate }}</p>
      <button type="button" class="btn" data-testid="link-add" (click)="start()"><i class="las la-plus" aria-hidden="true"></i>{{ 'recordType.links.add' | translate }}</button>
    </div>
    <base-data-table [columns]="columns()" [rows]="links()" [error]="error()" [label]="'recordType.tabs.links' | translate" testId="links"
                     [emptyHeading]="'recordType.links.none' | translate" [emptyText]="'recordType.links.noneText' | translate" (retry)="load(entity())">
      <ng-template [baseRowActions]="links()" let-link>
        <base-menu [label]="'ui.actions' | translate" icon="las la-ellipsis-h" iconOnly buttonClass="icon-btn">
          <button type="button" role="menuitem" class="danger" (click)="remove(link)"><i class="las la-trash" aria-hidden="true"></i>{{ 'recordType.delete' | translate }}</button>
        </base-menu>
      </ng-template>
    </base-data-table>

    <base-modal side [open]="adding()" [heading]="'recordType.links.add' | translate" testId="link-form" (closed)="adding.set(false)">
      <form id="link-form" class="field-stack" (submit)="$event.preventDefault(); add()">
        @if (formError(); as message) {
          <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
        }
        <div class="field">
          <label for="link-type">{{ 'recordType.links.other' | translate }}</label>
          <xrm-type-picker inputId="link-type" testId="link-type" required [label]="'recordType.links.other' | translate" [(value)]="other" />
        </div>
        <label class="field">
          <span>{{ 'recordType.links.headingHere' | translate: { type: here() } }}</span>
          <input type="text" required autocomplete="off" data-testid="link-here" [value]="headingHere()" (input)="headingHere.set($any($event.target).value)" />
        </label>
        <label class="field">
          <span>{{ (other() ? 'recordType.links.headingHere' : 'recordType.links.headingThere') | translate: { type: there() } }}</span>
          <input type="text" required autocomplete="off" data-testid="link-there" [value]="headingThere()" (input)="headingThere.set($any($event.target).value)" />
        </label>
        <label class="field">
          <span>{{ 'recordType.links.rule' | translate }}</span>
          <select data-testid="link-rule" (change)="rule.set($any($event.target).value)">
            @for (value of rules; track value) { <option [value]="value" [selected]="value === rule()">{{ 'recordType.links.rules.' + value | translate }}</option> }
          </select>
        </label>
        <label class="field">
          <span>{{ 'recordType.links.key' | translate }}</span>
          <input type="text" class="mono-input" dir="ltr" required autocomplete="off" spellcheck="false" data-testid="link-key"
                 [value]="shownKey()" (input)="key.set($any($event.target).value)" />
          <span class="hint">{{ 'recordType.links.keyHint' | translate }}</span>
        </label>
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="adding.set(false)">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="link-form" class="btn-primary" data-testid="link-save" [disabled]="busy() || !ready()">{{ 'recordType.links.save' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class LinksPanelComponent {
  private readonly svc = inject(AdminService);
  private readonly lang = inject(LangService);
  private readonly dialogs = inject(DialogService);
  private readonly names = inject(EntityNames);

  /** The record type's API name. */
  readonly entity = input.required<string>();

  readonly rules = LINK_RULES;
  readonly links = signal<RelationshipDef[] | null>(null);
  readonly error = signal<string | null>(null);

  readonly adding = signal(false);
  readonly other = signal<string | null>(null);
  readonly headingHere = signal('');
  readonly headingThere = signal('');
  readonly rule = signal<LinkRule>('orphan');
  /** What the person typed as the key; `null` while the suggested one stands. */
  readonly key = signal<string | null>(null);
  readonly busy = signal(false);
  readonly formError = signal<string | null>(null);

  readonly here = computed(() => this.names.label(this.entity()));
  readonly there = computed(() => (this.other() ? this.names.label(this.other()!) : ''));
  readonly shownKey = computed(() => this.key() ?? (this.other() ? `${this.entity()}_${this.other()}` : ''));
  readonly ready = computed(() => !!this.other() && !!this.headingHere().trim() && !!this.headingThere().trim() && isApiName(this.shownKey().trim()));

  readonly columns = computed<DataColumn<RelationshipDef>[]>(() => [
    { key: 'heading', label: this.lang.translate('recordType.links.heading'), value: link => otherEnd(link, this.entity()).heading, note: link => link.name },
    { key: 'other', label: this.lang.translate('recordType.links.other'), value: link => this.names.label(otherEnd(link, this.entity()).type) },
    { key: 'cascade', label: this.lang.translate('recordType.links.rule'), value: link => this.lang.translate(`recordType.links.rules.${link.cascade}`) },
  ]);

  constructor() {
    effect(() => {
      const entity = this.entity();
      untracked(() => this.load(entity));
    });
  }

  load(entity: string): void {
    this.error.set(null);
    this.svc.listRelationships(entity).subscribe({
      next: links => this.links.set(links),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  start(): void {
    this.other.set(null);
    this.headingHere.set('');
    this.headingThere.set('');
    this.rule.set('orphan');
    this.key.set(null);
    this.formError.set(null);
    this.adding.set(true);
  }

  add(): void {
    const other = this.other();
    if (!other || !this.ready() || this.busy()) return;
    this.busy.set(true);
    this.formError.set(null);
    this.svc.createRelationship({
      name: this.shownKey().trim(),
      entity_a: this.entity(),
      entity_b: other,
      role_a: this.headingThere().trim(),
      role_b: this.headingHere().trim(),
      cascade: this.rule(),
    }).subscribe({
      next: link => { this.busy.set(false); this.adding.set(false); this.links.update(all => [...(all ?? []), link]); },
      error: (e: ApiError) => { this.busy.set(false); this.formError.set(this.lang.errorText(e)); },
    });
  }

  async remove(link: RelationshipDef): Promise<void> {
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('recordType.links.deleteAsk', { name: otherEnd(link, this.entity()).heading }),
      message: this.lang.translate('recordType.links.deleteText'),
      confirmText: this.lang.translate('recordType.delete'),
      variant: 'danger',
    });
    if (!sure) return;
    this.svc.deleteRelationship(link.id).subscribe({
      next: () => this.links.update(all => all?.filter(one => one.id !== link.id) ?? null),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }
}
