import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FontFamilySelect } from "../src/components/FontFamilySelect";
import { FONT_CHOICES } from "../src/engine/fontResolver";

describe("FontFamilySelect", () => {
  it("lists every catalog font and reports the one picked", () => {
    const onChange = vi.fn();
    render(<FontFamilySelect value="Inter" onChange={onChange} className="picker" />);
    const select = screen.getByRole("combobox", { name: "Font family" }) as HTMLSelectElement;
    expect(select).toHaveClass("picker");
    expect(select.value).toBe("Inter");
    expect([...select.options].map((option) => option.value)).toEqual(FONT_CHOICES.map((font) => font.label));
    fireEvent.change(select, { target: { value: "Courier" } });
    expect(onChange).toHaveBeenCalledWith("Courier");
  });

  it("keeps a font from an older session selectable even when the catalog lacks it", () => {
    render(<FontFamilySelect aria-label="Font" value="Legacy Sans" onChange={vi.fn()} />);
    const select = screen.getByRole("combobox", { name: "Font" }) as HTMLSelectElement;
    expect(select.value).toBe("Legacy Sans");
    expect(select.options[0].value).toBe("Legacy Sans");
  });
});
