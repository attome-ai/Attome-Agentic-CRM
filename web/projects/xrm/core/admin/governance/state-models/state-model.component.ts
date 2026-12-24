import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MenuComponent, PageHeaderComponent } from '@attome/base/ui';
import { ChangesetContextService } from '@attome/xrm/core/admin/data';
import { OwnerLayerBadgeComponent, isLockedLayer } from '@attome/xrm/core/generic/components';
import { firstValueFrom } from 'rxjs';

import { StateListComponent } from './state-list.component';
import { type StateModel, StateModelsService } from './state-models.service';
import { StateMovesComponent } from './state-moves.component';
import { StateTimesComponent } from './state-times.component';
import { StateWords } from './state-words';

const TABS = ['moves', 'states', 'time'] as const;
type Tab = (typeof TABS)[number];

/** One state model: the moves it allows, what holds in each state, and how long records stay there. */
@Component({
  selector: 'xrm-state-model',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MenuComponent, OwnerLayerBadgeComponent, PageHeaderComponent, StateListComponent, StateMovesComponent, StateTimesComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <base-page-header [heading]="words.name(model().name)" [lead]="words.say('about', { field: words.field(model()), type: words.type(model()) })" [crumb]="'stateModels.title' | translate" crumbLink="/xrm/admin/state-models">
      @if (!model().is_active) { <span titleNote class="chip" data-tone="warning" data-off>{{ 'stateModels.notInUse' | translate }}</span> }
      @if (words.kind(model()); as kind) { <span titleNote class="chip" data-kind>{{ words.say('onlyFor', { type: kind }) }}</span> }
      @if (locked()) { <xrm-owner-layer-badge titleNote [layer]="model().owner_layer" /> }
      @if (!locked()) {
        <button type="button" class="btn" data-edit (click)="edit.emit()">{{ 'stateModels.settings' | translate }}</button>
        <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="btn icon-btn" testId="model-more" [label]="'ui.moreActions' | translate">
          <button type="button" role="menuitem" class="danger" data-delete-model (click)="remove()">{{ 'stateModels.delete' | translate }}</button>
        </base-menu>
      }
    </base-page-header>
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    <div role="tablist" [attr.aria-label]="words.name(model().name)">
      @for (one of tabs; track one) {
        <button type="button" role="tab" [id]="'model-tab-' + one" aria-controls="model-panel" [attr.aria-selected]="shown() === one" [attr.data-tab]="one" (click)="show(one)">{{ 'stateModels.tab.' + one | translate }}</button>
      }
    </div>
    <div role="tabpanel" id="model-panel" [attr.aria-labelledby]="'model-tab-' + shown()">
      @switch (shown()) {
        @case ('moves') { <xrm-state-moves [model]="model()" (changed)="changed.emit()" /> }
        @case ('states') { <xrm-state-list [model]="model()" [locked]="locked()" (changed)="changed.emit()" /> }
        @case ('time') { <xrm-state-times [model]="model()" /> }
      }
    </div>
  `,
})
export class StateModelComponent {
  private readonly service = inject(StateModelsService);
  private readonly dialogs = inject(DialogService);
  private readonly changesets = inject(ChangesetContextService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly words = inject(StateWords);

  readonly model = input.required<StateModel>();
  /** The part of the page the address names. */
  readonly tab = input<string>();
  readonly edit = output();
  readonly changed = output();
  readonly removed = output();

  protected readonly tabs = TABS;
  protected readonly shown = computed<Tab>(() => TABS.find(one => one === this.tab()) ?? 'moves');
  protected readonly locked = computed(() => isLockedLayer(this.changesets, this.model().owner_layer));
  protected readonly failed = signal<string | null>(null);

  protected show(tab: Tab): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: tab === 'moves' ? null : tab }, queryParamsHandling: 'merge' });
  }

  protected async remove(): Promise<void> {
    const [{ words }, model] = [this, this.model()];
    if (!await this.dialogs.confirm({ title: words.say('deleteAsk', { name: words.name(model.name) }), message: words.say('deleteText'), confirmText: words.say('delete'), variant: 'danger' })) return;
    this.failed.set(null);
    try {
      await firstValueFrom(this.service.remove(model.id), { defaultValue: undefined });
      this.removed.emit();
    } catch (error) {
      this.failed.set(words.fault(error, 'form.taken'));
    }
  }
}
