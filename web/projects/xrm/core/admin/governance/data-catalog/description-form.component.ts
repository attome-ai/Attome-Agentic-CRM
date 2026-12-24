import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { type ApiError, LangService, TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { firstValueFrom } from 'rxjs';

import { CatalogWords } from './catalog-words';
import { type CatalogAsset, DataCatalogService } from './data-catalog.service';

type Language = 'en' | 'ar';

/** Says what something in the catalogue is, in English and in Arabic. Somebody of the compliance area approves it. */
@Component({
  selector: 'xrm-description-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, TranslatePipe],
  template: `
    <base-modal side testId="description-form" [open]="true" [heading]="words.say('describeIt', { name: words.name(asset()) })" [lead]="'dataCatalog.describeLead' | translate" (closed)="closed.emit()">
      <form id="description-form" class="field-stack" (submit)="$event.preventDefault(); save()">
        @for (one of languages(); track one) {
          <label class="field"><span>{{ 'dataCatalog.in.' + one | translate }}</span>
            <textarea rows="5" maxlength="4000" [attr.lang]="one" [attr.dir]="one === 'ar' ? 'rtl' : 'ltr'" [attr.data-describe-in]="one" [value]="texts()[one]" (input)="write(one, $any($event.target).value)"></textarea></label>
        }
        @if (!canApprove()) { <p class="hint">{{ 'dataCatalog.waitsForApproval' | translate }}</p> }
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="description-form" class="btn btn-primary" data-description-save [disabled]="busy()">{{ 'dataCatalog.save' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class DescriptionFormComponent {
  private readonly service = inject(DataCatalogService);
  private readonly lang = inject(LangService);
  protected readonly words = inject(CatalogWords);

  readonly asset = input.required<CatalogAsset>();
  /** What this person writes needs nobody else's approval. */
  readonly canApprove = input(false);
  readonly saved = output();
  /** Somebody else changed it: what is here is not the newest. */
  readonly stale = output();
  readonly closed = output();

  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);
  /** The reader's own language first. */
  protected readonly languages = computed<Language[]>(() => (this.lang.current() === 'ar' ? ['ar', 'en'] : ['en', 'ar']));
  private readonly typed = signal<Partial<Record<Language, string>>>({});
  protected readonly texts = computed<Record<Language, string>>(() => ({ en: this.asset().description_en ?? '', ar: this.asset().description_ar ?? '', ...this.typed() }));

  protected write(language: Language, text: string): void {
    this.typed.update(typed => ({ ...typed, [language]: text }));
    this.failed.set(null);
  }

  protected async save(): Promise<void> {
    if (this.busy()) return;
    const { en, ar } = this.texts();
    this.busy.set(true);
    try {
      const written = await firstValueFrom(this.service.describe(this.asset(), { description_en: en.trim(), description_ar: ar.trim() }));
      if (this.canApprove() && written.description_status === 'draft') await firstValueFrom(this.service.approve(written));
      this.saved.emit();
    } catch (error) {
      this.failed.set(this.words.fault(error, 'changedMeanwhile'));
      if ((error as ApiError).status === 409) this.stale.emit();
    } finally {
      this.busy.set(false);
    }
  }
}
