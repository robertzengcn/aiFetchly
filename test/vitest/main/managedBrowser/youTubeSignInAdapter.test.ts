import { describe, expect, it } from "vitest";
import { YouTubeBrowserAdapter } from "@/childprocess/managed-browser/adapters/YouTubeBrowserAdapter";

describe("YouTubeBrowserAdapter.assessAuthentication", () => {
  const adapter = new YouTubeBrowserAdapter();

  it("treats an account avatar as signed in even when a sign-in link is also present", async () => {
    const page = {
      url: (): string => "https://www.youtube.com/feed/subscriptions",
      evaluate: <T,>(script: unknown): Promise<T> => {
        const source = String(script);
        if (source.includes("#avatar-btn")) {
          return Promise.resolve({
            avatarButton: true,
            signInCta: true,
            mastheadApp: true,
          } as T);
        }
        return Promise.resolve(null as T);
      },
    };
    const assessment = await adapter.assessAuthentication(page);
    expect(assessment.state).toBe("authenticated");
  });

  it("stays signed out when only a sign-in control is present", async () => {
    const page = {
      url: (): string => "https://www.youtube.com/",
      evaluate: <T,>(script: unknown): Promise<T> => {
        const source = String(script);
        if (source.includes("#avatar-btn")) {
          return Promise.resolve({
            avatarButton: false,
            signInCta: true,
            mastheadApp: true,
          } as T);
        }
        return Promise.resolve(null as T);
      },
    };
    const assessment = await adapter.assessAuthentication(page);
    expect(assessment.state).toBe("unauthenticated");
  });
});
