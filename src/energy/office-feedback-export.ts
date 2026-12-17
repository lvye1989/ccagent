import { utils, write } from "xlsx";
import { feedbackDate, feedbackTools, type queryFeedback } from "./office-feedback-log.js";

type Result = Awaited<ReturnType<typeof queryFeedback>> & { taskId: string; buildingType?: string };

function csvCell(text: string) {
  // Excel can interpret text as formulas even when it is quoted.
  const unsafe = /^[\s\u0000-\u001f]*[=+\-@＝＋－＠]/u.test(text) && !/^-?\d+(?:\.\d+)?$/u.test(text);
  return '"' + (unsafe ? "'" : "") + text.replaceAll('"', '""') + '"';
}

export function buildFeedbackExport(result: Result, format: "xlsx" | "csv" | "json") {
  const generatedAt = new Date().toISOString();
  const name = "数据回流日志-" + result.taskId + "-" + feedbackDate(generatedAt).slice(0, 10) + "." + format;
  if (format === "json") return { name, mime: "application/json; charset=utf-8",
    data: Buffer.from(JSON.stringify({ schemaVersion: 1, generatedAt, ...result }, null, 2)) };
  const rows = [["任务编号", "时间（北京时间）", "类别", "工具", "字段或参数", "单位", "变更", "原值", "确认值",
    "原来源", "新来源", "操作", "操作人", "任务版本", "字段编号", "卡片编号", "事件编号", "推荐依据编号", "审核编号"]];
  for (const row of result.items) {
    rows.push([result.taskId, feedbackDate(row.time), row.tool ? "工具确认卡" : "调研报告", row.tool ? feedbackTools[row.tool] : "",
      row.label, row.unit, row.change, row.before, row.after, row.source, row.newSource, row.reason, row.actor,
      String(row.revision), row.field, row.operationId ?? "", row.id, row.recommendationSourceId ?? "", row.reviewId ?? ""]);
  }
  if (format === "csv") return { name, mime: "text/csv; charset=utf-8",
    data: Buffer.from("\uFEFF" + rows.map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n") };
  const book = utils.book_new();
  const sheet = utils.aoa_to_sheet(rows);
  sheet["!cols"] = [38, 22, 14, 24, 36, 12, 8, 25, 25, 24, 24, 18, 18, 12, 36, 38, 68, 68, 38].map(wch => ({ wch }));
  sheet["!autofilter"] = { ref: sheet["!ref"]! };
  utils.book_append_sheet(book, sheet, "数据回流日志");
  return { name, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    data: write(book, { type: "buffer", bookType: "xlsx", compression: true }) as Buffer };
}
