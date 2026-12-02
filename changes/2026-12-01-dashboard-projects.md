### Improvements

- The Dashboard groups every collected metric by project. One toolbar filters by project, environment, time range and metric name, and a single line collects sources that need attention. Searching "newsletter" finds the Terran Almanac portfolio.

### Fixes

- The modeled cost total now says it covers all recorded threads. A selected range shows the cost observed during that range, and partial totals say how many environments or hours reported.
- Counters titled today show as unavailable once their latest sample is from an earlier UTC day.

## Maintenance review

Interface only. The Dashboard drops its details disclosure and per-card visibility settings for one toolbar, a vitals strip, per-project numerals and a project accordion over the same collected metrics; the project filter and metric search replace card visibility. The all-thread cost total is no longer labelled as a range figure. Updated the Installation dashboard inventory entry and the README Dashboard item. Tests cover project grouping and the range versus all-thread cost choice. A newsletter portfolio without audience data reads Unavailable rather than a status-only campaign.
