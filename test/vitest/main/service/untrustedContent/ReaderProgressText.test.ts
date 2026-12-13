import { describe, expect, it } from "vitest";
import { resolveReaderProgressText } from "@/service/untrustedContent/ReaderProgressText";

describe("resolveReaderProgressText (U17)", () => {
  it("resolves localized labels per phase and locale", () => {
    expect(resolveReaderProgressText("en", "fetching")).toBe("Fetching page…");
    expect(resolveReaderProgressText("en", "extracting")).toBe(
      "Extracting safely…"
    );
    expect(resolveReaderProgressText("zh", "fetching")).toBe("正在获取页面…");
    expect(resolveReaderProgressText("de-DE", "extracting")).toBe(
      "Sicheres Extrahieren…"
    );
    expect(resolveReaderProgressText("ja", "fetching")).toBe("ページを取得中…");
  });

  it("falls back to English for unknown locales", () => {
    expect(resolveReaderProgressText("xx", "fetching")).toBe("Fetching page…");
    expect(resolveReaderProgressText("xx", "extracting")).toBe(
      "Extracting safely…"
    );
  });
});
