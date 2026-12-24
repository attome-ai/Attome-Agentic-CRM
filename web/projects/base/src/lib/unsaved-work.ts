import { DOCUMENT, DestroyRef, Injectable, inject } from '@angular/core';

/**
 * Work on the screen that nobody has saved yet: a changed form, a table being
 * edited, a design. Whatever holds some says so here, however deep in a page
 * it stands. Following a link then asks first (the app's route guard), and so
 * does the browser when its tab is closed.
 */
@Injectable({ providedIn: 'root' })
export class UnsavedWork {
  private readonly holders = new Set<() => boolean>();

  constructor() {
    inject(DOCUMENT).defaultView?.addEventListener('beforeunload', event => {
      if (this.any()) event.preventDefault();
    });
  }

  /** `holds` is asked for as long as the part of the page that calls this is there. Call it while that part is made. */
  watch(holds: () => boolean): void {
    this.holders.add(holds);
    inject(DestroyRef).onDestroy(() => this.holders.delete(holds));
  }

  any(): boolean { return [...this.holders].some(holds => holds()); }
}
