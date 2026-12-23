import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DOCUMENTED_ROUTES, openApiDocument } from "../src/http/openapi.ts";
import { DrizzleMembersStore } from "../src/members-store.ts";
import { openNet, resetClock, withApi } from "./kit.ts";

describe("OpenAPI (step 4.7)", () => {
  it("documents exactly the routes the API serves", async () => {
    resetClock();
    const net = await openNet();
    const { app } = await withApi(net, {
      members: new DrizzleMembersStore(net.db.db),
      pii: { encKey: new Uint8Array(32), hmacKey: new Uint8Array(32) },
    });
    const served = app.routeList
      .filter((r) => r.method !== "HEAD" && r.method !== "OPTIONS" && !r.url.startsWith("/docs"))
      .map((r) => `${r.method} ${r.url}`)
      .sort();
    const documented = DOCUMENTED_ROUTES.map((r) => `${r.method} ${r.url}`).sort();
    expect(served).toEqual(documented);
  });

  it("matches the committed openapi.json (regenerate with `pnpm --filter @saakshi/api openapi`)", () => {
    const committed: unknown = JSON.parse(
      readFileSync(new URL("../openapi.json", import.meta.url), "utf8"),
    );
    expect(openApiDocument()).toEqual(committed);
  });

  it("serves the document and the Swagger UI with its own CSP", async () => {
    resetClock();
    const { app } = await withApi(await openNet());
    const doc = await app.inject({ url: "/v1/openapi.json" });
    expect(doc.json()).toMatchObject({
      openapi: "3.1.0",
      info: { title: "Saakshi sequencer API" },
    });
    const ui = await app.inject({ url: "/docs/" });
    expect(ui.statusCode).toBe(200);
    expect(ui.headers["content-type"]).toMatch(/text\/html/);
    expect(String(ui.headers["content-security-policy"])).not.toContain("default-src 'none'");
    expect((await app.inject({ url: "/docs/json" })).json()).toEqual(doc.json());
  });

  it("describes request bodies from the zod schemas", () => {
    const doc = openApiDocument() as {
      paths: Record<
        string,
        Record<
          string,
          { requestBody?: { content: Record<string, { schema: { required?: string[] } }> } }
        >
      >;
    };
    const login =
      doc.paths["/v1/auth/login"]?.["post"]?.requestBody?.content["application/json"]?.schema;
    expect(login?.required).toEqual(["username", "password"]);
    const member =
      doc.paths["/v1/members"]?.["post"]?.requestBody?.content["application/json"]?.schema;
    expect(member?.required).toEqual(["fullName", "nid", "kyc"]);
  });
});
