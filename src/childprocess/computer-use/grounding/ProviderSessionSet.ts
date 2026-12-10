/**
 * ProviderSessionSet (audit B08, design §5.5–§5.6).
 *
 * One provider's ONNX sessions (decoder + pointer head) owned as a unit so
 * that partial creation can never leak: if the pointer session fails to
 * initialize, the already-opened decoder is released before the caller falls
 * back to the next provider. A failed run marks the provider lost — the
 * sessions are released, every later run fails with the same typed
 * `backend_unavailable`, and only a worker restart (model reload) recovers.
 */
import {
  GroundingAdapterError,
  type OnnxSessionLike,
} from "@/childprocess/computer-use/grounding/GroundingModelAdapter";

export interface ProviderSessionSetInput {
  readonly provider: string;
  readonly openDecoder: () => Promise<OnnxSessionLike>;
  readonly openPointer: () => Promise<OnnxSessionLike>;
}

/** Sessions of one execution provider; released exactly once. */
export class ProviderSessionSet {
  private constructor(
    readonly provider: string,
    private readonly decoder: OnnxSessionLike,
    private readonly pointer: OnnxSessionLike
  ) {}

  private lostProvider = false;
  private released = false;

  /** True once a run failed on this provider; no further run is attempted. */
  get lost(): boolean {
    return this.lostProvider;
  }

  static async create(input: ProviderSessionSetInput): Promise<ProviderSessionSet> {
    const decoder = await input.openDecoder().catch((error: unknown) => {
      throw backendUnavailable(input.provider, "decoder init failed", error);
    });
    const pointer = await input.openPointer().catch(async (error: unknown) => {
      // Partial creation: the decoder is already open — release it before
      // the caller moves on to the next provider.
      await releaseQuietly(decoder);
      throw backendUnavailable(input.provider, "pointer init failed", error);
    });
    return new ProviderSessionSet(input.provider, decoder, pointer);
  }

  /** Run the pointer-head session; a failure is sticky and releases both. */
  async run(feeds: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.assertUsable("run");
    try {
      return (await this.pointer.run(feeds)) as Record<string, unknown>;
    } catch (error) {
      this.lostProvider = true;
      await this.release();
      throw backendUnavailable(this.provider, "provider lost mid-session", error);
    }
  }

  /** Release both sessions (pointer first); idempotent and never throws. */
  async release(): Promise<void> {
    if (this.released) {
      return;
    }
    this.released = true;
    await releaseQuietly(this.pointer);
    await releaseQuietly(this.decoder);
  }

  private assertUsable(operation: string): void {
    if (this.lostProvider || this.released) {
      throw new GroundingAdapterError({
        code: "backend_unavailable",
        message: `${this.provider}: sessions are ${this.lostProvider ? "lost" : "released"} — ${operation} refused (worker restart required)`,
      });
    }
  }
}

function backendUnavailable(provider: string, what: string, cause: unknown): GroundingAdapterError {
  return new GroundingAdapterError({
    code: "backend_unavailable",
    message: `${provider}: ${what}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });
}

async function releaseQuietly(session: OnnxSessionLike): Promise<void> {
  try {
    await session.release();
  } catch {
    // A release failure must never mask the original error.
  }
}
