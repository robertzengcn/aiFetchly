// Audit B10 (W1-3–W1-7, PRD §8, design §6.3/§14): the paste must plan explicit
// write ranges so unmapped cells and formulas are never blanked, read-back
// must compare EVERY cell of the write range (including undefined fields and
// preserved neighbours) with an independent oracle that does not collapse
// whitespace, and the clipboard owner must never clobber a newer user copy.
import { describe, it, expect } from "vitest";
import {
  buildTsvRows,
  planWriteRanges,
  verifyReadback,
  type LeadRow,
  type LeadField,
} from "@/service/computerUse/excel/ExcelLeadListPlanner";
import {
  ComputerUseClipboardService,
  type ClipboardSeam,
} from "@/service/computerUse/ComputerUseClipboardService";
import { ComputerUseError } from "@/entityTypes/computerUseTypes";

type Mapping = Map<LeadField, number>;
const mapping = (entries: ReadonlyArray<readonly [LeadField, number]>): Mapping =>
  new Map<LeadField, number>(entries);

describe("B10: planWriteRanges", () => {
  it("one contiguous mapped span is a single range covering only mapped columns", () => {
    expect(planWriteRanges(mapping([["email", 0], ["name", 1]]), 3)).toEqual([
      { startColumn: 0, columnCount: 2 },
    ]);
  });

  it("a non-contiguous mapping yields separate ranges; the gap is never written", () => {
    expect(
      planWriteRanges(mapping([["name", 0], ["phone", 2], ["email", 3]]), 5)
    ).toEqual([
      { startColumn: 0, columnCount: 1 },
      { startColumn: 2, columnCount: 2 },
    ]);
  });

  it("an empty mapping has no ranges", () => {
    expect(planWriteRanges(mapping([]), 4)).toEqual([]);
  });
});

describe("B10: buildTsvRows preserves unmapped cells", () => {
  const leads: LeadRow[] = [{ name: "Ada Lovelace", email: "ada@example.com" }];

  it("the reproduced defect: a row mapped to columns 0 and 1 of a 3-column sheet has no trailing blank field", () => {
    const tsv = buildTsvRows(leads, mapping([["email", 0], ["name", 1]]), 3);
    expect(tsv).toBe("ada@example.com\tAda Lovelace");
  });

  it("a non-contiguous mapping fails closed for a single paste instead of blanking the gap", () => {
    const m = mapping([["name", 0], ["email", 2]]);
    expect(() => buildTsvRows(leads, m, 3)).toThrow(ComputerUseError);
    expect(() => buildTsvRows(leads, m, 3)).toThrow(/contiguous|range/i);
  });

  it("a per-range paste contains only that range's columns", () => {
    const m = mapping([["name", 0], ["phone", 2], ["email", 3]]);
    const rows: LeadRow[] = [{ name: "Ada", phone: "0123", email: "ada@example.com" }];
    const [first, second] = planWriteRanges(m, 5);
    expect(buildTsvRows(rows, m, 5, { range: first })).toBe("Ada");
    expect(buildTsvRows(rows, m, 5, { range: second })).toBe("0123\tada@example.com");
  });
});

describe("B10: verifyReadback full-cell oracle", () => {
  const headers = ["Email", "Name", "Phone", "Notes"];
  const m = mapping([["email", 0], ["name", 1], ["phone", 2]]);
  const leads: LeadRow[] = [
    { email: "ada@example.com", name: "Ada Lovelace", phone: "0123456789" },
    { email: "grace@example.com", name: "Grace Hopper" },
  ];

  it("an internal whitespace difference is a mismatch, never collapsed away", () => {
    const result = verifyReadback(leads, m, headers, [
      ["ada@example.com", "Ada   Lovelace", "0123456789", ""],
      ["grace@example.com", "Grace Hopper", "", ""],
    ]);
    expect(result.ok).toBe(false);
    expect(result.mismatches[0]).toMatchObject({ columnIndex: 1, expected: "Ada Lovelace", actual: "Ada   Lovelace" });
  });

  it("the reproduced defect: a mapped column with an undefined lead value must come back empty", () => {
    const result = verifyReadback(leads, m, headers, [
      ["ada@example.com", "Ada Lovelace", "0123456789", ""],
      ["grace@example.com", "Grace Hopper", "unexpected", ""],
    ]);
    expect(result.ok).toBe(false);
    expect(result.mismatches[0]).toMatchObject({ rowIndex: 1, columnIndex: 2, header: "Phone", expected: "", actual: "unexpected" });
  });

  it("unmapped columns are compared against the preservation snapshot", () => {
    const preserved = [["", "", "", "template note"], ["", "", "", "=A1"]];
    const result = verifyReadback(leads, m, headers, [
      ["ada@example.com", "Ada Lovelace", "0123456789", "template note"],
      ["grace@example.com", "Grace Hopper", "", "=A1"],
    ], { preservedCells: preserved });
    expect(result.ok).toBe(true);
    expect(result.unverifiedColumns).toEqual([]);

    const clobbered = verifyReadback(leads, m, headers, [
      ["ada@example.com", "Ada Lovelace", "0123456789", "template note"],
      ["grace@example.com", "Grace Hopper", "", ""],
    ], { preservedCells: preserved });
    expect(clobbered.ok).toBe(false);
    expect(clobbered.mismatches[0]).toMatchObject({ rowIndex: 1, columnIndex: 3, header: "Notes", expected: "=A1", actual: "", kind: "preserved" });
  });

  it("without a snapshot, unmapped columns are unverified — and that FAILS acceptance (R10)", () => {
    const result = verifyReadback(leads, m, headers, [
      ["ada@example.com", "Ada Lovelace", "0123456789", ""],
      ["grace@example.com", "Grace Hopper", "", ""],
    ]);
    expect(result.unverifiedColumns).toEqual([3]);
    expect(result.ok).toBe(false);
    expect(result.mismatches).toEqual([
      expect.objectContaining({ kind: "unverified", columnIndex: 3, header: "Notes" }),
    ]);
  });

  it("Excel literal-text escaping is applied on both sides", () => {
    const guarded: LeadRow[] = [{ email: "x@y.z", name: "=evil()", phone: "1" }];
    const snapshot = { preservedCells: [["", "", "", ""]] };
    const bare = verifyReadback(guarded, m, headers, [["x@y.z", "=evil()", "1", ""]], snapshot);
    expect(bare.ok).toBe(true);
    const prefixed = verifyReadback(guarded, m, headers, [["x@y.z", "'=evil()", "1", ""]], snapshot);
    expect(prefixed.ok).toBe(true);
  });
});

describe("B10: clipboard ownership", () => {
  function makeClipboard(): ClipboardSeam & { text: string; failWrites: boolean } {
    const state = { text: "user's original clipboard", failWrites: false };
    return {
      get text(): string {
        return state.text;
      },
      get failWrites(): boolean {
        return state.failWrites;
      },
      set failWrites(value: boolean) {
        state.failWrites = value;
      },
      readText: () => state.text,
      writeText: (value): void => {
        if (state.failWrites) throw new Error("clipboard locked");
        state.text = value;
      },
    };
  }

  it("the reproduced defect: restore never overwrites a newer user copy", () => {
    const clipboard = makeClipboard();
    const service = new ComputerUseClipboardService(clipboard);
    service.beginPaste("payload");
    // The user copies something else while the paste is in flight.
    clipboard.writeText("user's newer copy");
    service.restoreOnStop();
    expect(clipboard.text).toBe("user's newer copy");
    expect(service.pastePending).toBe(false);
  });

  it("a pending paste is restored when the clipboard still holds the payload", () => {
    const clipboard = makeClipboard();
    const service = new ComputerUseClipboardService(clipboard);
    service.beginPaste("payload");
    service.restoreOnStop();
    expect(clipboard.text).toBe("user's original clipboard");
  });

  it("ownership is serialized: a second beginPaste while one is pending fails closed", () => {
    const clipboard = makeClipboard();
    const service = new ComputerUseClipboardService(clipboard);
    service.beginPaste("payload");
    expect(() => service.beginPaste("payload2")).toThrow(ComputerUseError);
    expect(() => service.beginPaste("payload2")).toThrow(/pending/i);
    expect(clipboard.text).toBe("payload");
  });

  it("a failed restore keeps the paste pending so cleanup can retry", () => {
    const clipboard = makeClipboard();
    const service = new ComputerUseClipboardService(clipboard);
    service.beginPaste("payload");
    clipboard.failWrites = true;
    expect(service.restoreOnStop()).toBe(false);
    expect(service.pastePending).toBe(true);
    clipboard.failWrites = false;
    expect(service.restoreOnStop()).toBe(true);
    expect(clipboard.text).toBe("user's original clipboard");
    expect(service.pastePending).toBe(false);
  });
});
