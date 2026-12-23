import { describe, expect, it } from "vitest";
import { PACKAGE_NAME } from "../src/index.ts";

describe("@saakshi/config smoke", () => {
  it("exports its package name", () => {
    expect(PACKAGE_NAME).toBe("@saakshi/config");
  });
});
