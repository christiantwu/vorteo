import {
  EXECUTION_CAPABILITIES,
  SHARE_CAPABILITIES,
  type Person,
  type PlaceRef,
  type ShareAccessChange,
  type ShareCapability,
  type ShareGrant,
  type ShareGroup,
  type SharePrivateMark,
  type ShareSpace,
  type ShareSubject,
  type ShareWorkspacePlacement,
} from "@getpaseo/protocol/sharing";

/**
 * The sharing policy engine: pure evaluation of docs/sharing.md, "Capabilities and
 * grants", over one snapshot. It reads no file and no clock. Every unknown, ambiguous
 * or cyclic input resolves to nothing, so every check on it denies.
 */

/** Everything the sharing store holds that evaluation depends on. */
export interface SharingSnapshot {
  spaces: readonly ShareSpace[];
  placements: readonly ShareWorkspacePlacement[];
  privateMarks: readonly SharePrivateMark[];
  grants: readonly ShareGrant[];
  groups: readonly ShareGroup[];
  persons: readonly Person[];
}

export interface SharingPolicyInput {
  snapshot: SharingSnapshot;
  /** The workspace a thread belongs to; null when no such thread exists. */
  workspaceOfThread: (threadId: string) => string | null;
  /** The workspace or space that created a thing; null when no such thing exists. */
  parentOfThing: (thingId: string) => PlaceRef | null;
  /** Sandbox target IDs the daemon reports ready right now. */
  readySandboxTargets: ReadonlySet<string>;
  now: Date;
}

export interface PlaceQuery {
  personId: string;
  place: PlaceRef;
}

export interface CapabilityQuery extends PlaceQuery {
  capability: ShareCapability;
}

export interface IssueGrantQuery {
  /** "owner" or `person:<id>`; any other principal cannot issue. */
  issuerPrincipalId: string;
  place: PlaceRef;
  capabilities: readonly ShareCapability[];
}

export type MovablePlace = Extract<PlaceRef, { kind: "space" | "workspace" }>;

export interface ShareMove {
  moved: MovablePlace;
  /** The space to move into; null moves to the root. */
  toSpaceId: string | null;
}

export interface MovePreviewInput extends SharingPolicyInput {
  move: ShareMove;
}

export type MovePreview =
  | { status: "ok"; changes: ShareAccessChange[] }
  | { status: "refused"; reason: "cycle" | "place_not_found" };

const OWNER_PRINCIPAL_ID = "owner";
const PERSON_PRINCIPAL_PREFIX = "person:";
const ROOT: PlaceRef = { kind: "root" };

// Capability sets are bitmasks in SHARE_CAPABILITIES order: union, intersection and
// "did this grow" are single operations, which keeps the delegation fixpoint cheap.
const CAPABILITY_BITS = new Map<string, number>(
  SHARE_CAPABILITIES.map((capability, index) => [capability, 1 << index]),
);
const READ_BIT = maskOf(["place.read"]);
const SHARE_BIT = maskOf(["place.share"]);
const EXECUTION_MASK = maskOf(EXECUTION_CAPABILITIES);

function maskOf(capabilities: readonly ShareCapability[]): number {
  let mask = 0;
  // A name this build does not know grants nothing.
  for (const capability of capabilities) mask |= CAPABILITY_BITS.get(capability) ?? 0;
  return mask;
}

function capabilitiesOf(mask: number): ShareCapability[] {
  return SHARE_CAPABILITIES.filter((capability) => (mask & maskOf([capability])) !== 0);
}

/** Step 1 of evaluation: without `place.read`, nothing else applies. */
function readGated(mask: number): number {
  return (mask & READ_BIT) === 0 ? 0 : mask;
}

function placeKey(place: PlaceRef): string {
  return place.kind === "root" ? "root" : `${place.kind}:${place.id}`;
}

function spaceOrRoot(spaceId: string | null): PlaceRef {
  return spaceId === null ? ROOT : { kind: "space", id: spaceId };
}

function personIdOfPrincipal(principalId: string): string | null {
  if (!principalId.startsWith(PERSON_PRINCIPAL_PREFIX)) return null;
  return principalId.slice(PERSON_PRINCIPAL_PREFIX.length);
}

/** Indexes records by ID. An ID that appears twice is ambiguous, so it resolves to nothing. */
function indexUnique<T>(records: readonly T[], idOf: (record: T) => string): Map<string, T> {
  const index = new Map<string, T>();
  const duplicated = new Set<string>();
  for (const record of records) {
    const id = idOf(record);
    if (index.has(id)) duplicated.add(id);
    index.set(id, record);
  }
  for (const id of duplicated) index.delete(id);
  return index;
}

/**
 * One evaluation over one snapshot at one instant. Build a new one whenever the
 * snapshot, the ready targets or the time changes; results are memoized per place
 * for the lifetime of the instance.
 */
export class SharingPolicy {
  private readonly spaces: Map<string, ShareSpace>;
  private readonly placements: Map<string, ShareWorkspacePlacement>;
  private readonly activePersonIds: Set<string>;
  private readonly groups: Map<string, ShareGroup>;
  private readonly privateKeys: Set<string>;
  private readonly liveGrants: ShareGrant[];
  private readonly grantsByPlace = new Map<string, ShareGrant[]>();
  private readonly chains = new Map<string, readonly PlaceRef[] | null>();
  private readonly localMasks = new Map<string, Map<string, number>>();

  constructor(private readonly input: SharingPolicyInput) {
    const { snapshot } = input;
    const nowMs = input.now.getTime();
    this.spaces = indexUnique(snapshot.spaces, (space) => space.id);
    this.placements = indexUnique(snapshot.placements, (placement) => placement.workspaceId);
    this.groups = indexUnique(snapshot.groups, (group) => group.id);
    this.privateKeys = new Set(snapshot.privateMarks.map((mark) => placeKey(mark.place)));
    const persons = indexUnique(snapshot.persons, (person) => person.id);
    this.activePersonIds = new Set(
      [...persons.values()].filter((person) => person.disabledAt === null).map(({ id }) => id),
    );
    // An unparseable expiry compares false and so counts as expired.
    this.liveGrants = snapshot.grants.filter(
      (grant) => grant.expiresAt === null || Date.parse(grant.expiresAt) > nowMs,
    );
    for (const grant of this.liveGrants) {
      const key = placeKey(grant.place);
      const atPlace = this.grantsByPlace.get(key) ?? [];
      atPlace.push(grant);
      this.grantsByPlace.set(key, atPlace);
    }
  }

  /**
   * The chain from a place up to the root, the place first. Null when the place does
   * not resolve: an unknown thread, thing or workspace, a missing or archived space
   * anywhere above it, or a cycle in space parents.
   */
  ancestry(place: PlaceRef): readonly PlaceRef[] | null {
    const key = placeKey(place);
    const cached = this.chains.get(key);
    if (cached !== undefined) return cached;
    const chain = this.resolveChain(place);
    this.chains.set(key, chain);
    return chain;
  }

  /** What the person can actually do at the place, in SHARE_CAPABILITIES order. */
  effectiveCapabilities(query: PlaceQuery): ShareCapability[] {
    return capabilitiesOf(this.effectiveMask(query));
  }

  allows(query: CapabilityQuery): boolean {
    return (this.effectiveMask(query) & maskOf([query.capability])) !== 0;
  }

  /**
   * Whether the principal may issue a grant of these capabilities at the place. A
   * person needs `place.share` and every capability there. Issuing is not running
   * code, so the execution stripping does not apply to it.
   */
  canIssueGrant(query: IssueGrantQuery): boolean {
    const chain = this.ancestry(query.place);
    const requested = maskOf(query.capabilities);
    if (!chain || requested === 0) return false;
    if (query.issuerPrincipalId === OWNER_PRINCIPAL_ID) return true;
    const issuerId = personIdOfPrincipal(query.issuerPrincipalId);
    if (issuerId === null) return false;
    const authority = this.authorityMask(issuerId, chain, 0);
    return (authority & SHARE_BIT) !== 0 && (authority & requested) === requested;
  }

  /**
   * The topmost places the person can read: where their tree starts. No ancestor of a
   * returned place is readable by them, and none is returned.
   */
  visibleRoots(personId: string): PlaceRef[] {
    const roots = new Map<string, PlaceRef>();
    // Reading always traces back to a grant on the readable place or above it, so the
    // topmost readable places are among the places that carry a grant to the person.
    for (const grant of this.liveGrants) {
      if (!this.members(grant.subject).includes(personId)) continue;
      const chain = this.ancestry(grant.place);
      if (chain && this.isTopmostReadable(personId, chain)) {
        roots.set(placeKey(grant.place), grant.place);
      }
    }
    return [...roots.values()];
  }

  private isTopmostReadable(personId: string, chain: readonly PlaceRef[]): boolean {
    // The read gate makes any non-empty authority imply `place.read`.
    const topmostReadable = chain.findLastIndex(
      (_, index) => this.authorityMask(personId, chain, index) !== 0,
    );
    return topmostReadable === 0;
  }

  private resolveChain(place: PlaceRef): readonly PlaceRef[] | null {
    const chain: PlaceRef[] = [];
    const seen = new Set<string>();
    let current: PlaceRef | null = place;
    while (current) {
      const key = placeKey(current);
      if (seen.has(key)) return null;
      seen.add(key);
      chain.push(current);
      if (current.kind === "root") return chain;
      current = this.parentOf(current);
    }
    return null;
  }

  private parentOf(place: Exclude<PlaceRef, { kind: "root" }>): PlaceRef | null {
    switch (place.kind) {
      case "thread": {
        const workspaceId = this.input.workspaceOfThread(place.id);
        return workspaceId === null ? null : { kind: "workspace", id: workspaceId };
      }
      case "thing": {
        const parent = this.input.parentOfThing(place.id);
        const isContainer = parent?.kind === "workspace" || parent?.kind === "space";
        return isContainer ? parent : null;
      }
      case "workspace": {
        // The sharing store knows a workspace only through its placement.
        const placement = this.placements.get(place.id);
        return placement ? spaceOrRoot(placement.spaceId) : null;
      }
      case "space": {
        const space = this.spaces.get(place.id);
        if (!space || space.archivedAt !== null) return null;
        return spaceOrRoot(space.parentSpaceId);
      }
    }
  }

  private effectiveMask({ personId, place }: PlaceQuery): number {
    const chain = this.ancestry(place);
    if (!chain) return 0;
    const authority = this.authorityMask(personId, chain, 0);
    return this.honorsExecution(personId, chain) ? authority : authority & ~EXECUTION_MASK;
  }

  /**
   * Step 2 of evaluation, the safety contract. Decided by the workspace the place is
   * or sits inside, whichever place the grant itself is on, so a grant at a space
   * does not carry execution into an unisolated workspace. Trusting people with the
   * Host only keeps what their grants already give; it grants nothing itself. A space
   * or the root has no execution mode and nothing to strip.
   */
  private honorsExecution(personId: string, chain: readonly PlaceRef[]): boolean {
    const workspace = chain.find((place) => place.kind === "workspace");
    if (workspace?.kind !== "workspace") return true;
    const execution = this.placements.get(workspace.id)?.execution;
    if (!execution) return false;
    // Trust is per person and by name: holding a grant here, or belonging to a group
    // that does, never implies it.
    if (execution.mode === "trusted_host") return execution.personIds.includes(personId);
    return execution.mode === "sandboxed" && this.input.readySandboxTargets.has(execution.targetId);
  }

  /** The person's capabilities at `chain[index]` after the read gate, before stripping. */
  private authorityMask(personId: string, chain: readonly PlaceRef[], index: number): number {
    return readGated(this.rawMask(personId, chain, index));
  }

  /** The union of applicable grants walking upward, stopping after the first private place. */
  private rawMask(personId: string, chain: readonly PlaceRef[], index: number): number {
    let mask = 0;
    for (let at = index; at < chain.length; at += 1) {
      mask |= this.localAt(chain, at).get(personId) ?? 0;
      if (this.privateKeys.has(placeKey(chain[at]))) break;
    }
    return mask;
  }

  /**
   * What the grants placed exactly on `chain[index]` give each person, after
   * attenuation. Owner grants apply in full. A person's grant applies only to the
   * extent its issuer holds `place.share` and the capability here, and the issuer may
   * hold those through another person's grant at this same place. So this is the
   * least fixpoint: start from owner grants and inherited authority, and re-apply an
   * issuer's grants each time that issuer gains something. People who grant only each
   * other never gain a first capability, so such a cycle yields nothing, whatever the
   * order of evaluation. Authority from above is settled first; grants only reach
   * downward, so there is no cycle between places.
   */
  private localAt(chain: readonly PlaceRef[], index: number): Map<string, number> {
    const key = placeKey(chain[index]);
    const cached = this.localMasks.get(key);
    if (cached) return cached;

    const local = new Map<string, number>();
    const delegated = new Map<string, ShareGrant[]>();
    for (const grant of this.grantsByPlace.get(key) ?? []) {
      if (grant.issuerPrincipalId === OWNER_PRINCIPAL_ID) {
        this.give(local, grant, maskOf(grant.capabilities));
        continue;
      }
      const issuerId = personIdOfPrincipal(grant.issuerPrincipalId);
      if (issuerId === null) continue;
      delegated.set(issuerId, [...(delegated.get(issuerId) ?? []), grant]);
    }

    const isPrivate = this.privateKeys.has(key);
    const pending = [...delegated.keys()];
    for (let issuerId = pending.pop(); issuerId !== undefined; issuerId = pending.pop()) {
      const issued = delegated.get(issuerId);
      if (!issued) continue;
      const inherited = isPrivate ? 0 : this.rawMask(issuerId, chain, index + 1);
      const authority = readGated((local.get(issuerId) ?? 0) | inherited);
      if ((authority & SHARE_BIT) === 0) continue;
      for (const grant of issued) {
        pending.push(...this.give(local, grant, maskOf(grant.capabilities) & authority));
      }
    }

    this.localMasks.set(key, local);
    return local;
  }

  /** Adds capabilities to a grant's subject; returns the people who gained something. */
  private give(local: Map<string, number>, grant: ShareGrant, mask: number): string[] {
    const gainers: string[] = [];
    for (const personId of this.members(grant.subject)) {
      const held = local.get(personId) ?? 0;
      if ((held | mask) === held) continue;
      local.set(personId, held | mask);
      gainers.push(personId);
    }
    return gainers;
  }

  /** The people a subject stands for. Unknown and disabled people hold nothing. */
  private members(subject: ShareSubject): string[] {
    if (subject.kind === "person") return this.activePersonIds.has(subject.id) ? [subject.id] : [];
    const group = this.groups.get(subject.id);
    if (!group) return [];
    return group.memberPersonIds.filter((personId) => this.activePersonIds.has(personId));
  }
}

/**
 * The per-person capability changes a move would cause, by evaluating before and
 * after. Covers the moved place, every space and workspace below it, and every
 * thread or thing below it that carries its own grant or private mark; any other
 * thread or thing changes exactly as its workspace does. Refuses a move that would
 * put a space inside itself.
 */
export function previewMove(input: MovePreviewInput): MovePreview {
  const { move, snapshot } = input;
  const before = new SharingPolicy(input);
  const destinationChain = before.ancestry(spaceOrRoot(move.toSpaceId));
  if (!destinationChain) return { status: "refused", reason: "place_not_found" };
  const movedKey = placeKey(move.moved);
  if (move.moved.kind === "space") {
    const { id } = move.moved;
    const isLiveSpace = snapshot.spaces.some(
      (space) => space.id === id && space.archivedAt === null,
    );
    if (!isLiveSpace) return { status: "refused", reason: "place_not_found" };
    if (destinationChain.some((place) => placeKey(place) === movedKey)) {
      return { status: "refused", reason: "cycle" };
    }
  }
  const after = new SharingPolicy({ ...input, snapshot: applyMove(input) });

  const changes: ShareAccessChange[] = [];
  for (const place of knownPlaces(snapshot, move.moved)) {
    const isBelowMoved = [before, after].some((policy) =>
      policy.ancestry(place)?.some((ancestor) => placeKey(ancestor) === movedKey),
    );
    if (!isBelowMoved) continue;
    for (const person of snapshot.persons) {
      const query = { personId: person.id, place };
      const held = before.effectiveCapabilities(query);
      const holds = after.effectiveCapabilities(query);
      const gained = holds.filter((capability) => !held.includes(capability));
      const lost = held.filter((capability) => !holds.includes(capability));
      if (gained.length > 0 || lost.length > 0) {
        changes.push({ personId: person.id, place, gained, lost });
      }
    }
  }
  return { status: "ok", changes };
}

function applyMove({ snapshot, move, now }: MovePreviewInput): SharingSnapshot {
  const { moved, toSpaceId } = move;
  if (moved.kind === "space") {
    const spaces = snapshot.spaces.map((space) =>
      space.id === moved.id ? { ...space, parentSpaceId: toSpaceId } : space,
    );
    return { ...snapshot, spaces };
  }
  const isPlaced = snapshot.placements.some((placement) => placement.workspaceId === moved.id);
  if (isPlaced) {
    const placements = snapshot.placements.map((placement) =>
      placement.workspaceId === moved.id ? { ...placement, spaceId: toSpaceId } : placement,
    );
    return { ...snapshot, placements };
  }
  // A workspace the store has never placed arrives with no execution choice.
  const placement: ShareWorkspacePlacement = {
    workspaceId: moved.id,
    spaceId: toSpaceId,
    execution: { mode: "unset" },
    updatedAt: now.toISOString(),
  };
  return { ...snapshot, placements: [...snapshot.placements, placement] };
}

/** Every place the snapshot names, once each. Threads and things appear only when granted or marked. */
function knownPlaces(snapshot: SharingSnapshot, moved: MovablePlace): PlaceRef[] {
  const places: PlaceRef[] = [
    moved,
    ...snapshot.spaces.map((space): PlaceRef => ({ kind: "space", id: space.id })),
    ...snapshot.placements.map(
      (placement): PlaceRef => ({ kind: "workspace", id: placement.workspaceId }),
    ),
    ...snapshot.grants.map((grant) => grant.place),
    ...snapshot.privateMarks.map((mark) => mark.place),
  ];
  return [...new Map(places.map((place) => [placeKey(place), place])).values()];
}
