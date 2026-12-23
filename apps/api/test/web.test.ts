import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildApi } from "../src/http/app.ts";
import { WEB_CSP } from "../src/http/web.ts";
import { openNet, resetClock, withApi } from "./kit.ts";

const root = mkdtempSync(join(tmpdir(), "saakshi-web-"));
mkdirSync(join(root, "assets"));
writeFileSync(
  join(root, "index.html"),
  '<!doctype html><script type="module" src="/assets/app-1.js"></script>',
);
writeFileSync(join(root, "assets", "app-1.js"), "console.log(1)");
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("web app serving (step 5.1)", () => {
  it("serves the shell with a strict CSP, hashed assets with long caching, and client routes", async () => {
    resetClock();
    const net = await openNet();
    const { app } = await withApi(net, { webRoot: root });

    const index = await app.inject({ url: "/" });
    expect(index.statusCode).toBe(200);
    expect(index.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(index.headers["content-security-policy"]).toBe(WEB_CSP);
    expect(index.headers["cache-control"]).toBe("no-cache");
    expect(WEB_CSP).not.toContain("unsafe");

    const asset = await app.inject({ url: "/assets/app-1.js" });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers["cache-control"]).toContain("immutable");

    const route = await app.inject({ url: "/members/42", headers: { accept: "text/html" } });
    expect(route.statusCode).toBe(200);
    expect(route.body).toContain("/assets/app-1.js");

    // API paths, non-HTML requests and missing assets stay JSON 404s.
    for (const [url, accept] of [
      ["/v1/nope", "text/html"],
      ["/w/regulator/nope", "text/html"],
      ["/members/42", "application/json"],
      ["/assets/missing.js", "text/html"],
    ] as const) {
      const r = await app.inject({ url, headers: { accept } });
      expect(r.statusCode, url).toBe(404);
      expect(r.headers["content-type"], url).toContain("application/problem+json");
    }
    const post = await app.inject({
      method: "POST",
      url: "/members",
      headers: { accept: "text/html" },
    });
    expect(post.statusCode).toBe(404);
  });

  it("refuses to start with a web root that was never built", async () => {
    resetClock();
    const net = await openNet();
    await expect(
      buildApi({
        sequencer: net.seq,
        staff: { findByUsername: async () => null } as never,
        network: { logId: "x", quorum: 2, witnesses: [], sequencerPublicKey: "" } as never,
        webRoot: join(root, "nope"),
      }),
    ).rejects.toThrow(/not built/);
  });
});
