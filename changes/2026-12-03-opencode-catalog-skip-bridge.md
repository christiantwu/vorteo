### Fixes

- Fetch OpenCode model and agent catalogs without loading the Paseo session bridge plugin, avoiding plugin dependency installation during catalog refresh. Session servers retain the bridge and user OpenCode configuration remains intact. Forced catalog refresh also retires the session generation so subsequent sessions pick up provider and configuration changes. Cold bridge session creation gets a bounded two-minute allowance while plugin dependencies are absent; warm and undecorated sessions retain the thirty-second budget.

## Maintenance review

Reviewed OpenCode catalog refresh and server generation ownership. Catalog servers use a separate lane with the same coalescing, rotation, reference counting and cleanup as session servers, and cannot be reused for sessions. No provider credentials, session tools or user plugin settings change. Concurrent session acquisition waits for retirement and rechecks generation readiness before returning a server. Shutdown invalidates pending acquisitions and stops all tracked helpers, while acquisition retries are bounded. Cancelling one catalog caller does not cancel startup shared with other callers.

Plugin readiness also verifies root lockfile dependency names so interrupted or concurrent installs retain the cold startup allowance.
