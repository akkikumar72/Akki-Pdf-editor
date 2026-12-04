import { FONT_CHOICES } from "../engine/fontResolver";

type FontFamilySelectProps = {
  value: string;
  onChange: (fontFamily: string) => void;
  className?: string;
  "aria-label"?: string;
};

/** A catalog font for text; the PDF export draws each with its closest standard font. */
export function FontFamilySelect({ value, onChange, className, "aria-label": ariaLabel = "Font family" }: FontFamilySelectProps) {
  const known = FONT_CHOICES.some((font) => font.label === value);
  return (
    <select aria-label={ariaLabel} className={className} value={value} onChange={(event) => onChange(event.currentTarget.value)}>
      {known ? null : <option value={value}>{value}</option>}
      {FONT_CHOICES.map((font) => (
        <option key={font.label} value={font.label}>
          {font.label}
        </option>
      ))}
    </select>
  );
}
