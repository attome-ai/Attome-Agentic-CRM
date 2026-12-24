import { HttpEventType, type HttpEvent } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import type { FileUploadService } from '@attome/xrm/core/entity/shared';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { refusedFor, uploadStub } from '../../../../testing/uploads';
import { UploadPipeline, uploadType } from './upload-pipeline';

const TARGET = { entityName: 'contact', recordId: 'r1', fieldName: 'cv' };
const pdf = () => new File(['hello'], 'cv.pdf', { type: 'application/pdf' });

const pipelineOver = (svc: object) => TestBed.runInInjectionContext(() => new UploadPipeline(svc as FileUploadService));

describe('UploadPipeline', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: pageProviders({}) }));

  it('sends a file, waits for the check and hands back where it is kept', async () => {
    const svc = uploadStub();
    const phases: string[] = [];
    const result = await pipelineOver(svc).run(TARGET, pdf(), { onPhase: phase => phases.push(phase) });
    expect(result).toEqual({ kind: 'clean', finalKey: 'contact/r1/cv/cv.pdf' });
    expect(phases).toEqual(['uploading', 'processing']);
    expect(svc.finalize).toHaveBeenCalledWith('contact', 'r1', 'cv', 's1');
  });

  // regression: with Excel on the computer a browser calls a .csv an Excel file, which the server refused
  it('goes by a file\'s name before the browser\'s word for it', () => {
    expect(uploadType({ name: 'people.CSV', type: 'application/vnd.ms-excel' })).toBe('text/csv');
    expect(uploadType({ name: 'recording', type: 'audio/webm' })).toBe('audio/webm');
    expect(uploadType({ name: 'setup.exe', type: 'application/x-msdownload' })).toBeNull();
    expect(uploadType({ name: 'cv.pdf', type: 'application/pdf' }, true)).toBeNull();
  });

  it('refuses a wrong or too large file before anything is sent', async () => {
    const svc = uploadStub({ maxBytes: () => of(3) });
    const pipeline = pipelineOver(svc);
    expect(await pipeline.run(TARGET, new File(['x'], 'setup.exe'))).toEqual({ kind: 'rejected', message: expect.stringContaining('recordTools.fileType') });
    expect(await pipeline.run(TARGET, pdf(), { pictures: true })).toMatchObject({ message: expect.stringContaining('recordTools.notImage') });
    expect(await pipeline.run(TARGET, pdf())).toMatchObject({ message: expect.stringContaining('recordTools.fileTooLarge') });
    expect(svc.createSession).not.toHaveBeenCalled();
  });

  // regression: the server's English reason stood on the page
  it('says in words why the server refused a file', async () => {
    const saysFor = async (reason: string) => (await pipelineOver(uploadStub({ getStatus: refusedFor(reason) })).run(TARGET, pdf()));
    expect(await saysFor('type_mismatch')).toEqual({ kind: 'rejected', message: expect.stringContaining('recordTools.fileMismatch') });
    expect(await saysFor('something new')).toEqual({ kind: 'rejected', message: expect.stringContaining('recordTools.fileRejected') });
  });

  it('says when the way to the server is broken', async () => {
    const pipeline = pipelineOver(uploadStub({ createSession: () => throwError(() => ({ kind: 'forbidden', message: 'x', status: 403 })) }));
    expect(await pipeline.run(TARGET, pdf())).toEqual({ kind: 'error', message: 'words for the error' });
  });

  it('after a network error asks what arrived and sends only the missing parts', async () => {
    const puts: string[] = [];
    let failedOnce = false;
    let completed = false;
    const pipeline = pipelineOver({
      startMultipart: () => of({ session_id: 's1', part_size: 4, part_count: 3 }),
      partUrl: (_session: string, n: number) => of({ part: n, upload_url: `u${n}`, expires_in_secs: 3600 }),
      putPart: (url: string) => {
        puts.push(url);
        if (url === 'u2' && !failedOnce) {
          failedOnce = true;
          return throwError(() => new Error('network'));
        }
        return of({ type: HttpEventType.Response } as HttpEvent<unknown>);
      },
      multipartStatus: () => of({ session_id: 's1', status: 'open', part_size: 4, part_count: 3, received: [1] }),
      completeMultipart: () => {
        completed = true;
        return of({ session_id: 's1', size: 10, checksum_sha256: '' });
      },
    });
    const session = await pipeline.uploadInParts(
      { entityName: 'contact', recordId: 'r1', fieldName: 'video' },
      new Blob(['0123456789']),
      { filename: 'v.mp4', content_type: 'video/mp4', declared_size_bytes: 10 },
    );
    expect(session).toBe('s1');
    // Part 1 is not sent again: the server said it arrived.
    expect(puts).toEqual(['u1', 'u2', 'u2', 'u3']);
    expect(completed).toBe(true);
  });
});
