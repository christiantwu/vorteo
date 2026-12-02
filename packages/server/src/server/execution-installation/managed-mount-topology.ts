import { randomBytes, randomInt } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { lstat, open, realpath, unlink } from "node:fs/promises";
import { get, request as httpRequest } from "node:http";
import { dirname, isAbsolute, join, relative, resolve as resolvePath, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { ExecutionInstallationSchema } from "@getpaseo/protocol/execution-installation";
import { writePrivateFileAtomicSync } from "../private-files.js";
import { readPrivateBootstrapConfigurationBytes } from "./coordinator-bootstrap-private-configuration.js";

const fileName = "managed-mount-topology.json";
const identifier = z.string().min(1).max(256);
const containerId = z.string().regex(/^[a-f0-9]{64}$/u);
const nativePath = z.string().refine((path) => isAbsolute(path) && resolvePath(path) === path);
const bindingSchema = z.strictObject({
  installationId: identifier,
  hostServerId: identifier,
  devServerId: identifier,
  containerName: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/u)
    .max(200),
  engineSocket: nativePath,
});
const mount = z
  .strictObject({
    type: identifier,
    source: nativePath.nullable(),
    sourceIdentity: z
      .string()
      .regex(/^\d+:\d+$/u)
      .nullable(),
    name: z.string().nullable(),
    destination: z.string().startsWith("/"),
    readWrite: z.boolean(),
    propagation: z.string().nullable(),
    mode: z.string().nullable(),
  })
  .refine(
    (value) => value.type !== "bind" || (value.source !== null && value.sourceIdentity !== null),
  );
const topology = bindingSchema.extend({
  version: z.literal(1),
  engineId: identifier,
  engineSocketIdentity: z.string().regex(/^\d+:\d+$/u),
  containerId,
  startedAt: z.iso.datetime({ offset: true }),
  containers: z
    .array(
      z.strictObject({
        id: containerId,
        role: z.enum(["paseo", "gate"]).nullable(),
        mounts: z.array(mount),
        tmpfs: z.array(
          z.strictObject({ destination: z.string().startsWith("/"), options: z.unknown() }),
        ),
      }),
    )
    .min(2),
});
const installationRecord = z.object({
  version: z.literal(1),
  installationId: identifier,
  root: nativePath,
  hostHome: nativePath,
});
const coordinatorRecord = z.object({
  public: ExecutionInstallationSchema,
  container: z.object({}),
});
const hostClient = z.object({ kind: z.literal("host-agent") });

type Binding = z.infer<typeof bindingSchema>;
type Topology = z.infer<typeof topology>;

interface PublishTopology {
  root: string;
  docker: string;
  binding: Omit<Binding, "engineSocket">;
  readDevId(
    container: string,
    socket: string,
    mounts: Topology["containers"][number]["mounts"],
  ): Promise<string>;
  command(
    binary: string,
    args: string[],
    options?: { timeout?: number; env?: NodeJS.ProcessEnv },
  ): Promise<string>;
  beforePublish(): void;
}

interface InstalledTopologyModule {
  writeBoundedManagedMountTopology?(options: PublishTopology): Promise<void>;
  observeManagedMountTopology(
    binding: Binding,
    docker: string,
    command: (binary: string, args: string[]) => Promise<string>,
  ): Promise<unknown>;
}

async function installedTopologyModule(
  installerDirectory: string,
): Promise<InstalledTopologyModule> {
  const script = join(installerDirectory, "managed-mount-topology.mjs");
  if ((await realpath(script)) !== script)
    throw new Error("Managed topology requires the installed producer.");
  return import(pathToFileURL(script).href);
}

/** Managed upgrades use the same native installer producer from their verified release. */
export async function publishInstalledMountTopology(
  installerDirectory: string,
  input: PublishTopology,
) {
  const producer = await installedTopologyModule(installerDirectory);
  if (!producer.writeBoundedManagedMountTopology)
    throw new Error("The installed topology producer lacks bounded publication support.");
  input.beforePublish();
  await producer.writeBoundedManagedMountTopology(input);
}

/** The native caller pins the local engine independently of the saved topology. */
export function installedTopologyObserver(input: {
  installerDirectory: string;
  socket: string;
}): ManagedMountTopologyInput["observe"] {
  return async (binding) => {
    if (input.socket !== binding.engineSocket)
      throw new Error("The selected managed engine changed.");
    const signal = AbortSignal.timeout(15_000);
    await assertObserverCustody(
      input.installerDirectory,
      binding.containerName,
      input.socket,
      signal,
    );
    const producer = await installedTopologyModule(input.installerDirectory);
    return producer.observeManagedMountTopology(binding, "", (_binary, args) =>
      readOnlyEngineObservation(input.socket, args.slice(2), signal),
    );
  };
}

function engineJson(socketPath: string, path: string, signal: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    get({ socketPath, path, signal }, async (response) => {
      try {
        if (response.statusCode !== 200) throw new Error("The local engine refused inventory.");
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of response) {
          const data = Buffer.from(chunk);
          bytes += data.length;
          if (bytes > 16 * 1024 * 1024)
            throw new Error("The local engine inventory was too large.");
          chunks.push(data);
        }
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (error) {
        response.destroy();
        reject(error);
      }
    }).once("error", reject);
  });
}

const engineIdentity = z.object({ ID: identifier });
const containerIdentity = z.object({ Id: containerId });
const engineMountSummary = z.array(
  z.object({
    Id: containerId,
    Mounts: z.array(z.object({ Type: identifier, Source: z.string().optional() })),
  }),
);

async function assertObserverCustody(
  directory: string,
  containerName: string,
  socket: string,
  signal: AbortSignal,
) {
  const runtime = dirname(dirname(directory));
  const rows = engineMountSummary.parse(await engineJson(socket, "/containers/json?all=1", signal));
  const selected = containerIdentity.parse(
    await engineJson(socket, `/containers/${encodeURIComponent(containerName)}/json`, signal),
  );
  if (rows.length < 2 || !rows.some(({ Id }) => Id === selected.Id)) {
    throw new Error("The installed topology observer has no complete managed scope.");
  }
  for (const { Mounts } of rows) {
    for (const entry of Mounts) {
      if (entry.Type === "tmpfs") continue;
      const declared = nativePath.parse(entry.Source);
      const source = await realpath(declared);
      if (entry.Type !== "bind" || within(runtime, source) || within(source, runtime)) {
        throw new Error("The installed topology observer could be exposed to a guest.");
      }
    }
  }
}

/** Native verification uses fixed read-only engine routes and never executes a guest-visible CLI. */
async function readOnlyEngineObservation(
  socket: string,
  args: readonly string[],
  signal: AbortSignal,
) {
  const [action, ...options] = args;
  const read = (target: string) => engineJson(socket, target, signal);
  if (action === "info") return engineIdentity.parse(await read("/info")).ID;
  if (action === "ps") {
    const rows = z.array(containerIdentity).parse(await read("/containers/json?all=1"));
    return rows.map(({ Id }) => Id).join("\n");
  }
  if (action === "inspect" && options[0] === "--type" && options.length === 5) {
    const name = bindingSchema.shape.containerName.parse(options[4]);
    const row = await read(`/containers/${encodeURIComponent(name)}/json`);
    return JSON.stringify(row);
  }
  if (action === "inspect") {
    const ids = z.array(containerId).parse(options);
    const rows = [];
    for (const id of ids) rows.push(await read(`/containers/${id}/json`));
    return JSON.stringify(rows);
  }
  throw new Error("The local engine inventory requested an unsupported observation.");
}

function managedOnly({ containers, ...environment }: Topology) {
  return { ...environment, containers: containers.filter(({ role }) => role !== null) };
}

export interface ManagedMountTopologyInput {
  clientConfigFile: string;
  paseoHome: string;
  serverId: string;
  environment: "host" | "container";
  /** The caller supplies every native executor, script and signing path it will use. */
  protectedPaths: readonly string[];
  /** Additional physical overlap proof for selected protected directories. */
  physicalProtectedDirectories?: readonly string[];
  /** Fresh observation through a separately trusted Host-local engine endpoint. */
  observe(binding: Readonly<Binding>): Promise<unknown>;
}

function within(path: string, root: string): boolean {
  const suffix = relative(root, path);
  return (
    suffix === "" || (!isAbsolute(suffix) && suffix !== ".." && !suffix.startsWith(`..${sep}`))
  );
}

async function readNativeScope(input: ManagedMountTopologyInput, uid: number) {
  const root = dirname(input.clientConfigFile);
  const home = join(root, "state", "host");
  if (
    home !== input.paseoHome ||
    !nativePath.safeParse(root).success ||
    (await realpath(home)) !== home
  )
    throw new Error("The managed Host home changed.");
  const identity = await lstat(home);
  if (!identity.isDirectory() || identity.uid !== uid || identity.mode & 0o077)
    throw new Error("The managed Host home is not private.");
  const read = (file: string) => readPrivateBootstrapConfigurationBytes(file, uid);
  const files = [
    input.clientConfigFile,
    join(root, "installation.json"),
    join(root, "coordinator.json"),
    join(root, fileName),
    join(home, "server-id"),
  ];
  const saved = files.map(read);
  const [client, installation, coordinator, scope, localServer] = saved;
  hostClient.parse(JSON.parse(client.toString()));
  const installed = installationRecord.parse(JSON.parse(installation.toString()));
  const configured = coordinatorRecord.parse(JSON.parse(coordinator.toString())).public;
  const stored = topology.parse(JSON.parse(scope.toString()));
  const host = configured.environments.find((entry) => entry.kind === "host");
  const dev = configured.environments.find((entry) => entry.kind === "container");
  const hostsMatch = [host?.serverId, stored.hostServerId, localServer.toString().trim()].every(
    (id) => id === input.serverId,
  );
  const installationMatches = [installed.installationId, stored.installationId].every(
    (id) => id === configured.installationId,
  );
  if (
    installed.root !== root ||
    installed.hostHome !== home ||
    !hostsMatch ||
    !installationMatches ||
    dev?.serverId !== stored.devServerId ||
    stored.devServerId === input.serverId
  )
    throw new Error("The mount inventory belongs to a different installation.");
  return {
    files,
    root,
    home,
    stored,
    unchanged: () => files.every((file, index) => read(file).equals(saved[index])),
  };
}

function currentGuestRoots(stored: Topology, observed: Topology) {
  const current = managedOnly(observed);
  if (
    !isDeepStrictEqual(managedOnly(stored), current) ||
    current.containers.length !== 2 ||
    !current.containers.some(({ id, role }) => role === "paseo" && id === observed.containerId) ||
    !current.containers.some(({ role }) => role === "gate")
  )
    throw new Error("The managed Dev mount inventory is stale.");
  const ids = new Set(observed.containers.map(({ id }) => id));
  if (ids.size !== observed.containers.length)
    throw new Error("The engine inventory contains duplicate containers.");
  const roots = new Set<string>();
  for (const { mounts } of observed.containers) {
    for (const entry of mounts) {
      if (entry.type === "bind" && entry.source) roots.add(entry.source);
      else if (entry.type !== "tmpfs")
        throw new Error("The engine has a mount whose Host source cannot be proved.");
    }
  }
  return [...roots];
}

async function pathsArePrivate(paths: readonly string[], roots: readonly string[]) {
  for (const path of paths) {
    if (
      !nativePath.safeParse(path).success ||
      (await realpath(path)) !== path ||
      roots.some((guest) => within(path, guest) || within(guest, path))
    )
      return false;
    const file = await lstat(path);
    if (!file.isDirectory() && file.nlink !== 1) return false;
  }
  return true;
}

async function physicalAncestry(path: string) {
  const named = async (name: string) => {
    const info = await lstat(name, { bigint: true });
    if (info.isSymbolicLink()) throw new Error("A mount path changed during inspection.");
    return `${info.dev}:${info.ino}`;
  };
  const canonical = await realpath(path);
  const identity = await named(canonical);
  const ancestors = new Set<string>([identity]);
  for (let current = canonical; dirname(current) !== current; ) {
    current = dirname(current);
    ancestors.add(await named(current));
  }
  if ((await realpath(path)) !== canonical || (await named(canonical)) !== identity)
    throw new Error("A mount path changed during inspection.");
  return { identity, ancestors };
}

async function physicalDirectoriesArePrivate(paths: readonly string[], observed: Topology) {
  const protectedTrees = await Promise.all(paths.map(physicalAncestry));
  for (const { mounts } of observed.containers) {
    for (const { type, source, sourceIdentity } of mounts) {
      if (type !== "bind" || !source) continue;
      const guest = await physicalAncestry(source);
      if (
        guest.identity !== sourceIdentity ||
        protectedTrees.some(
          (tree) => tree.ancestors.has(guest.identity) || guest.ancestors.has(tree.identity),
        )
      )
        return false;
    }
  }
  return true;
}

/** A private installation snapshot is accepted only when it agrees with the current engine. */
export async function verifyManagedMountTopology(input: ManagedMountTopologyInput) {
  const uid = process.getuid?.();
  if (
    uid === undefined ||
    input.environment !== "host" ||
    process.env.PASEO_NETWORK_MODE ||
    !input.protectedPaths.length
  )
    return null;
  try {
    const scope = await readNativeScope(input, uid);
    const { stored, files, root, home } = scope;
    const { installationId, hostServerId, devServerId, containerName, engineSocket } = stored;
    const binding = { installationId, hostServerId, devServerId, containerName, engineSocket };
    const socket = await lstat(engineSocket, { bigint: true });
    if (!socket.isSocket() || `${socket.dev}:${socket.ino}` !== stored.engineSocketIdentity)
      return null;
    const observed = topology.parse(await input.observe(binding));
    const guestRoots = currentGuestRoots(stored, observed);
    if ([root, home].some((path) => guestRoots.some((guest) => within(path, guest)))) return null;
    if (!(await pathsArePrivate([...files, engineSocket, ...input.protectedPaths], guestRoots)))
      return null;
    if (
      input.physicalProtectedDirectories?.length &&
      !(await physicalDirectoriesArePrivate(input.physicalProtectedDirectories, observed))
    )
      return null;
    const retained = await lstat(engineSocket, { bigint: true });
    if (socket.dev !== retained.dev || socket.ino !== retained.ino || !scope.unchanged())
      return null;
    return {
      ...binding,
      engineId: observed.engineId,
      containerId: observed.containerId,
      guestRoots,
    };
  } catch {
    return null;
  }
}

export const ADOPTED_MOUNT_TOPOLOGY_FILE = "adopted-mount-topology.json";
const adoptedContainerMount = z.object({
  Type: identifier,
  Name: z.string().optional(),
  Source: z.string().optional(),
  Destination: z.string().optional(),
});
const adoptedStoredMount = z
  .strictObject({
    type: identifier,
    name: z.string().nullable(),
    source: nativePath.nullable(),
    sourceIdentity: z
      .string()
      .regex(/^\d+:\d+$/u)
      .nullable(),
    destination: z.string().startsWith("/").nullable(),
  })
  .refine(
    (value) => value.type !== "bind" || (value.source !== null && value.sourceIdentity !== null),
  );
const adoptedStoredContainer = z.strictObject({
  id: containerId,
  state: identifier,
  startedAt: z.string().min(1),
  mounts: z.array(adoptedStoredMount),
});
const adoptedTopologySchema = z.strictObject({
  version: z.literal(1),
  installationId: identifier,
  hostServerId: identifier,
  devServerId: identifier,
  engineId: identifier,
  engineSocket: nativePath,
  engineSocketIdentity: z.string().regex(/^\d+:\d+$/u),
  containerId,
  startedAt: z.string().min(1),
  containers: z.array(adoptedStoredContainer).min(1),
});
const adoptedContainerDetail = z.object({
  Id: containerId,
  State: z.object({
    Status: z.string().min(1),
    StartedAt: z.string().min(1),
  }),
  HostConfig: z.object({
    Privileged: z.boolean(),
    NetworkMode: z.string().min(1),
  }),
  Mounts: z.array(adoptedContainerMount),
});
const adoptedContainerList = z.array(
  z.object({
    Id: containerId,
    State: z.string().min(1),
    Mounts: z.array(adoptedContainerMount),
  }),
);
const adoptedVolumeDetail = z.object({
  Name: identifier,
  Driver: identifier,
  Scope: identifier,
  Mountpoint: nativePath,
  Options: z.record(z.string(), z.string()).nullable().optional(),
});
const adoptedCoordinatorRecord = coordinatorRecord.extend({
  container: z.object({
    factoryGate: z.object({
      socket: nativePath,
      container: containerId,
    }),
  }),
});

export interface AdoptedContainerArtifactCustodyInput {
  clientConfigFile: string;
  paseoHome: string;
  serverId: string;
  environment: "host" | "container";
  socket: string;
  containerId: string;
  protectedPaths: readonly string[];
  physicalProtectedDirectories?: readonly string[];
}

function stripHostMountPrefix(source: string): string | null {
  if (!source.startsWith("/host_mnt/")) return null;
  const stripped = source.slice("/host_mnt".length);
  return nativePath.safeParse(stripped).success ? stripped : null;
}

function exposesEngineSocket(
  mounts: readonly z.infer<typeof adoptedContainerMount>[],
  socket: string,
): boolean {
  return mounts.some((entry) => {
    const candidates = [entry.Source, entry.Destination].filter(
      (value): value is string => typeof value === "string" && value.length > 0,
    );
    return candidates.some(
      (value) =>
        value === socket ||
        stripHostMountPrefix(value) === socket ||
        value.endsWith("/docker.sock") ||
        value === "/var/run/docker.sock",
    );
  });
}

async function resolveExistingHostPath(candidate: string): Promise<string | null> {
  try {
    await lstat(candidate);
    return candidate;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function adoptedStoredScopeMatches(
  stored: z.infer<typeof adoptedTopologySchema> | null,
  expected: {
    installationId: string;
    hostServerId: string;
    devServerId: string | undefined;
    engineSocket: string;
    containerId: string;
  },
): boolean {
  if (!stored) return true;
  return (
    stored.installationId === expected.installationId &&
    stored.hostServerId === expected.hostServerId &&
    stored.devServerId === expected.devServerId &&
    stored.engineSocket === expected.engineSocket &&
    stored.containerId === expected.containerId
  );
}

async function isPrivateAdoptedDirectory(path: string, uid: number): Promise<boolean> {
  if ((await realpath(path)) !== path) return false;
  const info = await lstat(path);
  return info.isDirectory() && info.uid === uid && (info.mode & 0o077) === 0;
}

async function readAdoptedNativeScope(
  input: AdoptedContainerArtifactCustodyInput,
  uid: number,
  requireTopologyFile: boolean,
) {
  const root = dirname(input.clientConfigFile);
  const home = join(root, "state", "host");
  const validPaths =
    home === input.paseoHome &&
    nativePath.safeParse(root).success &&
    nativePath.safeParse(input.socket).success &&
    (await realpath(input.socket)) === input.socket &&
    (await isPrivateAdoptedDirectory(home, uid));
  if (!validPaths) return null;
  const read = (file: string) => readPrivateBootstrapConfigurationBytes(file, uid);
  const baseFiles = [
    input.clientConfigFile,
    join(root, "installation.json"),
    join(root, "coordinator.json"),
    join(home, "server-id"),
  ];
  const files = requireTopologyFile
    ? [...baseFiles, join(root, ADOPTED_MOUNT_TOPOLOGY_FILE)]
    : baseFiles;
  const saved = files.map(read);
  const [client, installation, coordinator, localServer, storedBytes] = saved;
  hostClient.parse(JSON.parse(client.toString()));
  const installed = installationRecord.parse(JSON.parse(installation.toString()));
  const parsedCoordinator = adoptedCoordinatorRecord.parse(JSON.parse(coordinator.toString()));
  const configured = parsedCoordinator.public;
  const host = configured.environments.find((entry) => entry.kind === "host");
  const dev = configured.environments.find((entry) => entry.kind === "container");
  const stored = storedBytes
    ? adoptedTopologySchema.parse(JSON.parse(storedBytes.toString()))
    : null;
  const installationMatches =
    installed.root === root &&
    installed.hostHome === home &&
    installed.installationId === configured.installationId &&
    host?.serverId === input.serverId &&
    localServer.toString().trim() === input.serverId;
  const containerMatches =
    Boolean(dev && dev.serverId !== input.serverId) &&
    parsedCoordinator.container.factoryGate.socket === input.socket &&
    parsedCoordinator.container.factoryGate.container === input.containerId;
  if (
    !installationMatches ||
    !containerMatches ||
    !dev ||
    !adoptedStoredScopeMatches(stored, {
      installationId: configured.installationId,
      hostServerId: input.serverId,
      devServerId: dev.serverId,
      engineSocket: input.socket,
      containerId: input.containerId,
    })
  )
    return null;
  return {
    root,
    home,
    files,
    installationId: configured.installationId,
    devServerId: dev.serverId,
    stored,
    unchanged: () => files.every((file, index) => read(file).equals(saved[index])),
  };
}

async function verifyAdoptedNamedVolume(
  socketPath: string,
  entry: z.infer<typeof adoptedContainerMount>,
  signal: AbortSignal,
  guestRoots: Set<string>,
  physicalGuestPaths: Set<string>,
): Promise<boolean> {
  if (!entry.Name || !entry.Source?.startsWith("/var/lib/docker/volumes/")) return false;
  const detail = adoptedVolumeDetail.parse(
    await engineJson(socketPath, `/volumes/${encodeURIComponent(entry.Name)}`, signal),
  );
  const hasOptions =
    detail.Options !== null &&
    detail.Options !== undefined &&
    Object.keys(detail.Options).length > 0;
  if (
    detail.Name !== entry.Name ||
    detail.Driver !== "local" ||
    detail.Scope !== "local" ||
    detail.Mountpoint !== entry.Source ||
    !detail.Mountpoint.startsWith("/var/lib/docker/volumes/") ||
    hasOptions
  )
    return false;
  const onHost = await resolveExistingHostPath(detail.Mountpoint);
  if (onHost) {
    guestRoots.add(onHost);
    physicalGuestPaths.add(onHost);
  }
  return true;
}

const inactiveContainerStates = new Set(["created", "exited", "dead"]);
const adoptedArchiveStat = z.object({
  size: z.number().int().nonnegative(),
  mode: z.number().int().nonnegative(),
  mtime: z.string().min(1),
  linkTarget: z.string(),
});

function isActiveContainerState(state: string): boolean {
  return !inactiveContainerStates.has(state);
}

function parseIsoNanoseconds(iso: string): bigint | null {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/u.exec(iso);
  if (!match) return null;
  const wholeMs = Date.parse(`${match[1]}${match[3]}`);
  if (!Number.isFinite(wholeMs)) return null;
  const frac = (match[2] ?? "").padEnd(9, "0").slice(0, 9);
  return BigInt(wholeMs) * 1_000_000n + BigInt(frac);
}

function engineArchiveStat(
  socketPath: string,
  targetContainerId: string,
  destination: string,
  signal: AbortSignal,
): Promise<z.infer<typeof adoptedArchiveStat>> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        socketPath,
        method: "HEAD",
        path: `/containers/${encodeURIComponent(targetContainerId)}/archive?path=${encodeURIComponent(destination)}`,
        signal,
      },
      (response) => {
        response.resume();
        try {
          if (response.statusCode !== 200)
            throw new Error("The local engine refused container path stat.");
          const raw = response.headers["x-docker-container-path-stat"];
          const header = Array.isArray(raw) ? raw[0] : raw;
          if (!header) throw new Error("The local engine omitted container path stat.");
          resolve(
            adoptedArchiveStat.parse(JSON.parse(Buffer.from(header, "base64").toString("utf8"))),
          );
        } catch (error) {
          reject(error);
        }
      },
    );
    req.once("error", reject);
    req.end();
  });
}

function engineArchiveBytes(
  socketPath: string,
  targetContainerId: string,
  destination: string,
  signal: AbortSignal,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    get(
      {
        socketPath,
        path: `/containers/${encodeURIComponent(targetContainerId)}/archive?path=${encodeURIComponent(destination)}`,
        signal,
      },
      async (response) => {
        try {
          if (response.statusCode !== 200)
            throw new Error("The local engine refused container archive read.");
          const chunks: Buffer[] = [];
          let bytes = 0;
          for await (const chunk of response) {
            const data = Buffer.from(chunk);
            bytes += data.length;
            if (bytes > 64 * 1024) throw new Error("The container archive exceeded its limit.");
            chunks.push(data);
          }
          resolve(Buffer.concat(chunks));
        } catch (error) {
          response.destroy();
          reject(error);
        }
      },
    ).once("error", reject);
  });
}

function extractTarRegularFileUtf8(archive: Buffer): string {
  if (archive.length < 512) throw new Error("Truncated container archive.");
  const sizeField = archive.subarray(124, 136);
  const nulIndex = sizeField.indexOf(0);
  const sizeText = (nulIndex >= 0 ? sizeField.subarray(0, nulIndex) : sizeField)
    .toString("utf8")
    .trim();
  const size = Number.parseInt(sizeText, 8);
  if (!Number.isFinite(size) || size < 0 || 512 + size > archive.length)
    throw new Error("Invalid container archive size.");
  return archive
    .subarray(512, 512 + size)
    .toString("utf8")
    .trim();
}

async function waitUntilMatch(
  check: () => Promise<boolean>,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    if (signal.aborted) return false;
    try {
      if (await check()) return true;
    } catch {
      // Retry until timeout while the engine or VM filesystem cache converges.
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    await new Promise((resolve) => setTimeout(resolve, Math.min(150, remaining)));
  }
}

async function waitForArchiveMtimeSync(
  socketPath: string,
  targetContainerId: string,
  destination: string,
  hostPath: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<boolean> {
  return waitUntilMatch(
    async () => {
      const hostStat = await lstat(hostPath, { bigint: true });
      const live = await engineArchiveStat(socketPath, targetContainerId, destination, signal);
      return parseIsoNanoseconds(live.mtime) === hostStat.mtimeNs;
    },
    timeoutMs,
    signal,
  );
}

async function removeOwnedProbeFile(
  probeHost: string,
  owned: { dev: bigint; ino: bigint },
): Promise<boolean> {
  try {
    const current = await lstat(probeHost, { bigint: true });
    if (current.isSymbolicLink() || current.dev !== owned.dev || current.ino !== owned.ino)
      return false;
    await unlink(probeHost);
    return true;
  } catch {
    return false;
  }
}

function archiveMatchesRegularFile(
  live: z.infer<typeof adoptedArchiveStat>,
  expectedSize: bigint,
  expectedMtimeNs: bigint,
): boolean {
  const liveIsDir = (live.mode & 0x80000000) !== 0;
  return (
    live.linkTarget === "" &&
    !liveIsDir &&
    BigInt(live.size) === expectedSize &&
    parseIsoNanoseconds(live.mtime) === expectedMtimeNs
  );
}

async function restoreProbedFileTimes(
  handle: Awaited<ReturnType<typeof open>>,
  before: { dev: bigint; ino: bigint; size: bigint },
  expectedMtimeNs: bigint,
  atimeSec: number,
  origMtimeSec: number,
): Promise<boolean> {
  try {
    const current = await handle.stat({ bigint: true });
    const intact =
      current.isFile() &&
      current.dev === before.dev &&
      current.ino === before.ino &&
      current.size === before.size &&
      current.mtimeNs === expectedMtimeNs;
    if (!intact) return false;
    await handle.utimes(atimeSec, origMtimeSec);
    return true;
  } catch {
    return false;
  }
}

async function proveActiveDirectoryBind(
  socketPath: string,
  targetContainerId: string,
  startedAtNs: bigint,
  destination: string,
  hostPath: string,
  signal: AbortSignal,
  probeTimeoutMs: number,
): Promise<string | null> {
  const before = await lstat(hostPath, { bigint: true });
  if (before.isSymbolicLink() || !before.isDirectory() || before.birthtimeNs > startedAtNs)
    return null;
  const probeName = `.vorteo-custody-probe-${randomBytes(12).toString("hex")}`;
  const nonce = randomBytes(32).toString("hex");
  const probeHost = join(hostPath, probeName);
  const probeDest = destination === "/" ? `/${probeName}` : `${destination}/${probeName}`;
  let ownedProbe: { dev: bigint; ino: bigint } | null = null;
  let matched = false;
  let cleanedUp = true;
  try {
    const handle = await open(
      probeHost,
      fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | fsConstants.O_NOFOLLOW,
      0o600,
    );
    try {
      const probeStat = await handle.stat({ bigint: true });
      ownedProbe = { dev: probeStat.dev, ino: probeStat.ino };
      await handle.writeFile(nonce, "utf8");
    } finally {
      await handle.close();
    }
    const mid = await lstat(hostPath, { bigint: true });
    if (mid.dev !== before.dev || mid.ino !== before.ino || mid.birthtimeNs !== before.birthtimeNs)
      return null;
    matched = await waitUntilMatch(
      async () => {
        const archive = await engineArchiveBytes(socketPath, targetContainerId, probeDest, signal);
        return extractTarRegularFileUtf8(archive) === nonce;
      },
      probeTimeoutMs,
      signal,
    );
  } finally {
    if (ownedProbe) {
      cleanedUp = await removeOwnedProbeFile(probeHost, ownedProbe);
    }
  }
  if (!matched || !cleanedUp) return null;
  const synced = await waitForArchiveMtimeSync(
    socketPath,
    targetContainerId,
    destination,
    hostPath,
    probeTimeoutMs,
    signal,
  );
  if (!synced) return null;
  const after = await lstat(hostPath, { bigint: true });
  const unchanged =
    after.dev === before.dev &&
    after.ino === before.ino &&
    after.birthtimeNs === before.birthtimeNs;
  return unchanged ? `${before.dev}:${before.ino}` : null;
}

async function proveActiveFileBind(
  socketPath: string,
  targetContainerId: string,
  startedAtNs: bigint,
  destination: string,
  hostPath: string,
  signal: AbortSignal,
  probeTimeoutMs: number,
): Promise<string | null> {
  const before = await lstat(hostPath, { bigint: true });
  if (before.isSymbolicLink() || !before.isFile() || before.birthtimeNs > startedAtNs) return null;
  const handle = await open(hostPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  const atimeSec = Number(before.atimeNs) / 1e9;
  const origMtimeSec = Number((before.mtimeNs + 999n) / 1_000n) / 1e6;
  let mutated = false;
  let expectedNs = 0n;
  let matched = false;
  let restoredOk = true;
  try {
    const fdStat = await handle.stat({ bigint: true });
    const fdMatches =
      fdStat.isFile() &&
      fdStat.dev === before.dev &&
      fdStat.ino === before.ino &&
      fdStat.size === before.size &&
      fdStat.mtimeNs === before.mtimeNs;
    if (!fdMatches) return null;
    const baseline = await engineArchiveStat(socketPath, targetContainerId, destination, signal);
    if (!archiveMatchesRegularFile(baseline, before.size, before.mtimeNs)) return null;
    const baseSec = Number(before.mtimeNs / 1_000_000_000n);
    const probeSec = baseSec + 10 + randomInt(0, 100_000_000);
    expectedNs = BigInt(probeSec) * 1_000_000_000n;
    await handle.utimes(atimeSec, probeSec);
    mutated = true;
    matched = await waitUntilMatch(
      async () => {
        const live = await engineArchiveStat(socketPath, targetContainerId, destination, signal);
        return archiveMatchesRegularFile(live, before.size, expectedNs);
      },
      probeTimeoutMs,
      signal,
    );
  } finally {
    if (mutated) {
      restoredOk = await restoreProbedFileTimes(handle, before, expectedNs, atimeSec, origMtimeSec);
    }
    await handle.close();
  }
  if (!matched || !restoredOk) return null;
  const restoredSynced = await waitForArchiveMtimeSync(
    socketPath,
    targetContainerId,
    destination,
    hostPath,
    probeTimeoutMs,
    signal,
  );
  if (!restoredSynced) return null;
  const after = await lstat(hostPath, { bigint: true });
  const unchanged =
    after.dev === before.dev &&
    after.ino === before.ino &&
    after.size === before.size &&
    after.birthtimeNs === before.birthtimeNs;
  return unchanged ? `${before.dev}:${before.ino}` : null;
}

async function proveActiveBindIdentity(
  socketPath: string,
  targetContainerId: string,
  startedAtNs: bigint,
  destination: string,
  hostPath: string,
  signal: AbortSignal,
  probeTimeoutMs: number,
): Promise<string | null> {
  const info = await lstat(hostPath, { bigint: true });
  if (info.isSymbolicLink() || info.birthtimeNs > startedAtNs) return null;
  if (info.isDirectory()) {
    return proveActiveDirectoryBind(
      socketPath,
      targetContainerId,
      startedAtNs,
      destination,
      hostPath,
      signal,
      probeTimeoutMs,
    );
  }
  if (info.isFile()) {
    return proveActiveFileBind(
      socketPath,
      targetContainerId,
      startedAtNs,
      destination,
      hostPath,
      signal,
      probeTimeoutMs,
    );
  }
  return null;
}

async function verifyActiveBindIdentity(
  socketPath: string,
  targetContainerId: string,
  startedAtNs: bigint,
  destination: string,
  hostPath: string,
  signal: AbortSignal,
): Promise<string | null> {
  const before = await lstat(hostPath, { bigint: true });
  if (before.isSymbolicLink() || before.birthtimeNs > startedAtNs) return null;
  const live = await engineArchiveStat(socketPath, targetContainerId, destination, signal);
  const liveMtimeNs = parseIsoNanoseconds(live.mtime);
  const liveIsDir = (live.mode & 0x80000000) !== 0;
  if (
    liveMtimeNs === null ||
    live.linkTarget !== "" ||
    liveIsDir !== before.isDirectory() ||
    BigInt(live.size) !== before.size ||
    liveMtimeNs !== before.mtimeNs
  )
    return null;
  const after = await lstat(hostPath, { bigint: true });
  const stable =
    after.dev === before.dev &&
    after.ino === before.ino &&
    after.mtimeNs === before.mtimeNs &&
    after.size === before.size &&
    after.birthtimeNs === before.birthtimeNs;
  return stable ? `${before.dev}:${before.ino}` : null;
}

function resolveActiveBindIdentity(
  socketPath: string,
  activeBinding: {
    containerId: string;
    startedAtNs: bigint;
    proveLive: boolean;
    probeTimeoutMs: number;
  },
  destination: string,
  resolvedHost: string,
  signal: AbortSignal,
): Promise<string | null> {
  return activeBinding.proveLive
    ? proveActiveBindIdentity(
        socketPath,
        activeBinding.containerId,
        activeBinding.startedAtNs,
        destination,
        resolvedHost,
        signal,
        activeBinding.probeTimeoutMs,
      )
    : verifyActiveBindIdentity(
        socketPath,
        activeBinding.containerId,
        activeBinding.startedAtNs,
        destination,
        resolvedHost,
        signal,
      );
}

async function addAdoptedMountEntry(
  socketPath: string,
  entry: z.infer<typeof adoptedContainerMount>,
  activeBinding: {
    containerId: string;
    startedAtNs: bigint;
    proveLive: boolean;
    probeTimeoutMs: number;
  } | null,
  signal: AbortSignal,
  guestRoots: Set<string>,
  physicalGuestPaths: Set<string>,
): Promise<z.infer<typeof adoptedStoredMount> | null> {
  if (entry.Type === "tmpfs") {
    return {
      type: "tmpfs",
      name: null,
      source: null,
      sourceIdentity: null,
      destination: entry.Destination ?? null,
    };
  }
  if (entry.Type === "volume") {
    const ok = await verifyAdoptedNamedVolume(
      socketPath,
      entry,
      signal,
      guestRoots,
      physicalGuestPaths,
    );
    return ok
      ? {
          type: "volume",
          name: entry.Name ?? null,
          source: entry.Source ?? null,
          sourceIdentity: null,
          destination: entry.Destination ?? null,
        }
      : null;
  }
  if (entry.Type !== "bind") return null;
  const source = nativePath.parse(entry.Source);
  guestRoots.add(source);
  const stripped = stripHostMountPrefix(source);
  if (stripped) guestRoots.add(stripped);
  const directHost = await resolveExistingHostPath(source);
  const strippedHost = stripped ? await resolveExistingHostPath(stripped) : null;
  if (directHost) physicalGuestPaths.add(directHost);
  if (strippedHost) physicalGuestPaths.add(strippedHost);
  if (!activeBinding) {
    return {
      type: "bind",
      name: null,
      source,
      sourceIdentity: null,
      destination: entry.Destination ?? null,
    };
  }
  const resolvedHost = directHost ?? strippedHost;
  if (!resolvedHost || !entry.Destination?.startsWith("/")) return null;
  const identity = await resolveActiveBindIdentity(
    socketPath,
    activeBinding,
    entry.Destination,
    resolvedHost,
    signal,
  );
  if (!identity) return null;
  return {
    type: "bind",
    name: null,
    source: resolvedHost,
    sourceIdentity: identity,
    destination: entry.Destination,
  };
}

async function collectAdoptedGuestMounts(
  socketPath: string,
  activeDetails: ReadonlyMap<string, z.infer<typeof adoptedContainerDetail>>,
  rows: z.infer<typeof adoptedContainerList>,
  signal: AbortSignal,
  options: { proveLive: boolean; probeTimeoutMs?: number },
) {
  const guestRoots = new Set<string>();
  const physicalGuestPaths = new Set<string>();
  const activeContainers: Array<z.infer<typeof adoptedStoredContainer>> = [];
  const probeTimeoutMs = options.probeTimeoutMs ?? 3_000;
  for (const row of rows) {
    const detail = activeDetails.get(row.Id);
    const mounts = detail?.Mounts ?? row.Mounts;
    let activeBinding: {
      containerId: string;
      startedAtNs: bigint;
      proveLive: boolean;
      probeTimeoutMs: number;
    } | null = null;
    if (isActiveContainerState(row.State)) {
      const startedAtNs = detail ? parseIsoNanoseconds(detail.State.StartedAt) : null;
      if (!detail || startedAtNs === null) return null;
      activeBinding = {
        containerId: row.Id,
        startedAtNs,
        proveLive: options.proveLive,
        probeTimeoutMs,
      };
    }
    const storedMounts: Array<z.infer<typeof adoptedStoredMount>> = [];
    for (const entry of mounts) {
      const recorded = await addAdoptedMountEntry(
        socketPath,
        entry,
        activeBinding,
        signal,
        guestRoots,
        physicalGuestPaths,
      );
      if (!recorded) return null;
      if (activeBinding) storedMounts.push(recorded);
    }
    if (activeBinding && detail) {
      activeContainers.push({
        id: row.Id,
        state: detail.State.Status,
        startedAt: detail.State.StartedAt,
        mounts: storedMounts,
      });
    }
  }
  activeContainers.sort((a, b) => a.id.localeCompare(b.id));
  return { roots: [...guestRoots], physicalGuestPaths, activeContainers };
}

async function observeAdoptedContainers(socketPath: string, pinnedId: string, timeoutMs = 15_000) {
  const signal = AbortSignal.timeout(timeoutMs);
  const [info, pinned, rows] = await Promise.all([
    engineJson(socketPath, "/info", signal).then((value) => engineIdentity.parse(value)),
    engineJson(socketPath, `/containers/${encodeURIComponent(pinnedId)}/json`, signal).then(
      (value) => adoptedContainerDetail.parse(value),
    ),
    engineJson(socketPath, "/containers/json?all=1", signal).then((value) =>
      adoptedContainerList.parse(value),
    ),
  ]);
  const activeDetails = new Map<string, z.infer<typeof adoptedContainerDetail>>([
    [pinned.Id, pinned],
  ]);
  const otherActiveIds = rows
    .filter((row) => row.Id !== pinnedId && isActiveContainerState(row.State))
    .map(({ Id }) => Id);
  const inspectedOthers = await Promise.all(
    otherActiveIds.map((id) =>
      engineJson(socketPath, `/containers/${encodeURIComponent(id)}/json`, signal).then((value) =>
        adoptedContainerDetail.parse(value),
      ),
    ),
  );
  for (const detail of inspectedOthers) activeDetails.set(detail.Id, detail);
  const activeExposesSocket = rows.some(
    (row) =>
      isActiveContainerState(row.State) &&
      exposesEngineSocket(activeDetails.get(row.Id)?.Mounts ?? row.Mounts, socketPath),
  );
  const valid =
    pinned.Id === pinnedId &&
    pinned.State.Status === "running" &&
    pinned.HostConfig.Privileged === false &&
    pinned.HostConfig.NetworkMode !== "host" &&
    !pinned.HostConfig.NetworkMode.startsWith("container:") &&
    !exposesEngineSocket(pinned.Mounts, socketPath) &&
    !activeExposesSocket &&
    rows.some(({ Id, State }) => Id === pinnedId && State === "running");
  return valid ? { engineId: info.ID, pinned, rows, activeDetails, signal } : null;
}

function adoptedObservationSignature(observed: {
  engineId: string;
  pinned: z.infer<typeof adoptedContainerDetail>;
  rows: z.infer<typeof adoptedContainerList>;
  activeDetails: ReadonlyMap<string, z.infer<typeof adoptedContainerDetail>>;
}) {
  return {
    engineId: observed.engineId,
    pinned: {
      id: observed.pinned.Id,
      startedAt: observed.pinned.State.StartedAt,
      mounts: observed.pinned.Mounts,
    },
    active: [...observed.activeDetails.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, detail]) => ({
        id,
        status: detail.State.Status,
        startedAt: detail.State.StartedAt,
        mounts: detail.Mounts,
      })),
    rows: [...observed.rows].sort((a, b) => a.Id.localeCompare(b.Id)),
  };
}

async function verifyAdoptedPhysicalIsolation(
  protectedResources: readonly string[],
  physicalGuestPaths: ReadonlySet<string>,
): Promise<boolean> {
  const uniqueProtected = [...new Set(protectedResources)];
  const protectedTrees = await Promise.all(uniqueProtected.map(physicalAncestry));
  for (const guestPath of physicalGuestPaths) {
    const guest = await physicalAncestry(guestPath);
    if (
      protectedTrees.some(
        (tree) => tree.ancestors.has(guest.identity) || guest.ancestors.has(tree.identity),
      )
    )
      return false;
  }
  return true;
}

async function confirmAdoptedObservationStable(
  socketPath: string,
  pinnedContainerId: string,
  observed: NonNullable<Awaited<ReturnType<typeof observeAdoptedContainers>>>,
  socket: { dev: bigint; ino: bigint },
  unchanged: () => boolean,
): Promise<boolean> {
  const reobserved = await observeAdoptedContainers(socketPath, pinnedContainerId);
  if (
    !reobserved ||
    !isDeepStrictEqual(
      adoptedObservationSignature(observed),
      adoptedObservationSignature(reobserved),
    )
  )
    return false;
  const retained = await lstat(socketPath, { bigint: true });
  return socket.dev === retained.dev && socket.ino === retained.ino && unchanged();
}

/**
 * Publishes the private 0600 adopted-mount-topology.json snapshot after verifying Dev's
 * server-id inside the pinned container and recording active bind dev:ino identities.
 */
export async function publishAdoptedMountTopology(input: {
  clientConfigFile: string;
  paseoHome: string;
  serverId: string;
  socket: string;
  containerId: string;
  devServerIdPath?: string;
  probeTimeoutMs?: number;
}): Promise<z.infer<typeof adoptedTopologySchema>> {
  const uid = process.getuid?.();
  if (uid === undefined || process.env.PASEO_NETWORK_MODE)
    throw new Error("Adopted mount topology requires the native Host environment.");
  const scope = await readAdoptedNativeScope(
    { ...input, environment: "host", protectedPaths: [input.paseoHome] },
    uid,
    false,
  );
  if (!scope) throw new Error("Adopted Host installation scope could not be verified.");
  if (!(await isPrivateAdoptedDirectory(scope.root, uid)))
    throw new Error("The managed installation root is not private.");
  const socket = await lstat(input.socket, { bigint: true });
  if (!socket.isSocket()) throw new Error("The pinned Docker engine socket is unavailable.");
  const observed = await observeAdoptedContainers(input.socket, input.containerId, 60_000);
  if (!observed) throw new Error("The adopted Dev container failed security observation.");
  const collected = await collectAdoptedGuestMounts(
    input.socket,
    observed.activeDetails,
    observed.rows,
    observed.signal,
    { proveLive: true, probeTimeoutMs: input.probeTimeoutMs },
  );
  if (!collected) throw new Error("Active container mounts could not be verified.");
  const devIdPath = input.devServerIdPath ?? "/home/paseo/.paseo/server-id";
  const observedDevId = extractTarRegularFileUtf8(
    await engineArchiveBytes(input.socket, input.containerId, devIdPath, observed.signal),
  );
  if (observedDevId !== scope.devServerId)
    throw new Error("The pinned container does not match this installation's Dev server ID.");
  if ([scope.root, scope.home].some((path) => collected.roots.some((guest) => within(path, guest))))
    throw new Error("A container mount overlaps the managed installation root or Host home.");
  if (
    !(await verifyAdoptedPhysicalIsolation(
      [scope.root, scope.home, ...scope.files, input.socket],
      collected.physicalGuestPaths,
    ))
  )
    throw new Error("A container mount physically overlaps protected Host storage.");
  if (
    !(await confirmAdoptedObservationStable(
      input.socket,
      input.containerId,
      observed,
      socket,
      scope.unchanged,
    ))
  )
    throw new Error("The adopted container topology changed during publication.");
  const snapshot = adoptedTopologySchema.parse({
    version: 1,
    installationId: scope.installationId,
    hostServerId: input.serverId,
    devServerId: scope.devServerId,
    engineId: observed.engineId,
    engineSocket: input.socket,
    engineSocketIdentity: `${socket.dev}:${socket.ino}`,
    containerId: observed.pinned.Id,
    startedAt: observed.pinned.State.StartedAt,
    containers: collected.activeContainers,
  });
  writePrivateFileAtomicSync(
    join(scope.root, ADOPTED_MOUNT_TOPOLOGY_FILE),
    `${JSON.stringify(snapshot, null, 2)}\n`,
  );
  return snapshot;
}

/**
 * Verifies Host artifact-directory custody on an adopted paired Host+Dev installation against
 * its trusted private adopted-mount-topology.json snapshot and live Docker engine state.
 */
export async function verifyAdoptedContainerArtifactCustody(
  input: AdoptedContainerArtifactCustodyInput,
): Promise<boolean> {
  const uid = process.getuid?.();
  if (
    uid === undefined ||
    input.environment !== "host" ||
    process.env.PASEO_NETWORK_MODE ||
    !input.protectedPaths.length
  )
    return false;
  try {
    const scope = await readAdoptedNativeScope(input, uid, true);
    if (!scope?.stored) return false;
    const socket = await lstat(input.socket, { bigint: true });
    if (!socket.isSocket() || `${socket.dev}:${socket.ino}` !== scope.stored.engineSocketIdentity)
      return false;
    const observed = await observeAdoptedContainers(input.socket, input.containerId);
    const observedMatches =
      observed &&
      observed.engineId === scope.stored.engineId &&
      observed.pinned.State.StartedAt === scope.stored.startedAt;
    if (!observedMatches) return false;
    const collected = await collectAdoptedGuestMounts(
      input.socket,
      observed.activeDetails,
      observed.rows,
      observed.signal,
      { proveLive: false },
    );
    if (!collected || !isDeepStrictEqual(collected.activeContainers, scope.stored.containers))
      return false;
    const { roots, physicalGuestPaths } = collected;
    const allProtected = [
      scope.root,
      scope.home,
      ...scope.files,
      input.socket,
      ...input.protectedPaths,
      ...(input.physicalProtectedDirectories ?? []),
    ];
    if ([scope.root, scope.home].some((path) => roots.some((guest) => within(path, guest))))
      return false;
    if (!(await pathsArePrivate([...scope.files, input.socket, ...input.protectedPaths], roots)))
      return false;
    if (!(await verifyAdoptedPhysicalIsolation(allProtected, physicalGuestPaths))) return false;
    return await confirmAdoptedObservationStable(
      input.socket,
      input.containerId,
      observed,
      socket,
      scope.unchanged,
    );
  } catch {
    return false;
  }
}
