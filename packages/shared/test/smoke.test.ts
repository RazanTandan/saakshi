import { describe, expect, it } from "vitest";
import { PACKAGE_NAME } from "../src/index.ts";

describe("@saakshi/shared smoke", () => {
  it("exports its package name", () => {
    expect(PACKAGE_NAME).toBe("@saakshi/shared");
  });
});
