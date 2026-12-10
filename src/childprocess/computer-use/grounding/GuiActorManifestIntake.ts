/**
 * GUI-Actor model manifest intake (audit R06; design §§5.3, 5.9, 7.5–7.7).
 *
 * ONE manifest path for immediate activation, deferred/restart activation and
 * the live worker load: the version directory holds the SAME canonical
 * `manifest.json` the installer validated, so the worker must read that
 * document — the plugin producer's shape (identity under `identity`) or the
 * host's installed record (flat identity fields) — and nothing else. The
 * validated identity tuple travels with the load request; when present, the
 * on-disk document is bound to it field by field, so a package whose bytes
 * disagree with what the host qualified never loads.
 *
 * Structural parsing only (no schema dependency): this module runs inside the
 * grounding worker. Every refusal is a typed `model_not_ready`.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  GUI_ACTOR_PREPROCESSING_REVISION,
} from "@/childprocess/computer-use/GuiActorPreprocessor";
import {
  GUI_ACTOR_DECODING_REVISION,
} from "@/childprocess/computer-use/GuiActorPostprocessor";
import {
  GroundingAdapterError,
} from "@/childprocess/computer-use/grounding/GroundingModelAdapter";

/** The adapter this build implements (re-exported by GuiActorOnnxAdapter). */
export const GUI_ACTOR_ADAPTER_ID = "gui-actor-onnx";
export const GUI_ACTOR_ADAPTER_VERSION = "1.0.0";
export const GUI_ACTOR_ARCHITECTURE = "gui-actor-2b-qwen2vl";

/** The validated identity tuple the host derived from the canonical document. */
export interface GuiActorModelIdentityBinding {
  readonly groundingContractVersion: number;
  readonly groundingAdapterId: string;
  readonly groundingAdapterVersion: string;
  readonly modelArchitecture: string;
  readonly preprocessingRevision: string;
  readonly decodingRevision: string;
  readonly calibrationRevision: string;
}

/** Everything the adapter needs from a qualified model manifest. */
export interface GuiActorModelManifestView {
  readonly modelArchitecture: string;
  readonly preprocessingRevision: string;
  readonly decodingRevision: string;
  /** null when the document does not declare one (host-native records). */
  readonly calibrationRevision: string | null;
  readonly graphInputs: Readonly<Record<string, string>>;
  readonly pointerOutput: string | null;
  readonly attentionOutput: string | null;
}

function notReady(message: string): GroundingAdapterError {
  return new GroundingAdapterError({ code: "model_not_ready", message });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Collect a graph's declared input tensor names into the shared set. */
function collectGraphInputs(graph: Record<string, unknown>, inputs: Set<string>): void {
  for (const input of Array.isArray(graph.inputs) ? graph.inputs : []) {
    const name = nonEmptyString(input);
    if (name !== null) inputs.add(name);
  }
}

/** Pick the first output of a graph whose name matches `pattern`, else keep it. */
function selectNamedOutput(
  firstOutput: string | null,
  graphName: string,
  pattern: RegExp,
  current: string | null
): string | null {
  if (firstOutput !== null && pattern.test(graphName) && current === null) {
    return firstOutput;
  }
  return current;
}

/** Tensor names the adapter feeds, derived from the graphs' input contracts. */
function graphBindings(graphs: readonly unknown[]): {
  graphInputs: Record<string, string>;
  pointerOutput: string | null;
  attentionOutput: string | null;
} {
  const inputs = new Set<string>();
  let pointerOutput: string | null = null;
  let attentionOutput: string | null = null;
  for (const graph of graphs) {
    if (!isRecord(graph)) continue;
    collectGraphInputs(graph, inputs);
    const outputs = Array.isArray(graph.outputs) ? graph.outputs : [];
    const firstOutput = nonEmptyString(outputs[0]);
    const graphName = nonEmptyString(graph.name) ?? "";
    pointerOutput = selectNamedOutput(firstOutput, graphName, /pointer/i, pointerOutput);
    attentionOutput = selectNamedOutput(firstOutput, graphName, /attention/i, attentionOutput);
  }
  const graphInputs: Record<string, string> = {};
  if (inputs.has("pixel_values")) graphInputs.image = "pixel_values";
  if (inputs.has("input_ids")) graphInputs.text = "input_ids";
  return { graphInputs, pointerOutput, attentionOutput };
}

/**
 * Parse a model manifest document in EITHER accepted shape. The producer's
 * canonical document is recognised by `packageKind: "grounding-model"`.
 */
export function parseGuiActorModelManifest(raw: unknown): GuiActorModelManifestView {
  if (!isRecord(raw)) {
    throw notReady("model manifest is not an object");
  }
  if (raw.packageKind === "grounding-model") {
    return parseProducerDocument(raw);
  }
  return parseHostRecord(raw);
}

function parseProducerDocument(doc: Record<string, unknown>): GuiActorModelManifestView {
  const identity = doc.identity;
  if (!isRecord(identity)) {
    throw notReady("producer model manifest has no identity section");
  }
  const graphs = Array.isArray(doc.graphs) ? doc.graphs : [];
  if (graphs.length === 0) {
    throw notReady("producer model manifest declares no graphs");
  }
  const view: GuiActorModelManifestView = {
    modelArchitecture: requireField(identity, "architecture"),
    preprocessingRevision: requireField(identity, "preprocessingRevision"),
    decodingRevision: requireField(identity, "decodingRevision"),
    calibrationRevision: nonEmptyString(identity.calibrationRevision),
    ...graphBindings(graphs),
  };
  assertImplementedRevisions(view);
  return view;
}

function parseHostRecord(doc: Record<string, unknown>): GuiActorModelManifestView {
  const view: GuiActorModelManifestView = {
    modelArchitecture: requireField(doc, "modelArchitecture"),
    preprocessingRevision: requireField(doc, "preprocessingRevision"),
    decodingRevision: requireField(doc, "decodingRevision"),
    calibrationRevision: nonEmptyString(doc.calibrationRevision),
    ...(isRecord(doc.graphInputs)
      ? { graphInputs: Object.fromEntries(
          Object.entries(doc.graphInputs).flatMap(([key, value]) => {
            const name = nonEmptyString(value);
            return name === null ? [] : [[key, name] as const];
          })
        ) }
      : { graphInputs: {} }),
    pointerOutput: nonEmptyString(doc.pointerOutput),
    attentionOutput: nonEmptyString(doc.attentionOutput),
  };
  assertImplementedRevisions(view);
  return view;
}

function requireField(record: Record<string, unknown>, field: string): string {
  const value = nonEmptyString(record[field]);
  if (value === null) {
    throw notReady(`model manifest field ${field} is missing or empty`);
  }
  return value;
}

function assertImplementedRevisions(view: GuiActorModelManifestView): void {
  if (
    view.modelArchitecture !== GUI_ACTOR_ARCHITECTURE ||
    view.preprocessingRevision !== GUI_ACTOR_PREPROCESSING_REVISION ||
    view.decodingRevision !== GUI_ACTOR_DECODING_REVISION
  ) {
    throw notReady("model package does not match this adapter's qualified processing revisions");
  }
}

/**
 * Bind a parsed document to the validated identity tuple. Every shared field
 * must agree: architecture, adapter, contract version, processing revisions
 * and the qualified calibration revision.
 */
export function assertManifestMatchesIdentity(
  view: GuiActorModelManifestView,
  expected: GuiActorModelIdentityBinding
): void {
  if (expected.groundingAdapterId !== GUI_ACTOR_ADAPTER_ID) {
    throw notReady(`validated identity names adapter "${expected.groundingAdapterId}", not ${GUI_ACTOR_ADAPTER_ID}`);
  }
  if (expected.groundingContractVersion !== 1) {
    throw notReady(`validated identity contract version ${expected.groundingContractVersion} is not implemented`);
  }
  if (view.modelArchitecture !== expected.modelArchitecture) {
    throw notReady(
      `model manifest architecture "${view.modelArchitecture}" does not match the validated "${expected.modelArchitecture}"`
    );
  }
  if (view.preprocessingRevision !== expected.preprocessingRevision) {
    throw notReady("model manifest preprocessingRevision does not match the validated identity");
  }
  if (view.decodingRevision !== expected.decodingRevision) {
    throw notReady("model manifest decodingRevision does not match the validated identity");
  }
  if (view.calibrationRevision !== null && view.calibrationRevision !== expected.calibrationRevision) {
    throw notReady(
      `model manifest calibrationRevision "${view.calibrationRevision}" does not match the validated "${expected.calibrationRevision}"`
    );
  }
}

/**
 * Read `<modelRoot>/manifest.json` — the same document the installer
 * validated — parse it, and bind it to the validated identity when supplied.
 */
export function readGuiActorModelManifest(
  modelRoot: string,
  expected?: GuiActorModelIdentityBinding
): GuiActorModelManifestView {
  const manifestPath = join(modelRoot, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw notReady("model package file missing: manifest.json");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    throw notReady(`model manifest unreadable: ${error instanceof Error ? error.message : String(error)}`);
  }
  const view = parseGuiActorModelManifest(raw);
  if (expected) {
    assertManifestMatchesIdentity(view, expected);
  }
  return view;
}
