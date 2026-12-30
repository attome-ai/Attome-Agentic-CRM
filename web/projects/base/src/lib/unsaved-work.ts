import { DOCUMENT, DestroyRef, ElementRef, Injectable, inject } from '@angular/core';

/**
 * Work on the screen that nobody has saved yet: a changed form, a table being
 * edited, a design. Whatever holds some says so here, however deep in a page
 * it stands. Following a link then asks first (the app's route guard), and so
 * does the browser when its tab is closed.
 */
@Injectable({ providedIn: 'root' })
export class UnsavedWork {
  /** What holds some, with the place where it stands on the page. */
  private readonly holders = new Map<() => boolean, Node | null>();

  constructor() {
    inject(DOCUMENT).defaultView?.addEventListener('beforeunload', event => {
      if (this.any()) event.preventDefault();
    });
  }

  /** `holds` is asked for as long as the part of the page that calls this is there. Call it while that part is made. */
  watch(holds: () => boolean): void {
    this.holders.set(holds, inject<ElementRef<Node>>(ElementRef, { optional: true })?.nativeElement ?? null);
    inject(DestroyRef).onDestroy(() => this.holders.delete(holds));
  }

  /** Whether there is some: on the whole page, or only inside `part` of it. */
  any(part?: Node): boolean {
    return [...this.holders].some(([holds, place]) => (!part || part.contains(place)) && holds());
  }
}
