import {
  SHARE_ROLE_PRESET_CAPABILITIES,
  type Person,
  type ShareGrant,
} from "@getpaseo/protocol/sharing";
import { describe, expect, it } from "vitest";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import {
  PERSON_REQUEST_FAILED,
  PersonSessionGuard,
  accessDeniedReply,
} from "./person-session-guard.js";
import { SharingPolicy } from "./policy.js";

const NOW = new Date("2026-12-24T12:00:00.000Z");
const SIGNED_IN = new Date("2026-12-24T10:00:00.000Z");
const EARLIER = "2026-12-24T09:00:00.000Z";
const LATER = "2026-12-24T11:00:00.000Z";
const ANA = "per_0000000000000001";
const REFUSED = { allowed: false, error: "access_denied" };

/*
 * Ana is a viewer of workspace "open" and holds nothing in workspace "hidden".
 * Threads: t-open in open, t-hidden in hidden. Nothing else exists.
 */
const THREADS: Record<string, string> = { "t-open": "open", "t-hidden": "hidden" };

interface World {
  grants: ShareGrant[];
  person: Person;
}

function world(): World {
  return {
    grants: [
      {
        id: "sgr_0000000000000001",
        subject: { kind: "person", id: ANA },
        place: { kind: "workspace", id: "open" },
        capabilities: [...SHARE_ROLE_PRESET_CAPABILITIES.viewer],
        preset: null,
        issuerPrincipalId: "owner",
        createdAt: EARLIER,
        expiresAt: null,
      },
    ],
    person: {
      id: ANA,
      displayName: "Ana",
      avatarUrl: null,
      identities: [],
      createdAt: EARLIER,
      disabledAt: null,
      signInsEndedAt: null,
    },
  };
}

function guardOf(state: World): PersonSessionGuard {
  return new PersonSessionGuard({
    personId: ANA,
    signedInAt: SIGNED_IN,
    // Rebuilt on every call, as the wiring must: the guard never keeps a policy.
    current: () => ({
      persons: [state.person],
      policy: new SharingPolicy({
        snapshot: {
          spaces: [],
          placements: ["open", "hidden"].map((workspaceId) => ({
            workspaceId,
            spaceId: null,
            execution: { mode: "unset" },
            updatedAt: EARLIER,
          })),
          privateMarks: [],
          grants: state.grants,
          groups: [],
          persons: [state.person],
        },
        workspaceOfThread: (threadId) => THREADS[threadId] ?? null,
        parentOfThing: () => null,
        readySandboxTargets: new Set(),
        now: NOW,
      }),
    }),
  });
}

const fetchAgent = (agentId: string): SessionInboundMessage => ({
  type: "fetch_agent_request",
  requestId: "r1",
  agentId,
});

const streamOf = (agentId: string, event: object) =>
  ({
    type: "agent_stream",
    payload: { agentId, timestamp: LATER, event },
  }) as SessionOutboundMessage;

describe("person session guard", () => {
  it("allows a read at a readable thread and reports the timeline requirement", () => {
    const guard = guardOf(world());
    expect(guard.checkInbound(fetchAgent("t-open"))).toEqual({
      allowed: true,
      passiveTimelineOnly: false,
    });
    expect(
      guard.checkInbound({
        type: "fetch_agent_timeline_request",
        requestId: "r1",
        agentId: "t-open",
      }),
    ).toEqual({ allowed: true, passiveTimelineOnly: true });
  });

  it("gives one refusal for missing, unreadable, forbidden, held and unknown requests", () => {
    const guard = guardOf(world());
    const refused: Array<[string, unknown]> = [
      ["missing thread", fetchAgent("t-nowhere")],
      ["unreadable thread", fetchAgent("t-hidden")],
      ["prefix of a readable thread", fetchAgent("t-op")],
      [
        "owner-only operation",
        { type: "delete_agent_request", requestId: "r1", agentId: "t-open" },
      ],
      ["held listing", { type: "fetch_agents_request", requestId: "r1" }],
      [
        "one unreadable thread in a list",
        {
          type: "agent.timeline.set_subscription.request",
          requestId: "r1",
          agentIds: ["t-open", "t-hidden"],
        },
      ],
      [
        "history reload through the provider",
        {
          type: "fetch_agent_timeline_request",
          requestId: "r1",
          agentId: "t-open",
          retryHistory: true,
        },
      ],
      ["unknown type", { type: "sharing.future.request", requestId: "r1" }],
      ["inherited object key", { type: "constructor", requestId: "r1" }],
    ];
    for (const [name, message] of refused) {
      expect(guard.checkInbound(message as SessionInboundMessage), name).toEqual(REFUSED);
    }
    // The answer on the wire is the same too, apart from echoing the request.
    expect(accessDeniedReply(fetchAgent("t-nowhere"))).toEqual(
      accessDeniedReply(fetchAgent("t-hidden")),
    );
  });

  it("applies a revoked grant to the next message in both directions", () => {
    const state = world();
    const guard = guardOf(state);
    const output = streamOf("t-open", { type: "turn_started", provider: "claude" });
    expect(guard.checkInbound(fetchAgent("t-open")).allowed).toBe(true);
    expect(guard.projectOutbound(output)).toBe(output);

    state.grants = [];

    expect(guard.checkInbound(fetchAgent("t-open"))).toEqual(REFUSED);
    expect(guard.projectOutbound(output)).toBeNull();
  });

  it("refuses everything for a disabled person and after sign-ins are ended", () => {
    const pong = {
      type: "pong",
      payload: { requestId: "r1", serverReceivedAt: 1, serverSentAt: 1 },
    } as SessionOutboundMessage;
    const changes: Array<Partial<Person>> = [{ disabledAt: LATER }, { signInsEndedAt: LATER }];
    for (const change of changes) {
      const state = world();
      const guard = guardOf(state);
      expect(guard.checkInbound({ type: "ping", requestId: "r1" }).allowed).toBe(true);
      state.person = { ...state.person, ...change };
      expect(guard.checkInbound({ type: "ping", requestId: "r1" })).toEqual(REFUSED);
      expect(guard.projectOutbound(pong)).toBeNull();
    }
    // Sign-ins ended before this session began do not close it.
    const earlier = world();
    earlier.person = { ...earlier.person, signInsEndedAt: EARLIER };
    expect(guardOf(earlier).checkInbound({ type: "ping", requestId: "r1" }).allowed).toBe(true);
  });

  it("drops an outbound message when any thread it names is unreadable", () => {
    const guard = guardOf(world());
    const subscribed = (agentIds: string[]): SessionOutboundMessage => ({
      type: "agent.timeline.set_subscription.response",
      payload: { requestId: "r1", agentIds },
    });
    expect(guard.projectOutbound(subscribed(["t-open"]))).toEqual(subscribed(["t-open"]));
    expect(guard.projectOutbound(subscribed(["t-open", "t-hidden"]))).toBeNull();
  });

  it("replaces handler errors and drops unbuilt, unknown and owner-only messages", () => {
    const guard = guardOf(world());
    expect(
      guard.projectOutbound({
        type: "rpc_error",
        payload: {
          requestId: "r7",
          requestType: "fetch_agent_request",
          error: "ENOENT: /Users/owner/.paseo/agents/t-open.json",
          code: "handler_error",
        },
      }),
    ).toEqual({
      type: "rpc_error",
      payload: { requestId: "r7", error: PERSON_REQUEST_FAILED, code: PERSON_REQUEST_FAILED },
    });

    const dropped: Array<[string, object]> = [
      ["projected listing", { type: "fetch_agents_response", payload: { entries: [] } }],
      ["unknown type", { type: "sharing.future.event", payload: { agentId: "t-open" } }],
      ["inherited object key", { type: "constructor", payload: {} }],
      [
        "approval request",
        streamOf("t-open", {
          type: "permission_requested",
          provider: "claude",
          request: { id: "p1", provider: "claude", name: "Bash", kind: "tool" },
        }),
      ],
    ];
    for (const [name, message] of dropped) {
      expect(guard.projectOutbound(message as SessionOutboundMessage), name).toBeNull();
    }
  });

  it("strips approval text from attention events and Host paths from snapshots", () => {
    const guard = guardOf(world());
    const attention = guard.projectOutbound(
      streamOf("t-open", {
        type: "attention_required",
        provider: "claude",
        reason: "permission",
        timestamp: LATER,
        shouldNotify: true,
        notification: { title: "Approve", body: "rm -rf /Users/owner", data: {} },
      }),
    );
    expect(attention).toMatchObject({ payload: { event: { shouldNotify: false } } });
    expect(JSON.stringify(attention)).not.toContain("/Users/owner");

    const fetched = guard.projectOutbound({
      type: "fetch_agent_response",
      payload: {
        requestId: "r1",
        agent: { id: "t-open", cwd: "/Users/owner/repo", title: "Thread" },
        project: { projectKey: "/Users/owner/repo" },
        error: null,
      },
    } as unknown as SessionOutboundMessage);
    expect(fetched).toMatchObject({
      payload: { agent: { id: "t-open", title: "Thread", cwd: "" }, project: null },
    });
    expect(JSON.stringify(fetched)).not.toContain("/Users/owner");
  });
});
