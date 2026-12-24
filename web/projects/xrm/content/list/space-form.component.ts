import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { LangService, TranslatePipe, compareText } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { forkJoin, map, of, switchMap } from 'rxjs';

import { ContentAdminService, type ContentSpace, type ContentTemplate, type SpaceKind } from '../services/content-admin.service';

const KINDS: readonly SpaceKind[] = ['standard', 'marketing'];

/** A space of web pages: a new one, or the settings of one with the templates it offers. */
@Component({
  selector: 'xrm-space-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-modal testId="space-form" [open]="true" [heading]="space() ? ('webPages.spaceSettings' | translate) : ('webPages.newSpace' | translate)" [lead]="'webPages.spaceLead' | translate" (closed)="closed.emit()">
      <form id="space-form" class="field-stack" (submit)="$event.preventDefault(); keep()">
        <base-outcome [work]="work" />
        <label class="field"><span>{{ 'webPages.name' | translate }}</span>
          <input type="text" dir="auto" autocomplete="off" required maxlength="200" data-space-field="name" [value]="name()" (input)="name.set($any($event.target).value)" /></label>
        <label class="field"><span>{{ 'webPages.about' | translate }}</span>
          <textarea rows="2" dir="auto" maxlength="2000" data-space-field="about" [value]="about()" (input)="about.set($any($event.target).value)"></textarea></label>
        @if (!space()) {
          <fieldset class="choice-cards">
            <legend>{{ 'webPages.kind' | translate }}</legend>
            @for (one of kinds; track one) {
              <label><input type="radio" name="space-kind" [value]="one" [checked]="one === kind()" (change)="kind.set(one)" />
                <strong>{{ 'webPages.kinds.' + one | translate }}</strong><span class="hint">{{ 'webPages.kindText.' + one | translate }}</span></label>
            }
          </fieldset>
        }
        <label class="checkbox-row"><input type="checkbox" role="switch" data-space-field="approval" [checked]="approval()" (change)="approval.set($any($event.target).checked)" />{{ 'webPages.approval' | translate }}</label>

        @if (space() && templates().length) {
          <fieldset class="bare field-stack">
            <legend>{{ 'webPages.templates' | translate }}</legend>
            <ul class="row-list" data-testid="templates">
              @for (one of templates(); track one.id) {
                <li [attr.data-template]="one.id">
                  <label class="checkbox-row"><input type="checkbox" [checked]="ticked().includes(one.id)" (change)="tick(one.id)" />
                    <span class="row-text"><span dir="auto">{{ one.name }}</span>@if (one.description) { <span class="row-note" dir="auto">{{ one.description }}</span> }</span></label>
                  <button type="button" class="icon-btn icon-btn-small" data-delete [attr.aria-label]="'webPages.deleteTemplate' | translate: { name: one.name }" (click)="removeTemplate(one)"><i class="las la-trash" aria-hidden="true"></i></button>
                </li>
              }
            </ul>
          </fieldset>
        }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="space-form" class="btn-primary" [disabled]="work.busy()">{{ (space() ? 'webPages.save' : 'webPages.makeSpace') | translate }}</button>
      </ng-container>
    </base-modal>
  `,
  styles: `
    li { justify-content: space-between; }
    .checkbox-row { flex: 1; min-inline-size: 0; }
  `,
})
export class SpaceFormComponent {
  private readonly service = inject(ContentAdminService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);

  /** The space to change; a new one without. */
  readonly space = input<ContentSpace | null>(null);
  readonly kept = output<ContentSpace>();
  readonly closed = output<void>();

  protected readonly kinds = KINDS;
  protected readonly work = pageWork();
  protected readonly name = linkedSignal(() => this.space()?.name ?? '');
  protected readonly about = linkedSignal(() => this.space()?.description ?? '');
  protected readonly approval = linkedSignal(() => this.space()?.require_approval ?? false);
  protected readonly kind = signal<SpaceKind>('standard');

  private readonly turn = signal(0);
  private readonly found = answerTo(
    () => { const space = this.space(); return space && { id: space.id, turn: this.turn() }; },
    ({ id }) => forkJoin({ all: this.service.templates(), offered: this.service.offered(id) }));
  protected readonly templates = computed(() => [...this.found.value()?.all ?? []].sort((a, b) => compareText(a.name, b.name, this.lang.intlLocale())));
  protected readonly ticked = linkedSignal<readonly string[]>(() => this.found.value()?.offered ?? []);

  protected tick(id: string): void { this.ticked.update(ticked => (ticked.includes(id) ? ticked.filter(one => one !== id) : [...ticked, id])); }

  protected async keep(): Promise<void> {
    const [space, name, about] = [this.space(), this.name().trim(), this.about().trim()];
    if (!name) return;
    const offered = this.found.value()?.offered ?? [];
    const ticked = this.ticked();
    const other = ticked.length !== offered.length || ticked.some(id => !offered.includes(id));
    const kept = await this.work.run(
      space
        ? this.service.updateSpace(space.id, { name, description: about, require_approval: this.approval() }, space.row_version).pipe(
          switchMap(saved => (other ? this.service.setOffered(space.id, ticked).pipe(map(() => saved)) : of(saved))))
        : this.service.createSpace({ name, description: about || null, require_approval: this.approval(), kind: this.kind() }),
      undefined, this.lang.translate('webPages.spaceNameTaken'));
    if (kept) this.kept.emit(kept.answer);
  }

  protected async removeTemplate({ id, name }: ContentTemplate): Promise<void> {
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('webPages.deleteTemplateAsk', { name }), message: this.lang.translate('webPages.deleteTemplateText'),
      confirmText: this.lang.translate('webPages.delete'), variant: 'danger',
    });
    if (sure && await this.work.run(this.service.removeTemplate(id), this.lang.translate('webPages.templateDeleted', { name }))) this.turn.update(turn => turn + 1);
  }
}
