import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, booleanAttribute, computed, inject, input,
  linkedSignal, output, signal, untracked, viewChild,
} from '@angular/core';
import { BytesPipe, LangService, TranslatePipe, UnsavedWork, inRow } from '@attome/base';
import { NativeService } from '@attome/base/native';
import { MentionPickerComponent, WrittenMentions } from '@attome/base/ui';
import { ACCEPTED_FILES, uploadType } from '@attome/xrm/core/entity/fields';
import { MentionNames } from '@attome/xrm/core/entity/pickers';
import { fileIcon } from '@attome/xrm/core/entity/shared';

import type { NoteAttachment } from './note-data';
import { NoteMark, applyMark, filesOf } from './note-format';

/** What somebody wrote: the text as it is saved, new files, and which of the earlier ones stay. */
export interface NoteDraft {
  text: string;
  files: File[];
  kept: NoteAttachment[];
}

/**
 * The box a note, a reply and a change to either are written in: a text with
 * marks and names, and files from the computer, the camera or the microphone.
 * It keeps what was written until `clear()`, so a failed save loses nothing.
 */
@Component({
  selector: 'xrm-note-composer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BytesPipe, MentionPickerComponent, TranslatePipe],
  templateUrl: './note-composer.component.html',
  styles: `
    :host { display: grid; gap: .5rem; }
    .nc { display: grid; border: 1px solid var(--color-border); border-radius: var(--radius); background: var(--color-bg-alt); }
    .nc:focus-within, .nc[data-over] { border-color: var(--color-accent); }
    .nc:focus-within { box-shadow: var(--focus-ring); }
    .nc[data-over] { background: var(--color-accent-soft); }
    textarea { min-block-size: var(--control-height); border: 0; outline: none; background: none; box-shadow: none; }
    textarea[rows='1'] { resize: none; }
    .nc-files { padding: .25rem .75rem .5rem; }
    .nc-name { overflow: hidden; max-inline-size: 14rem; text-overflow: ellipsis; }
    .nc-size { color: var(--color-text-secondary); font-weight: 400; }
    .nc-picture { inline-size: 1.25rem; block-size: 1.25rem; margin-inline-start: -.25rem; border-radius: .25rem; object-fit: cover; }
    .nc-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .375rem; padding: .25rem .375rem; border-block-start: 1px solid var(--color-line); }
    .nc-tools { display: flex; flex-wrap: wrap; align-items: center; }
    .nc-line { block-size: 1.25rem; margin-inline: .375rem; border-inline-start: 1px solid var(--color-line); }
    .nc-recording { color: var(--color-danger); }
    p { margin: 0; }
  `,
})
export class NoteComposerComponent {
  protected readonly names = inject(MentionNames);
  private readonly lang = inject(LangService);
  private readonly native = inject(NativeService);
  private readonly destroyRef = inject(DestroyRef);

  /** What to write here; also the field's name. */
  readonly label = input.required<string>();
  /** What the button that saves says. */
  readonly action = input.required<string>();
  /** The saved text to change; empty for a new one. */
  readonly text = input('');
  /** The files it has already. */
  readonly attached = input<readonly NoteAttachment[]>([]);
  readonly busy = input(false);
  /** What is happening while it is saved. */
  readonly progress = input<string | null>(null);
  readonly problem = input<string | null>(null);
  /** It can be put away again; it is open from the start then. */
  readonly cancels = input(false, { transform: booleanAttribute });
  readonly testId = input('note-text');

  readonly saved = output<NoteDraft>();
  readonly cancelled = output<void>();

  protected readonly written = new WrittenMentions();
  private readonly start = computed(() => this.written.toNames(this.text(), m => untracked(() => this.names.known(m))));
  /** What is in the box. What somebody has typed stays when the saved text changes under them. */
  readonly draft = linkedSignal<string, string>({
    source: () => this.start(),
    computation: (start, before) => (before && before.value !== before.source ? before.value : start),
  });
  readonly files = signal<readonly File[]>([]);
  private readonly dropped = signal<ReadonlySet<string>>(new Set());
  /** Its earlier files without those taken off. */
  readonly kept = computed(() => this.attached().filter(file => !this.dropped().has(file.key ?? file.name)));
  readonly open = linkedSignal(() => this.cancels());
  readonly over = signal(false);
  readonly trouble = signal<string | null>(null);
  readonly recording = signal(false);

  private readonly changed = computed(() =>
    this.draft() !== this.start() || this.files().length > 0 || this.kept().length !== this.attached().length);
  protected readonly ready = computed(() => !this.recording() && (!!this.draft().trim() || this.files().length + this.kept().length > 0));

  protected readonly marks: readonly { id: NoteMark; icon: string }[] = [
    { id: 'bold', icon: 'la-bold' }, { id: 'italic', icon: 'la-italic' }, { id: 'code', icon: 'la-code' },
    { id: 'list', icon: 'la-list-ul' }, { id: 'quote', icon: 'la-quote-left' },
  ];
  protected readonly accepted = ACCEPTED_FILES;
  protected readonly icon = fileIcon;
  /** Whether this browser or phone can record sound. */
  protected readonly canRecord = typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

  private readonly box = viewChild.required<ElementRef<HTMLTextAreaElement>>('box');
  private readonly pictures = new Map<File, string>();
  private recorder: MediaRecorder | null = null;

  constructor() {
    inject(UnsavedWork).watch(() => this.changed());
    this.destroyRef.onDestroy(() => {
      this.pictures.forEach(url => URL.revokeObjectURL(url));
      this.recorder?.stop();
    });
    afterNextRender(() => { if (this.cancels()) this.focus(); });
  }

  /** Empties the box after its text was saved. */
  clear(): void {
    this.draft.set('');
    this.files.set([]);
    this.trouble.set(null);
    this.open.set(this.cancels());
  }

  save(): void {
    if (this.busy() || !this.ready()) return;
    this.trouble.set(null);
    this.saved.emit({ text: this.written.toIds(this.draft()).trim(), files: [...this.files()], kept: [...this.kept()] });
  }

  protected onKeydown(event: KeyboardEvent): void {
    // While the list of names is open its keys are its own.
    if (event.defaultPrevented || this.box().nativeElement.getAttribute('aria-expanded') === 'true') return;
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      this.save();
    } else if (event.key === 'Escape' && this.cancels() && !this.changed()) {
      event.preventDefault();
      event.stopPropagation();
      this.cancelled.emit();
    }
  }

  /** Puts a mark around the selection. */
  protected put(mark: NoteMark): void {
    const box = this.box().nativeElement;
    const next = applyMark(box.value, box.selectionStart, box.selectionEnd, mark);
    this.draft.set(next.text);
    box.value = next.text;
    box.focus();
    box.setSelectionRange(next.start, next.end);
  }

  // ── Files ──────────────────────────────────────────────────────────────────

  /** Adds files; one the server would not take is refused right away. */
  add(files: readonly File[]): void {
    const good = files.filter(file => uploadType(file));
    const refused = files.filter(file => !uploadType(file)).map(file => file.name);
    this.trouble.set(refused.length ? `${inRow(refused, this.lang)}: ${this.lang.translate('recordTools.fileType')}` : null);
    if (!good.length) return;
    this.files.update(all => [...all, ...good]);
    this.open.set(true);
  }

  protected take(file: File): void { this.files.update(all => all.filter(one => one !== file)); }

  protected leaveOut(file: NoteAttachment): void { this.dropped.update(all => new Set(all).add(file.key ?? file.name)); }

  protected onChosen(input: HTMLInputElement): void {
    this.add([...(input.files ?? [])]);
    input.value = '';
  }

  protected onDragOver(event: DragEvent): void {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    this.over.set(true);
  }

  protected onDrop(event: DragEvent): void {
    const files = filesOf(event.dataTransfer);
    this.over.set(false);
    if (!files.length) return;
    event.preventDefault();
    this.add(files);
  }

  /** A pasted picture is attached; pasted words stay words. */
  protected onPaste(event: ClipboardEvent): void {
    const files = filesOf(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    this.add(files);
  }

  /** A small view of a chosen picture. */
  protected preview(file: File): string | null {
    if (!file.type.startsWith('image/')) return null;
    let url = this.pictures.get(file);
    if (!url) this.pictures.set(file, url = URL.createObjectURL(file));
    return url;
  }

  /** The phone's camera, else a picture from the computer. */
  protected async takePhoto(): Promise<void> {
    const photo = await this.native.takePhoto();
    if (photo?.file) this.add([photo.file]);
    else if (photo?.dataUrl) {
      const blob = await (await fetch(photo.dataUrl)).blob();
      const type = blob.type || 'image/jpeg';
      this.add([new File([blob], `photo-${Date.now()}.${type.includes('png') ? 'png' : 'jpg'}`, { type })]);
    }
  }

  /** Starts recording a voice note, or stops and attaches the one being recorded. */
  async record(): Promise<void> {
    if (this.recorder) {
      this.recorder.stop();
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      this.trouble.set(this.lang.translate('notes.microphone'));
      return;
    }
    const type = MediaRecorder.isTypeSupported?.('audio/webm') ? 'audio/webm' : 'audio/mp4';
    const recorder = new MediaRecorder(stream, { mimeType: type });
    const chunks: Blob[] = [];
    recorder.addEventListener('dataavailable', event => { if (event.data.size > 0) chunks.push(event.data); });
    recorder.addEventListener('stop', () => {
      stream.getTracks().forEach(track => track.stop());
      this.recorder = null;
      this.recording.set(false);
      this.add([new File(chunks, `voice-note-${Date.now()}.${type === 'audio/webm' ? 'webm' : 'm4a'}`, { type })]);
    });
    this.recorder = recorder;
    this.trouble.set(null);
    this.recording.set(true);
    recorder.start();
  }

  focus(): void {
    const box = this.box().nativeElement;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }
}
