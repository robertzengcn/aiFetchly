/**
 * Computer Use clipboard service (design §6.3, W1-5).
 *
 * Rows are inserted by paste: the host writes tab-separated text to the
 * clipboard with the main-process Electron clipboard API, the agent pastes,
 * and the host then restores the user's previous clipboard text. Rich
 * clipboard formats are not preserved — the user is told so on first use.
 *
 * Restore runs on success, failure, AND stop: a saved clipboard must never
 * leak into a stopped run's cleanup path.
 *
 * Audit B10 — clipboard ownership:
 *  - one owner at a time: a second `beginPaste` while a paste is pending
 *    fails closed (`desktop_busy`) instead of overwriting the saved state;
 *  - restore only puts the saved text back when the clipboard STILL holds the
 *    payload we wrote — a copy the user made in the meantime is never clobbered;
 *  - a failed restore keeps the paste pending so cleanup can retry it.
 *
 * Audit R10 — evidence, not a discarded boolean:
 *  - restore is SEQUENCE-aware when the platform exposes a clipboard sequence
 *    number: any newer copy bumps it, so a same-text user copy is never
 *    overwritten (text comparison alone cannot tell them apart);
 *  - every restore path returns a typed outcome (`restored`, `superseded`, or
 *    a retryable `pending`) so success, failure and Stop all keep and report
 *    the restoration result instead of discarding it.
 */

import { ComputerUseError } from "@/entityTypes/computerUseTypes";

/** Injectable seam over Electron's main-process clipboard. */
export interface ClipboardSeam {
  readText(): string;
  writeText(text: string): void;
  /**
   * Optional platform clipboard sequence number (audit R10). Any clipboard
   * change — including a user copy of the SAME text — bumps it. Absent on
   * platforms without one; restore then falls back to text comparison.
   */
  sequence?(): number;
}

/** What a restore actually did (audit R10). */
export type ClipboardRestoreOutcome =
  /** The user's text is back (or nothing was pending). */
  | { readonly status: "restored" }
  /** The user copied something after our write; their copy wins. */
  | { readonly status: "superseded" }
  /** The clipboard is still ours but could not be written; cleanup may retry. */
  | { readonly status: "pending"; readonly retryable: true; readonly reason: "clipboard_locked" };

export interface SavedClipboard {
  readonly previousText: string;
  /** The payload this handle wrote; restore yields to any newer copy. */
  readonly payload: string;
  /**
   * Put the user's text back. Idempotent. Returns false (and stays pending)
   * when the clipboard is still ours but could not be written.
   */
  restore: () => boolean;
  /** The typed result of the same restore (audit R10). */
  restoreWithOutcome: () => ClipboardRestoreOutcome;
}

/** The result of running one paste under clipboard ownership (audit R10). */
export type WithPasteResult<T> =
  | {
      readonly ok: true;
      readonly value: T;
      readonly restore: ClipboardRestoreOutcome;
    }
  | {
      readonly ok: false;
      readonly error: unknown;
      readonly restore: ClipboardRestoreOutcome;
    };

export class ComputerUseClipboardService {
  private saved: SavedClipboard | null = null;
  private lastOutcome: ClipboardRestoreOutcome = { status: "restored" };

  constructor(private readonly clipboard: ClipboardSeam) {}

  /**
   * Save the user's current clipboard text and write the TSV payload.
   * Returns the saved handle whose `restore()` puts the user's text back.
   */
  beginPaste(tsv: string): SavedClipboard {
    if (this.saved) {
      throw new ComputerUseError(
        "desktop_busy",
        "a clipboard paste is already pending; restore it before starting another"
      );
    }
    const previousText = this.clipboard.readText();
    this.clipboard.writeText(tsv);
    // The sequence right after OUR write; any later change is someone else's.
    const sequenceAfterWrite = this.clipboard.sequence?.() ?? null;
    let settled = false;
    const restoreWithOutcome = (): ClipboardRestoreOutcome => {
      if (settled) return this.lastOutcome;
      // A newer copy wins. With a sequence number the check is exact even for
      // a same-text copy; without one, text comparison is the best available.
      const sequence = this.clipboard.sequence?.() ?? null;
      const superseded =
        sequence !== null && sequenceAfterWrite !== null
          ? sequence !== sequenceAfterWrite
          : this.clipboard.readText() !== tsv;
      if (superseded) {
        settled = true;
        this.lastOutcome = { status: "superseded" };
        if (this.saved === saved) this.saved = null;
        return this.lastOutcome;
      }
      try {
        this.clipboard.writeText(previousText);
      } catch {
        this.lastOutcome = { status: "pending", retryable: true, reason: "clipboard_locked" };
        return this.lastOutcome; // still ours, still pending: cleanup may retry
      }
      settled = true;
      this.lastOutcome = { status: "restored" };
      if (this.saved === saved) this.saved = null;
      return this.lastOutcome;
    };
    const saved: SavedClipboard = {
      previousText,
      payload: tsv,
      // True once nothing is left to do (restored or superseded); false while
      // the clipboard is still ours and the restore must be retried.
      restore: () => restoreWithOutcome().status !== "pending",
      restoreWithOutcome,
    };
    this.saved = saved;
    return saved;
  }

  /** Restore after a successful paste; the outcome is returned, never discarded. */
  restoreAfterSuccess(saved: SavedClipboard): ClipboardRestoreOutcome {
    return saved.restoreWithOutcome();
  }

  /** Restore after a failed paste — the payload never lingers. */
  restoreAfterFailure(saved: SavedClipboard): ClipboardRestoreOutcome {
    return saved.restoreWithOutcome();
  }

  /** Restore during stop/cleanup; safe when nothing is pending. */
  restoreOnStop(): boolean {
    if (!this.saved) {
      this.lastOutcome = { status: "restored" };
      return true;
    }
    return this.saved.restore();
  }

  /** The outcome of the most recent restore on any path (audit R10). */
  get lastRestoreOutcome(): ClipboardRestoreOutcome {
    return this.lastOutcome;
  }

  /**
   * Run one paste under clipboard ownership (audit R10): the payload is
   * written, the body runs, and the clipboard is ALWAYS restored — on a
   * normal return, on a throw, and (through `restoreOnStop`) on Stop. The
   * restoration result is returned alongside the body's so no caller can
   * lose a retryable cleanup.
   */
  async withPaste<T>(
    tsv: string,
    body: (saved: SavedClipboard) => Promise<T>
  ): Promise<WithPasteResult<T>> {
    const saved = this.beginPaste(tsv);
    try {
      const value = await body(saved);
      return { ok: true, value, restore: this.restoreAfterSuccess(saved) };
    } catch (error) {
      return { ok: false, error, restore: this.restoreAfterFailure(saved) };
    }
  }

  /** Whether a paste is pending (diagnostics). */
  get pastePending(): boolean {
    return this.saved !== null;
  }
}
