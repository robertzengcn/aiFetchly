import type { OpenAIChatImage, ToolExecutionResult } from "@/api/aiChatApi";
import type {
  PermissionPreview,
  ImageDetail,
} from "@/entityTypes/aiImageAttachmentToolTypes";
import type {
  SkillDefinition,
  SkillExecutionContext,
} from "@/entityTypes/skillTypes";
import { randomUUID } from "crypto";
import type { AgentResult } from "@/entityTypes/agentTypes";
import type { ChatV2GeneratedImageReference } from "@/entityTypes/aiChatV2Types";
import {
  GeneratedImageReferenceError,
  type AuthorizedGeneratedImageSource,
  type GeneratedImageReferenceErrorCode,
  type PreparedGeneratedImageArtifact,
} from "@/entityTypes/generatedImageReferenceTypes";
import {
  AIImageAttachmentToolService,
  createDefaultAIImageAttachmentToolDeps,
} from "@/service/AIImageAttachmentToolService";
import { WorkspaceResolver } from "@/service/WorkspaceResolver";
import { normalizeGeneratedImageReferences } from "@/service/generatedImageReferenceNormalize";
import { getConfirmedBatchReferenceRegistry } from "@/service/ConfirmedBatchReferenceRegistry";
import { log } from "@/modules/Logger";
import type { ImageCodec } from "@/service/AIImageNormalizer";
import { ElectronNativeImageCodec } from "@/service/ElectronNativeImageCodec";
import {
  decodeDataImageUrl,
  geometryResizeTarget,
  readWorkspaceImageBytes,
  resizeImageBytes,
} from "@/service/exactImageResize";
import {
  slimOutputImage,
  type SlimmedOutputImage,
} from "@/service/persistAgentImages";

const PROCESSOR_IMAGE_EDIT = "image_edit";
const DEFAULT_CONCURRENCY = 3;
const MAX_CONCURRENCY = 3;
const MAX_BATCH_ITEMS = 50;

export type ArtifactBatchSource =
  | { readonly kind: "workspace_files"; readonly files: readonly string[] }
  | {
      readonly kind: "generated_images";
      readonly references: readonly ChatV2GeneratedImageReference[];
    };

export type ArtifactBatchInputIdentity =
  | { readonly kind: "workspace_file"; readonly path: string }
  | {
      readonly kind: "generated_image";
      readonly reference: ChatV2GeneratedImageReference;
    };

export type ArtifactBatchWorkerSource =
  | {
      readonly kind: "workspace_file";
      readonly file: string;
      /** Eagerly resolved in execute(); unchanged legacy workspace flow. */
      readonly workspaceRoot: string;
    }
  | {
      readonly kind: "generated_image";
      readonly authorized: AuthorizedGeneratedImageSource;
      readonly artifact: PreparedGeneratedImageArtifact;
    };

export interface ArtifactBatchWorkerInput {
  source: ArtifactBatchWorkerSource;
  instruction: string;
  model?: string;
  parentConversationId: string;
  detail: ImageDetail;
  signal?: AbortSignal;
}

interface ParsedBatchArgs {
  source: ArtifactBatchSource;
  instruction: string;
  processor: typeof PROCESSOR_IMAGE_EDIT;
  concurrency: number;
  detail: ImageDetail;
}

interface ArtifactBatchItemBase {
  input: ArtifactBatchInputIdentity;
  status: "completed" | "failed" | "cancelled";
  agentTaskId?: string;
  error?: string;
  errorCode?: GeneratedImageReferenceErrorCode;
  storageWarning?: string;
  durationMs: number;
}

/** Workspace-branch item. `outputFilePaths` stays on the legacy contract.
 * `outputImages` is slimmed the same way as the generated-image branch so
 * data URLs and absolute paths never ride the tool result into chat. */
interface WorkspaceBatchItemResult extends ArtifactBatchItemBase {
  outputFilePaths: string[];
  outputImages: SlimmedOutputImage[];
}

/** Generated-image branch item. Never carries application paths or bytes:
 * outputFilePaths is omitted entirely and descriptors are slimmed. */
interface GeneratedBatchItemResult extends ArtifactBatchItemBase {
  outputImages: SlimmedOutputImage[];
}

type ArtifactBatchItemResult =
  | WorkspaceBatchItemResult
  | GeneratedBatchItemResult;

export interface ArtifactBatchResult {
  status: "completed" | "partial" | "failed" | "cancelled";
  processor: typeof PROCESSOR_IMAGE_EDIT;
  requestedCount: number;
  completedCount: number;
  failedCount: number;
  cancelledCount: number;
  concurrency: number;
  items: ArtifactBatchItemResult[];
  /**
   * Safe echo of the shared batch instruction (trimmed, ≤500 chars) so the
   * renderer's Retry-failed action can resubmit exactly the original
   * instruction without the model reconstructing it.
   */
  instruction?: string;
  outputFilePaths?: string[];
  outputImages?: Array<OpenAIChatImage | SlimmedOutputImage>;
}

export interface ArtifactBatchProcessingDeps {
  resolveWorkspace: (
    conversationId: string
  ) => Promise<{ rootPath: string } | null>;
  runAgent: (input: ArtifactBatchWorkerInput) => Promise<AgentResult>;
  authorizeReferences?: (
    conversationId: string,
    references: readonly ChatV2GeneratedImageReference[]
  ) => Promise<readonly AuthorizedGeneratedImageSource[]>;
  prepareReferences?: (
    sources: readonly AuthorizedGeneratedImageSource[],
    detail: "auto" | "low" | "high",
    signal?: AbortSignal
  ) => Promise<PreparedGeneratedImageArtifact[]>;
  /**
   * Trusted consume of the user-confirmed reference set staged by the IPC
   * layer (ConfirmedBatchReferenceRegistry). Returns the confirmed list, or
   * `null` when nothing is staged for this conversation. When a set is
   * returned it IS the input list: model-supplied references are ignored.
   */
  consumeConfirmedReferences?: (
    conversationId: string
  ) => readonly ChatV2GeneratedImageReference[] | null;
  /** Codec used for exact pixel resize. Tests inject a fake codec. */
  imageCodec?: ImageCodec;
}

interface ScheduledItem {
  readonly identity: ArtifactBatchInputIdentity;
  launch: () => Promise<AgentResult>;
}

type ArtifactBatchPhase = "authorizing" | "processing" | "finalizing";

interface ArtifactBatchProgressSnapshot {
  readonly expectedCount: number;
  readonly completedCount: number;
  readonly failedCount: number;
  readonly cancelledCount: number;
  readonly runningCount: number;
}

/** Batch progress event: the standard ToolProgressEvent fields plus batch
 * counters as extra properties. The query-loop sink forwards the standard
 * five verbatim; counters stay readable by direct consumers and tests.
 * Deliberately numbers + strings only — no paths, no references. */
interface ArtifactBatchProgressEvent extends ArtifactBatchProgressSnapshot {
  readonly phase:
    | "queued"
    | "running"
    | "fetching"
    | "extracting"
    | "finalizing";
  readonly message: string;
  readonly progress: number;
  readonly partialCount: number;
}

function parseArgs(
  args: Record<string, unknown>
): { ok: true; value: ParsedBatchArgs } | { ok: false; error: string } {
  const hasFiles = args.files !== undefined;
  const hasReferences = args.generatedImageReferences !== undefined;
  if (hasFiles && hasReferences) {
    return {
      ok: false,
      error:
        "Pass either `files` or `generatedImageReferences`, not both — the sources are mutually exclusive.",
    };
  }
  if (!hasFiles && !hasReferences) {
    return {
      ok: false,
      error: "Provide either `files` or `generatedImageReferences`.",
    };
  }

  let source: ArtifactBatchSource;
  if (hasReferences) {
    const normalized = normalizeGeneratedImageReferences(
      args.generatedImageReferences,
      MAX_BATCH_ITEMS
    );
    if (!normalized.ok) {
      return { ok: false, error: `${normalized.reason}.` };
    }
    if (normalized.references.length === 0) {
      return {
        ok: false,
        error: `Provide between 1 and ${MAX_BATCH_ITEMS} unique generated image references.`,
      };
    }
    source = { kind: "generated_images", references: normalized.references };
  } else {
    if (!Array.isArray(args.files)) {
      return { ok: false, error: "`files` must be an array." };
    }
    const files: string[] = [];
    for (const file of args.files) {
      if (typeof file !== "string" || file.trim().length === 0) {
        return {
          ok: false,
          error: "Every `files` entry must be a path string.",
        };
      }
      if (!files.includes(file)) files.push(file);
    }
    if (files.length === 0 || files.length > MAX_BATCH_ITEMS) {
      return {
        ok: false,
        error: `Provide between 1 and ${MAX_BATCH_ITEMS} unique files.`,
      };
    }
    source = { kind: "workspace_files", files };
  }

  if (
    typeof args.instruction !== "string" ||
    args.instruction.trim().length === 0
  ) {
    return { ok: false, error: "`instruction` is required." };
  }
  const processor = args.processor ?? PROCESSOR_IMAGE_EDIT;
  if (processor !== PROCESSOR_IMAGE_EDIT) {
    return {
      ok: false,
      error: `Unsupported processor: ${String(processor)}.`,
    };
  }
  const rawConcurrency = args.concurrency ?? DEFAULT_CONCURRENCY;
  if (
    typeof rawConcurrency !== "number" ||
    !Number.isInteger(rawConcurrency) ||
    rawConcurrency < 1 ||
    rawConcurrency > MAX_CONCURRENCY
  ) {
    return {
      ok: false,
      error: `\`concurrency\` must be an integer from 1 to ${MAX_CONCURRENCY}.`,
    };
  }
  const rawDetail = args.detail ?? "auto";
  if (rawDetail !== "auto" && rawDetail !== "low" && rawDetail !== "high") {
    return { ok: false, error: "`detail` must be auto, low, or high." };
  }
  return {
    ok: true,
    value: {
      source,
      instruction: args.instruction.trim(),
      processor,
      concurrency: rawConcurrency,
      detail: rawDetail,
    },
  };
}

function destinationLabel(): string {
  const remote = process.env.VITE_REMOTEADD;
  if (typeof remote !== "string" || remote.length === 0) {
    return "the configured AI server";
  }
  try {
    return new URL(remote).host || remote;
  } catch {
    return remote;
  }
}

function isReferenceLike(
  value: unknown
): value is ChatV2GeneratedImageReference {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.messageId === "string" &&
    record.messageId.length > 0 &&
    typeof record.imageIndex === "number"
  );
}

function buildPermissionPreview(
  args: Record<string, unknown>
): PermissionPreview | undefined {
  if (Array.isArray(args.files)) {
    const items = args.files
      .filter(
        (file): file is string => typeof file === "string" && file.length > 0
      )
      .slice(0, MAX_BATCH_ITEMS);
    if (items.length === 0) return undefined;
    return {
      kind: "file_transfer",
      titleKey: "aiChatV2.imageTool.permissionTitle",
      descriptionKey: "aiChatV2.imageTool.permissionDescription",
      items,
      destinationLabel: destinationLabel(),
    };
  }
  if (!Array.isArray(args.generatedImageReferences)) return undefined;
  const items = args.generatedImageReferences
    .filter(isReferenceLike)
    .slice(0, MAX_BATCH_ITEMS)
    .map(
      (reference) =>
        `message=${reference.messageId} image=${reference.imageIndex}`
    );
  if (items.length === 0) return undefined;
  return {
    kind: "file_transfer",
    titleKey: "aiChatV2.imageTool.permissionTitle",
    descriptionKey: "aiChatV2.imageTool.permissionDescription",
    items,
    destinationLabel: destinationLabel(),
  };
}

function wrapSkillResult(input: {
  toolCallId: string;
  toolName: string;
  startedAt: number;
  result: Awaited<ReturnType<AIImageAttachmentToolService["execute"]>>;
}): ToolExecutionResult {
  return {
    tool_call_id: input.toolCallId,
    tool_name: input.toolName,
    success: input.result.success,
    result: input.result.result,
    execution_time_ms: Date.now() - input.startedAt,
    ...(input.result.modelArtifacts
      ? { modelArtifacts: input.result.modelArtifacts }
      : {}),
  };
}

function createDefaultAuthorizeReferences(): NonNullable<
  ArtifactBatchProcessingDeps["authorizeReferences"]
> {
  return async (conversationId, references) => {
    const { GeneratedImageReferenceService } = await import(
      "@/service/GeneratedImageReferenceService"
    );
    return new GeneratedImageReferenceService().authorizeOnly({
      conversationId,
      references,
    });
  };
}

function createDefaultPrepareReferences(): NonNullable<
  ArtifactBatchProcessingDeps["prepareReferences"]
> {
  return async (sources, detail, signal) => {
    const { GeneratedImageReferenceService } = await import(
      "@/service/GeneratedImageReferenceService"
    );
    return new GeneratedImageReferenceService().prepareAuthorized(
      sources,
      detail,
      signal
    );
  };
}

function createDefaultDeps(): ArtifactBatchProcessingDeps {
  const resolver = new WorkspaceResolver();
  return {
    resolveWorkspace: (conversationId) => resolver.resolve(conversationId),
    authorizeReferences: createDefaultAuthorizeReferences(),
    prepareReferences: createDefaultPrepareReferences(),
    consumeConfirmedReferences: (conversationId) =>
      getConfirmedBatchReferenceRegistry().consume(conversationId),
    runAgent: async (input) => {
      // Lazy imports break the registry cycle:
      // skillsRegistry -> this tool -> AgentRuntime -> skillsRegistry.
      const [{ AgentRuntimeRegistry }, { SkillExecutor }] = await Promise.all([
        import("@/service/AgentRuntimeRegistry"),
        import("@/service/SkillExecutor"),
      ]);
      const runtime = AgentRuntimeRegistry.getRuntime();
      if (input.source.kind === "generated_image") {
        const { authorized, artifact } = input.source;
        return runtime.runSync(
          {
            agentId: "agent-generated-image-editor",
            prompt: `Process exactly one supplied image according to this instruction: ${input.instruction}`,
            taskPacket: { files: [], instruction: input.instruction },
            initialImageArtifacts: [
              {
                sourceId: `${authorized.reference.messageId}:${authorized.reference.imageIndex}`,
                fileName: artifact.fileName,
                mimeType: artifact.mimeType,
                dataUrl: artifact.dataUrl,
                detail: artifact.detail,
              },
            ],
            parentConversationId: input.parentConversationId,
            model: input.model,
            executionMode: "foreground",
          },
          { signal: input.signal }
        );
      }
      const file = input.source.file;
      const workspaceRoot = input.source.workspaceRoot;
      const imageDeps = createDefaultAIImageAttachmentToolDeps({
        destinationLabel: destinationLabel(),
      });
      const attachmentService = new AIImageAttachmentToolService({
        ...imageDeps,
        resolveWorkspace: async () => ({ rootPath: workspaceRoot }),
      });
      return runtime.runSync(
        {
          agentId: "agent-batch-worker",
          prompt: `Process exactly one image. Apply this instruction: ${input.instruction}`,
          taskPacket: {
            files: [file],
            instruction: input.instruction,
          },
          parentConversationId: input.parentConversationId,
          model: input.model,
          executionMode: "foreground",
        },
        {
          signal: input.signal,
          executeTool: async (name, _args, context) => {
            if (name === "attach_local_images") {
              const startedAt = Date.now();
              const result = await attachmentService.execute(
                { paths: [file], detail: input.detail },
                context
              );
              return wrapSkillResult({
                toolCallId: context.toolCallId,
                toolName: name,
                startedAt,
                result,
              });
            }
            return SkillExecutor.execute(name, _args, context);
          },
        }
      );
    },
  };
}

/** Longest instruction echo kept in results — retry reuse only needs the
 * operative text, and this keeps persisted tool results bounded. */
const RESULT_INSTRUCTION_ECHO_MAX_CHARS = 500;

function safeInstructionEcho(instruction: string): string | undefined {
  const trimmed = instruction.trim();
  return trimmed.length > 0
    ? trimmed.slice(0, RESULT_INSTRUCTION_ECHO_MAX_CHARS)
    : undefined;
}

function summarize(
  results: readonly ArtifactBatchItemResult[],
  processor: typeof PROCESSOR_IMAGE_EDIT,
  concurrency: number,
  instruction: string
): { success: boolean; result: ArtifactBatchResult } {
  const completedCount = results.filter(
    (item) => item.status === "completed"
  ).length;
  const failedCount = results.filter((item) => item.status === "failed").length;
  const cancelledCount = results.filter(
    (item) => item.status === "cancelled"
  ).length;
  const outputImages: Array<OpenAIChatImage | SlimmedOutputImage> =
    results.flatMap((item) => item.outputImages);
  const outputFilePaths = results.flatMap((item) =>
    "outputFilePaths" in item ? item.outputFilePaths : []
  );
  const status: ArtifactBatchResult["status"] =
    cancelledCount === results.length
      ? "cancelled"
      : completedCount === results.length
      ? "completed"
      : completedCount > 0
      ? "partial"
      : "failed";
  const instructionEcho = safeInstructionEcho(instruction);
  return {
    success: completedCount > 0,
    result: {
      status,
      processor,
      requestedCount: results.length,
      completedCount,
      failedCount,
      cancelledCount,
      concurrency,
      items: [...results],
      ...(instructionEcho ? { instruction: instructionEcho } : {}),
      ...(outputFilePaths.length > 0 ? { outputFilePaths } : {}),
      ...(outputImages.length > 0 ? { outputImages } : {}),
    },
  };
}

function referenceKey(reference: ChatV2GeneratedImageReference): string {
  return `${reference.messageId}:${reference.imageIndex}`;
}

function failedReferenceItems(
  references: readonly ChatV2GeneratedImageReference[],
  error: string,
  errorCode: GeneratedImageReferenceErrorCode
): ArtifactBatchItemResult[] {
  return references.map((reference) => ({
    input: { kind: "generated_image", reference },
    status: "failed",
    outputImages: [],
    error,
    errorCode,
    durationMs: 0,
  }));
}

export class ArtifactBatchProcessingService {
  constructor(
    private readonly deps: ArtifactBatchProcessingDeps = createDefaultDeps()
  ) {}

  async execute(
    args: Record<string, unknown>,
    context: SkillExecutionContext
  ): Promise<{
    success: boolean;
    result: ArtifactBatchResult | { error: string };
  }> {
    const parsed = parseArgs(args);
    if (!parsed.ok) return { success: false, result: { error: parsed.error } };
    const batch = parsed.value;
    if (batch.source.kind === "generated_images") {
      // Consume the user-confirmed reference set FIRST. Once present it is
      // the authoritative input list: model-supplied generatedImageReferences
      // are ignored entirely (they may conflict, be reordered, or omit items
      // the user confirmed). The staged set still goes through authorization.
      // Code-only note — never logs reference identities or user content.
      const staged =
        this.deps.consumeConfirmedReferences?.(context.conversationId) ?? null;
      if (staged !== null && staged.length > 0) {
        log.info(
          `[process_artifact_batch] using user-confirmed reference set count=${staged.length} conversation=${context.conversationId} (model-supplied generatedImageReferences ignored)`
        );
        return this.executeGeneratedSources(staged, batch, context);
      }
      return this.executeGeneratedSources(
        batch.source.references,
        batch,
        context
      );
    }

    const workspace = await this.deps.resolveWorkspace(context.conversationId);
    if (!workspace) {
      return {
        success: false,
        result: {
          error:
            "An approved workspace is required for artifact batch processing.",
        },
      };
    }
    const items: ScheduledItem[] = batch.source.files.map((file) => ({
      identity: { kind: "workspace_file", path: file },
      launch: async () => {
        const local = await this.maybeLocalResize(batch.instruction, async () =>
          readWorkspaceImageBytes(workspace.rootPath, file)
        );
        if (local) return local;
        return this.deps.runAgent({
          source: {
            kind: "workspace_file",
            file,
            workspaceRoot: workspace.rootPath,
          },
          instruction: batch.instruction,
          model: context.model,
          parentConversationId: context.conversationId,
          detail: batch.detail,
          signal: context.signal,
        });
      },
    }));
    return this.processItems(
      items,
      batch.processor,
      batch.concurrency,
      context,
      batch.instruction
    );
  }

  private async executeGeneratedSources(
    references: readonly ChatV2GeneratedImageReference[],
    batch: ParsedBatchArgs,
    context: SkillExecutionContext
  ): Promise<{
    success: boolean;
    result: ArtifactBatchResult | { error: string };
  }> {
    const authorize = this.deps.authorizeReferences;
    if (!authorize) {
      return summarize(
        failedReferenceItems(
          references,
          "Authorization for generated image references is unavailable.",
          "generated_image_reference_invalid"
        ),
        batch.processor,
        batch.concurrency,
        batch.instruction
      );
    }
    let authorizedSources: readonly AuthorizedGeneratedImageSource[];
    try {
      authorizedSources = await authorize(context.conversationId, references);
    } catch (error: unknown) {
      // authorizeOnly is all-or-nothing, so a rejection here fails every
      // requested reference in input order. Valid-sibling continuation is
      // handled per-item by the JIT prepare stage below.
      const code: GeneratedImageReferenceErrorCode =
        error instanceof GeneratedImageReferenceError
          ? error.code
          : "generated_image_reference_invalid";
      const message = error instanceof Error ? error.message : String(error);
      return summarize(
        failedReferenceItems(references, message, code),
        batch.processor,
        batch.concurrency,
        batch.instruction
      );
    }
    const prepare =
      this.deps.prepareReferences ?? createDefaultPrepareReferences();
    const authorizedByKey = new Map(
      authorizedSources.map((source) => [
        referenceKey(source.reference),
        source,
      ])
    );
    const items: ScheduledItem[] = references.map((reference) => ({
      identity: { kind: "generated_image", reference },
      launch: async () => {
        const authorized = authorizedByKey.get(referenceKey(reference));
        if (!authorized) {
          throw new GeneratedImageReferenceError(
            "generated_image_reference_invalid"
          );
        }
        // JIT preparation inside the bounded slot: one artifact at a time,
        // scoped to this iteration so it is collectible once runSync resolves.
        const [artifact] = await prepare(
          [authorized],
          batch.detail,
          context.signal
        );
        if (!artifact) {
          throw new GeneratedImageReferenceError(
            "generated_image_reference_invalid"
          );
        }
        const local = await this.maybeLocalResize(batch.instruction, async () =>
          decodeDataImageUrl(artifact.dataUrl)
        );
        if (local) return local;
        return this.deps.runAgent({
          source: { kind: "generated_image", authorized, artifact },
          instruction: batch.instruction,
          model: context.model,
          parentConversationId: context.conversationId,
          detail: batch.detail,
          signal: context.signal,
        });
      },
    }));
    return this.processItems(
      items,
      batch.processor,
      batch.concurrency,
      context,
      batch.instruction
    );
  }

  private async processItems(
    items: readonly ScheduledItem[],
    processor: typeof PROCESSOR_IMAGE_EDIT,
    concurrency: number,
    context: SkillExecutionContext,
    instruction: string
  ): Promise<{ success: boolean; result: ArtifactBatchResult }> {
    const snapshot = {
      expectedCount: items.length,
      completedCount: 0,
      failedCount: 0,
      cancelledCount: 0,
      runningCount: 0,
    };
    const emitProgressEvent = (phase: ArtifactBatchPhase): void => {
      if (!context.emitProgress) return;
      const settled =
        snapshot.completedCount +
        snapshot.failedCount +
        snapshot.cancelledCount;
      const event: ArtifactBatchProgressEvent = {
        phase: phase === "finalizing" ? "finalizing" : "running",
        message:
          `${phase} completed=${snapshot.completedCount}` +
          ` failed=${snapshot.failedCount}` +
          ` cancelled=${snapshot.cancelledCount}` +
          ` running=${snapshot.runningCount}`,
        progress:
          Math.round((settled / Math.max(1, snapshot.expectedCount)) * 100) /
          100,
        partialCount: snapshot.completedCount,
        expectedCount: snapshot.expectedCount,
        completedCount: snapshot.completedCount,
        failedCount: snapshot.failedCount,
        cancelledCount: snapshot.cancelledCount,
        runningCount: snapshot.runningCount,
      };
      try {
        context.emitProgress?.(event);
      } catch {
        // progress is best-effort; never fail the batch over a dead sink
      }
    };

    emitProgressEvent("authorizing");
    const results: ArtifactBatchItemResult[] = new Array(items.length);
    let nextIndex = 0;
    const runNext = async (): Promise<void> => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        const item = items[index];
        if (context.signal?.aborted) {
          snapshot.cancelledCount += 1;
          emitProgressEvent("processing");
          results[index] =
            item.identity.kind === "generated_image"
              ? {
                  input: item.identity,
                  status: "cancelled",
                  outputImages: [],
                  error: "Batch processing was cancelled.",
                  errorCode: "generated_image_batch_cancelled",
                  durationMs: 0,
                }
              : {
                  input: item.identity,
                  status: "cancelled",
                  outputFilePaths: [],
                  outputImages: [],
                  error: "Batch processing was cancelled.",
                  durationMs: 0,
                };
          continue;
        }
        const startedAt = Date.now();
        snapshot.runningCount += 1;
        emitProgressEvent("processing");
        try {
          const agent = await item.launch();
          const outputImages = agent.outputImages ?? [];
          const completed =
            agent.status === "completed" && outputImages.length > 0;
          const status: ArtifactBatchItemResult["status"] = completed
            ? "completed"
            : context.signal?.aborted
            ? "cancelled"
            : "failed";
          snapshot.runningCount -= 1;
          if (status === "completed") snapshot.completedCount += 1;
          else if (status === "cancelled") snapshot.cancelledCount += 1;
          else snapshot.failedCount += 1;
          emitProgressEvent("processing");
          const base = {
            input: item.identity,
            status,
            agentTaskId: agent.agentTaskId,
            ...(!completed
              ? {
                  error:
                    agent.errorMessage ??
                    agent.parseWarning ??
                    "The provider returned no generated artifact for this input.",
                }
              : {}),
            ...(agent.storageWarning
              ? { storageWarning: agent.storageWarning }
              : {}),
            durationMs: Date.now() - startedAt,
          };
          results[index] =
            item.identity.kind === "generated_image"
              ? {
                  ...base,
                  outputImages: outputImages.map(slimOutputImage),
                }
              : {
                  ...base,
                  outputFilePaths: agent.outputFilePaths ?? [],
                  outputImages: outputImages.map(slimOutputImage),
                };
        } catch (error) {
          const cancelled = context.signal?.aborted === true;
          snapshot.runningCount -= 1;
          if (cancelled) snapshot.cancelledCount += 1;
          else snapshot.failedCount += 1;
          emitProgressEvent("processing");
          results[index] =
            item.identity.kind === "generated_image"
              ? {
                  input: item.identity,
                  status: cancelled ? "cancelled" : "failed",
                  outputImages: [],
                  error: error instanceof Error ? error.message : String(error),
                  ...(!cancelled &&
                  error instanceof GeneratedImageReferenceError
                    ? { errorCode: error.code }
                    : {}),
                  durationMs: Date.now() - startedAt,
                }
              : {
                  input: item.identity,
                  status: cancelled ? "cancelled" : "failed",
                  outputFilePaths: [],
                  outputImages: [],
                  error: error instanceof Error ? error.message : String(error),
                  durationMs: Date.now() - startedAt,
                };
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(concurrency, items.length) }, () =>
        runNext()
      )
    );
    emitProgressEvent("finalizing");
    return summarize(results, processor, concurrency, instruction);
  }

  /** Resample the source when the instruction is only an exact pixel size.
   * Returns null so the caller keeps the generative edit path.
   */
  private async maybeLocalResize(
    instruction: string,
    load: () => Promise<{ buffer: Buffer; mimeType: string }>
  ): Promise<AgentResult | null> {
    const target = geometryResizeTarget(instruction);
    if (!target) return null;
    const source = await load();
    const codec = this.deps.imageCodec ?? new ElectronNativeImageCodec();
    const resized = resizeImageBytes(
      source.buffer,
      source.mimeType,
      target,
      codec
    );
    const extension = resized.mimeType === "image/png" ? "png" : "jpg";
    return {
      agentTaskId: `local-resize-${randomUUID()}`,
      agentId: "local-exact-resize",
      agentVersion: 1,
      status: "completed",
      output: {
        summary: `Resized image to ${resized.width}x${resized.height} pixels.`,
      },
      text: `Resized image to ${resized.width}×${resized.height} pixels.`,
      toolCallsCount: 0,
      sourceUrls: [],
      outputImages: [
        {
          type: "image",
          delivery: "data_url",
          url: resized.dataUrl,
          mime_type: resized.mimeType,
          width: resized.width,
          height: resized.height,
          file_name: `resized-${resized.width}x${resized.height}.${extension}`,
        },
      ],
    };
  }
}

export const PROCESS_ARTIFACT_BATCH_TOOL: SkillDefinition = {
  name: "process_artifact_batch",
  description:
    "Process many images with one instruction using bounded concurrent, isolated provider operations. " +
    "Two mutually exclusive sources: pass `files` with exact workspace file paths, or pass `generatedImageReferences` identifying AI-generated images already produced in this conversation (no workspace required). " +
    "Pass exactly one source, never both. " +
    "Use this for editing 2 or more images; do not attach several editable images in one request and do not spawn one run_subagent call per image. " +
    "The tool preserves an input-to-output mapping, reports per-item results carrying the original identities, and returns generated artifacts for automatic chat rendering. " +
    "Edited images appear in the chat as new images. Do not call export_generated_artifacts afterward, and do not overwrite the source files, unless the user explicitly asked to save a copy into the workspace. " +
    "If some items fail or are cancelled, call the tool again passing only those failed/cancelled items to retry them. " +
    "Never copy app-managed paths with shell_execute. " +
    "Currently processor='image_edit' is supported. The operation is asynchronous and the runtime waits for the batch job result.",
  parameters: {
    type: "object",
    properties: {
      files: {
        type: "array",
        description:
          "Exact workspace file paths to process, from 1 to 50 unique items. Mutually exclusive with generatedImageReferences.",
        items: { type: "string", minLength: 1 },
        minItems: 1,
        maxItems: MAX_BATCH_ITEMS,
        uniqueItems: true,
      },
      generatedImageReferences: {
        type: "array",
        description:
          "Opaque references to AI-generated images from this conversation, from 1 to 50 unique items. Each entry needs the assistant messageId and the zero-based imageIndex within that message. Requires no workspace. Mutually exclusive with files.",
        items: {
          type: "object",
          properties: {
            messageId: { type: "string", minLength: 1 },
            imageIndex: { type: "integer", minimum: 0, maximum: 49 },
          },
          required: ["messageId", "imageIndex"],
          additionalProperties: false,
        },
        minItems: 1,
        maxItems: MAX_BATCH_ITEMS,
        uniqueItems: true,
      },
      instruction: {
        type: "string",
        description:
          "The same operation to apply independently to every selected image.",
        minLength: 1,
      },
      processor: {
        type: "string",
        enum: [PROCESSOR_IMAGE_EDIT],
        default: PROCESSOR_IMAGE_EDIT,
      },
      concurrency: {
        type: "integer",
        minimum: 1,
        maximum: MAX_CONCURRENCY,
        default: DEFAULT_CONCURRENCY,
        description:
          "Maximum concurrent provider operations. Use 3 unless rate limits require less.",
      },
      detail: {
        type: "string",
        enum: ["auto", "low", "high"],
        default: "auto",
      },
    },
    required: ["instruction"],
    additionalProperties: false,
  },
  tier: "main",
  requiresConfirmation: true,
  permissionCategory: "filesystem",
  source: "built-in",
  async: true,
  resolveTimeoutClass: () => "async",
  supportsPartialResult: true,
  buildPermissionPreview,
  execute: async (args, context) => {
    const service = new ArtifactBatchProcessingService();
    const response = await service.execute(args, context);
    return {
      success: response.success,
      result: response.result as unknown as Record<string, unknown>,
    };
  },
};
