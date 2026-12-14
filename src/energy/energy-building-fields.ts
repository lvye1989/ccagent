import { z } from "zod";
import buildingTypeData from "./office-building-type-packs.json" with { type: "json" };

const id = z.string().regex(/^[A-Za-z][A-Za-z\d]*$/u);
const field = z.object({ id, label: z.string().trim().min(1), unit: z.string().trim().min(1).optional(),
  aliases: z.array(z.string()).optional(), description: z.string().trim().min(20).optional() });
const ratio = field.extend({ numerator: id, denominator: id, scale: z.number().positive() });
export const buildingTypeDataSchema = z.object({
  label: z.string().trim().min(1),
  retainsOfficeTerms: z.boolean().default(false),
  aliases: z.array(z.string().trim().min(1)).min(1),
  evidenceFields: z.array(id),
  sectionNotes: z.record(id, z.string().trim().min(1)),
  fields: z.array(field).default([]),
  ratios: z.array(ratio).default([]),
}).strict();
export const energyBuildingTypes = Object.entries(z.record(z.string().regex(/^[a-z][a-z\d-]*$/u), buildingTypeDataSchema).parse(buildingTypeData))
  .map(([id, pack]) => ({ id, ...pack }));
export type EnergyBuildingType = typeof energyBuildingTypes[number];
export const buildingFieldDefinitions = energyBuildingTypes.flatMap(pack => pack.fields.map(field => ({ ...field, buildingLabel: pack.label })));
export const buildingRatioDefinitions = energyBuildingTypes.flatMap(pack => pack.ratios);
