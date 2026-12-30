/** Step 7.5: the oversight app's pure helpers. */
import { ed25519 } from "@noble/curves/ed25519.js";
import { base64urlnopad } from "@scure/base";
import { describe, expect, it } from "vitest";
import {
  deliverVeto,
  endpoints,
  identify,
  KeyRefusedError,
  sequencerApi,
  type OversightConfig,
} from "../src/oversight/client.ts";
import { ApiError } from "../src/lib/api.ts";
import { signIntent } from "../src/lib/signer.ts";

const config = (sequencerUrl: string | null, url = "/w/auditor"): OversightConfig => ({
  logId: "saakshi-test",
  quorum: 2,
  witnesses: [
    { id: "regulator", publicKey: "x", url: "http://reg.test:4100/" },
    { id: "auditor", publicKey: "y", url },
  ],
  self: "regulator",
  sequencerUrl,
  proposalTtlSec: 604_800,
});

describe("oversight endpoints", () => {
  it("resolves co-hosted relative URLs and a same-origin sequencer against the page", () => {
    const e = endpoints(config(""), "http://coop.test:3000/w/regulator/oversight/");
    expect(e.self).toBe("http://coop.test:3000/w/regulator/");
    expect(e.witnesses).toEqual([
      { id: "regulator", url: "http://reg.test:4100" },
      { id: "auditor", url: "http://coop.test:3000/w/auditor" },
    ]);
    expect(e.sequencer).toBe("http://coop.test:3000");
  });

  it("keeps an absolute sequencer URL, and has none when unconfigured", () => {
    const page = "http://reg.test:4100/oversight/";
    expect(endpoints(config("http://seq.test:4000/"), page).sequencer).toBe("http://seq.test:4000");
    const none = endpoints(config(null), page);
    expect(none.sequencer).toBeNull();
    expect(sequencerApi(none)).toBeNull();
  });
});

describe("identify", () => {
  const secretKey = ed25519.utils.randomSecretKey();
  const publicKey = base64urlnopad.encode(ed25519.getPublicKey(secretKey));
  const reply = (info: Record<string, unknown>) => (): Promise<unknown> =>
    Promise.resolve({ keyId: "k_x", publicKey, personId: "x", orgId: "REGULATOR", ...info });

  it("accepts an active oversight key holding the recorded public key", async () => {
    await expect(
      identify(
        { keyId: "k_x", secretKey },
        "http://w/",
        reply({ role: "REGULATOR", status: "ACTIVE" }),
      ),
    ).resolves.toEqual({ keyId: "k_x", personId: "x", role: "REGULATOR", orgId: "REGULATOR" });
  });

  it.each([
    ["unknown", () => Promise.reject(new ApiError(404, {}))],
    ["revoked", reply({ role: "REGULATOR", status: "REVOKED" })],
    ["mismatch", reply({ role: "REGULATOR", status: "ACTIVE", publicKey: "A".repeat(43) })],
    ["role", reply({ role: "TELLER", status: "ACTIVE" })],
  ] as const)("refuses: %s", async (reason, fetchJson) => {
    const err = await identify({ keyId: "k_x", secretKey }, "http://w/", fetchJson).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(KeyRefusedError);
    expect((err as KeyRefusedError).reason).toBe(reason);
  });

  it("does not blame the key when the witness is busy or unreachable", async () => {
    for (const failure of [new ApiError(429, {}), new TypeError("fetch failed")]) {
      await expect(
        identify({ keyId: "k_x", secretKey }, "http://w/", () => Promise.reject(failure)),
      ).rejects.toBe(failure);
    }
  });
});

describe("deliverVeto", () => {
  it("posts the same signed entry to every witness and reports unreachable ones as null", async () => {
    const seen: string[] = [];
    const fake = ((url: string, init: RequestInit) => {
      seen.push(`${url} ${typeof init.body === "string" ? "body" : ""}`);
      if (url.includes("down")) return Promise.reject(new Error("offline"));
      return Promise.resolve(new Response(null, { status: 202 }));
    }) as typeof fetch;
    const intent = signIntent(
      { logId: "saakshi-test", keyId: "k_x", secretKey: ed25519.utils.randomSecretKey() },
      "VETO",
      { proposalSeq: 3, reasonCode: "SUSPICIOUS" },
    );
    const d = await deliverVeto(
      intent,
      {
        self: "http://a/",
        witnesses: [
          { id: "a", url: "http://a" },
          { id: "b", url: "http://down" },
        ],
        sequencer: null,
      },
      fake,
    );
    expect(d.witnesses).toEqual({ a: 202, b: null });
    expect(seen).toEqual(["http://a/v1/vetoes body", "http://down/v1/vetoes body"]);
  });
});
