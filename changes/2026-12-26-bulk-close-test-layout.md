### Maintenance

- The test for closing inactive tabs no longer fails when a phone layout test runs before it.

## Maintenance review

Tests only. Unit test files share one layout store. The file opening tests leave it in the phone layout, where a file opens as a sheet instead of a tab, so the closing test sometimes could not find its file. It now chooses the desktop layout it needs. The app is unchanged. README overview and onboarding are unchanged.
