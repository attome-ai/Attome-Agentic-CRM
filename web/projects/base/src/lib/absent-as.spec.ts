import { firstValueFrom, of, throwError } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { absentAs } from './absent-as';
import { apiErrorOf } from './api.service';

const refused = (status: number) => throwError(() => apiErrorOf(status, { error: 'x' }, null));

describe('absentAs', () => {
  it('takes what is not there or not theirs for the given answer', async () => {
    expect(await firstValueFrom(of([1]).pipe(absentAs(null)))).toEqual([1]);
    expect(await firstValueFrom(refused(404).pipe(absentAs(null)))).toBeNull();
    expect(await firstValueFrom(refused(403).pipe(absentAs([])))).toEqual([]);
  });

  it('leaves every other failure a failure', async () => {
    await expect(firstValueFrom(refused(500).pipe(absentAs(null)))).rejects.toMatchObject({ status: 500 });
    await expect(firstValueFrom(refused(0).pipe(absentAs(null)))).rejects.toMatchObject({ status: 0 });
  });
});
