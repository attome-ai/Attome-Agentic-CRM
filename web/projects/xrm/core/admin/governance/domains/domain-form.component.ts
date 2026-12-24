import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { firstValueFrom } from 'rxjs';

import { DomainWords, domainTree, withParts } from './domain-words';
import { type DataDomain, DomainsService } from './domains.service';

interface Entered { name: string; about: string; parent: string }

/** Begins a data domain, or changes what one is called and where it belongs. */
@Component({
  selector: 'xrm-domain-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, TranslatePipe],
  template: `
    <base-modal side testId="domain-form" [open]="true" [heading]="domain() ? words.say('edit', { name: domain()!.name }) : ('governanceDomains.add' | translate)" (closed)="closed.emit()">
      <form id="domain-form" class="field-stack" (submit)="$event.preventDefault(); save()">
        <label class="field"><span>{{ 'governanceDomains.name' | translate }}</span>
          <input required maxlength="120" data-domain-name [value]="entered().name" (input)="fill({ name: $any($event.target).value })" /></label>
        <label class="field"><span>{{ 'governanceDomains.about' | translate }}</span>
          <textarea rows="3" maxlength="1000" data-domain-about [value]="entered().about" (input)="fill({ about: $any($event.target).value })"></textarea></label>
        @if (parents().length) {
          <label class="field"><span>{{ 'governanceDomains.parent' | translate }}</span>
            <select data-domain-parent (change)="fill({ parent: $any($event.target).value })">
              <option value="" [selected]="!entered().parent">{{ 'governanceDomains.noParent' | translate }}</option>
              @for (one of parents(); track one.id) { <option [value]="one.id" [selected]="one.id === entered().parent">{{ one.name }}</option> }
            </select></label>
        }
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="domain-form" class="btn btn-primary" data-domain-save [disabled]="busy()">{{ (domain() ? 'governanceDomains.save' : 'governanceDomains.create') | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class DomainFormComponent {
  private readonly service = inject(DomainsService);
  protected readonly words = inject(DomainWords);

  /** The domain to change; without one a new domain begins. */
  readonly domain = input<DataDomain | null>(null);
  readonly domains = input.required<readonly DataDomain[]>();
  /** The domain a new one starts under. */
  readonly under = input<string | null>(null);
  readonly saved = output<DataDomain>();
  readonly closed = output();

  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);
  private readonly typed = signal<Partial<Entered>>({});
  protected readonly entered = computed<Entered>(() => {
    const own = this.domain();
    return { name: own?.name ?? '', about: own?.description ?? '', parent: (own ? own.parent_ref : this.under()) ?? '', ...this.typed() };
  });

  protected readonly parents = computed(() => {
    const [own, all] = [this.domain(), this.domains()];
    const under = own ? withParts(own, all) : new Set<string>();
    return domainTree(all).filter(one => !under.has(one.id));
  });

  protected fill(part: Partial<Entered>): void {
    this.typed.update(typed => ({ ...typed, ...part }));
    this.failed.set(null);
  }

  protected async save(): Promise<void> {
    const [own, { name, about, parent }] = [this.domain(), this.entered()];
    if (this.busy() || !name.trim()) return;
    const body = { name: name.trim(), description: about.trim(), parent_ref: parent || null };
    this.busy.set(true);
    try {
      this.saved.emit(await firstValueFrom(own ? this.service.update(own.id, { ...body, row_version: own.row_version }) : this.service.create(body)));
    } catch (error) {
      this.failed.set(this.words.fault(error, 'nameUsed'));
    } finally {
      this.busy.set(false);
    }
  }
}
