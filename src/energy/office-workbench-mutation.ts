import { routeOfficeToolRequest } from "./office-chat-intent.js";
import { prepareOfficeDraftCommand, type OfficeDraftCommands } from "./office-draft-commands.js";
import type { StoredEnergy } from "./office-draft-migration.js";
import type { OfficeDraftStore } from "./office-draft-store.js";
import type { OfficeMeasurementService } from "./office-measurement-service.js";
import type { OfficeReportDelivery } from "./office-report-delivery.js";
import type { OfficeSurveyStaging } from "./office-survey-staging.js";
import { checkRevision, retiredProjectMode, type Body, type Context } from "./office-workbench-input.js";
import type { OfficeWorkbenchProgress } from "./office-workbench-progress.js";
import type { EnergySnapshot } from "./types.js";

type MutationServices = {
  draft: Pick<OfficeDraftStore, "read" | "commit">;
  draftCommands: Pick<OfficeDraftCommands, "apply">;
  measurements: Pick<OfficeMeasurementService, "dispatch">;
  surveyStaging: Pick<OfficeSurveyStaging, "begin" | "remove">;
  reportDelivery: Pick<OfficeReportDelivery, "archiveProposal">;
  progress: Pick<OfficeWorkbenchProgress, "startImport" | "startChat">;
  snapshot: (stored: StoredEnergy) => Promise<EnergySnapshot>;
};

export async function mutateOfficeWorkbench(services: MutationServices, action: string, body: Body, ctx: Context,
  projectMode: boolean): Promise<EnergySnapshot> {
  const { draft, draftCommands, measurements, surveyStaging, reportDelivery, progress: progressTracker, snapshot: readSnapshot } = services;
  if (projectMode || action === "project-plan" || action === "project-generate" || action === "chat" && body.quick !== undefined) retiredProjectMode();
  if (action === "chat" && !ctx.officeToolRoute) ctx = { ...ctx, officeToolRoute: routeOfficeToolRequest(body.message) };
  const measurement = await measurements.dispatch(action, body, ctx);
  if (measurement) return measurement;
  const stored = await draft.read();
  checkRevision(body.revision, stored.state.revision);
  const reason = action === "survey-save" ? "保存调研" : action === "resolve" ? "解决冲突"
    : action === "survey-clear" ? "清空调研" : action === "save" && body.values ? "保存方案" : undefined;
  const command = prepareOfficeDraftCommand(stored, action, body, ctx);
  const { chat, files } = command;
  const staged = new Map<string, Buffer>();
  const progress = files ? progressTracker.startImport(body.importId, files) : undefined;
  const chatProgress = chat ? progressTracker.startChat(body.chatId, chat.mode) : undefined;
  const previousBatches = new Set(Object.values(stored.surveyBatches ?? {}));
  let batch: string | undefined;
  let committed = false;
  try {
    if (files) batch = await surveyStaging.begin();
    await draftCommands.apply(command, ctx, { staged, batch, importProgress: progress, chatProgress });
    progress?.({ phase: "applying" });
    chatProgress?.({ phase: "applying" });
    await draft.commit(stored, body.revision, ctx, staged,
      chat?.mode === "report" ? () => reportDelivery.archiveProposal(stored, ctx) : undefined, reason);
    committed = true;
    progress?.({ phase: "completed" });
    const snapshot = await readSnapshot(stored);
    return chat ? { ...snapshot, chatMode: chat.readOnly ? "query" : chat.mode } : snapshot;
  } finally {
    if (!committed) progress?.({ phase: "failed" });
    const retained = new Set(Object.values(stored.surveyBatches ?? {}));
    const obsolete = committed ? [...previousBatches, ...(batch ? [batch] : [])].filter(id => !retained.has(id)) : batch ? [batch] : [];
    await Promise.all(obsolete.map(id => surveyStaging.remove(id).catch(() => {
      console.warn("未能清理办公楼调研资料的临时批次目录。");
    })));
    chatProgress?.({ phase: committed ? "completed" : "failed" });
  }
}
