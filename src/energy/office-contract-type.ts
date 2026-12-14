import { z } from "zod";
import { EnergyError } from "./energy-error.js";
import { parseFinanceNumber } from "./finance-math.js";
import type { OfficeDatabaseBaselineVersion } from "./office-database-baseline.js";

export const officeContractTypeSchema = z.enum(["entrusted", "shared"])
  .describe("合同类型：entrusted 为能源费用托管，shared 为节能效益分享。没有合同依据时保留待核。");
export type OfficeContractType = z.infer<typeof officeContractTypeSchema>;
export const officeContractLabels: Record<OfficeContractType, string> = { entrusted: "能源费用托管", shared: "节能效益分享" };
export const officeContractView: Record<OfficeContractType, "compliance" | "value"> = { entrusted: "compliance", shared: "value" };

type ContractEvidenceField = Pick<OfficeDatabaseBaselineVersion["projectData"]["fields"][number], "id" | "value" | "kind" | "evidenceSource">;

export function resolveOfficeContractType(fields: readonly ContractEvidenceField[] = [],
  requested?: OfficeContractType): OfficeContractType | undefined {
  const evidence = (id: string) => fields.find(field => field.id === id && field.kind === "actual" && field.evidenceSource);
  const mode = evidence("contractMode");
  if (!mode) {
    if (requested) return requested;
    const share = parseFinanceNumber(evidence("companySharePct")?.value, "%");
    return share >= 0 && share <= 100 ? "shared" : undefined;
  }
  const value = mode.value.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
  let type: OfficeContractType | undefined;
  if (/^(?:entrusted|(?:(?:定额|固定)?能源费用(?:及运维)?|能源|运维)?托管(?:型|合同|模式)*)$/u.test(value)) type = "entrusted";
  else if (/^(?:shared|(?:节能)?效益分享(?:型|合同|模式)*)$/u.test(value)) type = "shared";
  if (requested && !type) {
    throw new EnergyError(`签认基线中的合同模式「${mode.value}」无法确定测算口径，请先核对合同类型。`, 409, "ENERGY_PORTFOLIO_REVIEW_CONTRACT");
  }
  if (requested && type && requested !== type) {
    throw new EnergyError(`签认基线的合同类型为${officeContractLabels[type]}，本次选择为${officeContractLabels[requested]}。请核对合同依据。`, 409, "ENERGY_PORTFOLIO_REVIEW_CONTRACT");
  }
  return type;
}
