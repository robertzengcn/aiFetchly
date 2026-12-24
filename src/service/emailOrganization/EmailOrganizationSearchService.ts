import crypto from "crypto";
import { BaseModule } from "@/modules/baseModule";
import { EmailReceivedMessageModule } from "@/modules/EmailReceivedMessageModule";
import { EmailServiceModule } from "@/modules/emailServiceModule";
import { EmailMessageLocationModule } from "@/modules/EmailMessageLocationModule";
import { EmailOrganizationOperationModule } from "@/modules/EmailOrganizationOperationModule";
import type { EmailMailboxAdapter } from "@/service/emailOrganization/EmailMailboxAdapter";
import { ImapEmailMailboxAdapter } from "@/service/emailOrganization/ImapEmailMailboxAdapter";
import { EmailOrganizationCapabilityService } from "@/service/emailOrganization/EmailOrganizationCapabilityService";
import { EmailOrganizationActionError } from "@/service/emailOrganization/EmailOrganizationErrors";
import type { EmailReceiveConnectionConfig } from "@/entityTypes/emailReceiveTypes";

/**
 * Organization search (PRD FR-17, design §11): one explicitly selected
 * account, user-visible folders, literal subject matching, timezone-aware
 * UTC date bounds. Local mode queries the stored rows; server mode runs a
 * bounded IMAP SEARCH per folder and reports honest completeness. Trash is
 * searched ONLY when explicitly included in folderPaths.
 *
 * R5-09: cursors are bound to the exact account + query that produced them
 * (a foreign cursor is refused, never replayed), positions advance by the
 * UIDs actually consumed (including candidates dropped by the exact date
 * filter), and unknown completeness never masquerades as a filtered answer.
 */

const SERVER_SCAN_CANDIDATE_CAP = 1000;
const SERVER_SCAN_BUDGET_MS = 30_000;
const SERVER_SCAN_PAGE_MAX = 100;
/** Matched UIDs fetched per SEARCH window (bounds per-call envelope fetches). */
const SERVER_SCAN_WINDOW = 200;

export interface OrganizationSearchInput {
  readonly emailServiceId: number;
  readonly source: "local" | "server";
  /** Explicit folder scope; Trash must be listed to be searched. */
  readonly folderPaths?: readonly string[];
  readonly fromAddress?: string;
  readonly subject?: string;
  /** Inclusive UTC lower bound on receivedAt. */
  readonly receivedFrom?: string;
  /** Exclusive UTC upper bound on receivedAt. */
  readonly receivedTo?: string;
  readonly unreadOnly?: boolean;
  readonly hasAttachments?: boolean;
  readonly pageSize?: number;
  /** R15: opaque continuation cursor from a previous page. */
  readonly cursor?: string;
}

export interface OrganizationSearchResultRow {
  readonly messageId: number | null;
  readonly providerUid: string | null;
  readonly folderPath: string | null;
  readonly fromAddress: string;
  readonly subject: string;
  readonly receivedAt: string;
  readonly isUnread: boolean;
  /** null = unknown (server rows cannot report attachment presence). */
  readonly hasAttachments: boolean | null;
  /** Normalized recipient addresses this message was already forwarded to. */
  readonly forwardedTo: readonly string[];
}

export interface OrganizationSearchResult {
  readonly source: "local" | "server";
  readonly emailServiceId: number;
  readonly searchedFolders: readonly string[];
  /** Folders whose server search failed; completeness is false when set. */
  readonly failedFolders: ReadonlyArray<{ readonly folderPath: string; readonly reasonCode: string }>;
  readonly rows: readonly OrganizationSearchResultRow[];
  /** R7-02: the matched total ONLY when complete; null otherwise. */
  readonly totalMatched: number | null;
  readonly complete: boolean;
  readonly truncated: boolean;
  readonly lastSyncAt: string | null;
  readonly limitation: string | null;
  /** R15: opaque cursor for the next page; null when exhausted/unknown. */
  readonly nextCursor: string | null;
}

export class EmailOrganizationSearchService extends BaseModule {
  private readonly messageModule: EmailReceivedMessageModule;
  private readonly serviceModule: EmailServiceModule;
  private readonly locationModule: EmailMessageLocationModule;
  private readonly operationModule: EmailOrganizationOperationModule;
  private readonly adapter: EmailMailboxAdapter;
  private readonly capabilityService: EmailOrganizationCapabilityService;

  constructor(options?: {
    adapter?: EmailMailboxAdapter;
    capabilityService?: EmailOrganizationCapabilityService;
  }) {
    super();
    this.messageModule = new EmailReceivedMessageModule();
    this.serviceModule = new EmailServiceModule();
    this.locationModule = new EmailMessageLocationModule();
    this.operationModule = new EmailOrganizationOperationModule();
    this.adapter = options?.adapter ?? new ImapEmailMailboxAdapter();
    this.capabilityService =
      options?.capabilityService ?? new EmailOrganizationCapabilityService();
  }

  async search(input: OrganizationSearchInput): Promise<OrganizationSearchResult> {
    await this.ensureConnection();
    if (input.source === "server") {
      return await this.searchServer(input);
    }
    return await this.searchLocal(input);
  }

  private async searchLocal(
    input: OrganizationSearchInput
  ): Promise<OrganizationSearchResult> {
    const service = await this.serviceModule.getEmailService(input.emailServiceId);
    if (!service) {
      throw new EmailOrganizationActionError(
        "ACCOUNT_NOT_AVAILABLE",
        "Account not found.",
        false
      );
    }
    const pageSize = Math.min(Math.max(input.pageSize ?? 25, 1), 100);
    // PRD §7: Trash is searched only when explicitly listed. Unscoped local
    // searches exclude the account's Trash folder.
    let excludedFolder: string | null = null;
    if (input.folderPaths === undefined) {
      const capabilities = await this.capabilityService.getCapabilities(input.emailServiceId);
      excludedFolder = capabilities.trashFolderPath;
    } else if (input.folderPaths.length === 0) {
      throw new EmailOrganizationActionError(
        "VALIDATION_FAILED",
        "folderPaths must contain at least one folder when provided.",
        false
      );
    }
    // R6-02: the cursor binds to the EFFECTIVE folder scope — the explicit
    // folderPaths when given, otherwise ALL-LOCAL plus the resolved Trash
    // exclusion. Hashing null (R5-09) let an Inbox cursor replay against
    // Archive and skip or repeat rows.
    const localScope = input.folderPaths
      ? [...input.folderPaths]
      : ["__ALL_LOCAL__", ...(excludedFolder !== null ? [`exclude:${excludedFolder}`] : [])];
    // R5-09: the continuation cursor feeds the model's keyset predicate.
    const keysetBefore = decodeLocalCursor(input.cursor, searchQueryHash(input, localScope));
    const result = await this.messageModule.searchForOrganization({
      emailServiceId: input.emailServiceId,
      excludeFolderPath: excludedFolder ?? undefined,
      folderPaths: input.folderPaths,
      fromAddress: input.fromAddress,
      subject: input.subject,
      receivedFrom: input.receivedFrom ? new Date(input.receivedFrom) : undefined,
      receivedTo: input.receivedTo ? new Date(input.receivedTo) : undefined,
      unreadOnly: input.unreadOnly,
      hasAttachments: input.hasAttachments,
      keysetBefore,
      limit: pageSize,
    });
    const messageIds = result.rows.map((row) => row.id);
    const [folders, forwardedByMessageId] = await Promise.all([
      this.locationModule.readByMessageIds(messageIds),
      this.operationModule.findForwardedRecipientsByMessageIds(messageIds),
    ]);
    const folderByMessageId = new Map(folders.map((row) => [row.messageId, row.folderPath]));
    const lastRow = result.rows[result.rows.length - 1];
    return {
      source: "local",
      emailServiceId: input.emailServiceId,
      searchedFolders: input.folderPaths ? [...input.folderPaths] : ["ALL_LOCAL"],
      failedFolders: [],
      rows: result.rows.map((row) => ({
        messageId: row.id,
        providerUid: row.providerUid,
        folderPath: folderByMessageId.get(row.id) ?? null,
        fromAddress: row.fromAddress,
        subject: row.subject,
        receivedAt: row.receivedAt.toISOString(),
        isUnread: row.isUnread === 1,
        hasAttachments: row.hasAttachments === 1,
        forwardedTo: forwardedByMessageId[row.id] ?? [],
      })),
      totalMatched: result.totalMatched,
      complete: !result.truncated,
      truncated: result.truncated,
      nextCursor:
        result.truncated && lastRow !== undefined
          ? encodeCursor({
              v: 1,
              q: searchQueryHash(input, localScope),
              receivedAt: lastRow.receivedAt.toISOString(),
              id: lastRow.id,
            })
          : null,
      lastSyncAt: service.lastReceiveSyncAt ? service.lastReceiveSyncAt.toISOString() : null,
      limitation:
        excludedFolder !== null
          ? `Unscoped local search: messages in ${excludedFolder} are excluded (Trash is searched only when explicitly listed).`
          : null,
    };
  }

  /**
   * Bounded server scan (design §11): IMAP SEARCH per folder, capped at
   * 1000 candidates; the scan advances window-by-window INSIDE a folder
   * until the page fills or the folder is exhausted, so continuation
   * resumes at the exact (folder, matched-UID offset) actually consumed —
   * including candidates dropped by the exact date filter (R5-09).
   */
  private async searchServer(
    input: OrganizationSearchInput
  ): Promise<OrganizationSearchResult> {
    const receiveConfig = await this.loadServerReceiveConfig(input.emailServiceId);
    const { folders, pageSize } = validateServerSearchInput(input, receiveConfig);
    const queryHash = searchQueryHash(input, folders);
    const cursorState = decodeServerCursor(input.cursor, queryHash, folders.length);
    const scan = await this.scanServerFolders({
      input,
      receiveConfig,
      folders,
      pageSize,
      cursorState,
    });

    const pageCutShort = scan.rows.length >= pageSize;
    const nextCursor =
      !scan.foldersExhausted && scan.resumePosition !== null
        ? encodeCursor({
            v: 1,
            q: queryHash,
            folderIndex: scan.resumePosition.folderIndex,
            resumeUid: scan.resumePosition.resumeUid,
          })
        : null;

    const scanFinished =
      !scan.capped &&
      !scan.budgetExhausted &&
      scan.failedFolders.length === 0 &&
      !pageCutShort &&
      scan.foldersExhausted;

    return {
      source: "server",
      emailServiceId: input.emailServiceId,
      searchedFolders: scan.searchedFolders,
      failedFolders: scan.failedFolders,
      rows: scan.rows,
      totalMatched: scanFinished ? scan.rows.length : null,
      complete: scanFinished,
      truncated: pageCutShort,
      lastSyncAt: null,
      limitation: buildServerLimitation({
        capped: scan.capped,
        budgetExhausted: scan.budgetExhausted,
        failedFolders: scan.failedFolders,
        scanFinished,
      }),
      nextCursor,
    };
  }

  private async loadServerReceiveConfig(
    emailServiceId: number
  ): Promise<EmailReceiveConnectionConfig> {
    const receiveConfig: EmailReceiveConnectionConfig | null =
      await this.serviceModule.getEmailServiceReceiveConfig(emailServiceId);
    if (!receiveConfig) {
      throw new EmailOrganizationActionError(
        "ACCOUNT_NOT_AVAILABLE",
        "Account receive configuration is unavailable.",
        false
      );
    }
    return receiveConfig;
  }

  private async scanServerFolders(params: {
    input: OrganizationSearchInput;
    receiveConfig: EmailReceiveConnectionConfig;
    folders: readonly string[];
    pageSize: number;
    cursorState: { folderIndex: number; resumeUid: number };
  }): Promise<{
    rows: OrganizationSearchResultRow[];
    failedFolders: Array<{ folderPath: string; reasonCode: string }>;
    searchedFolders: string[];
    capped: boolean;
    budgetExhausted: boolean;
    foldersExhausted: boolean;
    resumePosition: { folderIndex: number; resumeUid: number } | null;
  }> {
    const { input, receiveConfig, folders, pageSize, cursorState } = params;
    const state = {
      rows: [] as OrganizationSearchResultRow[],
      failedFolders: [] as Array<{ folderPath: string; reasonCode: string }>,
      searchedFolders: [] as string[],
      candidatesSeen: 0,
      capped: false,
      budgetExhausted: false,
      foldersExhausted: true,
      resumePosition: null as { folderIndex: number; resumeUid: number } | null,
      deadline: Date.now() + SERVER_SCAN_BUDGET_MS,
      fromMs: input.receivedFrom ? new Date(input.receivedFrom).getTime() : null,
      toMs: input.receivedTo ? new Date(input.receivedTo).getTime() : null,
    };

    for (let folderIndex = cursorState.folderIndex; folderIndex < folders.length; folderIndex += 1) {
      const startUid = folderIndex === cursorState.folderIndex ? cursorState.resumeUid : 0;
      const stopped = await this.scanSingleServerFolder({
        input,
        receiveConfig,
        folder: folders[folderIndex],
        folderIndex,
        startUid,
        pageSize,
        state,
      });
      if (stopped) break;
    }

    return {
      rows: state.rows,
      failedFolders: state.failedFolders,
      searchedFolders: state.searchedFolders,
      capped: state.capped,
      budgetExhausted: state.budgetExhausted,
      foldersExhausted: state.foldersExhausted,
      resumePosition: state.resumePosition,
    };
  }

  private async scanSingleServerFolder(params: {
    input: OrganizationSearchInput;
    receiveConfig: EmailReceiveConnectionConfig;
    folder: string;
    folderIndex: number;
    startUid: number;
    pageSize: number;
    state: {
      rows: OrganizationSearchResultRow[];
      failedFolders: Array<{ folderPath: string; reasonCode: string }>;
      searchedFolders: string[];
      candidatesSeen: number;
      capped: boolean;
      budgetExhausted: boolean;
      foldersExhausted: boolean;
      resumePosition: { folderIndex: number; resumeUid: number } | null;
      deadline: number;
      fromMs: number | null;
      toMs: number | null;
    };
  }): Promise<boolean> {
    const { input, receiveConfig, folder, folderIndex, pageSize, state } = params;
    let resumeUid = params.startUid;

    for (;;) {
      const limitReason = checkServerScanLimit(state, pageSize);
      if (limitReason !== null) {
        recordServerLimitStop(state, limitReason, folderIndex, resumeUid);
        return true;
      }

      const windowCap = Math.min(SERVER_SCAN_WINDOW, SERVER_SCAN_CANDIDATE_CAP - state.candidatesSeen);
      const result = await this.adapter.searchUids(receiveConfig, folder, {
        fromAddress: input.fromAddress,
        subject: input.subject,
        since: input.receivedFrom ? new Date(input.receivedFrom) : undefined,
        before: input.receivedTo ? new Date(input.receivedTo) : undefined,
        unreadOnly: input.unreadOnly,
        cap: windowCap,
        resumeUid,
      });

      if (result.status !== "listed") {
        state.failedFolders.push({ folderPath: folder, reasonCode: result.reasonCode });
        state.resumePosition = { folderIndex, resumeUid };
        state.foldersExhausted = false;
        return true;
      }

      state.searchedFolders.push(folder);
      state.candidatesSeen += result.candidates.length;
      const consumed = consumeServerCandidates({
        candidates: result.candidates,
        folder,
        pageSize,
        fromMs: state.fromMs,
        toMs: state.toMs,
        resumeUid,
        rows: state.rows,
      });
      resumeUid = consumed.lastConsumedUid;
      if (consumed.pageFilled) {
        state.resumePosition = { folderIndex, resumeUid };
        state.foldersExhausted = false;
        return true;
      }
      if (result.candidates.length < windowCap) {
        return false;
      }
    }
  }
}

function recordServerLimitStop(
  state: {
    capped: boolean;
    budgetExhausted: boolean;
    resumePosition: { folderIndex: number; resumeUid: number } | null;
    foldersExhausted: boolean;
  },
  limitReason: "page" | "capped" | "budget",
  folderIndex: number,
  resumeUid: number
): void {
  if (limitReason === "capped") state.capped = true;
  if (limitReason === "budget") state.budgetExhausted = true;
  state.resumePosition = { folderIndex, resumeUid };
  state.foldersExhausted = false;
}

function validateServerSearchInput(
  input: OrganizationSearchInput,
  receiveConfig: EmailReceiveConnectionConfig
): { folders: string[]; pageSize: number } {
  const folders = input.folderPaths && input.folderPaths.length > 0
    ? [...input.folderPaths]
    : [receiveConfig.folder];
  if (folders.length === 0) {
    throw new EmailOrganizationActionError(
      "VALIDATION_FAILED",
      "folderPaths must contain at least one folder when provided.",
      false
    );
  }
  if (input.hasAttachments !== undefined) {
    throw new EmailOrganizationActionError(
      "VALIDATION_FAILED",
      "Attachment presence cannot be evaluated by a server search; use source: 'local' or drop the hasAttachments filter.",
      false
    );
  }
  const pageSize = Math.min(Math.max(input.pageSize ?? 25, 1), SERVER_SCAN_PAGE_MAX);
  return { folders, pageSize };
}

function checkServerScanLimit(
  state: { rows: readonly unknown[]; candidatesSeen: number; deadline: number },
  pageSize: number
): "page" | "capped" | "budget" | null {
  if (state.rows.length >= pageSize) return "page";
  if (state.candidatesSeen >= SERVER_SCAN_CANDIDATE_CAP) return "capped";
  if (Date.now() >= state.deadline) return "budget";
  return null;
}

function consumeServerCandidates(params: {
  candidates: ReadonlyArray<{
    uid: string;
    fromAddress?: string | null;
    subject?: string | null;
    date: string | null;
    // Adapter rows report unknown visibility as null; only `false` means unread.
    seen?: boolean | null;
  }>;
  folder: string;
  pageSize: number;
  fromMs: number | null;
  toMs: number | null;
  resumeUid: number;
  rows: OrganizationSearchResultRow[];
}): { pageFilled: boolean; lastConsumedUid: number } {
  let lastConsumedUid = params.resumeUid;
  for (const candidate of params.candidates) {
    if (params.rows.length >= params.pageSize) {
      return { pageFilled: true, lastConsumedUid };
    }
    const candidateUid = Number(candidate.uid);
    if (Number.isFinite(candidateUid) && candidateUid > lastConsumedUid) {
      lastConsumedUid = candidateUid;
    }
    if (!matchesDateBounds(candidate.date, params.fromMs, params.toMs)) continue;
    params.rows.push({
      messageId: null,
      providerUid: candidate.uid,
      folderPath: params.folder,
      fromAddress: candidate.fromAddress ?? "",
      subject: candidate.subject ?? "",
      receivedAt: candidate.date ?? "",
      isUnread: candidate.seen === false,
      hasAttachments: null,
      forwardedTo: [],
    });
  }
  return { pageFilled: false, lastConsumedUid };
}

function matchesDateBounds(
  dateIso: string | null,
  fromMs: number | null,
  toMs: number | null
): boolean {
  const rowMs = dateIso !== null ? new Date(dateIso).getTime() : null;
  if (fromMs !== null && (rowMs === null || rowMs < fromMs)) return false;
  if (toMs !== null && (rowMs === null || rowMs >= toMs)) return false;
  return true;
}

function buildServerLimitation(params: {
  capped: boolean;
  budgetExhausted: boolean;
  failedFolders: ReadonlyArray<{ folderPath: string; reasonCode: string }>;
  scanFinished: boolean;
}): string {
  const limitationParts: string[] = [];
  if (params.capped) {
    limitationParts.push(
      `The server scan stopped at the ${SERVER_SCAN_CANDIDATE_CAP}-candidate bound; results are incomplete and not an exact total.`
    );
  }
  if (params.budgetExhausted) {
    limitationParts.push(
      `The server scan exceeded its ${Math.round(SERVER_SCAN_BUDGET_MS / 1000)}s budget; remaining folders were not searched.`
    );
  }
  if (params.failedFolders.length > 0) {
    limitationParts.push(
      `${params.failedFolders.length} folder(s) could not be searched (${params.failedFolders.map((f) => f.reasonCode).join(", ")}).`
    );
  }
  if (!params.capped && !params.budgetExhausted && params.failedFolders.length === 0) {
    limitationParts.push(
      "Server metadata is a bounded scan, not an exact total; attachment presence is not server-filtered and reports unknown."
    );
  }
  if (!params.scanFinished) {
    limitationParts.push("rows is the current page, not a matched total.");
  }
  return limitationParts.join(" ");
}

/** Opaque cursor payload: version + query binding + mode position. */
interface SearchCursorPayload {
  readonly v: number;
  readonly q: string;
}

function encodeCursor(payload: SearchCursorPayload & Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
}

/** Stable binding of account + normalized filters (+ folder scope) → hash. */
function searchQueryHash(
  input: OrganizationSearchInput,
  folders: readonly string[] | null
): string {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        emailServiceId: input.emailServiceId,
        folders,
        fromAddress: input.fromAddress?.trim().toLowerCase() ?? null,
        subject: input.subject?.trim() ?? null,
        receivedFrom: input.receivedFrom ?? null,
        receivedTo: input.receivedTo ?? null,
        unreadOnly: input.unreadOnly === true,
        hasAttachments: input.hasAttachments ?? null,
      })
    )
    .digest("hex")
    .slice(0, 16);
}

function decodeCursorBase(cursor: string | undefined, expectedQueryHash: string): Record<string, unknown> {
  if (cursor === undefined) {
    return { v: 1, q: expectedQueryHash } as Record<string, unknown>;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64").toString("utf8")) as unknown;
  } catch {
    throw new EmailOrganizationActionError(
      "VALIDATION_FAILED",
      "Invalid continuation cursor; start a fresh search.",
      false
    );
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new EmailOrganizationActionError(
      "VALIDATION_FAILED",
      "Invalid continuation cursor; start a fresh search.",
      false
    );
  }
  const record = parsed as Record<string, unknown>;
  if (record.v !== 1 || typeof record.q !== "string" || record.q !== expectedQueryHash) {
    // A cursor from a different account/query/folder scope is never
    // replayed against another search (R5-09).
    throw new EmailOrganizationActionError(
      "VALIDATION_FAILED",
      "The continuation cursor does not belong to this search; start a fresh search.",
      false
    );
  }
  return record;
}

/** R5-09: local keyset cursor → strict (receivedAt, id) position. */
function decodeLocalCursor(
  cursor: string | undefined,
  expectedQueryHash: string
): { receivedAt: Date; id: number } | undefined {
  if (cursor === undefined) return undefined;
  const record = decodeCursorBase(cursor, expectedQueryHash);
  const id = record.id;
  const receivedAt = record.receivedAt;
  if (
    typeof id !== "number" ||
    !Number.isInteger(id) ||
    id < 1 ||
    typeof receivedAt !== "string" ||
    Number.isNaN(new Date(receivedAt).getTime())
  ) {
    throw new EmailOrganizationActionError(
      "VALIDATION_FAILED",
      "Invalid continuation cursor; start a fresh search.",
      false
    );
  }
  return { receivedAt: new Date(receivedAt), id };
}

/** R5-09/R8-02: server cursor → validated (folderIndex, resumeUid) position. */
function decodeServerCursor(
  cursor: string | undefined,
  expectedQueryHash: string,
  folderCount: number
): { folderIndex: number; resumeUid: number } {
  if (cursor === undefined) {
    return { folderIndex: 0, resumeUid: 0 };
  }
  const record = decodeCursorBase(cursor, expectedQueryHash);
  const folderIndex = record.folderIndex;
  const resumeUid = record.resumeUid;
  if (
    typeof folderIndex !== "number" ||
    !Number.isInteger(folderIndex) ||
    folderIndex < 0 ||
    folderIndex >= folderCount ||
    typeof resumeUid !== "number" ||
    !Number.isInteger(resumeUid) ||
    resumeUid < 0
  ) {
    // An out-of-range folder index would scan zero folders and report a
    // bogus empty complete page; a negative or missing resume UID (e.g. a
    // pre-R8-02 index cursor) is refused — start a fresh search.
    throw new EmailOrganizationActionError(
      "VALIDATION_FAILED",
      "Invalid continuation cursor; start a fresh search.",
      false
    );
  }
  return { folderIndex, resumeUid };
}
