// Local acceptance only. Never treat a successfully parsed document as its own ground truth.
import { readFile, stat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { OfficeStudy } from "../src/energy/office-study.ts";
import { verifyStudyNumbers } from "../src/energy/office-study-checks.ts";
import { exportStudy } from "../src/energy/office-study-export.ts";
import { AUDIT_PDF_BYTES } from "../web/audit-upload.js";
import { z } from "zod";

const text=z.string().trim().min(1);
const metric=z.number().nonnegative();
const caseSchema=z.strictObject({
  pdf:text, issuer:text, reviewer:text, projectName:text, year:z.number().int(), electricityKwh:metric,
  electricityCost:metric,waterM3:metric,waterCost:metric,
  bills:z.array(z.strictObject({resource:z.enum(["electricity","water"]),year:z.number().int(),
    month:z.number().int().min(1).max(12),quantity:metric,amount:metric})).min(24),
});
const key=b=>[b.resource,b.year,b.month].join("-");
const normalize=t=>t.normalize("NFKC").toLowerCase().replace(/\s+/gu,"");
const arg=process.argv[2];
if (!arg) throw Error("请提供独立复核的 JSON 清单，格式见 docs/energy-contract-scenarios.md。");
const cases=z.array(caseSchema).min(1).parse(JSON.parse((await readFile(arg,"utf8")).replace(/^\uFEFF/u,"")));
const hashes=new Set(), issuers=new Set(), projects=new Set(), records=[];
for (const row of cases) {
  const tmp=await mkdtemp(path.join(tmpdir(),"ccagent-accept-"));
  const record={pdf:path.basename(row.pdf),issuer:row.issuer,passed:false};
  records.push(record);
  try {
    const file=path.resolve(path.dirname(arg),row.pdf);
    if ((await stat(file)).size>AUDIT_PDF_BYTES) throw Error("文件超限");
    const bytes=await readFile(file);
    record.sha256=createHash("sha256").update(bytes).digest("hex");
    if(hashes.has(record.sha256)) throw Error("重复文件");
    hashes.add(record.sha256);
    const {run}=await new OfficeStudy(tmp).execute({operation:"audit",name:record.pdf,data:bytes.toString("base64")},
      {actor:"acceptance",signal:AbortSignal.timeout(120000),assertCurrent:async()=>{}});
    const e=run.audit.evidence;
    const errors=[];
    if(normalize(e.projectName)!==normalize(row.projectName)||e.year!==row.year) errors.push("项目或基准年");
    for(const k of ["electricityKwh","electricityCost","waterM3","waterCost"]) if(Math.abs(e[k]-row[k])>.005) errors.push(k);
    const actual=new Map(e.bills.map(b=>[key(b),b]));
    if (actual.size!==row.bills.length || actual.size!==e.bills.length || new Set(row.bills.map(key)).size!==row.bills.length) errors.push("账单数量或唯一性");
    for(const bill of row.bills) {
      const b=actual.get(key(bill));
      if (!b||!(b.page>0)||Math.abs(b.quantity-bill.quantity)>.005||Math.abs(b.amount-bill.amount)>.005) errors.push(key(bill));
    }
    if(errors.length) throw Error("人工复核差异 "+errors.join("、"));
    verifyStudyNumbers(run);
    if (run.objectives.length!==9 || !run.objectives.some(o=>o.code==="balanced" && o.candidateId)) throw Error("无综合候选或缺少目标");
    exportStudy(run,"balanced");
    if(issuers.has(normalize(row.issuer))||projects.has(normalize(row.projectName))) throw Error("机构或项目重复");
    issuers.add(normalize(row.issuer)); projects.add(normalize(row.projectName));
    Object.assign(record,{passed:true,bills:e.bills.length,candidates:run.candidates.length,reviewer:row.reviewer});
  } catch(error) { record.issue=error.message; }
  finally { await rm(tmp,{recursive:true,force:true}); }
}
const passed=issuers.size>=20 && records.every(r=>r.passed);
console.log(JSON.stringify({passed,distinctVerified:issuers.size,required:20,records},null,2));
if (!passed) process.exitCode=1;
