import { HttpEventType } from '@angular/common/http';
import { inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import { type ApiError, LangService, LocalFormat } from '@attome/base';
import { FileUploadService } from '@attome/xrm/core/entity/shared';

/**
 * The client half of P-file-upload-pipeline (D-144): create session -> PUT to
 * the presigned quarantine URL -> finalize -> poll until the async scan job
 * (`files_scan.rs`) promotes the object to `clean` and hands back its
 * `final_key`.
 *
 * The sequence is security-sensitive, so every place that takes a file (a file
 * field, a picture, a note, a document) runs this one. What is shown meanwhile
 * is theirs; this only tells the phase and the progress.
 */

/** The pictures an `image` field takes, by file name ending. */
const PICTURES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
};
/**
 * The files the server takes (`files.rs::ALLOWED_CONTENT_TYPES`), by name
 * ending. The name decides and not the browser's word for it: that comes from
 * the computer's own settings, where Excel claims `.csv` as its own.
 */
const FILES: Record<string, string> = {
  ...PICTURES, pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  mp3: 'audio/mpeg', wav: 'audio/x-wav', ogg: 'audio/ogg', m4a: 'audio/m4a', webm: 'audio/webm',
};
const endings = (types: Record<string, string>): string => Object.keys(types).map(name => `.${name}`).join(',');

/** What a file box offers to choose from (its `accept`). */
export const ACCEPTED_FILES = endings(FILES);
export const ACCEPTED_PICTURES = endings(PICTURES);

/** The type a file goes up as, or `null` when the server would not take it. */
export function uploadType(file: { name: string; type: string }, pictures = false): string | null {
  const known = pictures ? PICTURES : FILES;
  const byName = known[file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase()];
  return byName ?? (Object.values(known).includes(file.type) ? file.type : null);
}

export interface UploadTarget {
  entityName: string;
  recordId:   string;
  fieldName:  string;
}

export interface UploadHandlers {
  /** 'uploading' while bytes move, 'processing' once the scan job owns it. */
  onPhase?(phase: 'uploading' | 'processing'): void;
  /** 0–100, only during the 'uploading' phase. */
  onProgress?(percent: number): void;
  /** Only a picture will do. */
  pictures?: boolean;
}

export type UploadResult =
  | { kind: 'clean';    finalKey: string }
  | { kind: 'rejected'; message: string }
  | { kind: 'error';    message: string };

const POLL_INTERVAL_MS = 1500;
// ~60s total — bounds files_scan.rs's own 30s CLAMD_TIMEOUT plus queue pickup
// latency; past this the scan is still running server-side, just not worth
// making the user watch a spinner for.
const POLL_MAX_ATTEMPTS = 40;

/** AB7-T6: files at least this large go up in resumable parts (Z6-T2). */
export const MULTIPART_THRESHOLD_BYTES = 64 * 1024 * 1024;
/** Rounds of "ask what arrived, send the rest" before an upload gives up. */
const MULTIPART_ROUNDS = 3;

export class UploadPipeline {
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private cancelled = false;
  /** Made as a field of a component, so it can ask for the reader's language. */
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  constructor(private readonly svc: FileUploadService) {}

  /**
   * Never rejects — every failure comes back as an `error`/`rejected` result
   * so callers render a message instead of handling two failure channels.
   */
  async run(target: UploadTarget, file: File, handlers: UploadHandlers = {}): Promise<UploadResult> {
    this.cancelled = false;
    const { entityName, recordId, fieldName } = target;

    try {
      // Said before a byte moves: a file the server will not take.
      const type = uploadType(file, handlers.pictures);
      if (!type) return this.refused(handlers.pictures ? 'not_an_image' : 'type_not_allowed');
      const limit = await firstValueFrom(this.svc.maxBytes());
      if (limit !== null && file.size > limit) return this.refused('too_large', this.format.bytes(limit));

      handlers.onPhase?.('uploading');
      handlers.onProgress?.(0);

      const checksum = await this.sha256Hex(file);
      const request = {
        filename:            file.name,
        content_type:        type,
        declared_size_bytes: file.size,
        checksum_sha256:     checksum,
      };
      let sessionId: string;
      if (file.size >= MULTIPART_THRESHOLD_BYTES) {
        sessionId = await this.uploadInParts(target, file, request, handlers);
      } else {
        const session = await firstValueFrom(
          this.svc.createSession(entityName, recordId, fieldName, request),
        );
        await this.putWithProgress(session.upload_url, file, handlers);
        sessionId = session.session_id;
      }

      // A file refused here already says why when its state is asked next.
      await firstValueFrom(this.svc.finalize(entityName, recordId, fieldName, sessionId));
      handlers.onPhase?.('processing');
      return await this.pollUntilSettled(target, sessionId);
    } catch (err) {
      // An `Error` is this class's own, in the reader's words already.
      return { kind: 'error', message: err instanceof Error ? err.message : this.lang.errorText(err as ApiError) };
    }
  }

  /** The server's reason (`files.rs::refused`) in the reader's words. */
  private refused(reason: string | null, limit?: string): UploadResult {
    const text = ({
      incomplete: 'uploadIncomplete', type_not_allowed: 'fileType', type_mismatch: 'fileMismatch',
      not_an_image: 'notImage', blocked: 'fileBlocked', too_large: limit ? 'fileTooLarge' : undefined,
    } as Record<string, string | undefined>)[reason ?? ''];
    return { kind: 'rejected', message: this.lang.translate(`recordTools.${text ?? 'fileRejected'}`, { limit }) };
  }

  /** Stops an in-flight poll loop — call from the host component's ngOnDestroy. */
  cancel(): void {
    this.cancelled = true;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  /**
   * AB7-T6: a large file in parts. After a network error the server is asked
   * which parts arrived and only the missing ones are sent again, so an
   * interrupted upload continues from the next missing part.
   */
  async uploadInParts(
    target: UploadTarget,
    file: Blob,
    request: Parameters<FileUploadService['startMultipart']>[3],
    handlers: UploadHandlers = {},
  ): Promise<string> {
    const { entityName, recordId, fieldName } = target;
    const started = await firstValueFrom(
      this.svc.startMultipart(entityName, recordId, fieldName, request),
    );
    let received = new Set<number>();
    for (let round = 0; round < MULTIPART_ROUNDS; round++) {
      if (this.cancelled) throw new Error(this.lang.translate('recordTools.uploadCancelled'));
      if (round > 0) {
        const status = await firstValueFrom(this.svc.multipartStatus(started.session_id));
        received = new Set(status.received);
      }
      try {
        for (let n = 1; n <= started.part_count; n++) {
          if (received.has(n)) continue;
          const start = (n - 1) * started.part_size;
          const part = file.slice(start, Math.min(start + started.part_size, file.size));
          const url = await firstValueFrom(this.svc.partUrl(started.session_id, n));
          await this.putPart(url.upload_url, part);
          received.add(n);
          handlers.onProgress?.(Math.round((100 * received.size) / started.part_count));
        }
        await firstValueFrom(this.svc.completeMultipart(started.session_id));
        return started.session_id;
      } catch (err) {
        if (round === MULTIPART_ROUNDS - 1) throw err;
      }
    }
    throw new Error(this.lang.translate('recordTools.uploadStorage'));
  }

  private putPart(uploadUrl: string, part: Blob): Promise<void> {
    return new Promise((resolve, reject) => {
      this.svc.putPart(uploadUrl, part).subscribe({
        next: event => {
          if (event.type === HttpEventType.Response) resolve();
        },
        error: () => reject(new Error(this.lang.translate('recordTools.uploadStorage'))),
      });
    });
  }

  private putWithProgress(uploadUrl: string, file: File, handlers: UploadHandlers): Promise<void> {
    return new Promise((resolve, reject) => {
      this.svc.putToStorage(uploadUrl, file).subscribe({
        next: event => {
          if (event.type === HttpEventType.UploadProgress && event.total) {
            handlers.onProgress?.(Math.round((100 * event.loaded) / event.total));
          } else if (event.type === HttpEventType.Response) {
            resolve();
          }
        },
        error: () => reject(new Error(this.lang.translate('recordTools.uploadStorage'))),
      });
    });
  }

  private async pollUntilSettled(target: UploadTarget, sessionId: string): Promise<UploadResult> {
    const { entityName, recordId, fieldName } = target;

    for (let attempt = 0; attempt < POLL_MAX_ATTEMPTS; attempt++) {
      if (this.cancelled) return { kind: 'error', message: this.lang.translate('recordTools.uploadCancelled') };

      let status;
      try {
        status = await firstValueFrom(this.svc.getStatus(entityName, recordId, fieldName, sessionId));
      } catch {
        return { kind: 'error', message: this.lang.translate('recordTools.scanUnknown') };
      }

      if (status.status === 'clean' && status.final_key) {
        return { kind: 'clean', finalKey: status.final_key };
      }
      if (status.status === 'rejected') {
        return this.refused(status.reject_reason);
      }

      await this.delay(POLL_INTERVAL_MS);
    }

    return {
      kind: 'error',
      message: this.lang.translate('recordTools.stillScanning'),
    };
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => {
      this.pollTimer = setTimeout(resolve, ms);
    });
  }

  private async sha256Hex(file: File): Promise<string> {
    const buf = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
}
