import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';

/** What a page shows when the app it belongs to is not installed here: this alone, no controls that cannot work. */
@Component({
  selector: 'xrm-app-missing',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, TranslatePipe],
  template: `
    <base-message kind="empty" icon="las la-puzzle-piece" data-testid="app-missing"
                  [heading]="'appMissing.title' | translate" [text]="'appMissing.text' | translate" />
  `,
  styles: ':host { display: contents; }',
})
export class AppMissingComponent {}
