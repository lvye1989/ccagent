import type { EnergyFact } from "./agent.js";

export type OfficeAuditMonthlyLedger = {
  year: number;
  table: string;
  facts: EnergyFact[];
  conflicts: ("electricity" | "water")[];
  printedSubtotals?: Partial<Record<"electricity" | "water", {
    value: string; page: number; headerStart: number; headerEnd: number; subtotalLine: number;
  }>>;
};
