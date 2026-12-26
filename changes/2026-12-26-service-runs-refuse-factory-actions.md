### Maintenance

- A test now also shows that no graph run started by Vorteo itself can do one of Factory's own actions, such as its merge.

## Maintenance review

Tests only. `runs/daemon/open.test.ts` already showed that a thread can start no run with one of Factory's six actions, nor the whole `factory-one-issue` path. The same cases now also run for a start by the daemon itself through `startServiceRun`, with leave to run commands: each is refused because of the action and leaves no run behind. The same start with a step that can be done goes ahead, and the test waits until the run's record says that the step has begun. It reads that from the record for both ways of starting, because no thread may look at a run that the daemon started. It then asks the service for its list, which waits until the service is done writing that record, so the folder is not deleted under it. No feature, limitation or roadmap item changes. README is unchanged because nothing changes for a user.
