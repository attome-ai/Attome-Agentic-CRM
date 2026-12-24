// @attome/xrm/core/entity/views — the ways to draw a list other than as a
// table: a board, a calendar, a timeline, a map, and the list beside the open
// record. Each takes the page's `ListQuery` (core/entity/list), so the view,
// the search and the conditions stay the same whichever way is shown, and
// reads the same rows as the table (`POST /api/v1/query/execute`), with the
// same rights.
//
// An entry point of its own (U13): every record form shares the `core/entity`
// chunk, and only the list page and the dispatch boards draw these.
export { BOARD_CARDS, KanbanBoardComponent, daysSince } from './kanban/kanban-board.component';
export { CalendarViewComponent } from './calendar/calendar-view.component';
export { TIMELINE_DAYS, TimelineViewComponent } from './timeline/timeline-view.component';
// B15-T2: MapLibre loads on first use, from the deployment itself.
export { MapViewComponent, pointOf } from './map/map-view.component';
export { SPLIT_PAGE_SIZE, SplitViewComponent, nextIndex } from './split-view/split-view.component';
// I3-T2: the map the dispatch board draws on too.
export { MAP_LIBRARY_LOADER, PointsMapComponent } from './map/points-map.component';
export type { MapLibraryLoader, MapPoint, PointTone } from './map/points-map.component';
// I3-T1: the dispatch board.
export {
  DAY_FROM_HOUR, DAY_TO_HOUR, ResourceBoardComponent, barGeometry, boardHours, boardPoints, coordinate, lastKnownLocations,
} from './timeline/resource-board.component';
export type { BoardGhost, BoardJob, BoardTechnician } from './timeline/resource-board.component';
// V4-T1: the project booking board.
export {
  BOOKING_WEEKS, BookingBoardComponent, DEFAULT_ALLOCATION_PERCENT, spanGeometry,
} from './timeline/booking-board.component';
export type { Booking, BookingPerson, Leave } from './timeline/booking-board.component';
