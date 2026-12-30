import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe, absentAs } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MessageComponent } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import { DiscardQuestion, EntityService } from '@attome/xrm/core/entity/data';
import { UploadPipeline } from '@attome/xrm/core/entity/fields';
import { FileUploadService, actionAllowed } from '@attome/xrm/core/entity/kit';
import { MentionNames } from '@attome/xrm/core/entity/pickers';
import { Subscription, catchError, firstValueFrom, forkJoin, of } from 'rxjs';

import { NoteComposerComponent, NoteDraft } from './note-composer.component';
import { Note, NoteAttachment, NoteReply, keysOnNote, readNotes } from './note-data';
import { newMentions, titleOf } from './note-format';
import { NoteItemComponent } from './note-item.component';

const NOTE = 'note';
const REPLY = 'note_reply';
/** The field of both that holds the files. */
const FILES = 'files';
/** Notes shown at once. */
const PAGE = 50;
/** The latest replies on the record's notes. */
const REPLIES = 500;

/** The writing boxes; at most one of each is open. */
type Box = 'new' | 'edit' | 'reply';

/**
 * A record's notes, newest first, each with its replies, and the box to write
 * the next one. A note is a `note` record on this record, a reply a
 * `note_reply` record on it too, so replying never rewrites the note and two
 * people answering at once both land.
 *
 * A file goes through the shared upload (`UploadPipeline`) into the record's
 * `files` field; `attachments` keeps its name and size. The server lets only
 * a key in `files` be downloaded, so every save writes both.
 */
@Component({
  selector: 'xrm-notes-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, NoteComposerComponent, NoteItemComponent, TranslatePipe],
  templateUrl: './notes-panel.component.html',
  styles: `
    :host { display: grid; gap: 1rem; }
    .np-list, .np-replies { display: grid; gap: 1rem; margin: 0; padding: 0; list-style: none; }
    .np-note { display: grid; gap: 1rem; margin: 0; }
    .np-replies { margin-inline-start: 1rem; padding-inline-start: 1.5rem; border-inline-start: 1px solid var(--color-line); }
    .np-more { justify-self: center; }
    p { margin: 0; }
  `,
})
export class NotesPanelComponent {
  readonly entityName = input.required<string>();
  readonly recordId = input.required<string>();

  private readonly entities = inject(EntityService);
  private readonly storage = inject(FileUploadService);
  private readonly dialog = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(MentionNames);
  private readonly sdk = inject(SdkService);
  private readonly pipeline = new UploadPipeline(this.storage);

  /** Null until they were read once. */
  readonly notes = signal<readonly Note[] | null>(null);
  readonly total = signal(0);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  private limit = PAGE;
  private request?: Subscription;

  /** The note or reply being changed. */
  readonly editing = signal<string | null>(null);
  /** The note being answered. */
  readonly answering = signal<string | null>(null);
  readonly saving = signal<Box | null>(null);
  readonly progress = signal<string | null>(null);
  private readonly problem = signal<{ box: Box; text: string } | null>(null);
  /** Files that did not get onto what was saved. */
  readonly leftOut = signal<string | null>(null);

  private readonly schemas = {
    [NOTE]: toSignal(this.entities.getSchema(NOTE).pipe(catchError(() => of(null)))),
    [REPLY]: toSignal(this.entities.getSchema(REPLY).pipe(catchError(() => of(null)))),
  };
  private readonly writer = viewChild<NoteComposerComponent>('writer');
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  private readonly question = inject(DiscardQuestion);

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.request?.unsubscribe();
      this.pipeline.cancel();
    });
    effect(() => {
      this.entityName();
      this.recordId();
      untracked(() => {
        this.notes.set(null);
        this.limit = PAGE;
        this.load();
      });
    });
  }

  /** Whether this person may do that with notes, or with replies. */
  protected may(entity: 'note' | 'note_reply', action: 'create' | 'update' | 'delete'): boolean {
    return actionAllowed(this.schemas[entity]()?.allowed_actions, action);
  }

  protected problemOf(box: Box): string | null {
    const problem = this.problem();
    return problem?.box === box ? problem.text : null;
  }

  load(): void {
    const filters = [
      { field: 'entity_name', op: 'eq' as const, value: this.entityName() },
      { field: 'record_id', op: 'eq' as const, value: this.recordId() },
    ];
    const sorts = [{ field: 'created_at', dir: 'desc' as const }];
    this.request?.unsubscribe();
    this.loading.set(true);
    this.error.set(null);
    this.request = forkJoin({
      notes: this.entities.list(NOTE, { filters, sorts, limit: this.limit }),
      // Whoever may not read replies still sees the notes.
      replies: this.entities.list(REPLY, { filters, sorts, limit: REPLIES }).pipe(absentAs({ data: [] as EntityRecord[] })),
    }).subscribe({
      next: ({ notes, replies }) => {
        this.loading.set(false);
        this.total.set(notes.meta.total);
        this.notes.set(readNotes(notes.data, replies.data));
      },
      error: (e: ApiError) => {
        this.loading.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }

  showMore(): void {
    this.limit += PAGE;
    this.load();
  }

  startEdit(item: Note | NoteReply): void {
    this.open(item.id, null);
  }

  startReply(note: Note): void {
    this.open(null, note.id);
  }

  /** Opens one box in the list and puts the other away; what is half-written there goes only when its writer agrees. */
  protected open(editing: string | null, answering: string | null): void {
    if (editing === this.editing() && answering === this.answering()) return;
    this.question.before(this.list()?.nativeElement, () => {
      this.problem.set(null);
      this.editing.set(editing);
      this.answering.set(answering);
    });
  }

  // ── Saving ─────────────────────────────────────────────────────────────────

  add(draft: NoteDraft): Promise<void> {
    return this.saveIn('new', async () => {
      // A note always has a text; one that only brings files says which.
      const text = draft.text || draft.files.map(file => file.name).join(', ');
      const made = await firstValueFrom(this.entities.create(NOTE, {
        entity_name: this.entityName(), record_id: this.recordId(), title: this.title(text), note_text: text,
      }));
      this.writer()?.clear();
      this.tell(text);
      await this.attach(NOTE, made.id, made.row_version, draft.files);
    });
  }

  reply(note: Note, draft: NoteDraft): Promise<void> {
    return this.saveIn('reply', async () => {
      const made = await firstValueFrom(this.entities.create(REPLY, {
        note_id: note.id, entity_name: this.entityName(), record_id: this.recordId(), note_text: draft.text,
      }));
      this.answering.set(null);
      this.tell(draft.text);
      await this.attach(REPLY, made.id, made.row_version, draft.files);
    });
  }

  /** Saves a changed note or reply: its new files first, then everything at once. */
  change(item: Note | NoteReply, { draft, title }: { draft: NoteDraft; title: string }): Promise<void> {
    return this.saveIn('edit', async () => {
      const isReply = 'noteId' in item;
      const added = await this.upload(isReply ? REPLY : NOTE, item.id, draft.files);
      const attachments = [...draft.kept, ...added];
      const values: Record<string, unknown> = {
        note_text: draft.text || attachments.map(file => file.name).join(', '),
        attachments: JSON.stringify(attachments),
      };
      if (isReply) {
        const own = new Set([...item.files, ...added.map(file => file.key)]);
        values[FILES] = attachments.flatMap(file => (file.key && own.has(file.key) ? file.key : []));
      } else {
        values[FILES] = keysOnNote(attachments, item.replies);
        values['title'] = (item.title && title) || this.title(draft.text);
      }
      await firstValueFrom(this.entities.update(isReply ? REPLY : NOTE, item.id, values, item.rowVersion));
      this.editing.set(null);
      this.tell(newMentions(item.text, draft.text, m => this.names.of(m)));
    });
  }

  private title(text: string): string {
    return titleOf(text) || this.lang.translate('notes.note');
  }

  /** Runs one save; what goes wrong is said in its box, where the text still is. */
  private async saveIn(box: Box, save: () => Promise<void>): Promise<void> {
    if (this.saving()) return;
    this.saving.set(box);
    this.problem.set(null);
    this.leftOut.set(null);
    try {
      await save();
      this.load();
    } catch (e) {
      const error = e as ApiError;
      this.problem.set({ box, text: error.kind === 'version_conflict' ? this.lang.translate('notes.conflict') : this.lang.errorText(error) });
      if (error.kind === 'version_conflict') this.load();
    } finally {
      this.saving.set(null);
      this.progress.set(null);
    }
  }

  /** Files of a new note or reply go up once it exists: their keys carry its id. */
  private async attach(entity: string, id: string, rowVersion: number, files: File[]): Promise<void> {
    if (!files.length) return;
    const added = await this.upload(entity, id, files);
    if (!added.length) return;
    try {
      await firstValueFrom(this.entities.update(entity, id, { attachments: JSON.stringify(added), [FILES]: added.map(file => file.key) }, rowVersion));
    } catch (e) {
      // The text itself is saved.
      this.leave(added.map(file => `${file.name}: ${this.lang.errorText(e as ApiError)}`));
    }
  }

  /** One file after the other; one that is refused does not stop the rest. */
  private async upload(entity: string, id: string, files: readonly File[]): Promise<NoteAttachment[]> {
    const added: NoteAttachment[] = [];
    const refused: string[] = [];
    for (const file of files) {
      this.progress.set(this.lang.translate('notes.uploading', { name: file.name }));
      const result = await this.pipeline.run({ entityName: entity, recordId: id, fieldName: FILES }, file);
      if (result.kind === 'clean') {
        added.push({ name: file.name, size_bytes: file.size, size_formatted: this.format.bytes(file.size), content_type: file.type, key: result.finalKey });
      } else refused.push(`${file.name}: ${result.message}`);
    }
    if (refused.length) this.leave(refused);
    return added;
  }

  private leave(files: readonly string[]): void {
    this.leftOut.set(this.lang.translate('notes.leftOut', { files: files.join(' ') }));
  }

  /** Tells the people a text names. The note is saved either way, and the server leaves out who may not read the record. */
  private tell(text: string): void {
    if (!text.includes('@[')) return;
    this.sdk.post(`/api/v1/${encodeURIComponent(this.entityName())}/${encodeURIComponent(this.recordId())}/mentions`, { body: { text } })
      .subscribe({ error: () => undefined });
  }

  // ── The rest ───────────────────────────────────────────────────────────────

  removeNote(note: Note): Promise<void> {
    return this.remove(NOTE, note.id, note.replies.length ? 'notes.deleteNoteAsk' : 'notes.deleteOneAsk');
  }

  removeReply(reply: NoteReply): Promise<void> {
    return this.remove(REPLY, reply.id, 'notes.deleteReplyAsk');
  }

  private async remove(entity: string, id: string, ask: string): Promise<void> {
    const sure = await this.dialog.confirm({
      title: this.lang.translate(entity === NOTE ? 'notes.deleteNote' : 'notes.deleteReply'), message: this.lang.translate(ask),
      confirmText: this.lang.translate('notes.delete'), variant: 'danger',
    });
    if (!sure) return;
    this.entities.delete(entity, id).subscribe({
      next: () => this.load(),
      error: (e: ApiError) => void this.dialog.error({ title: this.lang.translate('notes.notDeleted'), message: this.lang.errorText(e) }),
    });
  }

  /** A reply moved out of its note left its files there. */
  openReplyFile(reply: NoteReply, file: NoteAttachment): void {
    if (file.key && reply.files.includes(file.key)) this.openFile(REPLY, reply.id, file);
    else this.openFile(NOTE, reply.noteId, file);
  }

  openFile(entity: string, id: string, file: NoteAttachment): void {
    const failed = (message: string) => void this.dialog.error({ title: this.lang.translate('notes.notOpened', { name: file.name }), message });
    if (!file.key) return failed(this.lang.translate('notes.neverKept'));
    this.storage.getDownloadUrl(entity, id, FILES, file.key).subscribe({
      next: answer => window.open(answer.download_url, '_blank', 'noopener'),
      error: (e: ApiError) => failed(this.lang.errorText(e)),
    });
  }
}
