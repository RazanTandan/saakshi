/**
 * Child process standing in for the deployment's external Postgres (Neon in the $0 plan): it
 * opens the four PGlite databases the history wrote and serves each over the Postgres wire
 * protocol (pglite-socket), so the co-hosted server connects with `postgres://` URLs exactly as
 * deployed and its own memory excludes the databases. Run by `live.ts`, not by hand.
 */
import type { AddressInfo } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const dirs = JSON.parse(process.argv[2] ?? "{}") as Record<string, string>;
const servers: { db: PGlite; server: PGLiteSocketServer }[] = [];
const ports: Record<string, number> = {};
for (const [name, dir] of Object.entries(dirs)) {
  const db = await PGlite.create(dir);
  const server = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1", maxConnections: 8 });
  await server.start();
  const address = (server as unknown as { server: { address(): AddressInfo } }).server.address();
  ports[name] = address.port;
  servers.push({ db, server });
}
process.send?.({ type: "ready", ports });

process.on("message", (m: { type?: string }) => {
  if (m.type === "rss") process.send?.({ type: "rss", rss: process.memoryUsage().rss });
  if (m.type === "stop") {
    void (async () => {
      for (const s of servers) {
        await s.server.stop();
        await s.db.close();
      }
      process.exit(0);
    })();
  }
});
