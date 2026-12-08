### Fixed

- Stopped the expanded tool-call/thinking accordion (`OverviewToolCallGroupView`) and its compact bottom sheet (`OverviewToolCallGroupSheet`) from unconditionally jumping to the bottom on every new row; they now auto-scroll only while the reader is already at the bottom and leave the scroll position untouched while scrolled up reading earlier thinking traces or tool output.

## Maintenance review

Pure client scroll-tracking fix; no maintenance, protocol, or migration changes required.
