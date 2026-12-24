import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { ComboComponent, ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';

import { ContentAdminService } from '../services/content-admin.service';
import { type PageRow, withAllBelow } from '../web-page';
import { placesOf } from './new-page.component';

/** Puts a page, with all pages below it, below another one or at the top. */
@Component({
  selector: 'xrm-move-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, ModalComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-modal testId="move-page" [open]="true" [heading]="'webPages.moveAsk' | translate: { title: page().title }" [lead]="'webPages.moveText' | translate" (closed)="closed.emit()">
      <form id="move-page" class="field-stack" (submit)="$event.preventDefault(); move()">
        <base-outcome [work]="work" />
        <div class="field"><label for="move-below">{{ 'webPages.below' | translate }}</label>
          <base-combo inputId="move-below" testId="move-below" [options]="places()" [value]="below()" (valueChange)="below.set($event)" [placeholder]="'webPages.atTheTop' | translate" />
          <span class="hint">{{ 'webPages.belowHint' | translate }}</span></div>
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="move-page" class="btn-primary" [disabled]="work.busy() || below() === stands()">{{ 'webPages.moveIt' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class MovePageComponent {
  private readonly service = inject(ContentAdminService);
  private readonly lang = inject(LangService);

  readonly page = input.required<PageRow>();
  readonly pages = input.required<readonly PageRow[]>();
  readonly moved = output<void>();
  readonly closed = output<void>();

  protected readonly work = pageWork();
  /** Where it stands now; at the top when the page it stood below is gone. */
  protected readonly stands = computed(() => (this.page().depth ? this.page().parent_page_id : null));
  protected readonly below = linkedSignal(() => this.stands());
  /** Never below itself, nor below a page that stands below it. */
  protected readonly places = computed(() => placesOf(this.pages(), withAllBelow(this.pages(), this.page().id)));

  protected async move(): Promise<void> {
    if (await this.work.run(this.service.move(this.page().id, this.below()), undefined, this.lang.translate('webPages.moveRefused'))) this.moved.emit();
  }
}
