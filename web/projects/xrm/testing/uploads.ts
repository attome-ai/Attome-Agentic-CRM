import { HttpEventType } from '@angular/common/http';
import { of } from 'rxjs';
import { vi } from 'vitest';

/** The way of a file to the server in a test: every one arrives and is kept as `<entity>/<record>/<field>/<name>`. */
export function uploadStub(over: Record<string, unknown> = {}) {
  let key = '';
  return {
    maxBytes: vi.fn(() => of<number | null>(null)),
    createSession: vi.fn((entity: string, record: string, field: string, request: { filename: string }) => {
      key = `${entity}/${record}/${field}/${request.filename}`;
      return of({ session_id: 's1', upload_url: 'http://storage/put', expires_in_secs: 900 });
    }),
    putToStorage: vi.fn(() => of({ type: HttpEventType.Response })),
    finalize: vi.fn(() => of({ session_id: 's1', status: 'uploaded' })),
    getStatus: vi.fn(() => of({ status: 'clean', reject_reason: null as string | null, final_key: key as string | null })),
    getDownloadUrl: vi.fn(() => of({ download_url: 'http://storage/file', expires_in_secs: 300 })),
    ...over,
  };
}

/** The server's answer for a file it does not keep. */
export const refusedFor = (reject_reason: string) => () => of({ status: 'rejected', reject_reason: reject_reason as string | null, final_key: null });
