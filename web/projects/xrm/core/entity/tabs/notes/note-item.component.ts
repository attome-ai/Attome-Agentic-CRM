import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { Announcer, BytesPipe, LangService, MomentPipe, TranslatePipe, UnsavedWork } from '@attome/base';
import { MenuComponent } from '@attome/base/ui';
import { MentionNames } from '@attome/xrm/core/entity/pickers';
import { fileIcon } from '@attome/xrm/core/entity/shared';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';

import { TranslateTextComponent } from '../translate/translate-text.component';
import { NoteComposerComponent, NoteDraft } from './note-composer.component';
import type { Note, NoteAttachment, NoteReply } from './note-data';
import { readNoteText } from './note-format';
import { NoteTextComponent } from './note-text.component';
import { NoteThreadComponent, ThreadItem } from './note-thread.component';

/** One note or one reply: who wrote it and when, its text and files, and what can be done with it. */
@Component({
  selector: 'xrm-note-item',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    BytesPipe, MenuComponent, MomentPipe, NoteComposerComponent, NoteTextComponent, NoteThreadComponent, RecordNameComponent, TranslatePipe, TranslateTextComponent,
  ],
  templateUrl: './note-item.component.html',
  styles: `
    :host { display: grid; gap: .5rem; min-inline-size: 0; }
    .ni-head { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem .75rem; font-weight: 600; }
    .ni-head time { font-weight: 400; }
    .ni-product { display: inline-flex; align-items: center; gap: .5rem; }
    .ni-menu { margin-inline-start: auto; }
    .ni-file { overflow: hidden; max-inline-size: 16rem; text-overflow: ellipsis; }
    h3 { margin: 0; font-size: var(--text-body); font-weight: 600; }
  `,
})
export class NoteItemComponent {
  private readonly names = inject(MentionNames);
  private readonly announcer = inject(Announcer);
  private readonly lang = inject(LangService);

  readonly item = input.required<Note | NoteReply>();
  readonly mayChange = input(true);
  readonly mayDelete = input(true);
  /** Its text is being changed. */
  readonly editing = input(false);
  readonly busy = input(false);
  readonly progress = input<string | null>(null);
  readonly problem = input<string | null>(null);

  readonly edit = output<void>();
  readonly cancelled = output<void>();
  readonly save = output<{ draft: NoteDraft; title: string }>();
  readonly remove = output<void>();
  readonly openFile = output<NoteAttachment>();
  /** A reaction was given, or the note resolved. */
  readonly changed = output<void>();

  protected readonly icon = fileIcon;
  protected readonly isNote = computed(() => !('noteId' in this.item()));
  protected readonly title = computed(() => {
    const item = this.item();
    return 'title' in item ? item.title : '';
  });
  /** Begins with the title again each time the note is opened to be changed. */
  protected readonly newTitle = linkedSignal({ source: () => ({ title: this.title(), editing: this.editing() }), computation: ({ title }) => title });
  protected readonly resolved = computed(() => {
    const item = this.item();
    return 'resolved' in item && item.resolved;
  });
  protected readonly stands = computed((): ThreadItem => {
    const { id, reactions, rowVersion } = this.item();
    return { entity: this.isNote() ? 'note' : 'note_reply', id, reactions, rowVersion, resolved: this.resolved() };
  });

  constructor() {
    inject(UnsavedWork).watch(() => this.editing() && this.newTitle().trim() !== this.title());
  }

  protected copy(): void {
    void navigator.clipboard.writeText(readNoteText(this.item().text, m => this.names.of(m)))
      .then(() => this.announcer.announce(this.lang.translate('notes.copied')));
  }
}
