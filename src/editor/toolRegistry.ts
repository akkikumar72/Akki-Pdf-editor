import {
  CalendarDays,
  Check,
  CircleDot,
  Crop,
  Eraser,
  FileSignature,
  FormInput,
  Highlighter,
  Image,
  Link,
  List,
  ListChecks,
  MessageSquareText,
  MousePointerClick,
  MousePointer2,
  PenLine,
  RectangleHorizontal,
  ScanText,
  Shapes,
  Signature,
  SquareCheckBig,
  Stamp,
  Strikethrough,
  Type,
  Underline,
  X,
} from "lucide-react";
import type { EditorTool } from "../types/editor";

export type ToolPlacement = "select" | "point" | "region" | "file" | "prompt" | "ink" | "crop" | "erase";

export type ToolDefinition = {
  id: EditorTool;
  label: string;
  icon: typeof MousePointer2;
  placement: ToolPlacement;
  description: string;
};

const TOOL_DEFINITIONS: ToolDefinition[] = [
  { id: "select", label: "Edit text", icon: MousePointer2, placement: "select", description: "Click detected text once to select it, then click again to edit it." },
  { id: "crop", label: "Crop", icon: Crop, placement: "crop", description: "Choose a page area, then crop the current page or every page." },
  { id: "text", label: "Text", icon: Type, placement: "point", description: "Add a new text box without changing existing PDF text." },
  { id: "link", label: "Links", icon: Link, placement: "region", description: "Draw a link region or attach a URL to selected content." },
  { id: "whiteout", label: "Whiteout", icon: Eraser, placement: "region", description: "Cover page content with an opaque white rectangle." },
  { id: "redact", label: "Redact text", icon: ScanText, placement: "region", description: "Cover text with a visual redaction. Source PDF content remains extractable." },
  { id: "redact-area", label: "Redact area", icon: ScanText, placement: "region", description: "Draw a visual redaction cover. Source PDF content remains extractable." },
  { id: "erase", label: "Erase", icon: Eraser, placement: "erase", description: "Brush across added ink to remove only the touched stroke portions." },

  { id: "form-text", label: "Text field", icon: FormInput, placement: "region", description: "Add a single-line fillable text field." },
  { id: "form-multiline", label: "Multiline", icon: MessageSquareText, placement: "region", description: "Add a multiline fillable text area." },
  { id: "form-dropdown", label: "Dropdown", icon: ListChecks, placement: "region", description: "Add a dropdown field with local options." },
  { id: "form-listbox", label: "List box", icon: List, placement: "region", description: "Add a scrollable list with one or more selected values." },
  { id: "form-radio", label: "Radio", icon: CircleDot, placement: "region", description: "Add a radio choice marker." },
  { id: "form-checkbox", label: "Checkbox", icon: SquareCheckBig, placement: "region", description: "Add an interactive checkbox." },
  { id: "form-button", label: "Button", icon: MousePointerClick, placement: "region", description: "Add an interactive reset or print button." },
  { id: "form-date", label: "Date", icon: CalendarDays, placement: "region", description: "Add a date field with a clear display format." },
  { id: "mark-check", label: "Check mark", icon: Check, placement: "point", description: "Click an existing checkbox on the page to mark it checked." },
  { id: "mark-cross", label: "Cross", icon: X, placement: "point", description: "Insert a cross immediately at the page center." },
  { id: "form-signature", label: "Signature box", icon: FileSignature, placement: "region", description: "Reserve a signature box." },

  { id: "image", label: "New image", icon: Image, placement: "file", description: "Place a local PNG or JPEG on the page." },
  { id: "stamp", label: "Stamp", icon: Stamp, placement: "point", description: "Add a labeled stamp with optional date formatting." },
  { id: "signature", label: "Signature", icon: Signature, placement: "prompt", description: "Create or place a typed/drawn/image signature." },

  { id: "annotate-text", label: "Note", icon: MessageSquareText, placement: "point", description: "Add a text note annotation." },
  { id: "callout", label: "Callout", icon: MessageSquareText, placement: "region", description: "Draw a text box with a leader pointing to page content." },
  { id: "strikeout", label: "Strike out", icon: Strikethrough, placement: "region", description: "Strike through selected text or a drawn region." },
  { id: "highlight", label: "Highlight", icon: Highlighter, placement: "region", description: "Highlight text or an area." },
  { id: "freehand-highlight", label: "Highlight", icon: Highlighter, placement: "ink", description: "Drag a broad translucent marker across the page." },
  { id: "underline", label: "Underline", icon: Underline, placement: "region", description: "Underline selected text or a drawn region." },
  { id: "draw", label: "Draw", icon: PenLine, placement: "ink", description: "Draw freehand ink." },
  { id: "ink", label: "Ink", icon: PenLine, placement: "ink", description: "Add a freehand signature-like stroke." },

  { id: "shape", label: "Rectangle", icon: RectangleHorizontal, placement: "region", description: "Draw a rectangle." },
  { id: "shape-ellipse", label: "Ellipse", icon: CircleDot, placement: "region", description: "Draw an ellipse." },
  { id: "shape-line", label: "Line", icon: PenLine, placement: "region", description: "Draw a line." },
  { id: "shape-arrow", label: "Arrow", icon: Shapes, placement: "region", description: "Draw an arrow." },
];

export const TOOL_BY_ID = Object.fromEntries(TOOL_DEFINITIONS.map((tool) => [tool.id, tool])) as Record<EditorTool, ToolDefinition>;

export function toolLabel(tool: EditorTool) {
  return TOOL_BY_ID[tool]?.label ?? tool;
}

export function isRegionTool(tool: EditorTool) {
  return TOOL_BY_ID[tool]?.placement === "region";
}
