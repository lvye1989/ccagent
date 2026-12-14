import { composeDeck, type ComposeInput } from "../services/powerpoint/compose.js";
import { selectOfficeReportAnchors, type OfficeReportAnchorPack, type OfficeReportFact } from "./office-report-anchors.js";
import { surveyEvidenceGradeLabel } from "./survey-evidence-metadata.js";
import type { OfficeBuildingTypePack, OfficeReportVariant } from "./office-report-variants.js";
import type { ReportChecklistQuality } from "./report-checklist.js";
import { verifyOfficeOutputPackage } from "./office-output-package.js";

type BriefingOptions = {
  name: string;
  quality: ReportChecklistQuality;
  variant?: OfficeReportVariant;
  candidateId?: string;
  building?: OfficeBuildingTypePack;
};
type Slide = NonNullable<ComposeInput["slides"]>[number];

const surveyFields = ["facilityUse", "buildingArea", "baselineYearUsed", "baselineYear", "baselineElectricity",
  "historyElectricityKwh3", "baselineWater", "historyWaterM33", "occupants"];
const proposalSavings = ["annualElectricitySaving", "proposalTargetWaterSaving", "proposalAnnualCarbonSaving", "proposalTotalInvestment"];
const financeFields = ["finance.projectNpv", "finance.equityNpv", "finance.projectIrr", "finance.equityIrr", "finance.discountedPayback"];
const issueFields = ["lightingSurvey", "waterIssue", "equipmentLedger", "heatingSurvey", "transformerSurvey"];

function factText(fact: OfficeReportFact) {
  const value = fact.value === null ? "待核" : String(fact.value);
  const suffix = fact.value === null || !fact.unit || value.endsWith(fact.unit) ? "" : fact.unit === "%" ? "%" : ` ${fact.unit}`;
  const qualification = fact.evidenceGrade === "model_inference" ? "（待复核线索）" : fact.status === "estimated" ? "（估算）" : "";
  return `${value}${suffix}${qualification}`;
}

export async function renderOfficeReportBriefing(pack: OfficeReportAnchorPack, options: BriefingOptions) {
  const { variant, candidateId, building } = options;
  const project = pack.facts.projectName?.value;
  const projectTitle = typeof project === "string" ? project.slice(0, 100) : "合同能源管理";
  const slides: Slide[] = [{ title: projectTitle, layout: "title",
    subtitle: [variant?.title ?? "合同能源管理汇报", building?.label, options.quality === "draft" && "草稿 · 待复核"].filter(Boolean).join(" · ") }];
  function factsSlide(title: string, ids: readonly string[]) {
    const items = ids.flatMap(id => {
      const fact = pack.facts[id];
      return fact?.value == null ? [] : [{ heading: fact.label.slice(0, 75), text: factText(fact).slice(0, 380) }];
    }).slice(0, 6);
    if (items.length) slides.push({ title, layout: "list", items });
  }
  factsSlide("项目与基准", [...new Set(["facilityUse", ...(building?.evidenceFields ?? []), ...surveyFields])]);
  const comparison = candidateId ? Object.keys(pack.facts).filter(id => id.startsWith(`comparison.${candidateId}.`)) : proposalSavings;
  const focusKey = variant?.focus === "carbon" ? /carbon/i : /npv/i;
  const ranked = [...comparison].sort((a, b) => Number(focusKey.test(b)) - Number(focusKey.test(a)));
  factsSlide(candidateId ? `比选结果 · ${candidateId}` : "节能减碳与投资", ranked);
  if (!candidateId || variant?.detail !== "concise") factsSlide("财务测算", financeFields);
  if (variant?.detail !== "concise") {
    const projectIssues = [...new Set([...issueFields, ...(building?.evidenceFields ?? [])])];
    factsSlide("现场记录", projectIssues);
    const { evidence } = selectOfficeReportAnchors(pack, { fields: [...surveyFields, ...projectIssues],
      terms: ["运行", "计量", "台账", "问题", "账单"], evidenceLimit: 4 });
    if (evidence.length) slides.push({ title: "资料依据", layout: "list", items: evidence.map(item => ({
      heading: item.name.slice(0, 75), text: `${surveyEvidenceGradeLabel[item.grade] ?? "资料依据"} · ${item.locator} · ${item.quote}`.slice(0, 380),
    })) });
  }
  return verifyOfficeOutputPackage(await composeDeck({ output_path: options.name, slides }), "pptx");
}
