### Fixes

- Reloading or reopening the address of an archived thread shows "Thread archived" with Restore again. The saved startup copy could still list the thread, and the app then moved to New thread as if it had just been archived.
- After a reload on a slower device, a finished turn folds again when chats are set to collapse turns. The app had taken the saved startup messages for live ones and left the last reply marked as still being written.
- A thread loaded in the background opens with a full first page of messages instead of half of one.

## Maintenance review

Scope: the archive redirect hook now remembers only rows the Host has confirmed, idle prefetch uses the shared timeline page size, the fuller saved copy of a thread no longer counts startup-copy messages as live, the Settings test helpers wait for the on-demand Settings screen before deciding where they are, and the packaged System notice test opens the Questions window, where those items now live. No setting, stored format or Host change.
