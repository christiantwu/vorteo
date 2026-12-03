# Model and role guidance

This is a living record of how providers, models and reasoning levels have performed in particular roles. Read it before you choose a preset for a coordinator, builder or reviewer, or configure a role that Vorteo dispatches automatically, such as a Factory role, the build role or a scheduled operational agent. Add to it whenever you learn something new. The owner's explicit choice always wins over this guidance.

Record findings, not rankings. A model that suits one role can be the wrong choice for another, and most entries rest on a few observations. Say what the evidence is and how far it reaches.

## Choosing a model for a role

### Coordinators

A coordinator spends its turns absorbing messages from workers and from the owner. Prefer a provider that can take a new message while a turn is running, so worker reports and owner questions join the current turn instead of waiting for it to end.

- **Prefer Claude or Codex** for coordinators that supervise more than a few workers. Both accept a message mid-turn.
- **Antigravity (including the Neon orchestrator models)** takes a message mid-turn only while the turn is waiting on background tools. Otherwise the message waits for the turn to end. Since the 2026-12-03 fix, Vorteo no longer cancels the running turn to deliver a worker message, and queued owner messages go first at each turn boundary. Use an Antigravity coordinator when its planning matters more than its response time, with three to five active workers at most.
- **Pi and OMP** accept mid-turn messages, but their acknowledgement is ambiguous, so some deliveries wait for the turn to end.
- Whatever the provider, ask workers for one finish report rather than progress messages. Every message a coordinator receives costs it attention, and on Antigravity a turn.

### Independent review

- Review with a different provider family from the author's. On 2026-12-03 a Codex reviewer found ordering and starvation defects in concurrency code that a Claude reviewer had approved. That is one task, not a controlled comparison, but it is cheap insurance for concurrency, ordering, shutdown and security changes.
- Give the reviewer the exact commit, the diff range and what to try to break, and repeat review after each fix until it approves that exact commit.

## Provider behavior that affects roles

| Provider    | Message while a turn runs                                                                | Effect on coordinator roles               |
| ----------- | ---------------------------------------------------------------------------------------- | ----------------------------------------- |
| Claude      | Joins the running turn                                                                   | Suited to busy coordinators               |
| Codex       | Joins the running turn                                                                   | Suited to busy coordinators               |
| OpenCode    | Joins the running turn                                                                   | Not yet assessed as a coordinator         |
| Pi, OMP     | Joins, but the acknowledgement is ambiguous; some deliveries wait                        | Not yet assessed as a coordinator         |
| Antigravity | Joins only while the turn waits on background tools; otherwise waits for the turn to end | Slower to react; keep worker counts small |

The source of truth is each provider's `steerActiveTurn` support in `packages/server/src/server/agent/providers/` and, for ACP providers such as Antigravity, `deferTurnOnRunningTools` in `packages/plugin/src/server/acp-internal/connection.ts`. Revisit the Antigravity row when the Antigravity CLI supports ACP v2 `state_update`, which the provider marks as the point to remove its current workaround.

## Findings

Newest first. Each entry names the role, the model and reasoning level, the evidence and how much weight it can bear.

### 2026-12-03: Antigravity coordinator lost its work to worker messages

- **Role:** coordinator of about ten builders.
- **Model:** Antigravity Neon orchestrator.
- **Evidence:** live incident and code inspection. Each worker message that arrived mid-turn cancelled the coordinator's turn and started a new one, so it repeatedly lost its place. With workers reporting continuously the thread was almost never idle, so queued owner messages, which are delivered only to an idle thread, waited up to 2 hours 40 minutes.
- **Outcome:** Vorteo now holds such messages until the turn ends and gives queued owner messages priority at each turn boundary. The coordinator still reacts one turn later than a Claude or Codex coordinator would.
- **Weight:** high for the mechanism, which the code shows. Response-time cost under the fix is not yet measured.

### 2026-12-03: Neon orchestrator planning

- **Role:** coordinator.
- **Model:** Antigravity Neon orchestrator.
- **Evidence:** owner report. The owner found its orchestration and planning judgment strong.
- **Weight:** one owner's experience on one project. Not compared against other models in the same role.

### 2026-12-03: cross-provider review of concurrency code

- **Role:** independent reviewer.
- **Models:** Claude Opus 5.5 (general reviewer) and Codex GPT-6.2 Astra at high reasoning.
- **Evidence:** one pull request. Over four rounds, Codex found ordering, starvation and wait-scope defects in agent message delivery, starting with code the Claude reviewer had approved. Some later defects came from the fixes themselves. The reviewers had different prompts and word limits.
- **Weight:** one task with uncontrolled conditions. Supports using a second provider family for concurrency review; does not rank the models.

## Not yet assessed

- Builder roles: which models finish scoped implementation tasks with the fewest review rounds.
- Reasoning levels: when higher reasoning pays for its cost in coordinator and reviewer roles.
- OpenCode, Pi and OMP as coordinators.
- Response time of an Antigravity coordinator under the 2026-12-03 fix with many workers.

## Adding a finding

Add an entry under Findings with the date, role, model and reasoning level, the evidence type (code, live incident, owner report or controlled comparison) and its weight. Update the guidance sections only when the evidence supports a change, and say which entry changed them. Correct an entry in place when it turns out wrong, and note the correction.

This repository is public. Leave out account names, thread and agent IDs, hostnames, project names and anything else that identifies a deployment.
