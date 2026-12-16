import type { StoredEnergy } from "./office-draft-migration.js";
import { evaluateAuditedProposal } from "./office-proposal-audit.js";
import { evaluateSurvey } from "./office-proposal-evaluation.js";
import { officeSurveyFields } from "./office-survey-form.js";
import { checkedMap, fieldById, financeFields, importFields, surveyWritableFields, validateProposalInputs, type Body } from "./office-workbench-input.js";
import { officeTemplate } from "./template.js";
import type { EnergyProduct, EnergySnapshot } from "./types.js";

export function officeProposalSnapshot({ state, provenance }: StoredEnergy, products: EnergyProduct[]): EnergySnapshot {
  const { rainwater, waterSaving, lightingOptimization, monitoringPlatform, solarPv, transformerEfficiency, ...publicState } = state;
  return { template: officeTemplate, state: publicState, ...(rainwater ? { rainwater } : {}), ...(waterSaving ? { waterSaving } : {}),
    ...(lightingOptimization && { lightingOptimization }), ...(monitoringPlatform && { monitoringPlatform }),
    ...(solarPv && { solarPv }), ...(transformerEfficiency && { transformerEfficiency }),
    ...evaluateAuditedProposal(state.values, state.financeValues, provenance), products, surveyFields: officeSurveyFields,
    surveySources: Object.fromEntries(importFields.flatMap(({ id }) => state.values[id] && provenance[id] ? [[id, provenance[id]]] : [])) };
}

export async function calculateOfficeProposal(body: Body, read: () => Promise<StoredEnergy>) {
  const values = checkedMap(body.values, fieldById, "字段", 3000);
  const { state, provenance } = await read();
  validateProposalInputs(values, state.values);
  const sources = Object.fromEntries(Object.keys(values).map(id => [id,
    state.values[id] === values[id] ? provenance[id] ?? "" : "本次编辑 · 未保存"]));
  const financeValues = body.financeValues === undefined ? {} : checkedMap(body.financeValues, financeFields, "测算参数", 3000);
  return evaluateAuditedProposal(values, financeValues, sources);
}

export function calculateOfficeSurvey(body: Body) {
  return evaluateSurvey(checkedMap(body.values, surveyWritableFields, "调研字段", 3000));
}
