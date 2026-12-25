import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError, loadNetworkConfig, parseNetworkConfig, witnessKeys } from "../src/index.ts";

const KEY = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo"; // RFC 8032 test 1 public key
const valid = {
  logId: "saakshi-demo",
  sequencerPublicKey: KEY,
  quorum: 2,
  witnesses: [
    { id: "regulator", publicKey: KEY, url: "http://localhost:4001" },
    { id: "auditor", publicKey: KEY, url: "http://localhost:4002" },
    { id: "federation", publicKey: KEY, url: "http://localhost:4003" },
  ],
  genesisHash: "ab".repeat(32),
};

describe("network config", () => {
  it("parses a valid config and decodes witness keys", () => {
    const c = parseNetworkConfig(valid);
    expect(c.quorum).toBe(2);
    expect(witnessKeys(c).get("auditor")?.length).toBe(32);
    expect(c.sequencerUrl).toBeUndefined();
    expect(
      parseNetworkConfig({ ...valid, sequencerUrl: "http://localhost:3000" }).sequencerUrl,
    ).toBe("http://localhost:3000");
  });

  it.each([
    ["extra field", { ...valid, admin: "x" }],
    ["quorum above witness count", { ...valid, quorum: 4 }],
    ["zero quorum", { ...valid, quorum: 0 }],
    ["duplicate witness ids", { ...valid, witnesses: [valid.witnesses[0], valid.witnesses[0]] }],
    ["bad key", { ...valid, sequencerPublicKey: KEY.slice(1) }],
    ["bad url", { ...valid, witnesses: [{ ...valid.witnesses[0], url: "not a url" }] }],
    ["bad genesis hash", { ...valid, genesisHash: "xyz" }],
    ["bad sequencer url", { ...valid, sequencerUrl: "nope" }],
  ])("rejects %s", (_name, value) => {
    expect(() => parseNetworkConfig(value)).toThrow(ConfigError);
  });

  it("loads from disk and reports unreadable or invalid files", () => {
    const dir = mkdtempSync(join(tmpdir(), "saakshi-config-"));
    const good = join(dir, "network.json");
    writeFileSync(good, JSON.stringify(valid));
    expect(loadNetworkConfig(good).logId).toBe("saakshi-demo");
    const bad = join(dir, "bad.json");
    writeFileSync(bad, "{not json");
    expect(() => loadNetworkConfig(bad)).toThrow(/not valid JSON/);
    expect(() => loadNetworkConfig(join(dir, "missing.json"))).toThrow(/cannot read/);
  });
});
