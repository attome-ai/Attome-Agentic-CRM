import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { type ApiError, AuthService, BytesPipe, LangService, TranslatePipe } from '@attome/base';
import { CopyComponent, MessageComponent, PageHeaderComponent, StatusComponent, type Tone } from '@attome/base/ui';
import { EntityService } from '@attome/xrm/core/entity/data';
import { UploadPipeline } from '@attome/xrm/core/entity/fields';
import { FileUploadService } from '@attome/xrm/core/entity/kit';
import { firstValueFrom } from 'rxjs';

/** What the service worker (`public/sw.js`) kept from a share. */
interface SharedMeta {
  title: string;
  text: string;
  url: string;
  files: { name: string; type: string }[];
}

/** A shared file on its way into the documents; `row` is the document it goes to, once there is one. */
interface SharedFile { file: File; state: 'waiting' | 'saving' | 'saved' | 'failed'; row?: string; why?: string }

const SHARE_CACHE = 'attome-share';
const SHARE_PATH = '/share-target';
const DOCUMENT_ENTITY = 'attome_document';
/** The folder shared files land in, on the person's own user record. */
const SHARED_FOLDER = 'shared';
const TONES: Record<SharedFile['state'], Tone> = { waiting: 'neutral', saving: 'info', saved: 'good', failed: 'danger' };

/**
 * What another app on the phone or computer shared: its files go into the
 * person's own documents, the way every document takes (a virus scan
 * included); its text is there to copy. What was kept of the share goes once
 * all of it is saved, or discarded.
 */
@Component({
  selector: 'xrm-share-target',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BytesPipe, CopyComponent, MessageComponent, PageHeaderComponent, RouterLink, StatusComponent, TranslatePipe],
  template: `
    <section class="page-stack" data-share>
      <base-page-header [heading]="'shareTarget.title' | translate" [lead]="'shareTarget.lead' | translate" />
      @if (loading()) {
        <base-message kind="loading" />
      } @else if (done()) {
        <base-message kind="empty" icon="las la-check-circle" data-share-done [heading]="'shareTarget.done' | translate" [text]="'shareTarget.doneText' | translate">
          <a class="btn btn-primary" routerLink="/xrm/documents">{{ 'shareTarget.openDocuments' | translate }}</a>
        </base-message>
      } @else if (!files().length && !text()) {
        <base-message kind="empty" icon="las la-share-alt" data-share-empty [heading]="'shareTarget.empty' | translate" [text]="'shareTarget.emptyText' | translate" />
      } @else {
        @if (text(); as words) {
          <section class="card" data-share-text>
            <h2>{{ 'shareTarget.text' | translate }}&ngsp;<base-copy [text]="words" /></h2>
            <p class="quoted" dir="auto">{{ words }}</p>
          </section>
        }
        @if (files().length) {
          <section class="card">
            <h2>{{ 'shareTarget.files' | translate }}</h2>
            <ul class="row-list">
              @for (one of files(); track $index) {
                <li [attr.data-share-file]="one.file.name">
                  <span class="row-text"><span dir="auto">{{ one.file.name }}</span><span class="row-note">{{ one.why ?? (one.file.size | bytes) }}</span></span>
                  <base-status [state]="one.state" [tone]="tones[one.state]" [label]="'shareTarget.state.' + one.state | translate" />
                </li>
              }
            </ul>
          </section>
        }
        <div class="btn-row">
          @if (files().length) {
            <button type="button" class="btn btn-primary" data-share-save [disabled]="saving()" (click)="save()">{{ (failed() ? 'shareTarget.again' : 'shareTarget.save') | translate }}</button>
          }
          <button type="button" class="btn" data-share-dismiss [disabled]="saving()" (click)="dismiss()">{{ 'shareTarget.dismiss' | translate }}</button>
        </div>
      }
    </section>
  `,
})
export class ShareTargetComponent {
  private readonly me = inject(AuthService).userId;
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);
  private readonly pipeline = new UploadPipeline(inject(FileUploadService));

  protected readonly tones = TONES;
  protected readonly loading = signal(true);
  protected readonly files = signal<readonly SharedFile[]>([]);
  private readonly meta = signal<SharedMeta | null>(null);
  /** The title, the text and the link, each once: many apps send the link in both. */
  protected readonly text = computed(() => {
    const { title = '', text = '', url = '' } = this.meta() ?? {};
    return [title, text, text.includes(url) ? '' : url].map(part => part.trim()).filter(Boolean).join('\n');
  });
  protected readonly saving = computed(() => this.files().some(({ state }) => state === 'saving'));
  protected readonly failed = computed(() => this.files().some(({ state }) => state === 'failed'));
  protected readonly done = computed(() => this.files().length > 0 && this.files().every(({ state }) => state === 'saved'));

  constructor() {
    inject(DestroyRef).onDestroy(() => this.pipeline.cancel());
    void this.open();
  }

  private async open(): Promise<void> {
    try {
      const cache = await caches.open(SHARE_CACHE);
      const kept = await cache.match(`${SHARE_PATH}/meta`);
      if (kept) {
        const meta = (await kept.json()) as SharedMeta;
        const files: SharedFile[] = [];
        for (const [at, { name, type }] of meta.files.entries()) {
          const body = await cache.match(`${SHARE_PATH}/file/${at}`);
          if (body) files.push({ file: new File([await body.blob()], name, { type }), state: 'waiting' });
        }
        this.meta.set(meta);
        this.files.set(files);
      }
    } catch {
      // No Cache Storage (a private window): nothing was kept to show.
    }
    this.loading.set(false);
  }

  /** One file after the other; those that are saved already stay as they are. */
  protected async save(): Promise<void> {
    const me = this.me();
    if (!me) return;
    for (const [at, { file, state, row }] of this.files().entries()) {
      if (state === 'saved') continue;
      this.mark(at, { state: 'saving', why: undefined });
      try {
        // The document a first try made is the one the second try fills.
        const id = row ?? (await firstValueFrom(this.entities.create(DOCUMENT_ENTITY, { name: file.name, entity_name: 'user_account', record_id: me, folder: SHARED_FOLDER }))).id;
        this.mark(at, { row: id });
        const result = await this.pipeline.run({ entityName: DOCUMENT_ENTITY, recordId: id, fieldName: 'file' }, file);
        if (result.kind === 'clean') {
          await firstValueFrom(this.entities.update(DOCUMENT_ENTITY, id, { file: result.finalKey }, 0));
          this.mark(at, { state: 'saved' });
        } else {
          this.mark(at, { state: 'failed', why: result.message });
        }
      } catch (error) {
        this.mark(at, { state: 'failed', why: this.lang.errorText(error as ApiError) });
      }
    }
    if (this.done()) await this.forget();
  }

  protected async dismiss(): Promise<void> {
    await this.forget();
    this.files.set([]);
    this.meta.set(null);
  }

  private mark(at: number, now: Partial<SharedFile>): void {
    this.files.update(all => all.map((one, i) => (i === at ? { ...one, ...now } : one)));
  }

  private async forget(): Promise<void> {
    try { await caches.delete(SHARE_CACHE); } catch { /* nothing kept */ }
  }
}
