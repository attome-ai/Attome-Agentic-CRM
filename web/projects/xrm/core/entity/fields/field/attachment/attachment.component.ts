import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AbstractControl, ControlContainer, FormGroupDirective } from '@angular/forms';

import { type ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { FileUploadService, RestoreVersionResponse, fileNameOf } from '@attome/xrm/core/entity/shared';

import { FileVersionsComponent } from '../file-versions/file-versions.component';
import { ACCEPTED_FILES, UploadPipeline } from '../upload-pipeline';

/**
 * The file of a `file` field, or its files where the field's options say
 * `multi` (`many`; the value is then a list). Files are chosen or dropped and
 * go up one after another (`upload-pipeline.ts`).
 *
 * The form's control holds the object keys; the record changes when the form
 * is saved, so a file can be downloaded only once the control is pristine.
 *
 *   <xrm-attachment fieldName="passport_scan" [entityName]="entity" [recordId]="id()" />
 */
@Component({
  selector: 'xrm-attachment',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FileVersionsComponent, TranslatePipe],
  viewProviders: [{ provide: ControlContainer, useExisting: FormGroupDirective }],
  templateUrl: './attachment.component.html',
})
export class AttachmentComponent implements OnInit {
  /** The field this writes: the name of its form control. */
  readonly fieldName = input.required<string>();
  /** Both are needed before a file can go up: an upload belongs to a record. */
  readonly entityName = input<string | null>(null);
  readonly recordId = input<string | null>(null);
  readonly many = input(false);
  /** How many files the field takes. */
  readonly maxFiles = input(20);

  private readonly lang = inject(LangService);
  private readonly container = inject(ControlContainer);
  private readonly files = inject(FileUploadService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly pipeline = new UploadPipeline(this.files);
  protected readonly format = inject(LocalFormat);
  protected readonly accept = ACCEPTED_FILES;
  protected readonly nameOf = fileNameOf;

  /** The object keys the control holds. */
  readonly keys = signal<readonly string[]>([]);
  /** Those the record holds too: only they can be downloaded. */
  readonly kept = signal<readonly string[]>([]);
  /** The file on its way; `scanning` once its bytes have arrived. */
  readonly sending = signal<{ name: string; percent: number; scanning: boolean } | null>(null);
  /** How many files wait behind it. */
  readonly waiting = signal(0);
  readonly problems = signal<readonly string[]>([]);
  readonly fetching = signal<string | null>(null);
  readonly over = signal(false);
  protected readonly full = computed(() => this.keys().length >= (this.many() ? this.maxFiles() : 1));

  private get control(): AbstractControl {
    return this.container.control!.get(this.fieldName())!;
  }

  constructor() {
    this.destroyRef.onDestroy(() => this.pipeline.cancel());
  }

  ngOnInit(): void {
    this.read();
    this.control.events.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.read());
  }

  private read(): void {
    const value: unknown = this.control.value;
    this.keys.set(Array.isArray(value) ? value : value ? [String(value)] : []);
    if (this.control.pristine) this.kept.set(this.keys());
  }

  private write(keys: readonly string[]): void {
    // Changed first: a pristine control's value counts as the record's own.
    this.control.markAsDirty();
    this.control.setValue(this.many() ? keys : keys[0] ?? null);
  }

  protected dragOver(event: DragEvent): void {
    event.preventDefault();
    this.over.set(!this.sending());
  }

  protected drop(event: DragEvent): void {
    event.preventDefault();
    this.over.set(false);
    void this.take(event.dataTransfer?.files);
  }

  /** Sends the chosen files one after another; one that is refused does not stop the rest. */
  async take(files: ArrayLike<File> | null | undefined): Promise<void> {
    const entityName = this.entityName();
    const recordId = this.recordId();
    if (!files?.length || !entityName || !recordId || this.sending()) return;

    const chosen = this.many() ? Array.from(files) : [files[0]];
    const room = this.many() ? Math.max(0, this.maxFiles() - this.keys().length) : 1;
    this.problems.set(chosen.length > room
      ? [this.lang.translate('recordTools.tooManyFiles', { most: this.maxFiles(), count: chosen.length - room, n: this.format.number(chosen.length - room) })] : []);

    const accepted = chosen.slice(0, room);
    for (const [index, file] of accepted.entries()) {
      this.waiting.set(accepted.length - index - 1);
      this.sending.set({ name: file.name, percent: 0, scanning: false });
      const result = await this.pipeline.run({ entityName, recordId, fieldName: this.fieldName() }, file, {
        onPhase: phase => this.sending.update(now => now && { ...now, scanning: phase === 'processing' }),
        onProgress: percent => this.sending.update(now => now && { ...now, percent }),
      });
      if (result.kind === 'clean') {
        this.write(this.many() ? [...this.keys(), result.finalKey] : [result.finalKey]);
      } else {
        this.problems.update(all => [...all, chosen.length > 1 ? `${file.name}: ${result.message}` : result.message]);
      }
    }
    this.sending.set(null);
  }

  remove(key: string): void {
    this.problems.set([]);
    this.write(this.keys().filter(other => other !== key));
  }

  download(key: string): void {
    this.fetching.set(key);
    this.problems.set([]);
    this.files.getDownloadUrl(this.entityName()!, this.recordId()!, this.fieldName(), this.many() ? key : undefined)
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: answer => { this.fetching.set(null); window.open(answer.download_url, '_blank', 'noopener'); },
        error: (error: ApiError) => { this.fetching.set(null); this.problems.set([this.lang.errorText(error)]); },
      });
  }

  /** An earlier version is the record's file again; the server wrote it, so nothing is left to save. */
  versionRestored(version: RestoreVersionResponse): void {
    this.problems.set([]);
    this.control.setValue(version.object_key);
    this.control.markAsPristine();
  }
}
