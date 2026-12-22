/**
 * Sidebar project-actions seeding (project-folder-actions PRD, TODO-11).
 *
 * Rows are INSERTed through the sqlite3 CLI from the TEST process — the
 * app's better-sqlite3 is rebuilt for Electron's ABI, so the test process
 * cannot load it (the same route agent-task and generated-image seeding take).
 * A busy timeout rides out the app's own short-lived writes.
 *
 * The seeded shape is what the sidebar projection reads: one `workspace`
 * binding per conversation (newest row wins, key resolved the way
 * WorkspaceKeyService resolves it for a folder outside any git repository),
 * one `ai_chat_conversations` projection row, N `ai_chat_messages` rows, and
 * optionally a conversation-scoped `ai_artifacts` row and a non-terminal
 * `ai_chat_runs` envelope (the busy-denial fixture).
 */

import type { E2ETestRoot } from "../fixtures/types";
import { DB_FILE_NAME } from "./generatedImageSeed";
import { execFile, execFileSync } from "child_process";
import { promisify } from "util";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";

const execFileAsync = promisify(execFile);

export interface SeededChat {
  readonly conversationId: string;
  readonly title: string;
  /** User messages to insert (default 1). */
  readonly messages?: number;
  /** Insert a conversation-scoped artifact row for this chat. */
  readonly artifact?: boolean;
  /** Insert a non-terminal durable run envelope — makes the chat "busy". */
  readonly activeRun?: boolean;
}

export interface SeededProjectSpec {
  readonly rootPath: string;
  readonly approvalState: "approved" | "pending";
  readonly label?: string | null;
  readonly chats: readonly SeededChat[];
}

export interface SeededProject {
  readonly workspaceKey: string;
  readonly rootPath: string;
  readonly conversationIds: readonly string[];
  readonly chatIdsWithArtifact: readonly string[];
  readonly chatIdsWithActiveRun: readonly string[];
}

export interface SeededProjects {
  readonly projects: readonly SeededProject[];
  byRoot(rootPath: string): SeededProject;
}

const sqlLiteral = (value: string | null): string =>
  value === null ? "NULL" : `'${value.replace(/'/g, "''")}'`;

async function runSql(root: E2ETestRoot, sql: string): Promise<string> {
  const dbPath = path.join(root.databasePath, DB_FILE_NAME);
  const { stdout } = await execFileAsync("sqlite3", [
    dbPath,
    "-cmd",
    ".timeout 10000",
    sql,
  ]);
  return stdout.trim();
}

/**
 * The stable key WorkspaceKeyService derives for a folder: the enclosing git
 * top-level when there is one, else the real path — hashed to `ws_<32 hex>`.
 * The E2E temp root is outside any repository, but the git probe is mirrored
 * so the seeded key can never disagree with a strict `+` binding.
 */
export function workspaceKeyFor(rootPath: string): string {
  const realPath = fs.realpathSync(rootPath);
  let canonical = realPath;
  try {
    // Synchronous on purpose: this runs in the test process, not in Electron.
    const top = execFileSync(
      "git",
      ["-C", realPath, "rev-parse", "--show-toplevel"],
      { encoding: "utf8", timeout: 2_000 }
    ).trim();
    if (top.length > 0) canonical = path.resolve(top);
  } catch {
    // No git — the real path is the canonical root.
  }
  return `ws_${crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 32)}`;
}

function isoNow(offsetSeconds: number): string {
  return new Date(Date.now() + offsetSeconds * 1_000)
    .toISOString()
    .slice(0, 23)
    .replace("T", " ");
}

/** Insert every project (binding + projection + messages + optional rows). */
export async function seedProjects(
  root: E2ETestRoot,
  specs: readonly SeededProjectSpec[]
): Promise<SeededProjects> {
  if (specs.length === 0) throw new Error("seedProjects needs at least one project");
  const statements: string[] = [];
  const projects: SeededProject[] = specs.map((spec, projectIndex) => {
    const workspaceKey = workspaceKeyFor(spec.rootPath);
    const chatIdsWithArtifact: string[] = [];
    const chatIdsWithActiveRun: string[] = [];
    spec.chats.forEach((chat, chatIndex) => {
      const stamp = (messageIndex: number): string =>
        isoNow(projectIndex * -600 + chatIndex * -60 + messageIndex);
      statements.push(
        `INSERT INTO workspace (conversationId, rootPath, label, approvalState, approvedAt, revokedAt, workspaceKey, canonicalRootPath, createdAt, updatedAt) VALUES (${sqlLiteral(
          chat.conversationId
        )}, ${sqlLiteral(spec.rootPath)}, ${sqlLiteral(
          spec.label ?? null
        )}, ${sqlLiteral(spec.approvalState)}, ${
          spec.approvalState === "approved" ? sqlLiteral(stamp(0)) : "NULL"
        }, NULL, ${sqlLiteral(workspaceKey)}, ${sqlLiteral(
          fs.realpathSync(spec.rootPath)
        )}, ${sqlLiteral(stamp(0))}, ${sqlLiteral(stamp(0))});`
      );
      const messageCount = chat.messages ?? 1;
      statements.push(
        `INSERT INTO ai_chat_conversations (conversationId, workspaceKey, title, titleIsUserSet, titleSource, titleRevision, titleGenerationStatus, preview, messageCount, lastMessageAt, createdAt, updatedAt) VALUES (${sqlLiteral(
          chat.conversationId
        )}, ${sqlLiteral(workspaceKey)}, ${sqlLiteral(
          chat.title
        )}, 1, 'user', 1, 'suppressed', ${sqlLiteral(
          `preview of ${chat.title}`
        )}, ${messageCount}, ${sqlLiteral(stamp(1))}, ${sqlLiteral(
          stamp(0)
        )}, ${sqlLiteral(stamp(1))});`
      );
      for (let index = 0; index < messageCount; index += 1) {
        statements.push(
          `INSERT INTO ai_chat_messages (messageId, conversationId, role, content, timestamp, messageType, createdAt, updatedAt) VALUES (${sqlLiteral(
            `msg-${chat.conversationId}-${index + 1}`
          )}, ${sqlLiteral(chat.conversationId)}, 'user', ${sqlLiteral(
            `message ${index + 1} of ${chat.title}`
          )}, ${sqlLiteral(stamp(1))}, 'message', ${sqlLiteral(
            stamp(1)
          )}, ${sqlLiteral(stamp(1))});`
        );
      }
      if (chat.artifact) {
        chatIdsWithArtifact.push(chat.conversationId);
        statements.push(
          `INSERT INTO ai_artifacts (artifactId, conversationId, type, title, mimeType, content, version, createdAt, updatedAt) VALUES (${sqlLiteral(
            `art-${chat.conversationId}`
          )}, ${sqlLiteral(
            chat.conversationId
          )}, 'html', 'Launch checklist', 'text/html', '<p>checklist</p>', 1, ${sqlLiteral(
            stamp(1)
          )}, ${sqlLiteral(stamp(1))});`
        );
      }
      if (chat.activeRun) {
        chatIdsWithActiveRun.push(chat.conversationId);
        statements.push(
          `INSERT INTO ai_chat_runs (runId, conversationId, owner, status, queuedAt, startedAt, revision, createdAt, updatedAt) VALUES (${sqlLiteral(
            `run-${chat.conversationId}`
          )}, ${sqlLiteral(chat.conversationId)}, 'interactive', 'running', ${sqlLiteral(
            stamp(0)
          )}, ${sqlLiteral(stamp(0))}, 0, ${sqlLiteral(stamp(0))}, ${sqlLiteral(
            stamp(0)
          )});`
        );
      }
    });
    return {
      workspaceKey,
      rootPath: spec.rootPath,
      conversationIds: spec.chats.map((chat) => chat.conversationId),
      chatIdsWithArtifact,
      chatIdsWithActiveRun,
    };
  });
  await runSql(root, statements.join("\n"));
  return {
    projects,
    byRoot(rootPath: string): SeededProject {
      const found = projects.find(
        (project) => project.rootPath === rootPath
      );
      if (!found) throw new Error(`No seeded project at ${rootPath}`);
      return found;
    },
  };
}

/** Row count for a predicate — the durable oracle after a deletion. */
export async function countRows(
  root: E2ETestRoot,
  table: "ai_chat_conversations" | "ai_chat_messages" | "workspace" | "ai_artifacts" | "ai_chat_runs",
  where: string
): Promise<number> {
  const out = await runSql(root, `SELECT count(*) FROM ${table} WHERE ${where};`);
  return parseInt(out, 10) || 0;
}

/** Move a seeded run envelope to a terminal state so the chat stops being busy. */
export async function finishRun(
  root: E2ETestRoot,
  conversationId: string
): Promise<void> {
  await runSql(
    root,
    `UPDATE ai_chat_runs SET status = 'completed', finishedAt = ${sqlLiteral(
      isoNow(0)
    )}, revision = revision + 1 WHERE conversationId = ${sqlLiteral(
      conversationId
    )} AND status = 'running';`
  );
}

/** Every binding row of a conversation, newest first — approvalState oracle. */
export async function listBindings(
  root: E2ETestRoot,
  conversationId: string
): Promise<Array<{ approvalState: string; workspaceKey: string | null; label: string | null }>> {
  const out = await runSql(
    root,
    `SELECT approvalState || '|' || ifnull(workspaceKey, '') || '|' || ifnull(label, '') FROM workspace WHERE conversationId = ${sqlLiteral(
      conversationId
    )} ORDER BY id DESC;`
  );
  return out
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => {
      const [approvalState, workspaceKey, label] = line.split("|");
      return {
        approvalState,
        workspaceKey: workspaceKey || null,
        label: label || null,
      };
    });
}
