import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { map, switchMap } from 'rxjs';

import { type Block, ContentAdminService } from '../services/content-admin.service';

/** Keeps the parts of a page as a template, and offers it to new pages of the same space. */
@Component({
  selector: 'xrm-save-template',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-modal testId="save-template" [open]="true" [heading]="'webPages.saveTemplate' | translate" [lead]="'webPages.saveTemplateText' | translate" (closed)="closed.emit()">
      <form id="save-template" class="field-stack" (submit)="$event.preventDefault(); save()">
        <base-outcome [work]="work" />
        <label class="field"><span>{{ 'webPages.name' | translate }}</span>
          <input type="text" dir="auto" autocomplete="off" required maxlength="200" data-template-field="name" [value]="name()" (input)="name.set($any($event.target).value)" /></label>
        <label class="field"><span>{{ 'webPages.about' | translate }}</span>
          <textarea rows="2" dir="auto" maxlength="2000" data-template-field="about" [value]="about()" (input)="about.set($any($event.target).value)"></textarea></label>
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="save-template" class="btn-primary" [disabled]="work.busy()">{{ 'webPages.save' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class SaveTemplateComponent {
  private readonly service = inject(ContentAdminService);
  private readonly lang = inject(LangService);

  readonly space = input.required<string>();
  readonly blocks = input.required<readonly Block[]>();
  /** The name it was saved under. */
  readonly saved = output<string>();
  readonly closed = output<void>();

  protected readonly work = pageWork();
  protected readonly name = signal('');
  protected readonly about = signal('');

  protected async save(): Promise<void> {
    const [name, space] = [this.name().trim(), this.space()];
    if (!name) return;
    const done = await this.work.run(
      this.service.createTemplate({ name, description: this.about().trim() || null, blocks: this.blocks() }).pipe(
        switchMap(({ id }) => this.service.offered(space).pipe(switchMap(offered => this.service.setOffered(space, [...offered, id])))), map(() => name)),
      undefined, this.lang.translate('webPages.templateNameTaken'));
    if (done) this.saved.emit(name);
  }
}
