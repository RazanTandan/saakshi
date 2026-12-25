/** Step 6.3: what the member portal needs from a witness: its page, its keys, open reads. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterAll, describe, expect, it } from "vitest";
import { buildWitnessApp } from "../src/app.ts";
import { witnessPlugin } from "../src/plugin.ts";
import { portalCsp } from "../src/portal.ts";
import { network as networkOf, openWitness, TestSequencer } from "./kit.ts";

const network = networkOf();

const root = mkdtempSync(join(tmpdir(), "saakshi-portal-"));
mkdirSync(join(root, "assets"));
writeFileSync(join(root, "portal.html"), "<!doctype html><title>portal</title>");
writeFileSync(join(root, "assets", "portal-abc.js"), "console.log(1)");
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("witness support for the member portal (step 6.3)", () => {
  it("publishes the network keys it runs with, and the policy's proposal lifetime", async () => {
    const { witness } = await openWitness("regulator");
    const app = await buildWitnessApp(witness);
    const before = (await app.inject({ url: "/v1/network" })).json<Record<string, unknown>>();
    expect(before).toMatchObject({
      logId: network.logId,
      sequencerPublicKey: network.sequencerPublicKey,
      quorum: network.quorum,
      self: "regulator",
      proposalTtlSec: null, // no GENESIS yet
    });
    expect(before["witnesses"]).toEqual(
      network.witnesses.map((w) => ({ id: w.id, publicKey: w.publicKey, url: w.url })),
    );
    await witness.submit(new TestSequencer().checkpoint());
    const after = (await app.inject({ url: "/v1/network" })).json<Record<string, unknown>>();
    expect(after["proposalTtlSec"]).toBe(604_800);
  });

  it("lets any origin read, but not write", async () => {
    const { witness } = await openWitness("auditor");
    const app = await buildWitnessApp(witness);
    const read = await app.inject({ url: "/v1/state", headers: { origin: "https://elsewhere" } });
    expect(read.headers["access-control-allow-origin"]).toBe("*");
    const write = await app.inject({ method: "POST", url: "/v1/checkpoints", payload: {} });
    expect(write.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("serves the portal page with a CSP limited to the witnesses, and its assets", async () => {
    const { witness } = await openWitness("regulator");
    const app = await buildWitnessApp(witness, false, { portalRoot: root });
    const page = await app.inject({ url: "/portal/" });
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-type"]).toContain("text/html");
    expect(page.headers["cache-control"]).toBe("no-cache");
    expect(page.headers["content-security-policy"]).toBe(
      portalCsp(network.witnesses.map((w) => w.url)),
    );
    expect(page.headers["permissions-policy"]).toContain("camera=(self)");
    const redirect = await app.inject({ url: "/portal" });
    expect(redirect.statusCode).toBe(302);
    expect(redirect.headers.location).toBe("/portal/");
    const asset = await app.inject({ url: "/portal/assets/portal-abc.js" });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers["cache-control"]).toContain("immutable");
  });

  it("co-hosted: relative witness URLs under a prefix, and no other origins in the CSP", async () => {
    const { witness } = await openWitness("regulator");
    const app = Fastify();
    const publicUrls = Object.fromEntries(network.witnesses.map((w) => [w.id, `/w/${w.id}`]));
    await app.register(witnessPlugin, {
      witness,
      prefix: "/w/regulator",
      publicUrls,
      portalRoot: root,
    });
    const cfg = (await app.inject({ url: "/w/regulator/v1/network" })).json<{
      witnesses: { url: string }[];
    }>();
    expect(cfg.witnesses.map((w) => w.url)).toEqual(network.witnesses.map((w) => `/w/${w.id}`));
    const page = await app.inject({ url: "/w/regulator/portal/" });
    expect(page.headers["content-security-policy"]).toContain("connect-src 'self';");
    expect((await app.inject({ url: "/w/regulator/portal" })).headers.location).toBe(
      "/w/regulator/portal/",
    );
  });

  it("names every witness origin in connect-src, once each", () => {
    expect(
      portalCsp(["http://a.test:4100", "http://a.test:4100/x", "https://b.test", "/w/c"]),
    ).toContain("connect-src 'self' http://a.test:4100 https://b.test;");
  });

  it("refuses to start without a built portal", async () => {
    const { witness } = await openWitness("regulator");
    await expect(
      buildWitnessApp(witness, false, { portalRoot: join(root, "nope") }),
    ).rejects.toThrow(/member portal not built/);
  });
});
