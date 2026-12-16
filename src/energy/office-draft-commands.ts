import path from "node:path";
import { officeChatMode } from "./office-chat-intent.js";
import type { StoredEnergy } from "./office-draft-migration.js";
import { EnergyError } from "./energy-error.js";
import type { OfficeProposalEditor } from "./office-proposal-editor.js";
import type { OfficeSurveyImport } from "./office-survey-import.js";
import { isOfficeSurveySearchRequest } from "./office-survey-search.js";
import type { EnergyImage } from "./types.js";
import { anchor, appendMessage, checkedMap, checkedText, checkedUploads, differentValues, draftInput, exhibitLimit, setValues,
  surveyInputIds, surveyWritableFields, type Body, type ChatProgressUpdate, type Context, type ImportProgressUpdate } from "./office-workbench-input.js";

function prepareChat(message: string, route: Context["officeToolRoute"]) {
  const requestedMode = route?.kind === "query" ? "query" : officeChatMode(message);
  const online = isOfficeSurveySearchRequest(message);
  const mode = online && requestedMode !== "report" ? "survey-search" : requestedMode;
  const fillFromSearch = /补齐|补全|补填|填入|填写|回填|写入|更新|补充到/u.test(message);
  const queryOnly = /(?:只|仅)(?:需|做)?(?:联网|上网)?(?:查|搜索|查询|看)|只读|(?:不要|无需|先别|不用)(?:修改|补齐|补全|填写|填入|回填)/u.test(message);
  const applySearch = fillFromSearch && !queryOnly;
  return { message, mode, online, applySearch, readOnly: mode === "query" || mode === "survey-search" && !applySearch };
}

export function prepareOfficeDraftCommand(stored: StoredEnergy, action: string, body: Body, ctx: Context) {
  const { state } = stored;
  const chat = action === "chat" ? prepareChat(checkedText(body.message, "对话内容", 8000), ctx.officeToolRoute) : undefined;
  const working = chat?.readOnly ? structuredClone(stored) : stored;
  const previousProject = state.values.projectName;
  const previousBaselineYear = state.values.baselineYear;
  const previousValues = state.surveySavedAt ? { ...state.values } : undefined;
  if (action === "survey-save" && body.values !== undefined) {
    const values = checkedMap(body.values, surveyWritableFields, "调研字段", 3000);
    const retained = Object.fromEntries(Object.entries(state.values).filter(([id]) => !surveyInputIds.has(id)));
    setValues(working, { ...retained, ...values });
  } else if (action !== "survey-save" && action !== "survey-clear") {
    draftInput(working, body);
  }
  const files = action === "import" ? checkedUploads(body.files, false) : undefined;
  return { stored, working, action, body, chat, previousValues, previousProject, previousBaselineYear, files };
}

type Command = ReturnType<typeof prepareOfficeDraftCommand>;
type CommandResources = { staged: Map<string, Buffer>; batch?: string; importProgress?: ImportProgressUpdate; chatProgress?: ChatProgressUpdate };

export class OfficeDraftCommands {
  constructor(private readonly editor: OfficeProposalEditor, private readonly survey: OfficeSurveyImport) {}

  async apply(command: Command, ctx: Context, resources: CommandResources): Promise<void> {
    const { stored, working, action, body, chat, previousValues, previousProject, previousBaselineYear } = command;
    const { state } = stored;
    const { staged, batch, importProgress, chatProgress } = resources;
    if (working === stored) this.survey.withdrawBillingReview(stored);
    switch (action) {
      case "save": if (body.confirm === true) state.savedAt = new Date().toISOString(); break;
      case "survey-save": state.surveySavedAt = new Date().toISOString(); break;
      case "survey-clear": {
        for (const id of surveyInputIds) {
          if (Object.hasOwn(state.values, id)) state.savedAt = null;
          delete state.values[id];
          delete stored.provenance[id];
        }
        state.conflicts = state.conflicts.filter(conflict => !surveyInputIds.has(conflict.field));
        delete state.surveySavedAt;
        break;
      }
      case "import": {
        if (!command.files || !batch || !importProgress) throw new Error("Missing survey import resources");
        await this.survey.import(stored, command.files, batch, ctx, importProgress, body.archiveToLibrary === true);
        break;
      }
      case "media": {
        const after = anchor(state, body.after);
        for (const file of checkedUploads(body.files, true)) {
          state.exhibits.push(this.editor.image(after, path.parse(file.name).name, file.mimeType as EnergyImage["mimeType"], file.bytes, staged));
        }
        state.savedAt = null;
        break;
      }
      case "visualize": await this.editor.visualize(state, body, ctx); break;
      case "chat": {
        if (!chat) throw new Error("Missing proposal chat command");
        const { message, mode, online, readOnly, applySearch } = chat;
        if (mode === "survey-search") {
          const lookup = await this.editor.lookupSurvey(working, message, ctx, chatProgress, !readOnly);
          appendMessage(state, "user", message);
          appendMessage(state, "assistant", lookup.reply, lookup.links);
          break;
        }
        const after = typeof body.after === "string" ? body.after : undefined;
        const lookup = online ? await this.editor.lookupSurvey(working, message, ctx, chatProgress, applySearch) : undefined;
        const reply = await this.editor.chat(working, message, mode, after, ctx, staged, chatProgress);
        appendMessage(state, "user", message, undefined, true);
        appendMessage(state, "assistant", lookup ? `${reply}\n\n${lookup.reply}` : reply, lookup?.links, true);
        break;
      }
      case "product": await this.editor.addProduct(state, anchor(state, body.after), body.productId, staged); break;
      case "resolve": this.survey.resolve(stored, body); break;
      case "remove-exhibit": {
        const id = checkedText(body.id, "插入内容", 80);
        state.exhibits = state.exhibits.filter(item => item.id !== id);
        state.savedAt = null;
        break;
      }
      default: throw new EnergyError("未知的方案操作。", 404);
    }
    if (working === stored && (previousProject !== state.values.projectName || previousBaselineYear !== state.values.baselineYear)) {
      this.survey.withdrawBillingReview(stored);
      if (action !== "survey-clear") await this.survey.refreshBillingReview(stored);
    }
    if (action !== "survey-save" && previousValues && differentValues(previousValues, state.values)) delete state.surveySavedAt;
    if (state.exhibits.length > exhibitLimit) throw new EnergyError("方案的图片和图表数量已达上限。请移除不需要的内容后重试。");
  }
}
