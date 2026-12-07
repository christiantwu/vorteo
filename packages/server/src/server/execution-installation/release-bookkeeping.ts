/**
 * Decides which paths a release may differ in from an installed source-batch commit without
 * dropping installed work. Source batches reach main as separate pull requests, then release
 * preparation folds their change fragments into the changelog and inventory and rewrites
 * every version. Those paths conflict with, or are absent from, a release that holds every
 * installed change. Each exception below proves that the release kept the installed content;
 * anything it cannot prove stays a refusal.
 */

const CHANGELOG = "VORTEO_CHANGELOG.md";
const INVENTORY = "docs/vorteo-customizations.md";
const LOCKFILE = "package-lock.json";
/** Matches scripts/lib/change-fragments.mjs. */
const FRAGMENT = /^changes\/(\d{4}-\d{2}-\d{2})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const REVIEW_HEADING = /^## Maintenance review[ \t]*$/m;
/** The only entry source batches write themselves (source-batches.ts, finalizeReleaseMetadata). */
const BATCH_ENTRY =
  /^## Unreleased - \d{4}-\d{2}-\d{2}\n\n### Maintenance\n\n- Combine \d+ source contributions; retain their release notes below$/;
const SECTIONS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const REGULAR_FILE = "100644";

export interface ReleaseBookkeepingInput {
  /** Paths that conflict or that the release lacks. */
  files: readonly string[];
  base: string;
  release: string;
  mergeBases: readonly string[];
  /** File text at a commit, or undefined when absent. */
  read: (commit: string, file: string) => Promise<string | undefined>;
  /** Git file mode at a commit, or undefined when absent. */
  mode: (commit: string, file: string) => Promise<string | undefined>;
}

type Json = null | boolean | number | string | Json[] | JsonObject;
interface JsonObject {
  [key: string]: Json;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseObject(text: string | undefined): JsonObject | null {
  if (text === undefined) return null;
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

/** Changelog entries, split like reconcileReleaseNotes, plus the introduction. */
function changelogEntries(text: string) {
  const start = text.search(/^## /m);
  if (start < 0) return null;
  return {
    intro: text.slice(0, start).trimEnd(),
    entries: text
      .slice(start)
      .split(/(?=^## )/m)
      .map((entry) => entry.trim())
      .filter(Boolean),
  };
}

/**
 * The root, workspace and lock manifests with the release-managed fields removed: versions
 * and internal dependency pins, exactly what releaseMetadata and release preparation write.
 */
interface Manifests {
  files: Map<string, JsonObject>;
}

/** Removes an entry's version and masks its internal pins; null for malformed sections. */
function withoutInternalPins(entry: JsonObject, names: ReadonlySet<string>): JsonObject | null {
  const copy: JsonObject = { ...entry };
  delete copy.version;
  for (const section of SECTIONS) {
    const value = copy[section];
    if (value === undefined) continue;
    if (!isObject(value) || Object.values(value).some((pin) => typeof pin !== "string"))
      return null;
    const kept: JsonObject = {};
    for (const [name, pin] of Object.entries(value)) {
      kept[name] = names.has(name) && name !== entry.name ? "<internal>" : pin;
    }
    copy[section] = kept;
  }
  return copy;
}

export function createReleaseBookkeeping(input: ReleaseBookkeepingInput) {
  const { base, release, read, mode } = input;
  const manifestCache = new Map<string, Promise<Manifests | null>>();

  function manifests(commit: string) {
    let cached = manifestCache.get(commit);
    if (!cached) {
      cached = loadManifests(commit);
      manifestCache.set(commit, cached);
    }
    return cached;
  }

  /** Null when the commit's manifests are not the validated release layout. */
  async function loadManifests(commit: string): Promise<Manifests | null> {
    const root = parseObject(await read(commit, "package.json"));
    const workspaces = root?.workspaces;
    if (
      !root ||
      !Array.isArray(workspaces) ||
      workspaces.some((item) => typeof item !== "string" || !/^[a-zA-Z0-9_@./-]+$/.test(item))
    )
      return null;
    const raw = new Map<string, JsonObject>([["package.json", root]]);
    for (const workspace of workspaces as string[]) {
      const manifest = parseObject(await read(commit, `${workspace}/package.json`));
      if (!manifest) return null;
      raw.set(`${workspace}/package.json`, manifest);
    }
    const names = new Set<string>();
    for (const manifest of raw.values()) {
      if (typeof manifest.name !== "string") return null;
      names.add(manifest.name);
    }
    const files = new Map<string, JsonObject>();
    for (const [file, manifest] of raw) {
      const stripped = withoutInternalPins(manifest, names);
      if (!stripped) return null;
      files.set(file, stripped);
    }
    const lock = parseObject(await read(commit, LOCKFILE));
    if (!lock || lock.lockfileVersion !== 3 || !isObject(lock.packages)) return null;
    const packages: JsonObject = { ...lock.packages };
    for (const file of raw.keys()) {
      const key = file === "package.json" ? "" : file.slice(0, -"/package.json".length);
      const entry = packages[key];
      if (!isObject(entry)) return null;
      const stripped = withoutInternalPins(entry, names);
      if (!stripped) return null;
      packages[key] = stripped;
    }
    const strippedLock: JsonObject = { ...lock, packages };
    delete strippedLock.version;
    files.set(LOCKFILE, strippedLock);
    return { files };
  }

  /**
   * Every field the installed side changed relative to a merge base holds the installed
   * value in the release. Only the top level ignores key order, the one order zod's
   * passthrough parse disturbed; nested reorders count as changes.
   */
  function preserved(
    ancestor: Json | undefined,
    installed: Json | undefined,
    target: Json | undefined,
    top: boolean,
  ): boolean {
    if (JSON.stringify(ancestor) === JSON.stringify(installed)) return true;
    if (isObject(ancestor) && isObject(installed) && isObject(target)) {
      if (!top) {
        const shared = (from: JsonObject, other: JsonObject) =>
          Object.keys(from).filter((key) => key in other);
        if (
          JSON.stringify(shared(ancestor, installed)) !==
          JSON.stringify(shared(installed, ancestor))
        )
          return JSON.stringify(installed) === JSON.stringify(target);
      }
      const keys = new Set([...Object.keys(ancestor), ...Object.keys(installed)]);
      for (const key of keys) {
        if (!preserved(ancestor[key], installed[key], target[key], false)) return false;
      }
      return true;
    }
    return JSON.stringify(installed) === JSON.stringify(target);
  }

  async function manifestKept(file: string) {
    const installed = await manifests(base);
    const target = await manifests(release);
    if (!installed?.files.has(file) || !target?.files.has(file)) return false;
    if (input.mergeBases.length === 0) return false;
    for (const ancestor of input.mergeBases) {
      const before = await manifests(ancestor);
      if (!before?.files.has(file)) return false;
      if (
        !preserved(before.files.get(file), installed.files.get(file), target.files.get(file), true)
      )
        return false;
    }
    return true;
  }

  async function fragmentConsumed(file: string, match: RegExpExecArray) {
    // Consumed means the release deleted it after folding every section and its review.
    if ((await mode(release, file)) !== undefined) return false;
    const text = await read(base, file);
    const changelog = await read(release, CHANGELOG);
    const inventory = await read(release, INVENTORY);
    if (text === undefined || changelog === undefined || inventory === undefined) return false;
    const parts = text.split(REVIEW_HEADING);
    if (parts.length !== 2) return false;
    const [notes, review] = parts.map((part) => part.trim()) as [string, string];
    const bodies = notes
      .split(/^### .+$/m)
      .map((body) => body.trim())
      .filter(Boolean);
    if (bodies.length === 0 || !review) return false;
    return (
      bodies.every((body) => changelog.includes(body)) &&
      inventory.includes(`Maintenance review (${match[1]}): ${review.replace(/\s*\n\s*/g, " ")}`)
    );
  }

  async function changelogKept() {
    const installed = changelogEntries((await read(base, CHANGELOG)) ?? "");
    const target = changelogEntries((await read(release, CHANGELOG)) ?? "");
    if (!installed || !target || installed.intro !== target.intro) return false;
    const kept = new Set(target.entries);
    return installed.entries.every((entry) => kept.has(entry) || BATCH_ENTRY.test(entry));
  }

  async function bookkept(file: string) {
    const installedMode = await mode(base, file);
    if (installedMode !== undefined && installedMode !== REGULAR_FILE) return false;
    const fragment = FRAGMENT.exec(file);
    if (fragment) return installedMode === REGULAR_FILE && fragmentConsumed(file, fragment);
    if ((await mode(release, file)) !== REGULAR_FILE || installedMode !== REGULAR_FILE)
      return false;
    if (file === CHANGELOG) return changelogKept();
    return manifestKept(file);
  }

  return {
    /** The paths whose installed content the release is not proven to keep. */
    async unpreserved(): Promise<string[]> {
      const left: string[] = [];
      for (const file of input.files) if (!(await bookkept(file))) left.push(file);
      return left;
    },
  };
}
