import { describe, expect, it } from "vitest";
import * as fs from "fs";
import * as path from "path";

describe("RuntimeModeGuard", () => {
  it("resolves packaged background runtime mode from app.isPackaged", () => {
    const backgroundPath = path.resolve(
      __dirname,
      "../../../../src/background.ts"
    );
    const source = fs.readFileSync(backgroundPath, "utf8");
    expect(source).toContain("resolveRuntimeIsDevelopment");
    expect(source).toContain("isPackaged: app.isPackaged");
    expect(source).not.toMatch(
      /const isDevelopment = process\.env\.NODE_ENV !== ["']production["']/
    );
  });
});
