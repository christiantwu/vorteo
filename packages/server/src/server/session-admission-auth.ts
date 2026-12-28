import { compare } from "bcryptjs";
import type { WSHelloMessage } from "@getpaseo/protocol/messages";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import { matchesLocalCredential } from "./local-credential.js";
import type { SessionAdmission } from "./websocket-server.js";
import type { ServicePrincipalStore } from "./authorization/service-principals.js";

export type AdmissionFailure = "password_required" | "incorrect_password";

type AdmissionResolution = { admission: SessionAdmission } | { rejection: AdmissionFailure };

export async function resolveSessionAdmission(input: {
  credential: WSHelloMessage["auth"];
  passwordHash: string | undefined;
  localCredential: string | null;
  desktopCredential?: string | null;
  directLocal?: boolean;
  servicePrincipals?: Pick<ServicePrincipalStore, "authenticate"> | null;
}): Promise<AdmissionResolution> {
  const { credential, passwordHash, localCredential, desktopCredential, directLocal } = input;
  // A service credential admits only its principal, even on a daemon without a
  // password, so a scoped client never silently runs as owner.
  if (credential?.kind === "serviceCredential") {
    const admission = (await input.servicePrincipals?.authenticate(credential.token)) ?? null;
    return admission
      ? {
          admission: {
            principalId: admission.principalId,
            permissions: admission.permissions,
            agentGrants: admission.grants,
            principalLabel: admission.label,
            expiresAt: admission.expiresAt,
            credential: "service",
          },
        }
      : { rejection: "incorrect_password" };
  }
  // A desktop-managed spawn credential is validated even on a passwordless daemon so the
  // desktop app receives the stronger "desktop" credential instead of "open", and is strictly
  // restricted to direct local connections.
  if (credential?.kind === "desktopCredential") {
    if (
      directLocal === true &&
      desktopCredential &&
      matchesLocalCredential(desktopCredential, credential.token)
    ) {
      return {
        admission: { principalId: "owner", permissions: OWNER_PERMISSIONS, credential: "desktop" },
      };
    }
    return { rejection: "incorrect_password" };
  }
  if (!passwordHash) {
    // Even on a passwordless daemon, a client presenting an on-disk local credential stays
    // classified as "local" rather than "open" so disk credentials never gain owner-app graph access.
    return {
      admission: {
        principalId: "owner",
        permissions: OWNER_PERMISSIONS,
        credential: credential?.kind === "localCredential" ? "local" : "open",
      },
    };
  }
  if (!credential) {
    return { rejection: "password_required" };
  }
  if (credential.kind === "localCredential") {
    if (localCredential && matchesLocalCredential(localCredential, credential.token)) {
      return {
        admission: { principalId: "owner", permissions: OWNER_PERMISSIONS, credential: "local" },
      };
    }
    return { rejection: "incorrect_password" };
  }
  return (await compare(credential.password, passwordHash))
    ? {
        admission: { principalId: "owner", permissions: OWNER_PERMISSIONS, credential: "password" },
      }
    : { rejection: "incorrect_password" };
}
