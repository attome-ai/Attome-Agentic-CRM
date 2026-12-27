const pow = (places: number): bigint => 10n ** BigInt(places);

/**
 * A decimal number kept exactly, for sums of money. Ordinary numbers cannot
 * hold most decimals (1.005 is a little less than 1.005), so a sum worked out
 * with them can be a cent off what the server says. Nothing here changes a
 * number in place.
 */
export class Exact {
  static readonly zero = new Exact(0n, 0);

  /** The number is `units / 10^places`. */
  private constructor(private readonly units: bigint, private readonly places: number) {}

  /** The number a value says, as the server or a field gives it. What says none counts as zero. */
  static of(value: unknown): Exact {
    let text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
    if (/e/i.test(text)) text = plain(Number(text));
    const said = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(text);
    if (!said || !(said[2] || said[3])) return Exact.zero;
    const units = BigInt(said[2] + (said[3] ?? ''));
    return new Exact(said[1] === '-' ? -units : units, said[3]?.length ?? 0);
  }

  static sum(numbers: Iterable<Exact>): Exact {
    let sum = Exact.zero;
    for (const number of numbers) sum = sum.plus(number);
    return sum;
  }

  plus(other: Exact): Exact {
    const places = Math.max(this.places, other.places);
    return new Exact(this.at(places) + other.at(places), places);
  }

  minus(other: Exact): Exact {
    return this.plus(new Exact(-other.units, other.places));
  }

  times(other: Exact): Exact {
    return new Exact(this.units * other.units, this.places + other.places);
  }

  /** `percent` of it, not rounded. */
  percent(percent: Exact): Exact {
    return new Exact(this.units * percent.units, this.places + percent.places + 2);
  }

  /** Divided, to so many decimals. Nothing divides by zero: that is zero. */
  over(other: Exact, places: number): Exact {
    if (other.isZero) return Exact.zero;
    return new Exact(halfUp(this.units * pow(other.places + places), other.units * pow(this.places)), places);
  }

  /** To so many decimals, a half away from zero: 2.5 is 3, and -2.5 is -3. */
  round(places: number): Exact {
    return places >= this.places ? this : new Exact(halfUp(this.units, pow(this.places - places)), places);
  }

  atLeast(other: Exact): Exact {
    return this.minus(other).units < 0n ? other : this;
  }

  get isZero(): boolean { return this.units === 0n; }

  is(other: Exact): boolean { return this.minus(other).isZero; }

  toNumber(): number { return Number(this.toString()); }

  toString(): string {
    const digits = String(this.units < 0n ? -this.units : this.units).padStart(this.places + 1, '0');
    const whole = digits.slice(0, digits.length - this.places);
    const rest = digits.slice(digits.length - this.places);
    return (this.units < 0n ? '-' : '') + whole + (rest && `.${rest}`);
  }

  private at(places: number): bigint { return this.units * pow(places - this.places); }
}

/** A very small or very large number, which writes itself with a power of ten, without it. */
function plain(number: number): string {
  if (!Number.isFinite(number)) return '';
  return Math.abs(number) < 1e21 ? number.toFixed(20) : String(BigInt(number));
}

function halfUp(number: bigint, by: bigint): bigint {
  const negative = number < 0n !== by < 0n;
  const [n, d] = [number < 0n ? -number : number, by < 0n ? -by : by];
  const whole = (n * 2n + d) / (d * 2n);
  return negative ? -whole : whole;
}
