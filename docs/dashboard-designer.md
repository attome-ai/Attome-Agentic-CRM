# Dashboard designer

`/xrm/dashboard/{id}/design` is the one place where a dashboard is made: its pages, the widgets on them
and the filters above them. `?page={page id}` opens one of its pages. A dashboard's form leads to it from
its list of pages, and so does a record of `dashboard_page`.

- **Pages** are tabs. A page has a name in English and Arabic, may be hidden from people, can update by
  itself, can have its own time zone, and can be limited to some people.
- **Widgets** come from the list on the left: numbers, charts, lists and text, each with a picture. Click
  one to add it, or drag it to its place. A widget is moved by dragging it and resized by its corner, on
  12 columns. Everything also works from the keyboard: Alt and an arrow key move the chosen widget, with
  Shift they change its size; Ctrl+C, Ctrl+V and Ctrl+D copy, paste and duplicate, also to another
  dashboard; every step can be undone.
- **Settings** are on the right, and only those the chosen kind of widget uses: what it counts, what it
  is grouped and split by, which records it leaves out, its order, a target line, and what a click does
  (list the records, break the number down, or open another dashboard with its filters set).
- **Filters** stand above the page. Choose one to see which widgets follow it and by which field. They
  work in the designer too, so a widget can be tried with a value.
- **On smaller screens** the widgets stand below each other in the order they are read; the designer
  shows this under Tablet and Phone. They are arranged on the desktop size only.

A widget shows its real numbers while it is designed, before anything is saved:
`POST /api/v1/attome-dashboard/{id}/widgets/preview` runs the widget in the request over the records the
caller may see and keeps nothing. Only somebody who may change the dashboard can call it; for everybody
else the dashboard does not exist (404).

Under **Before you publish** the designer lists what is missing. A mistake that would keep the dashboard
from being saved is shown first; the rest are hints.

Saving writes only what changed, as ordinary record writes with the record's row version. If somebody else
changed the dashboard meanwhile, nothing is overwritten and the page says so. Changing a dashboard that is
approved or published starts a new draft; people keep seeing the published version.

## Personal and shared dashboards

A dashboard whose visibility is `private` is personal: only its owner (or an administrator) can read or
change it. It is published from the designer, without a review
(`POST /api/v1/attome-dashboard/{id}/publish-personal`; it still has to be free of faults). Until it is
published again, its owner keeps seeing the version before.

**Share** (`POST /api/v1/attome-dashboard/{id}/share` with `team`, `organization` or `public`) clears its
published version and returns it to draft, so what others see goes through review and publish like every
shared dashboard. A shared dashboard is sent for review on its form.

## What a widget's conditions can say

A condition of a widget may use `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `in`, `contains`, `starts_with`,
`ends_with`, `contains_any`, `contains_all`, `is_null` and `is_not_null`, and the same moving values as a
list: `@me`, `@my_team`, `@my_unit`, `@today`, `@this_month`, `@last_n_days(n)` and `@next_n_days(n)`. A
chart and a list with the same conditions count the same records.
