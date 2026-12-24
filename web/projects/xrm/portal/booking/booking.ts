import type { ComboOption } from '@attome/base/ui';

/** A time that can be booked. */
export interface Slot {
  start: string;
  end: string;
}

/** Times that can be booked, and how far they reach. */
export interface FreeTimes {
  slots: Slot[];
  /** Every free time before this one is in `slots`; those after it are asked for with `from`. */
  complete_until: string;
  /** Nothing can be booked after this. */
  bookable_until: string;
}

/** `GET /api/v1/booking/{slug}`. */
export interface BookingPageView extends FreeTimes {
  name: string;
  description: string | null;
  duration_minutes: number;
  /** D20-T3: `video`, `phone` or `in_person`; none when the page does not say. */
  meeting_type: 'video' | 'phone' | 'in_person' | null;
  /** The video service (`teams`, `meet`, `zoom`, `jitsi`) for a video meeting. */
  video_provider: string | null;
  /** Where an in-person meeting is, or the number a phone meeting uses. */
  location: string | null;
}

/** A booking made (`POST /api/v1/booking/{slug}`). */
export interface Booked extends Slot {
  booking_id: string;
  /** The token of the page that changes or cancels it. */
  manage_token: string;
}

/** `GET /api/v1/booking/manage/{token}` and the cancel/reschedule answers. */
export interface ManagedBooking {
  page_name: string;
  slug: string;
  start: string;
  end: string;
  status: 'booked' | 'cancelled';
}

/** One day's slots, labelled in the reader's language and time zone. */
export interface SlotDay {
  /** `YYYY-MM-DD`. */
  key: string;
  label: string;
  slots: (Slot & { label: string })[];
}

/**
 * Slots grouped by the day they start on in `timeZone`, in order, each with
 * its start time as text. Pure.
 */
export function groupByDay(slots: readonly Slot[], locale: string, timeZone?: string): SlotDay[] {
  const dayLabel = new Intl.DateTimeFormat(locale, { timeZone, weekday: 'long', day: 'numeric', month: 'long' });
  const time = new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit' });
  const days: SlotDay[] = [];
  for (const s of [...slots].sort((a, b) => Date.parse(a.start) - Date.parse(b.start))) {
    const at = new Date(s.start);
    if (Number.isNaN(at.getTime())) continue;
    const key = dayIn(at, timeZone);
    let day = days.at(-1);
    if (day?.key !== key) {
      day = { key, label: dayLabel.format(at), slots: [] };
      days.push(day);
    }
    day.slots.push({ start: s.start, end: s.end, label: time.format(at) });
  }
  return days;
}

/** The day an instant falls on in a time zone, `YYYY-MM-DD`. Pure. */
export function dayIn(at: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** A time zone as something to choose: its place first, then the part of the world it is in. Pure. */
export function zoneChoice(zone: string): ComboOption {
  const [place, ...around] = zone.replaceAll('_', ' ').split('/').reverse();
  return { value: zone, label: place, note: around.reverse().join(', ') || null };
}

/** Zones the visitor may show times in, the browser's own first. Pure. */
export function timeZones(own: string, supported?: readonly string[]): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  const all = supported ?? intl.supportedValuesOf?.('timeZone') ?? [];
  return [own, ...all.filter(z => z !== own)];
}

/** The browser's time zone, UTC when it cannot say. */
export function ownTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** A meeting's time as one line, in the reader's language. Pure. */
export function meetingTime(start: string, end: string, locale: string, timeZone?: string): string {
  const from = new Intl.DateTimeFormat(locale, {
    timeZone, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
  });
  const to = new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit' });
  return `${from.format(new Date(start))} – ${to.format(new Date(end))}`;
}
