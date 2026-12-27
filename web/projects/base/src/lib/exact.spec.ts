import { describe, expect, it } from 'vitest';
import { Exact } from './exact';

const say = (value: unknown): string => String(Exact.of(value));

describe('Exact', () => {
  it('reads numbers as the server and a field give them', () => {
    expect([say(12.5), say('12.50'), say(' -3 '), say('.5'), say('7.'), say('+4')]).toEqual(['12.5', '12.50', '-3', '0.5', '7', '4']);
    for (const far of [1e-7, 2.5e-9, 1e21, -3e22]) expect(Exact.of(far).toNumber()).toBe(far);
  });

  it('counts what says no number as zero', () => {
    for (const value of [null, undefined, '', '.', '-', 'abc', '1,000', NaN, Infinity, {}]) expect(Exact.of(value).isZero).toBe(true);
  });

  it('adds, takes off and multiplies without a small error', () => {
    expect(Exact.of(0.1).plus(Exact.of(0.2)).toNumber()).toBe(0.3);
    expect(Exact.of('10').minus(Exact.of('9.99')).toNumber()).toBe(0.01);
    expect(Exact.of('3').times(Exact.of('33.33')).toNumber()).toBe(99.99);
    expect(Exact.sum([1.1, 2.2, 3.3].map(n => Exact.of(n))).toNumber()).toBe(6.6);
    expect(Exact.sum([]).toNumber()).toBe(0);
  });

  // regression: with ordinary numbers 1.005 rounds down to 1, and the server says 1.01.
  it('rounds a half away from zero, as the server does', () => {
    expect(Exact.of(1.005).round(2).toNumber()).toBe(1.01);
    expect(Exact.of(-1.005).round(2).toNumber()).toBe(-1.01);
    expect(Exact.of('2.5').round(0).toNumber()).toBe(3);
    expect(Exact.of('2.4999').round(0).toNumber()).toBe(2);
    expect(Exact.of('0.0004').round(3).toNumber()).toBe(0);
    expect(String(Exact.of('5').round(2))).toBe('5');
  });

  it('takes a percent and divides', () => {
    expect(Exact.of('95600').percent(Exact.of(15)).toNumber()).toBe(14340);
    expect(Exact.of('0.07').percent(Exact.of('2.5')).toNumber()).toBe(0.00175);
    expect(Exact.of(10).over(Exact.of(3), 2).toNumber()).toBe(3.33);
    expect(Exact.of('-20').over(Exact.of('0.3'), 1).toNumber()).toBe(-66.7);
    expect(Exact.of(10).over(Exact.zero, 2).toNumber()).toBe(0);
  });

  it('compares', () => {
    expect(Exact.of('2.50').is(Exact.of(2.5))).toBe(true);
    expect(Exact.of(2).is(Exact.of(3))).toBe(false);
    expect(Exact.of(-4).atLeast(Exact.zero).toNumber()).toBe(0);
    expect(Exact.of(4).atLeast(Exact.zero).toNumber()).toBe(4);
  });
});
