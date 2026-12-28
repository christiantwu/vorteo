import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { chmod, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  normalizeLoopbackToLocalhost,
  parseConnectionUri,
} from "@getpaseo/protocol/daemon-endpoints";

const FILE_NAME = "local-credential";
const CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_STDIN_CREDENTIAL_BYTES = 128;
const DEFAULT_STDIN_CREDENTIAL_TIMEOUT_MS = 500;

export function generateDesktopCredential(): string {
  return randomBytes(32).toString("base64url");
}

export function isValidLocalCredentialToken(token: string): boolean {
  return CREDENTIAL_PATTERN.test(token);
}

export async function writeLocalCredential(home: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const temporary = join(home, `${FILE_NAME}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, `${token}\n`, { mode: 0o600, flag: "wx" });
    await chmod(temporary, 0o600);
    await rename(temporary, join(home, FILE_NAME));
    return token;
  } finally {
    await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}

export async function deleteLocalCredential(home: string): Promise<void> {
  await unlink(join(home, FILE_NAME)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

export function readLocalCredential(home: string): string | null {
  try {
    const token = readFileSync(join(home, FILE_NAME), "utf8").trim();
    return isValidLocalCredentialToken(token) ? token : null;
  } catch {
    return null;
  }
}

/**
 * Reads a single-line memory-only credential piped over stdin by Desktop main (or the desktop
 * supervisor) when starting a desktop-managed daemon. Returns null immediately if not desktop
 * managed, if stdin is a TTY or empty, or if no valid token arrives within the short timeout.
 */
export async function readDesktopCredentialFromStdin(input?: {
  desktopManaged?: boolean;
  stdin?: NodeJS.ReadableStream & { isTTY?: boolean; readableEnded?: boolean };
  timeoutMs?: number;
}): Promise<string | null> {
  if (!input?.desktopManaged) return null;
  const stdin = input.stdin ?? process.stdin;
  if (!stdin || stdin.isTTY || stdin.readableEnded) return null;
  const timeoutMs = input.timeoutMs ?? DEFAULT_STDIN_CREDENTIAL_TIMEOUT_MS;
  let resolve!: (value: string | null) => void;
  const promise = new Promise<string | null>((done) => {
    resolve = done;
  });
  let buffer = "";
  let settled = false;
  const finish = (raw: string | null) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    stdin.off("data", onData);
    stdin.off("end", onEnd);
    stdin.off("close", onEnd);
    stdin.off("error", onError);
    stdin.pause();
    const firstLine = raw?.split(/\r?\n/, 1)[0]?.trim() ?? "";
    resolve(isValidLocalCredentialToken(firstLine) ? firstLine : null);
  };
  const onData = (chunk: Buffer | string) => {
    buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    if (buffer.includes("\n") || buffer.length >= MAX_STDIN_CREDENTIAL_BYTES) {
      finish(buffer);
    }
  };
  const onEnd = () => finish(buffer);
  const onError = () => finish(null);
  const timer = setTimeout(() => finish(null), timeoutMs);
  timer.unref?.();
  stdin.on("data", onData);
  stdin.on("end", onEnd);
  stdin.on("close", onEnd);
  stdin.on("error", onError);
  stdin.resume();
  return promise;
}

export function matchesLocalCredential(expected: string, candidate: string): boolean {
  const actual = Buffer.from(candidate);
  const reference = Buffer.from(expected);
  return actual.length === reference.length && timingSafeEqual(actual, reference);
}

function normalizeTarget(target: string): string | null {
  try {
    const trimmed = target.trim();
    if (trimmed.startsWith("tcp://")) {
      const parsed = parseConnectionUri(trimmed);
      const endpoint = parsed.isIpv6
        ? `[${parsed.host}]:${parsed.port}`
        : `${parsed.host}:${parsed.port}`;
      return normalizeLoopbackToLocalhost(endpoint);
    }
    if (trimmed.startsWith("unix://") || trimmed.startsWith("pipe://")) return trimmed;
    if (trimmed.startsWith("/")) return `unix://${trimmed}`;
    if (trimmed.startsWith("\\\\.\\pipe\\")) return `pipe://${trimmed}`;
    if (/^\d+$/.test(trimmed)) return `localhost:${trimmed}`;
    return normalizeLoopbackToLocalhost(trimmed);
  } catch {
    return null;
  }
}

export function matchesListenTarget(listen: string, target: string): boolean {
  const selected = normalizeTarget(target);
  const listening = normalizeTarget(listen);
  return Boolean(selected && listening && selected === listening);
}

export function readLocalCredentialForTarget(home: string, target: string): string | null {
  try {
    const lock = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8")) as {
      listen?: unknown;
    };
    if (typeof lock.listen !== "string") return null;
    if (!matchesListenTarget(lock.listen, target)) return null;
    return readLocalCredential(home);
  } catch {
    return null;
  }
}
