import type { EnergyExhibit, EnergyOutline, EnergyParagraphEdit, EnergyTemplate } from "../src/energy/types.js";

export type EnergyHeadingDisplay = { title: string; number: string; level: number };
export type EnergyOutlineEntry = { block: EnergyTemplate["blocks"][number]; custom: boolean; removed: boolean; heading?: EnergyHeadingDisplay };
export function emptyEnergyOutline(): EnergyOutline;
export function isEnergyReportRequest(message: string): boolean;
export function energyHeadingTitle(value: string): string;
export function energyOutlineEntries(blocks: EnergyTemplate["blocks"], outline?: EnergyOutline, edits?: Record<string, EnergyParagraphEdit>): EnergyOutlineEntry[];
export function energyHeadingText(heading: EnergyHeadingDisplay): string;
export function energyExhibitOrder(entries: EnergyOutlineEntry[], exhibits: EnergyExhibit[]): EnergyExhibit[];
export function energyImageCaptions(entries: EnergyOutlineEntry[], exhibits: EnergyExhibit[], titles?: Record<string, string>): Map<string, string>;
