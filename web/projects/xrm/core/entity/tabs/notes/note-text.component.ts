import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import { MentionNames } from '@attome/xrm/core/entity/pickers';

import { renderNoteText } from './note-format';

/** A note's text with its marks formatted and everybody in it by name (`note-format.ts`). */
@Component({
  selector: 'xrm-note-text',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(click)': 'follow($event)' },
  template: `<div class="rich-text" dir="auto" [innerHTML]="html()"></div>`,
  styles: ':host { display: block; }',
})
export class NoteTextComponent {
  private readonly names = inject(MentionNames);
  private readonly router = inject(Router);

  readonly text = input<string | null | undefined>(null);
  readonly html = computed(() => renderNoteText(this.text(), m => this.names.of(m)));

  /** A link to a record opens inside the app; with Ctrl or the middle button the browser does as always. */
  protected follow(event: MouseEvent): void {
    const address = event.target instanceof Element ? event.target.closest('a')?.getAttribute('href') : null;
    if (!address?.startsWith('/') || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    void this.router.navigateByUrl(address);
  }
}
