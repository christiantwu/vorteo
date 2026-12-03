### Fixes

- A child message that defers while newer messages are already waiting keeps retrying and keeps its place in line.

## Maintenance review

Deferral is tracked per message instead of per waiting batch, so merging a deferred message into a batch of fresh ones no longer drops its retry or its priority. Later steers join without resetting the timer, wakes flush any batch holding a deferred message, and a dispatch step takes every pending steer in admission order. A delivery case with a delayed steer attempt reproduces the review scenario and fails without the change. README overview and onboarding are unchanged.
