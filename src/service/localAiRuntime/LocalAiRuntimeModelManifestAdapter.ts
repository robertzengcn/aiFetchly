/**
 * Grounding-model manifest intake (audit B05; design §§3.1, 5.3, 5.9, 7.3–7.8).
 *
 * The plugin producer publishes its own canonical manifest (`version`,
 * nested `upstream`/`identity`, `graphs`, `licences`, `files[].bytes`). The
 * host used to parse every installed manifest with its strict native shape
 * (`runtimeVersion`, flat identity fields, `license`, `files[].sizeBytes`) and
 * rejected the producer's valid document outright. This module is the single
 * intake point: the host's shape is accepted as-is, and the producer's shape
 * is accepted only through a validated, versioned conversion that also binds
 * the manifest to an adapter this build actually implements.
 *
 * Nothing here trusts the document's self-description: the adapter id must be
 * registered, its contract version, architecture and processing revisions must
 * equal what this build implements, and an explicit producer adapter version
 * must be one the registered adapter can run.
 */
import { z } from "zod";
import semver from "semver";
import { LocalAiRuntimeError, type InstalledGroundingModelManifest } from "@/entityTypes/localAiRuntimeTypes";
import {
  capabilitiesOf,
  processingRevisionsOf,
  type AdapterProcessingRevisions,
} from "@/childprocess/computer-use/grounding/GroundingAdapterRegistry";
import type { GroundingAdapterCapabilities } from "@/entityTypes/computerUseTypes";

const SHA256_HEX = /^[0-9a-f]{64}$/;
/** Contained relative path: no drive, no leading slash, no `..` segment. */
const SAFE_RELATIVE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const SEMVER = z
  .string()
  .refine((value) => semver.valid(value) !== null, "Expected a semantic version.");

const producerFileSchema = z
  .object({
    path: z.string().regex(SAFE_RELATIVE_PATH, "Expected a contained relative file path."),
    bytes: z.number().int().positive(),
    sha256: z.string().regex(SHA256_HEX, "Expected a 64-hex sha256."),
  })
  .strict();

/**
 * The producer's canonical grounding-model manifest, version 1. Sections the
 * host does not consume (export, preprocessing, limits, parityReport) are
 * tolerated; every section it DOES consume is strict.
 */
export const producerModelManifestSchemaV1 = z
  .object({
    packageKind: z.literal("grounding-model"),
    runtimeId: z.string().min(1).max(120),
    version: SEMVER,
    upstream: z
      .object({
        modelId: z.string().min(1).max(200),
        revision: z.string().min(1).max(120),
        licence: z.string().min(1).max(80),
        baseModel: z.object({ modelId: z.string().min(1).max(200), licence: z.string().min(1).max(80) }).strict(),
      })
      .strict(),
    identity: z
      .object({
        groundingContractVersion: z.number().int().positive(),
        adapterId: z.string().min(1).max(120),
        adapterVersion: SEMVER.optional(),
        architecture: z.string().min(1).max(120),
        manifestVersion: z.number().int().positive(),
        preprocessingRevision: z.string().min(1).max(120),
        decodingRevision: z.string().min(1).max(120),
        calibrationRevision: z.string().min(1).max(120),
      })
      .strict(),
    graphs: z
      .array(
        z
          .object({
            name: z.string().min(1).max(200),
            inputs: z.array(z.string().min(1)).min(1),
            outputs: z.array(z.string().min(1)).min(1),
          })
          .strict()
      )
      .min(1),
    executionProviders: z.array(z.string().min(1)).min(1),
    files: z.array(producerFileSchema).min(1),
    licences: z
      .array(z.object({ component: z.string().min(1), licence: z.string().min(1), noticePath: z.string().min(1) }).strict())
      .min(1),
  })
  .passthrough();

const installedFileSchema = z
  .object({
    path: z.string().regex(SAFE_RELATIVE_PATH),
    sizeBytes: z.number().int().positive(),
    sha256: z.string().regex(SHA256_HEX),
    url: z.string().url().optional(),
  })
  .strict();

/** The host's installed grounding-model record (what the state store persists). */
export const installedGroundingModelManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    runtimeId: z.string().min(1).max(120),
    runtimeVersion: SEMVER,
    modelManifestVersion: z.number().int().positive(),
    groundingContractVersion: z.number().int().positive(),
    groundingAdapterId: z.string().min(1).max(120),
    groundingAdapterVersion: SEMVER,
    modelArchitecture: z.string().min(1).max(120),
    preprocessingRevision: z.string().min(1).max(120),
    decodingRevision: z.string().min(1).max(120),
    calibrationRevision: z.string().min(1).max(120),
    files: z.array(installedFileSchema).min(1),
    license: z.object({ model: z.string().min(1).max(80), baseModel: z.string().min(1).max(80), baseModelId: z.string().min(1).max(200) }).strict(),
    licences: z.array(z.object({ component: z.string().min(1), licence: z.string().min(1), noticePath: z.string().min(1) }).strict()).optional(),
    graphInputs: z.record(z.string(), z.string()).optional(),
    pointerOutput: z.string().min(1).optional(),
    attentionOutput: z.string().min(1).optional(),
  })
  .strict();

type ProducerManifest = z.infer<typeof producerModelManifestSchemaV1>;

function invalid(message: string): LocalAiRuntimeError {
  return new LocalAiRuntimeError("runtime_model_manifest_invalid", `Producer model manifest rejected: ${message}`);
}

/** Tensor names the host adapter feeds, derived from the producer's graph contracts. */
function graphInputsOf(graphs: ProducerManifest["graphs"]): Record<string, string> {
  const inputs = new Set(graphs.flatMap((graph) => graph.inputs));
  const derived: Record<string, string> = {};
  if (inputs.has("pixel_values")) derived.image = "pixel_values";
  if (inputs.has("input_ids")) derived.text = "input_ids";
  return derived;
}

/**
 * Bind the producer manifest to a registered adapter and convert it into the
 * host's installed record. Rejects anything this build cannot run.
 */
export function convertProducerModelManifest(raw: unknown): InstalledGroundingModelManifest {
  const doc = parseProducerManifest(raw);
  assertUniquePaths(doc.files);
  const capabilities = requireRegisteredAdapter(doc.identity.adapterId);
  assertRevisionParity(doc, capabilities);
  const revisions = requireImplementedRevisions(doc.identity.adapterId);
  assertProcessingRevisions(doc, revisions);
  assertAdapterVersion(doc, capabilities.version);
  return toHostRecord(doc, capabilities.version);
}

function parseProducerManifest(raw: unknown): ProducerManifest {
  const parsed = producerModelManifestSchemaV1.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw invalid(`${first ? `${first.path.join(".")}: ${first.message}` : "malformed document"}`);
  }
  return parsed.data;
}

function assertUniquePaths(files: ProducerManifest["files"]): void {
  const seen = new Set<string>();
  for (const file of files) {
    if (seen.has(file.path)) throw invalid(`duplicate file path "${file.path}"`);
    seen.add(file.path);
  }
}

function requireRegisteredAdapter(adapterId: string): GroundingAdapterCapabilities {
  const capabilities = capabilitiesOf(adapterId);
  if (!capabilities) throw invalid(`adapter "${adapterId}" is not registered in this build`);
  return capabilities;
}

/** The model's contract and architecture must be what the registered adapter declares. */
function assertRevisionParity(doc: ProducerManifest, capabilities: GroundingAdapterCapabilities): void {
  if (capabilities.contractVersion !== doc.identity.groundingContractVersion) {
    throw invalid(
      `contract version ${doc.identity.groundingContractVersion} is not implemented (this build: ${capabilities.contractVersion})`
    );
  }
  if (capabilities.architecture !== doc.identity.architecture) {
    throw invalid(`architecture "${doc.identity.architecture}" is not what adapter "${doc.identity.adapterId}" declares`);
  }
}

function requireImplementedRevisions(adapterId: string): AdapterProcessingRevisions {
  const revisions = processingRevisionsOf(adapterId);
  if (!revisions) throw invalid("preprocessing/decoding revision is not implemented by this build's adapter");
  return revisions;
}

function assertProcessingRevisions(doc: ProducerManifest, revisions: AdapterProcessingRevisions): void {
  if (
    revisions.preprocessingRevision !== doc.identity.preprocessingRevision ||
    revisions.decodingRevision !== doc.identity.decodingRevision
  ) {
    throw invalid("preprocessing/decoding revision is not implemented by this build's adapter");
  }
}

/** An explicit producer adapter version must be one the registered adapter can run. */
function assertAdapterVersion(doc: ProducerManifest, registered: string): void {
  const required = doc.identity.adapterVersion;
  if (required === undefined) return;
  const sameLine = semver.major(required) === semver.major(registered) && semver.minor(required) === semver.minor(registered);
  if (!sameLine || semver.gt(required, registered)) {
    throw invalid(`adapter version ${required} cannot be run by this build's adapter ${registered}`);
  }
}

function toHostRecord(doc: ProducerManifest, registeredVersion: string): InstalledGroundingModelManifest {
  return {
    schemaVersion: 1,
    runtimeId: doc.runtimeId as InstalledGroundingModelManifest["runtimeId"],
    runtimeVersion: doc.version,
    modelManifestVersion: doc.identity.manifestVersion,
    groundingContractVersion: doc.identity.groundingContractVersion,
    groundingAdapterId: doc.identity.adapterId,
    // The producer manifest does not always pin the adapter version; the
    // registered adapter's version is the one this build runs.
    groundingAdapterVersion: doc.identity.adapterVersion ?? registeredVersion,
    modelArchitecture: doc.identity.architecture,
    preprocessingRevision: doc.identity.preprocessingRevision,
    decodingRevision: doc.identity.decodingRevision,
    calibrationRevision: doc.identity.calibrationRevision,
    files: doc.files.map((file) => ({ path: file.path, sizeBytes: file.bytes, sha256: file.sha256 })),
    license: {
      model: doc.upstream.licence,
      baseModel: doc.upstream.baseModel.licence,
      baseModelId: doc.upstream.baseModel.modelId,
    },
    licences: doc.licences,
    graphInputs: graphInputsOf(doc.graphs),
    ...(pointerGraph(doc.graphs) ? { pointerOutput: pointerGraph(doc.graphs)!.outputs[0] } : {}),
  };
}

function pointerGraph(graphs: ProducerManifest["graphs"]): ProducerManifest["graphs"][number] | undefined {
  return graphs.find((graph) => /pointer/i.test(graph.name));
}

/**
 * Parse an installed grounding-model manifest: the host's own shape first,
 * then the producer's through conversion. Anything else is a typed error.
 */
export function parseInstalledGroundingModelManifest(raw: unknown): InstalledGroundingModelManifest {
  const native = installedGroundingModelManifestSchema.safeParse(raw);
  if (native.success) {
    return native.data as InstalledGroundingModelManifest;
  }
  if (typeof raw === "object" && raw !== null && (raw as { packageKind?: unknown }).packageKind === "grounding-model") {
    return convertProducerModelManifest(raw);
  }
  const nativeIssue = native.error.issues[0];
  throw new LocalAiRuntimeError(
    "runtime_model_manifest_invalid",
    "Model manifest is neither the host's shape nor the producer's grounding-model document" +
      (nativeIssue ? ` (${nativeIssue.path.join(".")}: ${nativeIssue.message})` : "")
  );
}
