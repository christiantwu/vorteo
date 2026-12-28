### Maintenance

- Two browser tests wait for what they depend on: the Download button's touch size after the window narrows, and a linked thread's message box before the test opens the diff.

## Maintenance review

Scope: two browser tests; the app is unchanged. A thread opened from a link still comes to the front once it has loaded, over a tab opened in the seconds before that. Earlier versions do the same.
