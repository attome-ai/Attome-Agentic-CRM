import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { type ApiError, LangService, TranslatePipe } from '@attome/base';
import { ComboComponent } from '@attome/base/ui';
import { MasterDataService, type MasterType } from '@attome/xrm/core/admin/governance/master-data';
import { RecordNameComponent, EntityNames } from '@attome/xrm/core/shipped-names';
import { firstValueFrom } from 'rxjs';

/** Finds a record by the number another system knows it by. */
@Component({
  selector: 'xrm-find-by-number',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, RecordNameComponent, TranslatePipe],
  template: `
    <section class="card field-stack">
      <h2>{{ 'masterPage.find' | translate }}</h2>
      <form class="filter-bar" data-testid="find-form" (submit)="$event.preventDefault(); find()">
        <base-combo class="search" testId="find-type" required [options]="choices()" [(value)]="type" [label]="'masterPage.type' | translate" [placeholder]="'masterPage.type' | translate" />
        <base-combo class="search" testId="find-system" required [options]="systems()" [(value)]="system" [label]="'masterData.system' | translate" [placeholder]="'masterData.system' | translate" />
        <input type="text" class="search" data-testid="find-number" required dir="ltr" spellcheck="false" autocomplete="off" [value]="number()" [attr.aria-label]="'masterData.number' | translate"
               [placeholder]="'masterData.number' | translate" (input)="number.set($any($event.target).value)" />
        <button type="submit" class="btn btn-primary" data-testid="find-go" [disabled]="busy() || !type() || !system() || !number().trim()">{{ 'masterPage.go' | translate }}</button>
      </form>
      @if (found(); as one) {
        <p class="notice" data-tone="good" role="status" data-testid="find-found"><i class="las la-check-circle" aria-hidden="true"></i>
          <span>{{ 'masterPage.found' | translate: { number: one.number, system: one.system } }}&ngsp;<xrm-record-name link [entity]="one.type" [id]="one.id" /></span></p>
      }
      @if (problem(); as text) { <p class="notice" role="status" data-testid="find-none"><i class="las la-info-circle" aria-hidden="true"></i>{{ text }}</p> }
    </section>
  `,
})
export class FindByNumberComponent {
  private readonly lang = inject(LangService);
  private readonly names = inject(EntityNames);
  private readonly master = inject(MasterDataService);

  readonly types = input.required<readonly MasterType[]>();

  /** Where there is only one to choose, it is chosen. */
  protected readonly type = linkedSignal<string | null>(() => { const types = this.types(); return types.length === 1 ? types[0].entity : null; });
  protected readonly choices = computed(() => this.types().map(one => ({ value: one.entity, label: this.names.label(one.entity) })));
  protected readonly systems = computed(() => (this.types().find(one => one.entity === this.type())?.source_systems ?? []).map(name => ({ value: name, label: name })));
  protected readonly system = linkedSignal<string | null>(() => { const systems = this.systems(); return systems.length === 1 ? systems[0].value : null; });
  protected readonly number = signal('');
  protected readonly busy = signal(false);
  protected readonly found = signal<{ type: string; id: string; number: string; system: string } | null>(null);
  protected readonly problem = signal<string | null>(null);

  protected async find(): Promise<void> {
    const [type, system, number] = [this.type(), this.system(), this.number().trim()];
    if (!type || !system || !number || this.busy()) return;
    this.busy.set(true);
    this.found.set(null);
    this.problem.set(null);
    try {
      const { golden_id } = await firstValueFrom(this.master.find(type, system, number));
      this.found.set({ type, id: golden_id, number, system });
    } catch (error) {
      this.problem.set((error as ApiError).status === 404 ? this.lang.translate('masterPage.notFound', { number, system }) : this.lang.errorText(error as ApiError));
    } finally {
      this.busy.set(false);
    }
  }
}
