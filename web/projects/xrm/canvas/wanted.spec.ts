import type { ApiError, LangService } from '@attome/base';
import { Subject, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { Wanted } from './wanted';

const lang = { errorText: (error: ApiError) => error.message } as LangService;

describe('Wanted', () => {
  it('waits until something arrives or goes wrong, and reads again once it is wanted again', () => {
    const answer = new Subject<readonly string[]>();
    const read = vi.fn().mockReturnValueOnce(throwError(() => ({ message: 'down' }))).mockReturnValue(answer);
    const wanted = new Wanted<string>(read, lang);
    expect([wanted.all(), wanted.error(), wanted.waiting()]).toEqual([null, null, true]);

    wanted.need();
    expect([wanted.error(), wanted.waiting()]).toEqual(['down', false]);

    wanted.need();
    expect([wanted.error(), wanted.waiting()]).toEqual([null, true]);
    answer.next(['one']);
    expect([wanted.all(), wanted.waiting()]).toEqual([['one'], false]);

    wanted.need();
    expect(read).toHaveBeenCalledTimes(2);
  });
});
