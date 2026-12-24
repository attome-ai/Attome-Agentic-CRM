import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AbstractControl, ControlContainer, FormGroupDirective } from '@angular/forms';

import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { FileUploadService } from '@attome/xrm/core/entity/shared';

import { ACCEPTED_PICTURES, UploadPipeline } from '../upload-pipeline';

/**
 * The picture of an `image` field: a square that shows it, and takes a new one
 * by choosing or dropping. The upload is `upload-pipeline.ts`, as for any file;
 * the control holds the object key, and the record changes when the form is saved.
 *
 *   <xrm-image-upload fieldName="profile_image" [entityName]="entity" [recordId]="id()" />
 */
@Component({
  selector: 'xrm-image-upload',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  viewProviders: [{ provide: ControlContainer, useExisting: FormGroupDirective }],
  styleUrl: './image-upload.component.css',
  templateUrl: './image-upload.component.html',
})
export class ImageUploadComponent implements OnInit {
  /** The field this writes: the name of its form control. */
  readonly fieldName = input.required<string>();
  /** Both are needed before a picture can go up: an upload belongs to a record. */
  readonly entityName = input<string | null>(null);
  readonly recordId = input<string | null>(null);
  readonly label = input<string | null>(null);

  private readonly lang = inject(LangService);
  private readonly container = inject(ControlContainer);
  private readonly files = inject(FileUploadService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly pipeline = new UploadPipeline(this.files);
  protected readonly format = inject(LocalFormat);
  protected readonly accept = ACCEPTED_PICTURES;
  protected readonly name = computed(() => this.label() ?? this.lang.translate('recordTools.profileImage'));

  /** The key the control holds, and the one the record holds. */
  readonly value = signal<string | null>(null);
  private readonly kept = signal<string | null>(null);
  readonly unsaved = computed(() => !!this.value() && this.value() !== this.kept());
  readonly sending = signal<{ percent: number; scanning: boolean } | null>(null);
  readonly problem = signal<string | null>(null);
  readonly over = signal(false);
  readonly preview = signal<string | null>(null);
  /** The key `preview` shows, so a picture just sent is not fetched again. */
  private shows: string | null = null;

  private get control(): AbstractControl {
    return this.container.control!.get(this.fieldName())!;
  }

  constructor() {
    this.destroyRef.onDestroy(() => { this.pipeline.cancel(); this.setPreview(null); });
    effect(() => {
      const kept = this.kept();
      if (this.entityName() && this.recordId()) untracked(() => this.fetchPreview(kept));
    });
  }

  ngOnInit(): void {
    this.read();
    this.control.events.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.read());
  }

  private read(): void {
    this.value.set((this.control.value as string | null) || null);
    if (this.control.pristine) this.kept.set(this.value());
  }

  private write(key: string | null): void {
    // Changed first: a pristine control's value counts as the record's own.
    this.control.markAsDirty();
    this.control.setValue(key);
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

  async take(files: ArrayLike<File> | null | undefined): Promise<void> {
    const file = files?.[0];
    const entityName = this.entityName();
    const recordId = this.recordId();
    if (!file || !entityName || !recordId || this.sending()) return;

    this.problem.set(null);
    this.sending.set({ percent: 0, scanning: false });
    // Shown while it goes up, so a wrong picture is seen at once.
    if (file.type.startsWith('image/')) this.setPreview(URL.createObjectURL(file));
    const result = await this.pipeline.run({ entityName, recordId, fieldName: this.fieldName() }, file, {
      pictures: true,
      onPhase: phase => this.sending.update(now => now && { ...now, scanning: phase === 'processing' }),
      onProgress: percent => this.sending.update(now => now && { ...now, percent }),
    });
    this.sending.set(null);
    if (result.kind === 'clean') {
      this.shows = result.finalKey;
      this.write(result.finalKey);
    } else {
      this.problem.set(result.message);
      this.setPreview(null);
      this.shows = null;
      this.fetchPreview(this.kept());
    }
  }

  remove(): void {
    this.problem.set(null);
    this.setPreview(null);
    this.shows = null;
    this.write(null);
  }

  private setPreview(address: string | null): void {
    const before = this.preview();
    if (before?.startsWith('blob:')) URL.revokeObjectURL(before);
    this.preview.set(address);
  }

  private fetchPreview(key: string | null): void {
    if (key === this.shows) return;
    this.shows = key;
    this.setPreview(null);
    if (!key) return;
    this.files.getDownloadUrl(this.entityName()!, this.recordId()!, this.fieldName()).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: answer => { if (this.shows === key) this.setPreview(answer.download_url); },
      // A picture that is gone looks like none: the square offers to add one.
      error: () => undefined,
    });
  }
}
