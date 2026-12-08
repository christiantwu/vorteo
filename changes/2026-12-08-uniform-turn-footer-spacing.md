### Fixed

- Removed the middot separator in `AssistantTurnFooter` and matched `RunningTurnFooter`'s uniform 12px item spacing and 24px row height across Copy, Fork, elapsed duration, and absolute completion time.
- Removed `TurnCopyButton`'s 44px layout box inflation inside `AssistantTurnFooter` (preserving touch tap area via `hitSlop`) and aligned `AssistantForkMenu`'s horizontal margins so desktop and touch devices render identically.

## Maintenance review

Pure UI spacing and layout fix; no maintenance or migration changes required.
