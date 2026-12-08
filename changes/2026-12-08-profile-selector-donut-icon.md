### Changed

- Restored the quota donut chart (`RemainingRing`) in the composer profile selector with the associated profile or provider icon centered inside instead of percentage text.
- Removed the Host/Dev container environment icon from the profile selector trigger so only the clean quota donut and profile label appear.
- Matched the profile selector title typography (`fontSize.sm`, `foregroundExtraMuted`) to the sidebar relative-time labels.

## Maintenance review

Extended `RemainingRing` to render optional `children` centered inside the ring while preserving its fallback label; no protocol, state, or migration changes required.
