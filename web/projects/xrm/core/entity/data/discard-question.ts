import { Injectable, inject } from '@angular/core';
import { LangService, UnsavedWork } from '@attome/base';
import { DialogService } from '@attome/base/dialog';

/** The question before something half-written is thrown away. */
@Injectable({ providedIn: 'root' })
export class DiscardQuestion {
  private readonly unsaved = inject(UnsavedWork);
  private readonly dialog = inject(DialogService);
  private readonly lang = inject(LangService);

  /** Asks whether what was typed since the last save may go. */
  ask(): Promise<boolean> {
    const say = (key: string) => this.lang.translate(`xrmForm.${key}`);
    return this.dialog.confirm({ title: say('discardAsk'), message: say('unsavedText'), confirmText: say('discard'), cancelText: say('stay'), variant: 'danger' });
  }

  /** Does `next` at once when nothing half-written stands in `part` of the page, else when its writer agrees to lose it. */
  before(part: Node | undefined, next: () => void): void {
    if (!part || !this.unsaved.any(part)) next();
    else void this.ask().then(agreed => { if (agreed) next(); });
  }
}
