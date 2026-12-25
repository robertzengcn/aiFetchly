import { describe, expect, it } from "vitest";
import { resolveRuntimeIsDevelopment } from "@/main-process/startup/RuntimeMode";

describe("RuntimeMode", () => {
  it("treats packaged launches as production even when NODE_ENV is unset", () => {
    expect(
      resolveRuntimeIsDevelopment({
        isPackaged: true,
        nodeEnv: undefined,
      })
    ).toBe(false);
  });

  it("treats packaged launches as production even when NODE_ENV is development", () => {
    expect(
      resolveRuntimeIsDevelopment({
        isPackaged: true,
        nodeEnv: "development",
      })
    ).toBe(false);
  });

  it("keeps unpackaged launches in development unless NODE_ENV is production", () => {
    expect(
      resolveRuntimeIsDevelopment({
        isPackaged: false,
        nodeEnv: undefined,
      })
    ).toBe(true);
    expect(
      resolveRuntimeIsDevelopment({
        isPackaged: false,
        nodeEnv: "development",
      })
    ).toBe(true);
    expect(
      resolveRuntimeIsDevelopment({
        isPackaged: false,
        nodeEnv: "production",
      })
    ).toBe(false);
  });
});
