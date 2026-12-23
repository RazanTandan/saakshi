/** Writes apps/api/openapi.json (the committed contract). Run: pnpm --filter @saakshi/api openapi */
import { writeFileSync } from "node:fs";
import { openApiDocument } from "../src/http/openapi.ts";

const out = new URL("../openapi.json", import.meta.url);
writeFileSync(out, `${JSON.stringify(openApiDocument(), null, 2)}\n`);
console.warn(`wrote ${out.pathname}`);
