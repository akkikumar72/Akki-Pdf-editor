import { describe, expect, it, vi } from "vitest";
import { cycleFocus } from "../src/utils/focusCycle";

describe("cycleFocus", () => {
  it("leaves Tab alone when nothing is focusable", () => {
    const event = { shiftKey: false, preventDefault: vi.fn() };
    cycleFocus(event, []);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });
});
