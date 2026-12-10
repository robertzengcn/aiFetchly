/**
 * W-1 Excel lead-list planning (design §6.3, PRD §3.1).
 *
 * Pure logic for the qualified workflow: column mapping (unmatched or
 * ambiguous columns are asked, never guessed), TSV construction with the
 * formula-injection guard, Text-format column detection (phone / postal /
 * ID columns before entry so Excel cannot strip leading zeros or coerce
 * values), and whitespace-normalizing read-back comparison that reports
 * mismatches by row and column.
 *
 * Cell values are untrusted text (CU-PERM-07): they never expand authority.
 */
import { ComputerUseError } from "@/entityTypes/computerUseTypes";

/** Lead fields W-1 knows how to place (PRD W1-3). */
export const LEAD_FIELD_NAMES = [
  "name",
  "company",
  "title",
  "email",
  "phone",
  "website",
  "address",
  "source",
  "collected_date",
] as const;

export type LeadField = (typeof LEAD_FIELD_NAMES)[number];

/** One lead record; values are plain strings from search/extraction results. */
export type LeadRow = Partial<Record<LeadField, string>>;

export interface ColumnMappingQuestion {
  readonly kind: "unmatched" | "ambiguous";
  readonly field: LeadField;
  readonly candidates: readonly string[];
}

export interface ColumnMapping {
  /** lead field -> sheet column index (0-based). */
  readonly assignments: ReadonlyMap<LeadField, number>;
  readonly questions: readonly ColumnMappingQuestion[];
}

/** Normalize a header for matching: trim, lowercase, collapse spaces/underscores. */
export function normalizeHeader(header: string): string {
  return header.trim().toLowerCase().replace(/[\s_-]+/g, "");
}

const FIELD_ALIASES: Record<LeadField, readonly string[]> = {
  name: ["name", "fullname", "contactname", "leadname", "姓名"],
  company: ["company", "companyname", "organization", "organisation", "business", "公司"],
  title: ["title", "jobtitle", "position", "role", "职位"],
  email: ["email", "emailaddress", "mail", "邮箱"],
  phone: ["phone", "phonenumber", "telephone", "mobile", "tel", "电话"],
  website: ["website", "url", "web", "site", "homepage", "网址"],
  address: ["address", "street", "location", "地址"],
  source: ["source", "leadsource", "channel", "来源"],
  collected_date: ["collecteddate", "datecollected", "collectedat", "date", "采集日期"],
};

/**
 * Match lead fields to sheet headers. Exact (normalized) matches win;
 * multiple equally-good headers for one field is an ambiguity QUESTION, and
 * a field with no candidate is an unmatched QUESTION. The planner never
 * guesses (W1-3: "Unmatched or ambiguous columns are asked, never guessed").
 */
export function mapColumns(
  headers: readonly string[]
): ColumnMapping {
  const assignments = new Map<LeadField, number>();
  const questions: ColumnMappingQuestion[] = [];
  const normalized = headers.map((header, index) => ({
    index,
    header,
    normalized: normalizeHeader(header),
  }));

  // Pass 1: exact alias matches.
  const usedColumns = new Set<number>();
  for (const field of LEAD_FIELD_NAMES) {
    const aliases = FIELD_ALIASES[field];
    const exact = normalized.filter(
      (h) => aliases.includes(h.normalized) && !usedColumns.has(h.index)
    );
    if (exact.length === 1) {
      assignments.set(field, exact[0].index);
      usedColumns.add(exact[0].index);
    } else if (exact.length > 1) {
      questions.push({
        kind: "ambiguous",
        field,
        candidates: exact.map((h) => h.header),
      });
    }
  }

  // Pass 2: substring matches for still-unassigned fields. A substring
  // match is a SEMANTIC GUESS, never an assignment (audit A20): every
  // candidate becomes an ambiguity question for the user to confirm.
  for (const field of LEAD_FIELD_NAMES) {
    if (assignments.has(field)) continue;
    if (questions.some((q) => q.field === field)) continue;
    const aliases = FIELD_ALIASES[field];
    const partial = normalized.filter(
      (h) =>
        !usedColumns.has(h.index) &&
        aliases.some(
          (alias) =>
            h.normalized.includes(alias) || alias.includes(h.normalized)
        ) &&
        h.normalized.length >= 3
    );
    if (partial.length >= 1) {
      questions.push({
        kind: "ambiguous",
        field,
        candidates: partial.map((h) => h.header),
      });
    } else {
      questions.push({ kind: "unmatched", field, candidates: [] });
    }
  }

  return { assignments, questions };
}

/**
 * Excel-safe cell sanitization (audit A20): tabs, CR, LF, and other control
 * characters are removed BEFORE the formula guard so a value like
 * "Alice\n=1+1" can never smuggle a second row or a leading formula marker.
 * Also strips NUL and non-tab C0 controls; keeps everything else verbatim.
 */
export function sanitizeLeadCell(value: string): string {
  // Replace newline-ish separators with a space so multi-line content stays
  // single-cell, then drop remaining control characters.
  const flattened = value.replace(/[\r\n\t]+/g, " ");
  // eslint-disable-next-line no-control-regex
  return flattened.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
}

/**
 * Formula-injection guard (design §6.3): cells starting with =, +, -, or @
 * get an apostrophe prefix so pasted lead data can never become a formula.
 * Apply AFTER sanitizeLeadCell so an embedded newline cannot dodge the
 * leading-character check (audit A20).
 */
export function guardFormulaInjection(value: string): string {
  if (/^[=+\-@]/.test(value)) {
    return `'${value}`;
  }
  return value;
}

/** Full cell pipeline: sanitize structure, then guard formulas. */
export function prepareLeadCell(value: string): string {
  return guardFormulaInjection(sanitizeLeadCell(value));
}

/** Column header names that must be set to Text format before entry (W1-4). */
const TEXT_FORMAT_HEADER_PATTERNS: readonly RegExp[] = [
  /phone|tel|mobile/i,
  /postal|zip/i,
  /\bid\b|identifier| guid$/i,
  // Simplified-Chinese headers for the same sensitive columns.
  /电话|手机| mobile|^手机号/,
  /邮编|邮政/,
  /身份证|编号|工号/,
];

/** Value shapes that betray Excel auto-formatting damage (W1-4 risk table). */
function looksAutoFormatted(header: string, sampleValues: readonly string[]): boolean {
  if (TEXT_FORMAT_HEADER_PATTERNS.some((pattern) => pattern.test(header))) {
    return true;
  }
  // Long digit-only values (IDs) lose precision as numbers.
  const longNumeric = sampleValues.filter(
    (v) => /^\d{10,}$/.test(v.trim())
  ).length;
  return longNumeric >= Math.max(1, Math.ceil(sampleValues.length / 2));
}

/**
 * Detect which sheet columns must be set to Text format before paste so
 * Excel does not strip leading zeros or convert values to numbers/dates.
 */
export function detectTextFormatColumns(
  headers: readonly string[],
  sampleValuesByColumn: readonly (readonly string[])[]
): number[] {
  const out: number[] = [];
  for (let index = 0; index < headers.length; index++) {
    if (looksAutoFormatted(headers[index], sampleValuesByColumn[index] ?? [])) {
      out.push(index);
    }
  }
  return out;
}

/**
 * One contiguous run of mapped columns (audit B10). A paste is a rectangle,
 * so each range is pasted separately into its start cell; columns between
 * ranges are never touched, which preserves unmapped cells and formulas.
 */
export interface WriteRange {
  /** 0-based first column of the range. */
  readonly startColumn: number;
  readonly columnCount: number;
}

/**
 * Audit R10: a mapping is exact and non-overlapping. Every destination lies
 * inside the sheet and no two lead fields share a column — a duplicate would
 * otherwise collapse to one destination and an out-of-sheet column would be
 * silently dropped from every range and read-back.
 */
export function assertValidColumnMapping(
  mapping: ReadonlyMap<LeadField, number>,
  columnCount: number
): void {
  if (!Number.isInteger(columnCount) || columnCount < 0) {
    throw new ComputerUseError(
      "coordinates_invalid",
      `sheet column count must be a non-negative integer (got ${columnCount})`
    );
  }
  const fieldByColumn = new Map<number, LeadField>();
  for (const [field, index] of mapping) {
    if (!Number.isInteger(index) || index < 0 || index >= columnCount) {
      throw new ComputerUseError(
        "coordinates_invalid",
        `column mapping for "${field}" (column ${index}) lies outside the sheet's ${columnCount} columns`
      );
    }
    const existing = fieldByColumn.get(index);
    if (existing !== undefined) {
      throw new ComputerUseError(
        "coordinates_invalid",
        `duplicate column mapping: "${existing}" and "${field}" both target column ${index}`
      );
    }
    fieldByColumn.set(index, field);
  }
}

/** Maximal runs of consecutive mapped columns, in sheet order. */
export function planWriteRanges(
  mapping: ReadonlyMap<LeadField, number>,
  columnCount: number
): WriteRange[] {
  assertValidColumnMapping(mapping, columnCount);
  const mapped = new Set<number>();
  for (const index of mapping.values()) {
    mapped.add(index);
  }
  const ranges: WriteRange[] = [];
  let start: number | null = null;
  for (let column = 0; column <= columnCount; column++) {
    const inRange = column < columnCount && mapped.has(column);
    if (inRange && start === null) {
      start = column;
    } else if (!inRange && start !== null) {
      ranges.push({ startColumn: start, columnCount: column - start });
      start = null;
    }
  }
  return ranges;
}

/**
 * Build the tab-separated rows placed on the clipboard (W1-5) for ONE write
 * range. Cells are formula-guarded; the paste itself selects the first empty
 * cell of the range. Only the range's columns are emitted — an unmapped
 * column never receives a blank field (audit B10). A non-contiguous mapping
 * needs one call per range and fails closed without an explicit `range`.
 */
export function buildTsvRows(
  leads: readonly LeadRow[],
  mapping: ReadonlyMap<LeadField, number>,
  columnCount: number,
  options: { readonly range?: WriteRange } = {}
): string {
  const ranges = planWriteRanges(mapping, columnCount);
  if (ranges.length === 0) {
    throw new ComputerUseError(
      "coordinates_invalid",
      "no mapped column lies within the sheet; nothing to paste"
    );
  }
  const range = options.range ?? (ranges.length === 1 ? ranges[0] : undefined);
  if (!range) {
    throw new ComputerUseError(
      "coordinates_invalid",
      "non-contiguous column mapping requires one paste per write range so gap columns are not blanked"
    );
  }
  // Audit R10: an explicit rectangle is only accepted when it is EXACTLY one
  // computed run — a wider or partial rectangle would paste a blank into an
  // unmapped column or silently skip an authorized one.
  if (
    !ranges.some(
      (run) => run.startColumn === range.startColumn && run.columnCount === range.columnCount
    )
  ) {
    throw new ComputerUseError(
      "coordinates_invalid",
      `write range (column ${range.startColumn}, width ${range.columnCount}) is not one of the planned mapped ranges ` +
        ranges.map((run) => `(column ${run.startColumn}, width ${run.columnCount})`).join(", ")
    );
  }
  const columnFields: (LeadField | null)[] = new Array(range.columnCount).fill(null);
  for (const [field, index] of mapping) {
    const offset = index - range.startColumn;
    if (offset >= 0 && offset < range.columnCount) columnFields[offset] = field;
  }
  if (columnFields.some((field) => field === null)) {
    // Unreachable for a validated range; kept as a fail-closed invariant so an
    // unmapped column can never receive a blank field.
    throw new ComputerUseError(
      "coordinates_invalid",
      "write range contains a column no lead field is mapped to; nothing was pasted"
    );
  }
  return leads
    .map((lead) =>
      columnFields
        .map((field) =>
          field && lead[field] !== undefined
            ? prepareLeadCell(String(lead[field]))
            : ""
        )
        .join("\t")
    )
    .join("\n");
}

/** One read-back mismatch, reported by row and column (design §6.3). */
export interface ReadbackMismatch {
  /**
   * `inserted`: a written cell differs; `preserved`: an untouched cell changed;
   * `row_count`: the row count differs; `unobserved` (R10): a cell that should
   * have been read back was missing from the observation — never accepted as a
   * blank; `unverified` (R10): a preservation column could not be checked.
   */
  readonly kind: "inserted" | "preserved" | "row_count" | "unobserved" | "unverified";
  readonly rowIndex: number;
  readonly columnIndex: number;
  readonly header: string;
  readonly expected: string;
  readonly actual: string;
}

export interface ReadbackOptions {
  /**
   * Cell values observed BEFORE the paste for the same rows (the
   * preservation snapshot). When given, every unmapped column is compared
   * against it; when absent, unmapped columns are listed as unverified.
   */
  readonly preservedCells?: readonly (readonly string[])[];
}

export interface ReadbackResult {
  /** True only when nothing differs AND preservation was verified (audit R10). */
  readonly ok: boolean;
  readonly mismatches: readonly ReadbackMismatch[];
  /** Unmapped columns that could not be checked because no snapshot was given. */
  readonly unverifiedColumns: readonly number[];
}

/**
 * Display helper only: collapse whitespace for a human-readable summary. The
 * read-back oracle deliberately does NOT use this — collapsing whitespace
 * hid real cell differences (audit B10).
 */
export function normalizeCell(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * Excel's literal-text rule for comparison: a leading apostrophe only marks
 * "treat as text" and is not part of the cell's value. Applied to BOTH the
 * expected and the actual text so the oracle accepts either reading of an
 * escaped cell while still catching any content difference. No whitespace
 * normalization: the paste writes exact text, so the read-back must match it
 * exactly. (Whether a given adapter reports the prefix needs native Excel
 * qualification; this rule is correct for both readings.)
 */
export function excelCellText(value: string): string {
  return value.startsWith("'") ? value.slice(1) : value;
}

/**
 * Independent full-cell oracle (audit B10): compare every cell of the write
 * range — including mapped fields the lead left empty, which must come back
 * empty — plus the preservation snapshot for unmapped columns when given.
 * Any mismatch is reported; the run never reports success with a known one.
 */
export function verifyReadback(
  expectedLeads: readonly LeadRow[],
  mapping: ReadonlyMap<LeadField, number>,
  headers: readonly string[],
  actualCells: readonly (readonly string[])[],
  options: ReadbackOptions = {}
): ReadbackResult {
  const mismatches: ReadbackMismatch[] = [];
  const report = (
    kind: ReadbackMismatch["kind"],
    rowIndex: number,
    columnIndex: number,
    expected: string,
    actual: string,
    header: string = headers[columnIndex] ?? `column ${columnIndex + 1}`
  ): void => {
    mismatches.push({ kind, rowIndex, columnIndex, header, expected, actual });
  };
  // Row-count integrity (audit A20): extra or missing rows are reported,
  // never silently accepted.
  if (actualCells.length !== expectedLeads.length) {
    report("row_count", expectedLeads.length, 0, `${expectedLeads.length} rows`, `${actualCells.length} rows`, "(row count)");
  }
  // Audit R10: the mapping itself must be exact (no duplicate destinations,
  // nothing outside the sheet) before any cell is compared.
  assertValidColumnMapping(mapping, headers.length);
  const fieldByColumn = mappedColumns(mapping, headers);
  const preservationSnapshotGiven = options.preservedCells !== undefined;
  const unverifiedColumns = unmappedColumns(fieldByColumn, headers, !preservationSnapshotGiven);
  for (let rowIndex = 0; rowIndex < expectedLeads.length; rowIndex++) {
    compareReadbackRow(expectedLeads[rowIndex], actualCells[rowIndex] ?? [], {
      headers,
      fieldByColumn,
      preservedCells: options.preservedCells,
      rowIndex,
      report,
    });
  }
  // Audit R10: unverified preservation FAILS acceptance instead of being
  // reported beside an `ok: true`. Cell-level findings come first; one
  // per-column entry follows for every preservation column left unchecked.
  for (const column of unverifiedColumns) {
    mismatches.push({
      kind: "unverified",
      rowIndex: -1,
      columnIndex: column,
      header: headers[column] ?? `column ${column + 1}`,
      expected: "(preservation snapshot)",
      actual: "(not captured)",
    });
  }
  return { ok: mismatches.length === 0, mismatches, unverifiedColumns };
}

function mappedColumns(mapping: ReadonlyMap<LeadField, number>, _headers: readonly string[]): Map<number, LeadField> {
  const fieldByColumn = new Map<number, LeadField>();
  for (const [field, index] of mapping) {
    fieldByColumn.set(index, field);
  }
  return fieldByColumn;
}

function unmappedColumns(fieldByColumn: ReadonlyMap<number, LeadField>, headers: readonly string[], preservationUnchecked: boolean): number[] {
  const unverified: number[] = [];
  for (let column = 0; column < headers.length; column++) {
    if (!fieldByColumn.has(column) && preservationUnchecked) unverified.push(column);
  }
  return unverified;
}

interface ReadbackRowContext {
  readonly headers: readonly string[];
  readonly fieldByColumn: ReadonlyMap<number, LeadField>;
  readonly preservedCells: readonly (readonly string[])[] | undefined;
  readonly rowIndex: number;
  readonly report: (kind: ReadbackMismatch["kind"], rowIndex: number, columnIndex: number, expected: string, actual: string, header?: string) => void;
}

function compareReadbackRow(lead: LeadRow, actualRow: readonly string[], ctx: ReadbackRowContext): void {
  for (let column = 0; column < ctx.headers.length; column++) {
    const observed = actualRow[column];
    // Audit R10: a cell missing from the observation is NOT a known blank.
    if (observed === undefined) {
      const field = ctx.fieldByColumn.get(column);
      const expectedRaw = field ? lead[field] : undefined;
      ctx.report(
        "unobserved",
        ctx.rowIndex,
        column,
        field
          ? expectedRaw === undefined
            ? ""
            : String(expectedRaw)
          : "(preserved cell)",
        "(not observed)",
        ctx.headers[column] ?? `column ${column + 1}`
      );
      continue;
    }
    const actualRaw = String(observed);
    const actual = excelCellText(actualRaw);
    const field = ctx.fieldByColumn.get(column);
    if (field) {
      compareInsertedCell(lead, field, actual, actualRaw, column, ctx);
    } else if (ctx.preservedCells !== undefined) {
      comparePreservedCell(actual, actualRaw, column, ctx);
    }
  }
}

function compareInsertedCell(
  lead: LeadRow,
  field: LeadField,
  actual: string,
  actualRaw: string,
  column: number,
  ctx: ReadbackRowContext
): void {
  const expectedRaw = lead[field];
  const expected = excelCellText(expectedRaw === undefined ? "" : prepareLeadCell(String(expectedRaw)));
  if (expected !== actual) {
    ctx.report("inserted", ctx.rowIndex, column, expectedRaw === undefined ? "" : String(expectedRaw), actualRaw);
  }
}

function comparePreservedCell(actual: string, actualRaw: string, column: number, ctx: ReadbackRowContext): void {
  const preserved = ctx.preservedCells?.[ctx.rowIndex]?.[column];
  // Audit R10: a snapshot cell that was never captured cannot prove the
  // untouched cell was preserved.
  if (preserved === undefined) {
    ctx.report(
      "unverified",
      ctx.rowIndex,
      column,
      "(preservation snapshot)",
      "(not captured)",
      ctx.headers[column] ?? `column ${column + 1}`
    );
    return;
  }
  const preservedRaw = String(preserved);
  if (excelCellText(preservedRaw) !== actual) {
    ctx.report("preserved", ctx.rowIndex, column, preservedRaw, actualRaw);
  }
}
