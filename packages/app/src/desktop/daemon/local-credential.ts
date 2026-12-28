import type { HostConnection } from "@/types/host-connection";
import { getDesktopHost } from "@/desktop/host";

function connectionListen(connection: HostConnection): string | null {
  switch (connection.type) {
    case "directTcp":
      return connection.endpoint;
    case "directSocket":
      return `unix://${connection.path}`;
    case "directPipe":
      return `pipe://${connection.path}`;
    case "remoteSsh":
    case "routed":
    case "relay":
      return null;
  }
}

function isUnsupportedDesktopOwnerCredentialError(error: unknown): boolean {
  let message = "";
  if (error instanceof Error) {
    message = error.message;
  } else if (typeof error === "string") {
    message = error;
  }
  return (
    message.includes("Unknown desktop command: desktop_owner_credential") ||
    message.includes("Unsupported desktop command: desktop_owner_credential")
  );
}

// Desktop main checks that this target matches the live desktop-managed daemon it spawned
// and returns the memory-only spawn credential (never written to disk or process.env).
// A plain browser has no bridge and an older Desktop main process does not know this command;
// both fall back cleanly to the saved host password or local credential.
export async function readDesktopManagedOwnerCredential(
  connection: HostConnection,
  invoke: (listen: string) => Promise<unknown> = async (listen) =>
    getDesktopHost()?.invoke?.("desktop_owner_credential", { listen }),
): Promise<string | undefined> {
  const listen = connectionListen(connection);
  if (!listen) return undefined;
  let credential: unknown;
  try {
    credential = await invoke(listen);
  } catch (error) {
    if (isUnsupportedDesktopOwnerCredentialError(error)) {
      return undefined;
    }
    throw error;
  }
  return typeof credential === "string" ? credential : undefined;
}

// Desktop main checks that this target matches the live desktop-managed daemon.
// A plain browser has no bridge and falls back to its saved host password.
export async function readDesktopManagedLocalCredential(
  connection: HostConnection,
  invoke: (listen: string) => Promise<unknown> = async (listen) =>
    getDesktopHost()?.invoke?.("desktop_local_credential", { listen }),
): Promise<string | undefined> {
  const listen = connectionListen(connection);
  if (!listen) return undefined;
  const credential = await invoke(listen);
  return typeof credential === "string" ? credential : undefined;
}
