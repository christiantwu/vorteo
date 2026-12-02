#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const rootArg =
  process.argv[2] ?? path.join(process.env.HOME ?? "", ".local", "share", "vorteo-host");
const installRoot = path.resolve(rootArg);
const coordinator = JSON.parse(readFileSync(path.join(installRoot, "coordinator.json"), "utf8"));
const paseoHome = path.join(installRoot, "state", "host");
const serverId = readFileSync(path.join(paseoHome, "server-id"), "utf8").trim();
const gate = coordinator?.container?.factoryGate;
if (!gate?.socket || !gate?.container) {
  throw new Error("coordinator.json does not pin an adopted container.factoryGate configuration.");
}

const modulePath = path.join(
  here,
  "..",
  "packages",
  "server",
  "dist",
  "server",
  "server",
  "execution-installation",
  "managed-mount-topology.js",
);
const { ADOPTED_MOUNT_TOPOLOGY_FILE, publishAdoptedMountTopology } = await import(
  pathToFileURL(modulePath).href
);
const snapshot = await publishAdoptedMountTopology({
  clientConfigFile: path.join(installRoot, "host-agent.json"),
  paseoHome,
  serverId,
  socket: gate.socket,
  containerId: gate.container,
});
console.log(
  JSON.stringify(
    {
      file: path.join(installRoot, ADOPTED_MOUNT_TOPOLOGY_FILE),
      engineId: snapshot.engineId,
      containerId: snapshot.containerId,
      activeContainers: snapshot.containers.length,
    },
    null,
    2,
  ),
);
