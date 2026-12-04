import { describe, expect, it } from "vitest";
import { TOOL_BY_ID, isRegionTool } from "../src/editor/toolRegistry";
import type { EditorTool } from "../src/types/editor";

describe("tool registry", () => {
  it("indexes tool definitions by id", () => {
    expect(TOOL_BY_ID.select.label).toBe("Edit text");
    expect(TOOL_BY_ID.text.placement).toBe("point");
    expect(TOOL_BY_ID.crop.placement).toBe("crop");
    expect(TOOL_BY_ID.erase.placement).toBe("erase");
    expect(TOOL_BY_ID["freehand-highlight"].placement).toBe("ink");
    expect(TOOL_BY_ID.erase.description).toContain("stroke portions");
    expect(TOOL_BY_ID.redact.description).toContain("remains extractable");
  });

  it("no longer registers retired tools", () => {
    for (const retired of ["table-region", "form-text", "form-checkbox"]) {
      expect((TOOL_BY_ID as Record<string, unknown>)[retired]).toBeUndefined();
    }
  });

  it("identifies region placement tools", () => {
    expect(isRegionTool("whiteout")).toBe(true);
    expect(isRegionTool("shape")).toBe(true);
  });

  it("returns false for non-region and unknown tools", () => {
    expect(isRegionTool("text")).toBe(false);
    expect(isRegionTool("nonexistent-tool" as EditorTool)).toBe(false);
  });
});
