import { describe, expect, it } from "vitest";
import { pageIsLoginWall, recordIsLoginWall, urlIsLoginWall } from "@/service/browserLogin/loginWall";

describe("login wall detection", () => {
  it("treats a dedicated login or signup path as a login wall", () => {
    expect(urlIsLoginWall("https://example.test/login")).toBe(true);
    expect(urlIsLoginWall("https://example.test/account/sign-in")).toBe(true);
    expect(urlIsLoginWall("https://example.test/register")).toBe(true);
    expect(urlIsLoginWall("https://accounts.google.com/v3/signin/identifier")).toBe(true);
  });

  it("does not treat a signed-in page as a login wall", () => {
    expect(urlIsLoginWall("https://example.test/feed")).toBe(false);
    expect(urlIsLoginWall("https://example.test/author/jane")).toBe(false);
    expect(urlIsLoginWall("https://example.test/account/sessions")).toBe(false);
    expect(urlIsLoginWall("https://www.youtube.com/feed/subscriptions")).toBe(false);
  });

  it("reads a login wall from an untyped observation record", () => {
    expect(recordIsLoginWall(null)).toBe(false);
    expect(recordIsLoginWall({ url: "https://example.test/feed", notices: [] })).toBe(false);
    expect(
      recordIsLoginWall({
        url: "https://example.test/feed",
        notices: [{ code: "sensitive_field_visible" }],
      })
    ).toBe(true);
  });

  it("a hidden password notice is not enough; an on-screen field is", () => {
    expect(
      pageIsLoginWall({
        url: "https://example.test/feed",
        notices: [{ code: "untrusted_content" }],
      })
    ).toBe(false);
    expect(
      pageIsLoginWall({
        url: "https://example.test/feed",
        notices: [{ code: "sensitive_field_visible" }],
      })
    ).toBe(true);
    expect(
      pageIsLoginWall({
        url: "https://example.test/feed",
        passwordFieldVisible: true,
      })
    ).toBe(true);
  });
});
