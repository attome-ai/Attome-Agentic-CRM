import { type OperatorFunction, catchError, of, throwError } from 'rxjs';
import type { ApiError } from './types';

/**
 * What is not installed here, or not this person's to read, counts as `instead`.
 * Every other failure stays one: an answer that never came does not mean that
 * there is nothing.
 */
export function absentAs<T, D>(instead: D): OperatorFunction<T, T | D> {
  return catchError((error: ApiError) => (error.kind === 'not_found' || error.kind === 'forbidden' ? of(instead) : throwError(() => error)));
}
