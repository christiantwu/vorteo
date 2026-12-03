### Fixes

- A Gemini model-capacity warning in Antigravity now ends the turn as a provider failure. Threads with unfinished work remain eligible for their next automatic stall review.

## Maintenance review

Capacity refusals preserve the diagnostic and leave account quota alone. If a stall review itself encounters the refusal, the existing retry delays and review caps still apply.
