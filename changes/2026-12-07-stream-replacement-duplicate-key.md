### Fixes

- Preserve unique row IDs for multi-segment streaming assistant messages across page reload, cached timeline paint, canonical replacement, and forward catch-up so live updates neither trigger duplicate React keys nor get dropped on flush.

## Maintenance review

Reserve existing tail row IDs across `preserveReplacementHead`, `applyStreamEvent`, `applyCanonicalForwardUnit`, `applyAcceptedTimelinePage`, and the unauthoritative live overlay in `processAgentStreamEvent` so multi-segment assistant updates sharing a provider `messageId` never emit duplicate React keys or get silently dropped by `flushHeadToTail`.
