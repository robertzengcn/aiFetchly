// Audit B04 (design §5.7–§5.9, CU-VISION-07/11–12): the pointer-grid decoder
// must score peaks by ABSOLUTE calibrated activation — the old decoder divided
// by the grid maximum, so a lone 0.0001 activation scored 1.0 and "resolved" —
// and must deduplicate regions BEFORE limiting candidates so a plateau cannot
// hide a genuinely distinct peak. Absent/ambiguous decodings carry no usable
// target, and a peak contradicting accessibility evidence is never resolved.
import { describe, expect, it } from "vitest";
import {
  decodePointerGrid,
  toDispatchableTarget,
  type PointerGrid,
} from "@/childprocess/computer-use/GuiActorPeakDecoder";
import { GUI_ACTOR_DEFAULT_CALIBRATION } from "@/childprocess/computer-use/GuiActorPostprocessor";
import { GroundingAdapterError } from "@/childprocess/computer-use/grounding/GroundingModelAdapter";

/** Build a zero grid of the given size with explicit "x,y" → value cells. */
function grid(
  width: number,
  height: number,
  cells: Record<string, number> = {}
): PointerGrid {
  const data = new Float32Array(width * height);
  for (const [key, value] of Object.entries(cells)) {
    const [x, y] = key.split(",").map(Number);
    data[y * width + x] = value;
  }
  return { data, width, height };
}

describe("B04: decodePointerGrid scores by absolute calibrated activation", () => {
  it("a zero grid is target_not_found with no candidates and no usable target", () => {
    const decoding = decodePointerGrid(grid(20, 20), GUI_ACTOR_DEFAULT_CALIBRATION);
    expect(decoding.outcome).toBe("target_not_found");
    expect(decoding.candidates).toEqual([]);
    expect(toDispatchableTarget(decoding)).toBeNull();
  });

  it("the reproduced defect: a lone 0.0001 activation keeps its absolute score and is absent", () => {
    const decoding = decodePointerGrid(
      grid(20, 20, { "7,11": 0.0001 }),
      GUI_ACTOR_DEFAULT_CALIBRATION
    );
    expect(decoding.outcome).toBe("target_not_found");
    expect(decoding.candidates).toHaveLength(1);
    expect(decoding.candidates[0].score).toBeCloseTo(0.0001, 6);
    expect(toDispatchableTarget(decoding)).toBeNull();
  });

  it("a strong single peak resolves with its absolute activation and cell-center geometry", () => {
    const decoding = decodePointerGrid(
      grid(20, 20, { "7,11": 0.9 }),
      GUI_ACTOR_DEFAULT_CALIBRATION
    );
    expect(decoding.outcome).toBe("resolved");
    expect(decoding.candidates[0].score).toBeCloseTo(0.9, 6);
    expect(decoding.candidates[0].nx).toBeCloseTo(7.5 / 20, 6);
    expect(decoding.candidates[0].ny).toBeCloseTo(11.5 / 20, 6);
    expect(toDispatchableTarget(decoding)).toEqual(decoding.candidates[0]);
  });

  it("never reports a score above 1 for an over-range activation", () => {
    const decoding = decodePointerGrid(grid(20, 20, { "3,3": 42 }), GUI_ACTOR_DEFAULT_CALIBRATION);
    expect(decoding.candidates[0].score).toBe(1);
  });
});

describe("B04: decodePointerGrid deduplicates regions before limiting", () => {
  it("a plateau of equal cells decodes to ONE candidate", () => {
    const plateau = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [`${4 + (i % 4)},${4 + Math.floor(i / 4)}`, 0.7])
    );
    const decoding = decodePointerGrid(grid(20, 20, plateau), GUI_ACTOR_DEFAULT_CALIBRATION);
    expect(decoding.outcome).toBe("resolved");
    expect(decoding.candidates).toHaveLength(1);
    expect(decoding.candidates[0].score).toBeCloseTo(0.7, 6);
    // The activation-weighted centre of the 4-wide × 3-tall block (cells
    // x 4..7, y 4..6), not its first cell.
    expect(decoding.candidates[0].nx).toBeCloseTo(6 / 20, 6);
    expect(decoding.candidates[0].ny).toBeCloseTo(5.5 / 20, 6);
  });

  it("a distinct peak behind a large plateau is not hidden by candidate limiting", () => {
    const plateau = Object.fromEntries(
      Array.from({ length: 16 }, (_, i) => [`${2 + (i % 4)},${2 + Math.floor(i / 4)}`, 0.6])
    );
    const decoding = decodePointerGrid(
      grid(40, 40, { ...plateau, "30,30": 0.9 }),
      GUI_ACTOR_DEFAULT_CALIBRATION
    );
    expect(decoding.candidates).toHaveLength(2);
    expect(decoding.candidates[0].score).toBeCloseTo(0.9, 6);
    expect(decoding.candidates[0].nx).toBeCloseTo(30.5 / 40, 6);
    expect(decoding.candidates[1].score).toBeCloseTo(0.6, 6);
  });

  it("adjacent peaks (one cell apart) merge into one region", () => {
    const decoding = decodePointerGrid(
      grid(20, 20, { "10,10": 0.8, "11,10": 0.7 }),
      GUI_ACTOR_DEFAULT_CALIBRATION
    );
    expect(decoding.candidates).toHaveLength(1);
    expect(decoding.outcome).toBe("resolved");
  });

  it("two separated equal peaks are target_ambiguous — never a midpoint", () => {
    const decoding = decodePointerGrid(
      grid(20, 20, { "4,10": 0.8, "15,10": 0.8 }),
      GUI_ACTOR_DEFAULT_CALIBRATION
    );
    expect(decoding.outcome).toBe("target_ambiguous");
    expect(decoding.candidates).toHaveLength(2);
    expect(decoding.candidates[0].nx).not.toBeCloseTo(0.5, 1);
    expect(toDispatchableTarget(decoding)).toBeNull();
  });

  it("a weak runner-up does not make a strong peak ambiguous", () => {
    const decoding = decodePointerGrid(
      grid(20, 20, { "4,10": 0.9, "15,10": 0.3 }),
      GUI_ACTOR_DEFAULT_CALIBRATION
    );
    expect(decoding.outcome).toBe("resolved");
  });

  it("applies the candidate cap AFTER suppression, keeping the strongest regions", () => {
    const cells: Record<string, number> = {};
    [0.5, 0.6, 0.7, 0.8, 0.9, 0.95].forEach((value, i) => {
      cells[`${2 + i * 6},10`] = value;
    });
    const decoding = decodePointerGrid(grid(40, 20, cells), GUI_ACTOR_DEFAULT_CALIBRATION);
    expect(decoding.candidates).toHaveLength(4);
    expect(decoding.candidates.map((c) => c.score)).toEqual([0.95, 0.9, 0.8, 0.7]);
  });
});

describe("B04: decodePointerGrid fail-closed inputs and AX cross-check", () => {
  const ax = { nx: 15.5 / 20, ny: 12.5 / 20, regionWidthNormalized: 0.2, regionHeightNormalized: 0.2 };

  it("rejects a non-finite grid value with a typed output_invalid", () => {
    const data = new Float32Array(4).fill(0);
    data[2] = Number.NaN;
    expect(() =>
      decodePointerGrid({ data, width: 2, height: 2 }, GUI_ACTOR_DEFAULT_CALIBRATION)
    ).toThrow(GroundingAdapterError);
  });

  it("rejects non-positive or non-integer dimensions", () => {
    expect(() => decodePointerGrid({ data: new Float32Array(0), width: 0, height: 2 }, GUI_ACTOR_DEFAULT_CALIBRATION)).toThrow(
      GroundingAdapterError
    );
    expect(() => decodePointerGrid({ data: new Float32Array(2), width: 1.5, height: 2 }, GUI_ACTOR_DEFAULT_CALIBRATION)).toThrow(
      GroundingAdapterError
    );
  });

  it("rejects a data length that does not match the dimensions", () => {
    expect(() => decodePointerGrid({ data: new Float32Array(3), width: 2, height: 2 }, GUI_ACTOR_DEFAULT_CALIBRATION)).toThrow(
      GroundingAdapterError
    );
  });

  it("a dominant peak outside the AX region with no comparable peak inside is a contradiction", () => {
    const decoding = decodePointerGrid(grid(20, 20, { "2,2": 0.9, "15,12": 0.6 }), GUI_ACTOR_DEFAULT_CALIBRATION, {
      accessibility: ax,
    });
    expect(decoding.outcome).toBe("target_ambiguous");
    expect(decoding.contradictsAccessibility).toBe(true);
    expect(toDispatchableTarget(decoding)).toBeNull();
  });

  it("AX evidence selects the AX-consistent peak when the two are within the ambiguity ratio", () => {
    const decoding = decodePointerGrid(grid(20, 20, { "2,2": 0.9, "15,12": 0.82 }), GUI_ACTOR_DEFAULT_CALIBRATION, {
      accessibility: ax,
    });
    expect(decoding.outcome).toBe("resolved");
    expect(decoding.contradictsAccessibility).toBe(false);
    expect(decoding.candidates[0].nx).toBeCloseTo(15.5 / 20, 6);
    expect(toDispatchableTarget(decoding)).toEqual(decoding.candidates[0]);
  });

  it("a top peak inside the AX region with a weak outside runner-up resolves without contradiction", () => {
    const decoding = decodePointerGrid(grid(20, 20, { "15,12": 0.9, "2,2": 0.3 }), GUI_ACTOR_DEFAULT_CALIBRATION, {
      accessibility: ax,
    });
    expect(decoding.outcome).toBe("resolved");
    expect(decoding.contradictsAccessibility).toBe(false);
    expect(decoding.candidates[0].nx).toBeCloseTo(15.5 / 20, 6);
  });
});
