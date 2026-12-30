### Fixes

- The installed web app can start offline on its second open once the worker saves the shell and its scripts. The themed logo appears before startup diagnostics finish loading.
- Temporary server errors no longer trigger a page reload. Repeat visits reuse cached fonts, install assets and up to 80 frozen question and artifact images.

## Maintenance review

Reviewed web startup, recovery and image caching. The worker validates content types and limits image caching to versioned snapshots and immutable media. The README overview and onboarding are unchanged.
