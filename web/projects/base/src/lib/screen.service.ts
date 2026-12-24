import { Injectable, signal } from '@angular/core';

/** The width below which a page is laid out for a phone; the same as in `ui.css`. */
const PHONE = '(max-width: 720px)';

/**
 * Whether the window is phone-sized, for what a style sheet cannot decide: a
 * part that is built once and stands in another place on a phone.
 */
@Injectable({ providedIn: 'root' })
export class ScreenService {
  private readonly query = typeof window === 'undefined' ? undefined : window.matchMedia?.(PHONE);
  private readonly small = signal(this.query?.matches ?? false);
  readonly phone = this.small.asReadonly();

  constructor() {
    this.query?.addEventListener?.('change', event => this.small.set(event.matches));
  }
}
