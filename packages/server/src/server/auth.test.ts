import { describe, expect, test } from "vitest";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import {
  extractHttpBearerToken,
  extractWsBearerProtocol,
  extractWsBearerToken,
  hashDaemonPassword,
  isAgentMcpRequestAuthorized,
  isBearerTokenValidAsync,
  shouldBypassBearerAuth,
} from "./auth.js";
import { resolveSessionAdmission } from "./session-admission-auth.js";
import {
  deleteLocalCredential,
  generateDesktopCredential,
  readDesktopCredentialFromStdin,
  readLocalCredentialForTarget,
  writeLocalCredential,
} from "./local-credential.js";
import { extractSocketRequestMetadata, isDirectLocalPeer } from "./websocket-server.js";

const CORRECT_PASSWORD_HASH = "$2b$12$OLxyuuP9uLK30Uzc4wQX0O6liuU/Q1t5P2b0Ebf36mULvpVK3DRZW";

describe("daemon bearer validator", () => {
  test("allows any token when no password is configured", async () => {
    expect(await isBearerTokenValidAsync({ password: undefined, token: null })).toBe(true);
    expect(await isBearerTokenValidAsync({ password: undefined, token: "anything" })).toBe(true);
  });

  test("accepts the plaintext token against the bcrypt hash and rejects missing or wrong tokens", async () => {
    expect(
      await isBearerTokenValidAsync({ password: CORRECT_PASSWORD_HASH, token: "correct-password" }),
    ).toBe(true);
    expect(await isBearerTokenValidAsync({ password: CORRECT_PASSWORD_HASH, token: null })).toBe(
      false,
    );
    expect(await isBearerTokenValidAsync({ password: CORRECT_PASSWORD_HASH, token: "wrong" })).toBe(
      false,
    );
  });

  test("hashes a password into a bcrypt value", async () => {
    const hash = hashDaemonPassword("correct-password");

    expect(hash).toMatch(/^\$2[aby]\$12\$/);
    expect(await isBearerTokenValidAsync({ password: hash, token: "correct-password" })).toBe(true);
  });

  test("extracts HTTP bearer tokens", () => {
    expect(extractHttpBearerToken("Bearer secret")).toBe("secret");
    expect(extractHttpBearerToken("Basic secret")).toBeNull();
    expect(extractHttpBearerToken(undefined)).toBeNull();
  });

  test("extracts WebSocket paseo bearer subprotocol tokens", () => {
    const protocol = extractWsBearerProtocol("chat, paseo.bearer.secret.with.dots");

    expect(protocol).toBe("paseo.bearer.secret.with.dots");
    expect(extractWsBearerToken(protocol)).toBe("secret.with.dots");
    expect(extractWsBearerToken("paseo.other.secret")).toBeNull();
  });

  test("bypasses bearer auth for preflight, liveness, and capability-token routes", () => {
    // Preflight is always bypassed regardless of path.
    expect(shouldBypassBearerAuth("OPTIONS", "/api/status")).toBe(true);
    // Unauthenticated liveness probe.
    expect(shouldBypassBearerAuth("GET", "/api/health")).toBe(true);
    // Guarded by its own single-use download token, not the daemon password.
    expect(shouldBypassBearerAuth("GET", "/api/files/download")).toBe(true);
    // Guarded by its own per-daemon-run capability token (see
    // isAgentMcpRequestAuthorized), not the daemon password.
    expect(shouldBypassBearerAuth("POST", "/mcp/agents")).toBe(true);
    // Everything else stays behind the daemon password.
    expect(shouldBypassBearerAuth("GET", "/api/status")).toBe(false);
    expect(shouldBypassBearerAuth("POST", "/api/files/upload")).toBe(false);
  });
});

describe("agent MCP request authorizer", () => {
  const CAPABILITY_TOKEN = "cap-token-abc123";

  test("allows any request when no daemon password is configured", async () => {
    expect(
      await isAgentMcpRequestAuthorized({
        password: undefined,
        capabilityToken: CAPABILITY_TOKEN,
        authorizationHeader: undefined,
      }),
    ).toBe(true);
  });

  test("accepts the injected capability token", async () => {
    expect(
      await isAgentMcpRequestAuthorized({
        password: CORRECT_PASSWORD_HASH,
        capabilityToken: CAPABILITY_TOKEN,
        authorizationHeader: `Bearer ${CAPABILITY_TOKEN}`,
      }),
    ).toBe(true);
  });

  test("still accepts a valid daemon-password bearer", async () => {
    expect(
      await isAgentMcpRequestAuthorized({
        password: CORRECT_PASSWORD_HASH,
        capabilityToken: CAPABILITY_TOKEN,
        authorizationHeader: "Bearer correct-password",
      }),
    ).toBe(true);
  });

  test("accepts the durable session host's token alongside the daemon's own", async () => {
    expect(
      await isAgentMcpRequestAuthorized({
        password: CORRECT_PASSWORD_HASH,
        capabilityToken: CAPABILITY_TOKEN,
        additionalCapabilityTokens: ["host-token-xyz"],
        authorizationHeader: "Bearer host-token-xyz",
      }),
    ).toBe(true);
    expect(
      await isAgentMcpRequestAuthorized({
        password: CORRECT_PASSWORD_HASH,
        capabilityToken: CAPABILITY_TOKEN,
        additionalCapabilityTokens: ["host-token-xyz"],
        authorizationHeader: "Bearer host-token-xy",
      }),
    ).toBe(false);
  });

  test("rejects requests presenting neither the token nor a valid password", async () => {
    expect(
      await isAgentMcpRequestAuthorized({
        password: CORRECT_PASSWORD_HASH,
        capabilityToken: CAPABILITY_TOKEN,
        authorizationHeader: undefined,
      }),
    ).toBe(false);
    expect(
      await isAgentMcpRequestAuthorized({
        password: CORRECT_PASSWORD_HASH,
        capabilityToken: CAPABILITY_TOKEN,
        authorizationHeader: "Bearer wrong-token",
      }),
    ).toBe(false);
  });
});

describe("hello admission", () => {
  test("admits a stale local credential when no password is configured, classified as local", async () => {
    expect(
      await resolveSessionAdmission({
        credential: { kind: "localCredential", token: "stale" },
        passwordHash: undefined,
        localCredential: "current",
      }),
    ).toMatchObject({ admission: { principalId: "owner", credential: "local" } });
    // An unauthenticated direct-local browser still classifies as "open".
    expect(
      await resolveSessionAdmission({
        credential: undefined,
        passwordHash: undefined,
        localCredential: "current",
      }),
    ).toMatchObject({ admission: { principalId: "owner", credential: "open" } });
  });
  test("accepts a password and current local credential, but rejects old and wrong credentials", async () => {
    const home = await mkdtemp(join(tmpdir(), "paseo-local-auth-"));
    try {
      const first = await writeLocalCredential(home);
      const second = await writeLocalCredential(home);
      const input = {
        passwordHash: CORRECT_PASSWORD_HASH,
        localCredential: second,
      };
      expect(
        await resolveSessionAdmission({
          ...input,
          credential: { kind: "password", password: "correct-password" },
        }),
        // Only a password proves the owner's app; preview restart relies on the label.
      ).toMatchObject({ admission: { principalId: "owner", credential: "password" } });
      expect(
        await resolveSessionAdmission({
          ...input,
          credential: { kind: "localCredential", token: second },
        }),
      ).toMatchObject({ admission: { principalId: "owner", credential: "local" } });
      expect(
        await resolveSessionAdmission({
          ...input,
          credential: { kind: "localCredential", token: first },
        }),
      ).toEqual({ rejection: "incorrect_password" });
      expect(
        await resolveSessionAdmission({
          ...input,
          credential: { kind: "password", password: "wrong" },
        }),
      ).toEqual({ rejection: "incorrect_password" });
      expect(await resolveSessionAdmission({ ...input, credential: undefined })).toEqual({
        rejection: "password_required",
      });
    } finally {
      await deleteLocalCredential(home);
      await rm(home, { recursive: true, force: true });
    }
  });

  test("writes a private rotating credential and reads it only for the matching target", async () => {
    const home = await mkdtemp(join(tmpdir(), "paseo-local-file-"));
    try {
      await writeFile(join(home, "paseo.pid"), JSON.stringify({ listen: "127.0.0.1:6767" }));
      const first = await writeLocalCredential(home);
      if (process.platform !== "win32") {
        expect((await stat(join(home, "local-credential"))).mode & 0o777).toBe(0o600);
      }
      expect(readLocalCredentialForTarget(home, "tcp://localhost:6767")).toBe(first);
      expect(readLocalCredentialForTarget(home, "tcp://remote.example:6767")).toBeNull();
      const second = await writeLocalCredential(home);
      expect(second).not.toBe(first);
      expect((await readFile(join(home, "local-credential"), "utf8")).trim()).toBe(second);
      await deleteLocalCredential(home);
      expect(readLocalCredentialForTarget(home, "localhost:6767")).toBeNull();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test("admits desktopCredential only over direct local connections and validates even without a password", async () => {
    const desktopToken = generateDesktopCredential();
    const localToken = generateDesktopCredential();

    // Direct local connection on passworded daemon -> admitted as "desktop".
    expect(
      await resolveSessionAdmission({
        credential: { kind: "desktopCredential", token: desktopToken },
        passwordHash: CORRECT_PASSWORD_HASH,
        localCredential: localToken,
        desktopCredential: desktopToken,
        directLocal: true,
      }),
    ).toMatchObject({ admission: { principalId: "owner", credential: "desktop" } });

    // Direct local connection on passwordless daemon -> still promoted to "desktop".
    expect(
      await resolveSessionAdmission({
        credential: { kind: "desktopCredential", token: desktopToken },
        passwordHash: undefined,
        localCredential: localToken,
        desktopCredential: desktopToken,
        directLocal: true,
      }),
    ).toMatchObject({ admission: { principalId: "owner", credential: "desktop" } });

    // Refused over non-local / proxied / relay connections even with the exact token.
    expect(
      await resolveSessionAdmission({
        credential: { kind: "desktopCredential", token: desktopToken },
        passwordHash: CORRECT_PASSWORD_HASH,
        localCredential: localToken,
        desktopCredential: desktopToken,
        directLocal: false,
      }),
    ).toEqual({ rejection: "incorrect_password" });

    // On-disk localCredential cannot impersonate desktopCredential.
    expect(
      await resolveSessionAdmission({
        credential: { kind: "desktopCredential", token: localToken },
        passwordHash: CORRECT_PASSWORD_HASH,
        localCredential: localToken,
        desktopCredential: desktopToken,
        directLocal: true,
      }),
    ).toEqual({ rejection: "incorrect_password" });

    // Refused when daemon has no desktopCredential configured.
    expect(
      await resolveSessionAdmission({
        credential: { kind: "desktopCredential", token: desktopToken },
        passwordHash: undefined,
        localCredential: localToken,
        desktopCredential: null,
        directLocal: true,
      }),
    ).toEqual({ rejection: "incorrect_password" });
  });

  test("readDesktopCredentialFromStdin reads a single piped token only when desktopManaged", async () => {
    const token = generateDesktopCredential();
    const validStream = new PassThrough();
    validStream.end(`${token}\nextra-ignored\n`);
    expect(await readDesktopCredentialFromStdin({ desktopManaged: true, stdin: validStream })).toBe(
      token,
    );

    const unmanaged = new PassThrough();
    unmanaged.end(`${token}\n`);
    expect(await readDesktopCredentialFromStdin({ desktopManaged: false, stdin: unmanaged })).toBe(
      null,
    );

    const bad = new PassThrough();
    bad.end("not-a-valid-token\n");
    expect(await readDesktopCredentialFromStdin({ desktopManaged: true, stdin: bad })).toBeNull();

    const empty = new PassThrough();
    empty.end();
    expect(await readDesktopCredentialFromStdin({ desktopManaged: true, stdin: empty })).toBeNull();
  });

  test("isDirectLocalPeer admits direct loopback and local IPC while rejecting proxies, LAN, and relay", () => {
    const directLoopback = extractSocketRequestMetadata({
      headers: { host: "localhost:6767" },
      socket: { remoteAddress: "127.0.0.1" },
    });
    expect(isDirectLocalPeer(directLoopback, undefined)).toBe(true);

    const directIpv6 = extractSocketRequestMetadata({
      headers: { host: "[::1]:6767" },
      socket: { remoteAddress: "::1" },
    });
    expect(isDirectLocalPeer(directIpv6, undefined)).toBe(true);

    const directUnix = extractSocketRequestMetadata({
      headers: { host: "localhost" },
      socket: { server: { address: () => "/tmp/vorteo-daemon.sock" } },
    });
    expect(isDirectLocalPeer(directUnix, undefined)).toBe(true);

    // Incomplete metadata without affirmative local IPC proof or remoteAddress -> refused.
    expect(
      isDirectLocalPeer(
        extractSocketRequestMetadata({
          headers: { host: "localhost" },
          socket: {},
        }),
        undefined,
      ),
    ).toBe(false);
    expect(isDirectLocalPeer(extractSocketRequestMetadata({ headers: {} }), undefined)).toBe(false);

    // Loopback TCP missing a Host header -> refused (requires affirmative loopback Host).
    expect(
      isDirectLocalPeer(
        extractSocketRequestMetadata({
          headers: {},
          socket: { remoteAddress: "127.0.0.1" },
        }),
        undefined,
      ),
    ).toBe(false);

    // Local IPC with a non-loopback Host header -> refused.
    expect(
      isDirectLocalPeer(
        extractSocketRequestMetadata({
          headers: { host: "myhost.ts.net" },
          socket: { server: { address: () => "/tmp/vorteo-daemon.sock" } },
        }),
        undefined,
      ),
    ).toBe(false);

    // Relay / external metadata -> refused even with loopback request.
    expect(isDirectLocalPeer(directLoopback, { transport: "relay" })).toBe(false);

    // Missing HTTP request (plugin / host-link internal adapter) -> refused.
    expect(isDirectLocalPeer(extractSocketRequestMetadata(undefined), undefined)).toBe(false);

    // Non-loopback IP -> refused.
    expect(
      isDirectLocalPeer(
        extractSocketRequestMetadata({
          headers: { host: "localhost:6767" },
          socket: { remoteAddress: "100.64.0.12" },
        }),
        undefined,
      ),
    ).toBe(false);

    // Reverse proxy headers on loopback -> refused (Tailscale Serve / nginx / Cloudflare).
    for (const header of [
      "x-forwarded-for",
      "X-Forwarded-Host",
      "x-real-ip",
      "forwarded",
      "cf-connecting-ip",
      "tailscale-user-login",
    ]) {
      expect(
        isDirectLocalPeer(
          extractSocketRequestMetadata({
            headers: { host: "localhost:6767", [header]: "203.0.113.9" },
            socket: { remoteAddress: "127.0.0.1" },
          }),
          undefined,
        ),
        header,
      ).toBe(false);
    }

    // Non-loopback Host header on loopback TCP -> refused (reverse proxy without X-Forwarded-*),
    // including domains/invalid addresses that merely start with "127.".
    for (const badHost of [
      "myhost.ts.net",
      "127.evil.com",
      "127.0.0.1.nip.io",
      "127.0.0.256",
      "[::ffff:127.evil.com]",
      "[::ffff:127.0.0.256]",
      ".localhost",
      "foo..localhost",
    ]) {
      expect(
        isDirectLocalPeer(
          extractSocketRequestMetadata({
            headers: { host: badHost },
            socket: { remoteAddress: "127.0.0.1" },
          }),
          undefined,
        ),
        badHost,
      ).toBe(false);
    }

    // Valid loopback IPv4 and IPv6-mapped IPv4 Host headers on loopback TCP -> allowed.
    for (const goodHost of [
      "127.0.0.1:6767",
      "127.0.1.1:6767",
      "[::1]:6767",
      "[::ffff:127.0.0.1]:6767",
      "sub.localhost:6767",
    ]) {
      expect(
        isDirectLocalPeer(
          extractSocketRequestMetadata({
            headers: { host: goodHost },
            socket: { remoteAddress: "127.0.0.1" },
          }),
          undefined,
        ),
        goodHost,
      ).toBe(true);
    }
  });
});
