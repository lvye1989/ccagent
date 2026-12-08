import type { EnergyFinance } from "./finance.js";

export type EnergyField = {
  id: string;
  label: string;
  unit?: string;
  placeholder?: string;
  aliases?: string[];
  classification?: "input" | "calculated";
  automatic?: true;
};
export type EnergyParagraphPart = string | { field: string };
export type EnergyParagraphEdit = string | EnergyParagraphPart[];
export type EnergyParagraph = {
  id: string;
  kind: "paragraph";
  style: "title" | "h1" | "h2" | "h3" | "p" | "caption" | "note";
  parts: EnergyParagraphPart[];
  formulas?: string[];
};
export type EnergyTable = {
  id: string;
  kind: "table";
  rows: EnergyParagraph[][][];
  cellSpans?: [columns: number, rows: number][][];
};
export type EnergyTemplate = { title: string; fields: EnergyField[]; blocks: (EnergyParagraph | EnergyTable)[] };
export type EnergyCalculation = { label: string; unit: string; expression: string; value: number | null; missing: string[]; displayValue?: string };
export type EnergyCalculations = Record<string, EnergyCalculation>;

type ExhibitPlacement = { id: string; after: string; title: string };
export type EnergyImage = ExhibitPlacement & { kind: "image"; assetId: string; mimeType: "image/png" | "image/jpeg" };
export type EnergyGraphic = ExhibitPlacement & { kind: "table" | "chart"; columns: string[]; rows: string[][] };
export type EnergyExhibit = EnergyImage | EnergyGraphic;
export type EnergyProduct = {
  id: string;
  type: string;
  image: string;
  parameters: { label: string; value: string }[];
  usage: string;
  source: string;
};
export type EnergySource = { id: string; name: string; kind: "document" | "image" | "audio"; status: "processed" | "failed"; detail?: string };
export type EnergyImportProgress = {
  totalFiles: number;
  fileIndex: number;
  fileName: string;
  completedFiles: number;
  filled: number;
  phase: "reading" | "model" | "applying" | "completed" | "failed";
  model?: string;
  modelLocal?: boolean;
  modelTimeoutMs?: number;
  chunksDone?: number;
  chunksTotal?: number;
  startedAt: string;
  updatedAt: string;
};
export type EnergyOption = { value: string; source: string };
export type EnergyConflict = { id: string; field: string; label: string; options: EnergyOption[]; resolved?: string };
export type EnergyMessage = { id: string; role: "user" | "assistant"; text: string };
export type OfficeChatMode = "report" | "edit" | "query";
export type EnergyChatProgress = {
  mode: OfficeChatMode;
  phase: "preparing" | "model" | "applying" | "completed" | "failed";
  totalChapters?: number;
  completedChapters?: number;
  activeChapters?: string[];
  retryingChapters?: string[];
  startedAt: string;
  updatedAt: string;
};
export type EnergyOutline = {
  added: { id: string; after: string | null; level: 1 | 2 | 3; title: string }[];
  removed: string[];
};
export type EnergyState = {
  revision: number;
  values: Record<string, string>;
  edits: Record<string, EnergyParagraphEdit>;
  exhibits: EnergyExhibit[];
  messages: EnergyMessage[];
  conflicts: EnergyConflict[];
  sources: EnergySource[];
  savedAt: string | null;
  outline?: EnergyOutline;
  financeValues?: Record<string, string>;
};
export type EnergySnapshot = {
  template: EnergyTemplate;
  state: EnergyState;
  calculations: EnergyCalculations;
  products: EnergyProduct[];
  finance: EnergyFinance;
  linkedValues: Record<string, string>;
  chatMode?: OfficeChatMode;
};
