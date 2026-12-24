import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import path from "node:path";

/**
 * Path confinement for person sessions (docs/sharing.md, Enforcement item 4).
 *
 * A person never addresses the filesystem. A file, git or terminal operation names a
 * workspace, and every path it carries goes through `resolveWorkspacePath`, which returns a
 * path proven to resolve inside that workspace's root, or throws `WorkspacePathError`.
 *
 * This confines the interface. It is not isolation. Code a person can run in the workspace
 * (an agent with tools, a terminal, a script) reads and writes whatever its account can,
 * and is confined only by the workspace's execution target. The same code can also plant a
 * hard link to a file outside the root, which no path check can tell from an ordinary file.
 *
 * Containment is decided on canonical paths (`realpath`), compared by segment with
 * `path.relative`, the rule `file-explorer/service.ts` already uses. `realpath` returns the
 * on-disk spelling on case-insensitive volumes and `path.relative` folds case on Windows,
 * so no separate case rule exists here.
 */

export type WorkspacePathRefusal = "root_unavailable" | "refused";

const REFUSAL_MESSAGES: Record<WorkspacePathRefusal, string> = {
  root_unavailable: "Workspace root is not available",
  refused: "Path is not available in this workspace",
};

/**
 * The only error this module throws. `refused` covers every reason a path is not admitted
 * (outside the root, a link that leaves it, a dangling link, a malformed path, a file that
 * changed after the check) with one fixed message and no path, so a caller that forwards it
 * cannot reveal whether anything exists outside the root.
 */
export class WorkspacePathError extends Error {
  readonly reason: WorkspacePathRefusal;

  constructor(reason: WorkspacePathRefusal) {
    super(REFUSAL_MESSAGES[reason]);
    this.name = "WorkspacePathError";
    this.reason = reason;
  }
}

export interface FileIdentity {
  dev: bigint;
  ino: bigint;
}

interface ConfinedPathBase {
  /** The canonical workspace root. */
  root: string;
  /** Absolute path inside `root`. Use this, never the caller's string. */
  path: string;
  /** `path` relative to `root` with `/` separators; `.` for the root itself. */
  relativePath: string;
}

export interface ExistingConfinedPath extends ConfinedPathBase {
  kind: "existing";
  /** `path` is canonical: no component of it was a link when it was checked. */
  entry: "file" | "directory" | "other";
  /** What `path` named when it was checked. `openConfinedFileForRead` holds the open to it. */
  identity: FileIdentity;
}

export interface NewConfinedPath extends ConfinedPathBase {
  /**
   * Nothing exists at `path` yet. Its deepest existing ancestor is a canonical directory
   * inside the root; the remaining segments are joined on unchanged.
   */
  kind: "new";
}

export type ConfinedPath = ExistingConfinedPath | NewConfinedPath;

export interface ResolveWorkspacePathInput {
  /** Absolute path of the workspace root, taken from the workspace record, never from the caller. */
  root: string;
  /** Caller-supplied: relative to the root, or absolute and claimed to be inside it. */
  requestedPath: string;
}

/**
 * Returns a path proven to resolve inside the workspace root, or throws.
 *
 * Refused: a NUL byte, any `..` segment (even one that would stay inside), an absolute path
 * outside the root, a link at any depth that leaves the root, a dangling link, and on
 * Windows a drive-relative path or a switch to another drive or share. `~` is an ordinary
 * file name here, not the home directory.
 *
 * The result is true when it is computed. Nothing holds it afterwards:
 *
 * - Reading a file: pass the result to `openConfinedFileForRead`, which pins the check to
 *   the descriptor it returns.
 * - Writing, creating, renaming, deleting and listing have no such pin. Anyone able to
 *   change the workspace between this check and the caller's use of `path` can replace a
 *   directory on the way with a link, and the operation then lands outside the root. Node
 *   offers no `openat`, so this module cannot close that window. Create files with
 *   `O_CREAT | O_EXCL | O_NOFOLLOW` so at least the final component cannot be a planted
 *   link, and check each entry of a directory listing on its own. Only someone who can
 *   already write or run code in the workspace can use the window, and the execution
 *   target, not this check, is what bounds them.
 */
export async function resolveWorkspacePath({
  root,
  requestedPath,
}: ResolveWorkspacePathInput): Promise<ConfinedPath> {
  const canonicalRoot = await resolveRoot(root);
  const candidate = resolveCandidate({ root, canonicalRoot, requestedPath });

  const missingSegments: string[] = [];
  let deepestExisting = candidate;
  while (!(await entryExists(deepestExisting))) {
    const parent = path.dirname(deepestExisting);
    if (parent === deepestExisting) throw new WorkspacePathError("refused");
    missingSegments.unshift(path.basename(deepestExisting));
    deepestExisting = parent;
  }

  const canonical = await canonicalEntry(deepestExisting);
  if (!isSameOrInside(canonicalRoot, canonical.path)) throw new WorkspacePathError("refused");

  if (missingSegments.length === 0) {
    return {
      kind: "existing",
      root: canonicalRoot,
      path: canonical.path,
      relativePath: relativeToRoot(canonicalRoot, canonical.path),
      entry: entryKind(canonical.stats),
      identity: { dev: canonical.stats.dev, ino: canonical.stats.ino },
    };
  }

  if (!canonical.stats.isDirectory() || !missingSegments.every(isPlainSegment)) {
    throw new WorkspacePathError("refused");
  }
  const newPath = path.join(canonical.path, ...missingSegments);
  return {
    kind: "new",
    root: canonicalRoot,
    path: newPath,
    relativePath: relativeToRoot(canonicalRoot, newPath),
  };
}

/**
 * Opens a checked regular file for reading and proves the descriptor is the file that was
 * checked, so a link swapped in after `resolveWorkspacePath` cannot redirect the read.
 *
 * - `O_NOFOLLOW` refuses a link as the final component. Windows has no such flag; the
 *   identity comparison covers it there.
 * - The opened descriptor must have the device and file ID recorded at the check. That
 *   catches a parent directory replaced by a link, which `O_NOFOLLOW` does not see.
 * - The path is then resolved again and must still be the same canonical file.
 * - `O_NONBLOCK` keeps a FIFO swapped in after the check from blocking the open.
 *
 * A file legitimately replaced between the check and the open (an editor's atomic save) is
 * refused as well; resolve again and retry. The caller owns the handle and must close it.
 *
 * What remains: the two checks around the open are separate system calls, so a writer who
 * swaps a parent directory to a link for the open and back for each check, with exact
 * timing, still gets through. Closing that needs `openat` from the root, which Node lacks.
 */
export async function openConfinedFileForRead(confined: ExistingConfinedPath): Promise<FileHandle> {
  if (confined.entry !== "file") throw new WorkspacePathError("refused");

  let handle: FileHandle;
  try {
    handle = await open(
      confined.path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch {
    // ELOOP is a planted link, and reporting any other failure apart would describe what
    // now sits at the path, which may be outside the root.
    throw new WorkspacePathError("refused");
  }

  try {
    const opened = await handle.stat({ bigint: true });
    const rechecked = await resolveWorkspacePath({
      root: confined.root,
      requestedPath: confined.path,
    });
    const isCheckedFile =
      opened.isFile() &&
      isSameFile(opened, confined.identity) &&
      rechecked.kind === "existing" &&
      rechecked.path === confined.path &&
      isSameFile(rechecked.identity, confined.identity);
    if (!isCheckedFile) throw new WorkspacePathError("refused");
    return handle;
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error instanceof WorkspacePathError ? error : new WorkspacePathError("refused");
  }
}

async function resolveRoot(root: string): Promise<string> {
  if (!path.isAbsolute(root)) throw new WorkspacePathError("root_unavailable");
  try {
    const canonicalRoot = await realpath(root);
    const stats = await lstat(canonicalRoot);
    if (stats.isDirectory()) return canonicalRoot;
  } catch {
    // Missing, unreadable or malformed: the workspace has no usable root either way.
  }
  throw new WorkspacePathError("root_unavailable");
}

interface CandidateInput extends ResolveWorkspacePathInput {
  canonicalRoot: string;
}

/**
 * The lexical step. It turns the caller's string into an absolute path without touching
 * the filesystem, and refuses an absolute path that is not under the root as given or as
 * canonicalized, so a plain escape is never probed on disk.
 */
function resolveCandidate({ root, canonicalRoot, requestedPath }: CandidateInput): string {
  if (requestedPath.includes("\0")) throw new WorkspacePathError("refused");
  const isWindows = process.platform === "win32";
  const segments = requestedPath.split(isWindows ? /[\\/]/ : "/");
  if (segments.includes("..")) throw new WorkspacePathError("refused");

  if (!path.isAbsolute(requestedPath)) {
    // `C:name` is relative to drive C's own working directory, and `name:stream` addresses
    // an alternate data stream. Neither is a file name inside the root.
    if (isWindows && requestedPath.includes(":")) throw new WorkspacePathError("refused");
    return path.resolve(canonicalRoot, requestedPath);
  }

  // On Windows a path on another drive or share is absolute relative to the root, which
  // `isSameOrInside` refuses.
  const candidate = path.resolve(requestedPath);
  const isUnderRoot =
    isSameOrInside(path.resolve(root), candidate) || isSameOrInside(canonicalRoot, candidate);
  if (!isUnderRoot) throw new WorkspacePathError("refused");
  return candidate;
}

/** By segment, never by prefix: `/work/app` does not contain `/work/app-secrets`. */
function isSameOrInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  const leavesRoot =
    relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  return !leavesRoot;
}

/** True for anything with a directory entry, including a dangling link. */
async function entryExists(candidate: string): Promise<boolean> {
  try {
    await lstat(candidate);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw new WorkspacePathError("refused");
  }
}

interface CanonicalEntry {
  path: string;
  stats: BigIntStats;
}

async function canonicalEntry(existing: string): Promise<CanonicalEntry> {
  try {
    const canonicalPath = await realpath(existing);
    return { path: canonicalPath, stats: await lstat(canonicalPath, { bigint: true }) };
  } catch {
    // A dangling link, a link loop or an unreadable target. Telling these apart would
    // report on whatever the link points at, which may be outside the root.
    throw new WorkspacePathError("refused");
  }
}

function entryKind(stats: BigIntStats): ExistingConfinedPath["entry"] {
  if (stats.isFile()) return "file";
  if (stats.isDirectory()) return "directory";
  return "other";
}

function isPlainSegment(segment: string): boolean {
  return segment !== "" && segment !== "." && segment !== ".." && !segment.includes("\0");
}

function relativeToRoot(canonicalRoot: string, confinedPath: string): string {
  const relative = path.relative(canonicalRoot, confinedPath);
  return relative === "" ? "." : relative.split(path.sep).join("/");
}

/** Same rule as `bounded-file-read.ts`: a platform reporting no file ID (0) compares by device. */
function isSameFile(left: FileIdentity, right: FileIdentity): boolean {
  if (left.dev !== right.dev) return false;
  return left.ino === 0n || right.ino === 0n || left.ino === right.ino;
}
