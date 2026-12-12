import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateAuditedProposal, proposalSourceNotes, reconcileProposal, requireConsistentProposal } from "./office-proposal-audit.js";
import { officeTemplate } from "./template.js";

const values = { lightingInvestment: "1", solarInvestment: "1", waterInvestment: "1", monitorInvestment: "1",
  heatingInvestment: "1", transformerInvestment: "1", contingencyPct: "5", projectName: "示例办公楼" };

test("investment audit ties the subtotal and reserve to their inputs and blocks an inconsistent export", () => {
  const { calculations, audit } = evaluateAuditedProposal(values, {}, { solarInvestment: "造价附件 1", projectName: "不应出现在该段" });
  assert.deepEqual(audit.checks.map(row => row.status), ["passed", "passed", "passed"]);
  requireConsistentProposal(audit);
  const notes = proposalSourceNotes(audit, officeTemplate.fields, ["proposalTotalInvestment"], calculations).join(" ");
  assert.match(notes, /造价附件 1/);
  assert.match(notes, /来源待核/);
  assert.doesNotMatch(notes, /不应出现在该段/);
  calculations.proposalTotalInvestment!.value = 6.31;
  const checks = reconcileProposal(calculations, values);
  assert.equal(checks.at(-1)?.status, "failed");
  assert.throws(() => requireConsistentProposal({ ...audit, checks }), { code: "ENERGY_AMOUNT_MISMATCH" });
});

test("default sources stay separate from manually verified inputs and missing totals are pending", () => {
  const { audit, projectDefaults } = evaluateAuditedProposal({});
  assert.ok(audit.checks.every(item => item.status === "pending"));
  const key = Object.keys(audit.origins).find(id => audit.origins[id]!.kind === "default")!;
  assert.ok(key);
  const verified = evaluateAuditedProposal({ [key]: projectDefaults[key]!.value }, {}, { [key]: "手动填写" });
  assert.deepEqual(verified.audit.origins[key], { kind: "recorded", label: "手动填写" });
});
