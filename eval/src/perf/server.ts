/**
 * Child process for the performance runs: the real co-hosted server (`start()` from the API's
 * runtime, exactly what `pnpm start` runs), listening on a free port. It reports its boot time
 * and, on request, its resident memory and CPU time, over the IPC channel. Run by `live.ts`, not by hand.
 */
import type { AddressInfo } from "node:net";
import { start } from "@saakshi/api/runtime";

const send = (m: unknown): void => {
  process.send?.(m);
};

const env = JSON.parse(process.argv[2] ?? "{}") as Record<string, string>;
const t0 = performance.now();
const running = await start(env);
const bootMs = performance.now() - t0;
await running.app.listen({ port: 0, host: "127.0.0.1" });
const port = (running.app.server.address() as AddressInfo).port;
const cpuMs = () => {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
};
send({ type: "ready", port, bootMs, rss: process.memoryUsage().rss, cpuMs: cpuMs() });

process.on("message", (m: { type?: string }) => {
  if (m.type === "rss") send({ type: "rss", rss: process.memoryUsage().rss });
  if (m.type === "cpu") send({ type: "cpu", cpuMs: cpuMs() });
  if (m.type === "stop") {
    void running.close().then(() => process.exit(0));
  }
});
