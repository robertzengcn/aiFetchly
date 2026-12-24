// test/vitest/main/service/computerUse/ComputerUseR10ExcelEvidence.test.ts
//
// Audit R10 (W1-3/5/7, CU-VISION-06): Excel writes and verification must not
// accept incomplete evidence.
// - An explicit write range must be EXACTLY one computed run of mapped
//   columns: a rectangle spanning an unmapped column never writes a blank
//   there, duplicate mappings never collapse to one destination, and a column
//   outside the sheet is refused.
// - Read-back distinguishes a MISSING observation from a known blank cell and
//   fails acceptance whenever preservation was unverified.
// - Clipboard restore is sequence-aware (a newer same-text copy is never
//   overwritten) and a retryable restoration result travels through success,
//   failure and Stop.
import { describe, it, expect } from "vitest";
import {
  buildTsvRows,
  planWriteRanges,
  verifyReadback,
  type LeadField,
  type LeadRow,
} from "@/service/computerUse/excel/ExcelLeadListPlanner";
import {
  ComputerUseClipboardService,
  type ClipboardSeam,
} from "@/service/computerUse/ComputerUseClipboardService";
import { ComputerUseError } from "@/entityTypes/computerUseTypes";

type Mapping = Map<LeadField, number>;
const mapping = (entries: ReadonlyArray<readonly [LeadField, number]>): Mapping =>
  new Map<LeadField, number>(entries);

const LEADS: LeadRow[] = [{ name: "Ada Lovelace", email: "ada@example.com" }];

describe("R10: exact non-overlapping write ranges and mappings", () => {
  it("the reproduced defect: an explicit rectangle spanning an unmapped column is refused", () => {
    const m = mapping([["name", 0], ["email", 2]]);
    // Columns 0 and 2 are authorized; column 1 is not. A 3-wide rectangle at
    // column 0 would paste a blank into column 1.
    expect(() =>
      buildTsvRows(LEADS, m, 3, { range: { startColumn: 0, columnCount: 3 } })
    ).toThrow(ComputerUseError);
    expect(() =>
      buildTsvRows(LEADS, m, 3, { range: { startColumn: 0, columnCount: 3 } })
    ).toThrow(/range/i);
    // Only the computed runs are accepted, one paste each.
    const [first, second] = planWriteRanges(m, 3);
    expect(buildTsvRows(LEADS, m, 3, { range: first })).toBe("Ada Lovelace");
    expect(buildTsvRows(LEADS, m, 3, { range: second })).toBe("ada@example.com");
  });

  it("an explicit range that only partly covers a computed run is refused", () => {
    const m = mapping([["name", 0], ["email", 1]]);
    expect(() =>
      buildTsvRows(LEADS, m, 3, { range: { startColumn: 0, columnCount: 1 } })
    ).toThrow(/range/i);
    expect(() =>
      buildTsvRows(LEADS, m, 3, { range: { startColumn: 1, columnCount: 1 } })
    ).toThrow(/range/i);
  });

  it("duplicate mappings never collapse to one destination", () => {
    const duplicated = mapping([["name", 0], ["email", 0]]);
    expect(() => buildTsvRows(LEADS, duplicated, 2)).toThrow(/duplicate|same column/i);
    expect(() =>
      verifyReadback(LEADS, duplicated, ["Name", "Email"], [["Ada Lovelace", ""]])
    ).toThrow(/duplicate|same column/i);
  });

  it("a mapping outside the sheet is refused instead of silently dropped", () => {
    const outside = mapping([["name", 5], ["email", 1]]);
    expect(() => buildTsvRows(LEADS, outside, 3)).toThrow(/outside|sheet|column/i);
  });
});

describe("R10: read-back separates missing observations from known blanks and fails on unverified preservation", () => {
  const headers = ["Email", "Name", "Phone", "Notes"];
  const m = mapping([["email", 0], ["name", 1], ["phone", 2]]);
  const leads: LeadRow[] = [
    { email: "ada@example.com", name: "Ada Lovelace", phone: "0123456789" },
    { email: "grace@example.com", name: "Grace Hopper" },
  ];

  it("a cell that was not observed is a mismatch, never an accepted blank", () => {
    const result = verifyReadback(leads, m, headers, [
      ["ada@example.com", "Ada Lovelace", "0123456789", ""],
      // Grace's phone cell was not read back at all (short row).
      ["grace@example.com", "Grace Hopper"],
    ], { preservedCells: [["", "", "", ""], ["", "", "", ""]] });
    expect(result.ok).toBe(false);
    // Both cells missing from the short row are unobserved — the mapped Phone
    // cell AND the preserved Notes cell; neither is accepted as a blank.
    expect(result.mismatches).toEqual([
      expect.objectContaining({ kind: "unobserved", rowIndex: 1, columnIndex: 2, header: "Phone", expected: "" }),
      expect.objectContaining({ kind: "unobserved", rowIndex: 1, columnIndex: 3, header: "Notes", expected: "(preserved cell)" }),
    ]);
    // A genuinely observed empty cell for an undefined lead value still passes.
    const observed = verifyReadback(leads, m, headers, [
      ["ada@example.com", "Ada Lovelace", "0123456789", ""],
      ["grace@example.com", "Grace Hopper", "", ""],
    ], { preservedCells: [["", "", "", ""], ["", "", "", ""]] });
    expect(observed.ok).toBe(true);
  });

  it("the reproduced defect: unverified preservation columns fail acceptance", () => {
    const result = verifyReadback(leads, m, headers, [
      ["ada@example.com", "Ada Lovelace", "0123456789", ""],
      ["grace@example.com", "Grace Hopper", "", ""],
    ]);
    expect(result.unverifiedColumns).toEqual([3]);
    expect(result.ok).toBe(false);
    expect(result.mismatches[0]).toMatchObject({ kind: "unverified", columnIndex: 3, header: "Notes" });
  });

  it("a preservation snapshot that was itself not observed is not trusted", () => {
    const result = verifyReadback(leads, m, headers, [
      ["ada@example.com", "Ada Lovelace", "0123456789", "note"],
      ["grace@example.com", "Grace Hopper", "", "note"],
      // The Notes column of the snapshot is missing for row 2.
    ], { preservedCells: [["", "", "", "note"], ["", "", ""]] });
    expect(result.ok).toBe(false);
    expect(result.mismatches[0]).toMatchObject({ kind: "unverified", columnIndex: 3 });
  });
});

describe("R10: clipboard ownership — sequence-aware restore and retryable outcomes", () => {
  function makeClipboard(): ClipboardSeam & {
    text: string;
    writes: string[];
    failWrites: boolean;
    copy(text: string): void;
  } {
    const state = { text: "user's original clipboard", writes: [] as string[], failWrites: false, sequence: 10 };
    return {
      get text(): string {
        return state.text;
      },
      get writes(): string[] {
        return state.writes;
      },
      get failWrites(): boolean {
        return state.failWrites;
      },
      set failWrites(value: boolean) {
        state.failWrites = value;
      },
      // Any copy the user makes bumps the platform sequence — even same text.
      copy: (value: string): void => {
        state.text = value;
        state.sequence += 1;
      },
      readText: () => state.text,
      writeText: (value: string): void => {
        if (state.failWrites) throw new Error("clipboard locked");
        state.text = value;
        state.writes.push(value);
        state.sequence += 1;
      },
      sequence: () => state.sequence,
    };
  }

  it("the reproduced defect: a newer SAME-text user copy is never overwritten when a sequence is available", () => {
    const clipboard = makeClipboard();
    const service = new ComputerUseClipboardService(clipboard);
    const saved = service.beginPaste("payload");
    expect(clipboard.text).toBe("payload");
    // The user copies the identical text while the paste is in flight.
    clipboard.copy("payload");
    const outcome = service.restoreAfterSuccess(saved);
    expect(outcome).toEqual({ status: "superseded" });
    expect(clipboard.writes).toEqual(["payload"]); // no restore write happened
    expect(service.pastePending).toBe(false);
  });

  it("restore returns a typed outcome on success, supersession and retryable failure", () => {
    const clipboard = makeClipboard();
    const service = new ComputerUseClipboardService(clipboard);
    const saved = service.beginPaste("payload");
    expect(service.restoreAfterSuccess(saved)).toEqual({ status: "restored" });
    expect(clipboard.text).toBe("user's original clipboard");

    const second = service.beginPaste("payload2");
    clipboard.failWrites = true;
    const failed = service.restoreAfterFailure(second);
    expect(failed).toMatchObject({ status: "pending", retryable: true });
    expect(service.pastePending).toBe(true);
    clipboard.failWrites = false;
    expect(service.restoreOnStop()).toBe(true);
    expect(service.lastRestoreOutcome).toEqual({ status: "restored" });
    expect(clipboard.text).toBe("user's original clipboard");
  });

  it("withPaste keeps ownership and reports the restoration result through success and failure", async () => {
    const clipboard = makeClipboard();
    const service = new ComputerUseClipboardService(clipboard);
    const success = await service.withPaste("a\tb", async () => "pasted");
    expect(success).toMatchObject({ ok: true, value: "pasted", restore: { status: "restored" } });
    expect(service.pastePending).toBe(false);

    const failure = await service.withPaste("c\td", async () => {
      throw new Error("paste refused");
    });
    expect(failure).toMatchObject({ ok: false, restore: { status: "restored" } });
    expect((failure as { error: unknown }).error).toMatchObject({ message: "paste refused" });
    expect(service.pastePending).toBe(false);

    // A cleanup that cannot write stays pending and reports a retryable outcome.
    const blocked = await service.withPaste("e\tf", async () => {
      clipboard.failWrites = true;
      return "pasted";
    });
    expect(blocked).toMatchObject({ ok: true, value: "pasted", restore: { status: "pending", retryable: true } });
    expect(service.pastePending).toBe(true);
    clipboard.failWrites = false;
    expect(service.restoreOnStop()).toBe(true);
  });
});
