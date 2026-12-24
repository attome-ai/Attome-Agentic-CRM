import { Observable, firstValueFrom } from 'rxjs';

import { solvePow } from './pow';

/** What asks the server: the SDK. */
interface Asks {
  get<T>(path: string): Observable<T>;
}

/**
 * What a form without a session sends as its `captcha_token` when the
 * deployment asks for proof of work; none when it does not (no challenge in
 * force is a 404), or when it cannot be asked.
 */
export async function challengeToken(sdk: Asks): Promise<string | undefined> {
  let given: { challenge: string; nonce: string; difficulty: number };
  try {
    given = await firstValueFrom(sdk.get<typeof given>('/api/v1/auth/challenge'));
  } catch {
    return undefined;
  }
  return `${given.challenge}:${await solvePow(given.nonce, given.difficulty)}`;
}
