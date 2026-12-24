import {
  SHARE_ACCESS_DENIED,
  type Person,
  type PlaceRef,
  type ShareCapability,
} from "@getpaseo/protocol/sharing";
import { projectAgentSnapshot } from "../authorization/service-projections.js";
import type {
  AgentSnapshotPayload,
  SessionInboundMessage,
  SessionOutboundMessage,
} from "../messages.js";
import {
  personInboundTargets,
  personOperationRule,
  personOutboundRule,
  personOutboundTargets,
  requiredPersonCapability,
  satisfiesPersonConstraints,
} from "./person-operations.js";
import type { SharingPolicy } from "./policy.js";

/**
 * The single decision point for a person session (docs/sharing.md, "Enforcement",
 * item 3). The session asks it before any handler runs and before any message leaves.
 * It holds no state of its own: every decision reads the sharing state again, so a
 * revoked grant, a disabled person or ended sign-ins take effect on the next message.
 */

/** The sharing state one decision is made against. */
export interface PersonSessionView {
  policy: SharingPolicy;
  /** The people of the same snapshot the policy was built from. */
  persons: readonly Person[];
}

export interface PersonSessionGuardOptions {
  personId: string;
  /** When this session signed in. Sign-ins ended at or after this moment close it. */
  signedInAt: Date;
  /** Called on every decision and never cached. */
  current: () => PersonSessionView;
}

export interface PersonInboundAllowed {
  allowed: true;
  /**
   * True for timeline reads: the handler must answer from a live, saved or retained
   * timeline and refuse instead of resuming the thread through its provider.
   */
  passiveTimelineOnly: boolean;
}

/**
 * The only refusal. An unknown thread, an unreadable thread, a forbidden operation and
 * a signed-out person all get this one value, so a refusal reveals nothing.
 */
export interface PersonInboundRefused {
  allowed: false;
  error: typeof SHARE_ACCESS_DENIED;
}

export type PersonInboundDecision = PersonInboundAllowed | PersonInboundRefused;

const REFUSED: PersonInboundRefused = Object.freeze({ allowed: false, error: SHARE_ACCESS_DENIED });

/** What a person sees when a handler fails. Handler errors are written for the owner. */
export const PERSON_REQUEST_FAILED = "request_failed";

type RpcError = Extract<SessionOutboundMessage, { type: "rpc_error" }>;
type AgentStream = Extract<SessionOutboundMessage, { type: "agent_stream" }>;

/** The answer to send for a refused request; null when the request carries no request ID. */
export function accessDeniedReply(message: SessionInboundMessage): RpcError | null {
  if (!("requestId" in message) || typeof message.requestId !== "string") return null;
  return {
    type: "rpc_error",
    payload: {
      requestId: message.requestId,
      requestType: message.type,
      error: SHARE_ACCESS_DENIED,
      code: SHARE_ACCESS_DENIED,
    },
  };
}

export class PersonSessionGuard {
  constructor(private readonly options: PersonSessionGuardOptions) {}

  /** Decides one inbound message. Call it before any handler, resolver or lookup runs. */
  checkInbound(message: SessionInboundMessage): PersonInboundDecision {
    const view = this.options.current();
    if (!this.isSignedIn(view)) return REFUSED;
    if (!satisfiesPersonConstraints(message)) return REFUSED;
    const targets = personInboundTargets(message);
    if (!targets) return REFUSED;
    const rule = personOperationRule(message.type);
    const passiveTimelineOnly = rule.access === "at_place" && rule.passiveTimelineOnly;
    if (targets.kind === "none" || targets.kind === "filtered")
      return { allowed: true, passiveTimelineOnly };

    const capability = requiredPersonCapability(message.type);
    if (!capability) return REFUSED;
    // The policy resolves a thread by its exact ID, so a prefix or a title the handler
    // would have resolved names no place here and is refused like any unknown thread.
    const places: PlaceRef[] =
      targets.kind === "agent"
        ? targets.ids.map((id) => ({ kind: "thread", id }))
        : [{ kind: "workspace", id: targets.id }];
    const holdsAll = places.every((place) => this.holds(view, place, capability));
    return holdsAll ? { allowed: true, passiveTimelineOnly } : REFUSED;
  }

  /**
   * Decides one outbound message: the message, a safe replacement, or null to drop it.
   * Every send path to a person's socket goes through here, including broadcasts.
   */
  projectOutbound(message: SessionOutboundMessage): SessionOutboundMessage | null {
    const view = this.options.current();
    if (!this.isSignedIn(view)) return null;
    const rule = personOutboundRule(message.type);
    if (rule.delivery === "never" || rule.delivery === "projected") return null;
    if (message.type === "rpc_error") return withoutHandlerText(message);
    if (rule.delivery === "reply") return message;

    const targets = personOutboundTargets(message);
    if (!targets) return null;
    const readsThreads = targets.agentIds.every((id) =>
      this.holds(view, { kind: "thread", id }, "thread.read"),
    );
    const readsWorkspaces = targets.workspaceIds.every((id) =>
      this.holds(view, { kind: "workspace", id }, "place.read"),
    );
    if (!readsThreads || !readsWorkspaces) return null;
    return projectReadable(message);
  }

  private holds(view: PersonSessionView, place: PlaceRef, capability: ShareCapability): boolean {
    return view.policy.allows({ personId: this.options.personId, place, capability });
  }

  /** An enabled person whose sign-ins were not ended since this session signed in. */
  private isSignedIn(view: PersonSessionView): boolean {
    const matches = view.persons.filter((person) => person.id === this.options.personId);
    // No record, or an ambiguous one, is nobody.
    if (matches.length !== 1) return false;
    const [person] = matches;
    if (person.disabledAt !== null) return false;
    if (person.signInsEndedAt === null) return true;
    // An unparseable time compares false, so it refuses.
    return Date.parse(person.signInsEndedAt) < this.options.signedInAt.getTime();
  }
}

/**
 * Keeps the request ID and replaces everything a handler wrote. The guard's own
 * refusal keeps its meaning; every other error becomes one fixed text.
 */
function withoutHandlerText(message: RpcError): RpcError {
  const text =
    message.payload.code === SHARE_ACCESS_DENIED ? SHARE_ACCESS_DENIED : PERSON_REQUEST_FAILED;
  return {
    type: "rpc_error",
    payload: { requestId: message.payload.requestId, error: text, code: text },
  };
}

function fixedError(error: string | null): string | null {
  return error === null ? null : PERSON_REQUEST_FAILED;
}

/**
 * A snapshot carries the Host path, pending approvals and the provider session handle.
 * The service projection keeps identity, status and timestamps only. It returns an
 * untyped record that fills the fields the wire schema requires, hence the cast.
 */
function projectSnapshot(agent: AgentSnapshotPayload): AgentSnapshotPayload {
  return projectAgentSnapshot(agent) as unknown as AgentSnapshotPayload;
}

/**
 * Removes what `thread.read` does not cover from a message the person may otherwise
 * read; null drops the message. Error strings are replaced throughout because handlers
 * wrote them for the owner and they can carry Host paths.
 */
function projectReadable(message: SessionOutboundMessage): SessionOutboundMessage | null {
  switch (message.type) {
    case "agent_stream":
      return projectStream(message);
    case "fetch_agent_response": {
      const { requestId, agent, error } = message.payload;
      // The placement names the owner's project and checkout; projects are not places.
      const payload = {
        requestId,
        agent: agent && projectSnapshot(agent),
        project: null,
        error: fixedError(error),
      };
      return { type: message.type, payload };
    }
    case "fetch_agent_timeline_response": {
      const { agent, error } = message.payload;
      const payload = {
        ...message.payload,
        agent: agent && projectSnapshot(agent),
        error: fixedError(error),
      };
      return { type: message.type, payload };
    }
    // One case each: a shared body would widen the payload to the union of all three.
    case "agent.timeline.search.response":
      return {
        ...message,
        payload: { ...message.payload, error: fixedError(message.payload.error) },
      };
    case "agent.timeline.list_prompts.response":
      return {
        ...message,
        payload: { ...message.payload, error: fixedError(message.payload.error) },
      };
    case "agent.checklist.get.response":
      return {
        ...message,
        payload: { ...message.payload, error: fixedError(message.payload.error) },
      };
    case "agent.timeline.replacement":
    case "agent.timeline.set_subscription.response":
      return message;
    default:
      // A readable type nobody wrote a projection for stays closed.
      return null;
  }
}

/**
 * Tool approvals stay with the owner (docs/sharing.md, "What a capability does not
 * cover"). A person cannot answer one, so the request, with its tool input, suggested
 * permission rules and actions, and the owner's resolution are not delivered at all.
 * Attention events keep their reason but lose the push text, which quotes the pending
 * approval, and never ask this client to alert. Neither dropped event carries a
 * timeline sequence number, so the person's timeline has no gap.
 */
function projectStream(message: AgentStream): AgentStream | null {
  const { event } = message.payload;
  switch (event.type) {
    case "permission_requested":
    case "permission_resolved":
      return null;
    case "attention_required": {
      const { type, provider, reason, timestamp } = event;
      const quiet = { type, provider, reason, timestamp, shouldNotify: false };
      return { ...message, payload: { ...message.payload, event: quiet } };
    }
    case "turn_failed": {
      // The diagnostic is provider process output meant for the owner's debugging.
      const { type, provider, turnId, error, code } = event;
      const failure = { type, provider, turnId, error, code };
      return { ...message, payload: { ...message.payload, event: failure } };
    }
    case "thread_started":
    case "turn_started":
    case "turn_completed":
    case "turn_canceled":
    case "timeline":
      return message;
    default:
      return null;
  }
}
