// @attome/xrm/portal/booking — the public booking page and its manage link
// (D20-T2/T3). Lazy-loaded by the host's `/book/...` routes.
export { BookPageComponent } from './booking-page.component';
export { BookManageComponent } from './booking-manage.component';
export { MeetingTimesComponent } from './meeting-times.component';
export { dayIn, groupByDay, meetingTime, ownTimeZone, timeZones, zoneChoice } from './booking';
export type { Booked, BookingPageView, FreeTimes, ManagedBooking, Slot, SlotDay } from './booking';
