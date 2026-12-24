import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { ComboComponent, type ComboOption, ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { forkJoin, map } from 'rxjs';

import { ContentAdminService, type PageDetail } from '../services/content-admin.service';
import { type PageRow, addressFault, addressFor } from '../web-page';

/** The pages others can be put below, each named with its address. */
export function placesOf(pages: readonly PageRow[], except?: ReadonlySet<string>): ComboOption[] {
  return pages.filter(({ id }) => !except?.has(id)).map(({ id, title, url_path }) => ({ value: id, label: title, note: url_path }));
}

/** A new page of a space: its title, where it stands, its address, and what it starts from. */
@Component({
  selector: 'xrm-new-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, ModalComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-modal testId="new-page" [open]="true" [heading]="'webPages.new' | translate" (closed)="closed.emit()">
      <form id="new-page" class="field-stack" (submit)="$event.preventDefault(); make()">
        <base-outcome [work]="work" />
        <label class="field"><span>{{ 'webPages.pageTitle' | translate }}</span>
          <input type="text" dir="auto" autocomplete="off" required maxlength="200" data-page="title" [value]="title()" (input)="title.set($any($event.target).value)" /></label>
        @if (places().length) {
          <div class="field"><label for="page-below">{{ 'webPages.below' | translate }}</label>
            <base-combo inputId="page-below" testId="page-below" [options]="places()" [value]="under()" (valueChange)="under.set($event)" [placeholder]="'webPages.atTheTop' | translate" /></div>
        }
        <label class="field"><span>{{ 'webPages.address' | translate }}</span>
          <input type="text" dir="ltr" autocomplete="off" required maxlength="500" data-page="address" [value]="address()" (input)="own.set($any($event.target).value)" />
          @if (fault(); as key) { <span class="field-error">{{ 'webPages.check.' + key | translate }}</span> } @else { <span class="hint">{{ 'webPages.addressHint' | translate }}</span> }</label>
        @if (templates.value()?.length) {
          <label class="field"><span>{{ 'webPages.startFrom' | translate }}</span>
            <select data-page="template" (change)="template.set($any($event.target).value)">
              <option value="">{{ 'webPages.emptyPage' | translate }}</option>
              @for (one of templates.value(); track one.id) { <option [value]="one.id">{{ one.name }}</option> }
            </select></label>
        }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="new-page" class="btn-primary" [disabled]="work.busy()">{{ 'webPages.make' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class NewPageComponent {
  private readonly service = inject(ContentAdminService);
  private readonly lang = inject(LangService);

  readonly space = input.required<string>();
  readonly pages = input.required<readonly PageRow[]>();
  /** The page it was asked for below. */
  readonly below = input<string | null>(null);
  readonly made = output<PageDetail>();
  readonly closed = output<void>();

  protected readonly work = pageWork();
  protected readonly title = signal('');
  protected readonly under = linkedSignal(() => this.below());
  /** An address somebody typed; until then it follows the title. */
  protected readonly own = signal<string | null>(null);
  protected readonly address = computed(() => this.own() ?? addressFor(this.title(), this.pages().find(({ id }) => id === this.under())?.url_path ?? null));
  protected readonly fault = computed(() => (this.address() ? addressFault(this.address().trim()) : null));
  protected readonly places = computed(() => placesOf(this.pages()));
  protected readonly template = signal('');
  protected readonly templates = answerTo(() => this.space(), space => forkJoin([this.service.templates(), this.service.offered(space)]).pipe(
    map(([all, offered]) => all.filter(({ id }) => offered.includes(id)))));

  protected async make(): Promise<void> {
    const [title, address] = [this.title().trim(), this.address().trim()];
    if (!title || !address || this.fault()) return;
    const made = await this.work.run(this.service.create({
      content_space_id: this.space(), title, url_path: address, parent_page_id: this.under(), template_id: this.template() || null,
    }), undefined, this.lang.translate('webPages.addressTaken'));
    if (made) this.made.emit(made.answer);
  }
}
