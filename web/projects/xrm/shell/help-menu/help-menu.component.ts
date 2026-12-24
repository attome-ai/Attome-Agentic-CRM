import { ChangeDetectionStrategy, Component, computed, inject, output } from '@angular/core';
import { TourService, TranslatePipe } from '@attome/base';
import { MenuComponent } from '@attome/base/ui';
import { MenuService } from '@attome/xrm/core/admin/data';

/** Help from any page: the keyboard shortcuts that work here, and the page's guided tour when it has one. */
@Component({
  selector: 'xrm-help-menu',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MenuComponent, TranslatePipe],
  template: `
    <base-menu [label]="'shell.help' | translate" icon="las la-question-circle" [iconOnly]="true" buttonClass="icon-btn" testId="help-menu">
      <button type="button" role="menuitem" data-testid="help-shortcuts" (click)="shortcuts.emit()">
        <i class="las la-keyboard" aria-hidden="true"></i>{{ 'shell.shortcutsTitle' | translate }}
      </button>
      @if (hasTour()) {
        <button type="button" role="menuitem" data-testid="help-tour" (click)="replay()">
          <i class="las la-directions" aria-hidden="true"></i>{{ 'tour.replay' | translate }}
        </button>
      }
    </base-menu>
  `,
})
export class HelpMenuComponent {
  private readonly tours = inject(TourService);
  private readonly menu = inject(MenuService);

  /** Asked for the list of shortcuts. */
  readonly shortcuts = output<void>();
  protected readonly hasTour = computed(() => this.tours.hasTour(this.menu.url()));

  replay(): void {
    void this.tours.replayFor(this.menu.url()).catch(() => undefined);
  }
}
