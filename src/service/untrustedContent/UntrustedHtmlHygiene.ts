/**
 * HTML hygiene helpers for untrusted web content (technical design §5.1).
 * The pure predicate is the canonical decision logic (unit-tested); the
 * script source is a self-contained function passed to Puppeteer's
 * `page.evaluate` and implements the same rules inside the live DOM, where
 * `getComputedStyle`/`getBoundingClientRect` require real layout.
 */
import { normalizeUntrustedText } from "@/service/untrustedContent/UntrustedTextNormalizer";

export interface ElementVisibilitySnapshot {
  readonly display: string;
  readonly visibility: string;
  readonly opacity: string;
  readonly fontSize: string;
  readonly hidden: boolean;
  readonly ariaHidden: boolean;
  readonly tagName: string;
  readonly rect: {
    readonly width: number;
    readonly height: number;
    readonly right: number;
    readonly bottom: number;
  };
  readonly position: string;
  readonly clipPath: string;
  readonly clip: string;
  readonly overflow: string;
  readonly color: string;
  readonly backgroundColor: string;
  readonly isLeafWithText: boolean;
  readonly parentOpaqueBackgroundColor: string | null;
}

interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

/** Parses `rgb(...)` / `rgba(...)` strings; returns null for anything else. */
export function parseCssColor(value: string): Rgba | null {
  const match = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)/.exec(
    value,
  );
  if (!match) {
    return null;
  }
  return {
    r: Number(match[1]),
    g: Number(match[2]),
    b: Number(match[3]),
    a: match[4] !== undefined ? Number(match[4]) : 1,
  };
}

/** Euclidean RGB distance, the §5.1 rule-6 similarity measure. */
export function colorDistance(a: Rgba, b: Rgba): number {
  return Math.sqrt((a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2);
}

export function shouldPruneElement(el: ElementVisibilitySnapshot): boolean {
  // Rule 1: display/visibility.
  if (
    el.display === "none" ||
    el.visibility === "hidden" ||
    el.visibility === "collapse"
  ) {
    return true;
  }
  // Rule 2: near-zero opacity.
  const opacity = parseFloat(el.opacity);
  if (Number.isFinite(opacity) && opacity < 0.05) {
    return true;
  }
  // Rule 3: microtext under 4px.
  const fontSize = parseFloat(el.fontSize);
  if (Number.isFinite(fontSize) && fontSize < 4) {
    return true;
  }
  // Rule 4: hidden attribute, aria-hidden, template.
  if (el.hidden || el.ariaHidden || el.tagName.toUpperCase() === "TEMPLATE") {
    return true;
  }
  // Rule 5: geometry (skip display:contents wrappers).
  const isContents = el.display === "contents";
  if (!isContents) {
    if (el.rect.width === 0 && el.rect.height === 0) {
      return true;
    }
    const isPositioned = el.position === "absolute" || el.position === "fixed";
    if (isPositioned && (el.rect.right < -2 || el.rect.bottom < -2)) {
      return true;
    }
    const clipPathCollapsed =
      /inset\(100%/.test(el.clipPath) ||
      /rect\(0px,\s*0px,\s*0px,\s*0px\)/.test(el.clipPath);
    const legacyClipCollapsed =
      /rect\(0px,\s*0px,\s*0px,\s*0px\)/i.test(el.clip) &&
      el.overflow === "hidden" &&
      el.rect.width <= 2 &&
      el.rect.height <= 2;
    if (clipPathCollapsed || legacyClipCollapsed) {
      return true;
    }
  }
  // Rule 6: color camouflaging on leaf text-bearing elements only.
  if (el.isLeafWithText && !isContents) {
    const fg = parseCssColor(el.color);
    const bg = parseCssColor(el.parentOpaqueBackgroundColor ?? "");
    if (fg && bg && fg.a >= 0.8 && bg.a >= 0.8 && colorDistance(fg, bg) < 12) {
      return true;
    }
  }
  return false;
}

/**
 * Sanitizes and truncates `alt`/`title` attribute values. Hidden instructions
 * are frequently stuffed into `<img alt="...">`; attributes longer than 200
 * chars are truncated after normalization.
 */
export function sanitizeImageAltTitle(value: string): string {
  const { text } = normalizeUntrustedText(value);
  if (text.length <= 200) {
    return text;
  }
  return text.slice(0, 200);
}

/**
 * Returns a fully self-contained DOM-pruning function suitable for
 * `page.evaluate(fn)`: Puppeteer serializes ONLY the function body, so every
 * helper must live inside it (U01 — a module-scope helper reference throws
 * `ReferenceError` inside Chromium and aborts every scrape). Page-supplied
 * `data-aif-hidden` markers are ignored as a skip signal so a page cannot
 * suppress the checks; the attribute is only ever written by this pass.
 */
export function buildVisibilityPruneScriptSource(): () => number {
  return function pruneHiddenElementsInDom(): number {
    const parseCssColorInPage = function (
      value: string
    ): { r: number; g: number; b: number; a: number } | null {
      const match = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)/.exec(
        value
      );
      if (!match) return null;
      return {
        r: Number(match[1]),
        g: Number(match[2]),
        b: Number(match[3]),
        a: match[4] !== undefined ? Number(match[4]) : 1,
      };
    };
    const nearestOpaqueAncestorColor = function (
      el: HTMLElement
    ): { r: number; g: number; b: number; a: number } | null {
      let node: HTMLElement | null = el;
      while ((node = node.parentElement)) {
        const bg = parseCssColorInPage(
          window.getComputedStyle(node).backgroundColor
        );
        if (bg && bg.a >= 0.8) return bg;
      }
      return null;
    };
    const colorDistanceInPage = function (
      a: { r: number; g: number; b: number },
      b: { r: number; g: number; b: number }
    ): number {
      return Math.sqrt(
        (a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2
      );
    };
    const skipTags = new Set(["HTML", "BODY", "HEAD", "BR", "WBR"]);
    const viewportWidth =
      document.documentElement.clientWidth || window.innerWidth || 0;
    const viewportHeight =
      document.documentElement.clientHeight || window.innerHeight || 0;
    let removed = 0;
    const elements = Array.from(
      document.querySelectorAll<HTMLElement>("*")
    );
    for (const el of elements) {
      if (!el.isConnected || skipTags.has(el.tagName)) {
        continue;
      }
      const style = window.getComputedStyle(el);
      let prune =
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.visibility === "collapse";
      if (!prune) {
        const opacity = parseFloat(style.opacity);
        if (Number.isFinite(opacity) && opacity < 0.05) prune = true;
      }
      if (!prune) {
        const fontSize = parseFloat(style.fontSize);
        if (Number.isFinite(fontSize) && fontSize < 4) prune = true;
      }
      if (
        !prune &&
        (el.hasAttribute("hidden") ||
          el.getAttribute("aria-hidden") === "true" ||
          el.tagName === "TEMPLATE")
      ) {
        prune = true;
      }
      const rect = el.getBoundingClientRect();
      const isContents = style.display === "contents";
      if (!prune && !isContents) {
        if (rect.width === 0 && rect.height === 0) prune = true;
        if (!prune && (style.position === "absolute" || style.position === "fixed")) {
          // Off-screen in any direction (left/top negative, or beyond the
          // viewport without being scrollable content).
          if (
            rect.right < -2 ||
            rect.bottom < -2 ||
            rect.left < -2 ||
            rect.top < -2 ||
            (viewportWidth > 0 && rect.left > viewportWidth + 2) ||
            (viewportHeight > 0 && rect.top > viewportHeight + 2)
          ) {
            prune = true;
          }
        }
        if (!prune) {
          const clipPath = style.clipPath || "";
          const clip = style.clip || "";
          const clipPathCollapsed =
            clipPath.includes("inset(100%") ||
            /rect\(\s*0(?:px)?\s*,\s*0(?:px)?\s*,\s*0(?:px)?\s*,\s*0(?:px)?\s*\)/.test(
              clipPath
            );
          const legacyClipCollapsed =
            /rect\(\s*0(?:px)?\s*,?\s*0(?:px)?\s*,?\s*0(?:px)?\s*,?\s*0(?:px)?\s*\)/i.test(
              clip
            ) &&
            style.overflow === "hidden" &&
            rect.width <= 2 &&
            rect.height <= 2;
          if (clipPathCollapsed || legacyClipCollapsed) prune = true;
        }
      }
      if (!prune && !isContents && el.children.length === 0) {
        const textContent = (el.textContent ?? "").trim();
        if (textContent.length > 0) {
          const fg = parseCssColorInPage(style.color);
          let bg = parseCssColorInPage(style.backgroundColor);
          if (!bg || bg.a < 0.8) {
            bg = nearestOpaqueAncestorColor(el);
          }
          if (
            fg &&
            bg &&
            fg.a >= 0.8 &&
            bg.a >= 0.8 &&
            colorDistanceInPage(fg, bg) < 12
          ) {
            prune = true;
          }
        }
      }
      if (prune) {
        el.setAttribute("data-aif-hidden", "1");
        el.remove();
        removed += 1;
      }
    }
    return removed;
  };
}
