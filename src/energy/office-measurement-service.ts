import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { confirmedToolRun, toolCards, validateOfficeToolResult } from "./office-tool-runtime.js";
import { applyOfficeToolParameters, type OfficeToolId, RAINWATER_TOOL_REQUEST, WATER_SAVING_TOOL_REQUEST } from "./office-chat-intent.js";
import { EnergyError } from "./energy-error.js";
import { prewarmHighs } from "./highs.js";
import { type StoredEnergy } from "./office-draft-migration.js";
import { calculateRainwater, reviewRainwaterInputs } from "./rainwater.js";
import { projectRainfallRequest, type RainfallDatabase } from "./rainfall-database.js";
import { calculateWaterSaving, reviewWaterSavingInputs } from "./water-saving.js";
import type { EnergySnapshot } from "./types.js";
import { type Body, type Context, checkRevision, appendMessage, checkedText } from "./office-workbench-input.js";
import { rainwaterStart, reviewRainwaterOperation, waterSavingStart, previousEnergyMeasurement, reviewWaterSavingOperation, type OfficeMeasurementData, type ReviewedTool, lightingOptimizationTool, monitoringPlatformTool, solarPvTool, transformerEfficiencyTool } from "./office-measurement-inputs.js";
import { measurementBasis, measurementData, reviewedMeasurementSources } from "./office-measurement-basis.js";
import { recordCardFeedback } from "./office-feedback-log.js";
import { applyRecommendations } from "./office-parameter-learning.js";
import type { LearningContext } from "./office-learning-peers.js";

type CardInputs = { id: string; revision: number; status: string; inputs: object; sources: Record<string, string> };
type RunCalculation = ReturnType<typeof confirmedToolRun>["calculate"];

export class OfficeMeasurementService {
  constructor(private readonly file: string, private readonly rainfall: RainfallDatabase,
    private readonly read: () => Promise<StoredEnergy>, private readonly snapshot: (stored: StoredEnergy) => Promise<EnergySnapshot>,
    private readonly archiveDirectory?: string, private readonly learningContext: LearningContext = {}) {}

  private prepare<T extends CardInputs>(stored: StoredEnergy, id: OfficeToolId, projectOnly: boolean,
    start: (data: OfficeMeasurementData) => T, ctx: Context, previous?: CardInputs): T {
    const draft = start(measurementData(stored, projectOnly));
    const card = previous ? { ...draft, id: previous.id, revision: previous.revision + 1 } : draft;
    const prior = stored.measurementBases?.[id];
    const routeRunId = prior?.operationId === card.id ? prior.routeRunId : ctx.routeRunId;
    (stored.measurementBases ??= {})[id] = { operationId: card.id, fingerprint: measurementBasis(card), projectOnly, routeRunId };
    if (id === "lighting-optimization" || id === "water-saving") prewarmHighs();
    return applyOfficeToolParameters(card, ctx.officeToolRoute, id);
  }

  private refresh<T extends CardInputs>(stored: StoredEnergy, id: OfficeToolId, previous: CardInputs,
    start: (data: OfficeMeasurementData) => T, ctx: Context): T {
    return this.prepare(stored, id, stored.measurementBases?.[id]?.projectOnly ?? true, start, ctx, previous);
  }

  private projectInputs(stored: StoredEnergy, id: OfficeToolId, previous: CardInputs, start: (data: OfficeMeasurementData) => CardInputs) {
    const basis = stored.measurementBases?.[id];
    const data = measurementData(stored, basis?.projectOnly ?? false);
    const changed = basis?.operationId === previous.id && basis.fingerprint !== measurementBasis(start(data));
    return { data, changed };
  }

  private requireCurrentInputs(changed: boolean | undefined) {
    if (changed) throw new EnergyError("项目数据库中的相关参数已更新，请重新读取项目数据并复核。", 409, "ENERGY_TOOL_INPUTS_CHANGED");
  }

  // Compute against a private snapshot. Only the short compare-and-swap operation
  // takes the cross-process task lease and the file lock, in that order.
  private async update(id: OfficeToolId, body: Body, ctx: Context,
    prepare: (stored: StoredEnergy, calculate: RunCalculation) => Promise<boolean>): Promise<EnergySnapshot> {
    const confirm = body.op === "confirm";
    const run = confirmedToolRun(id, ctx.signal, this.archiveDirectory);
    const ensureActive = async () => {
      ctx.signal.throwIfAborted();
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
    };
    try {
      await ensureActive();
      const stored = await this.read();
      const revision = stored.state.revision;
      const changed = await prepare(stored, run.calculate);
      await ensureActive();
      let duplicate = !changed;
      if (confirm && changed) run.validate(() => validateOfficeToolResult(id, stored.state));
      const commit = () => withFileTransaction(this.file, async () => {
        const latest = await this.read();
        await ensureActive();
        if (latest.state.revision !== revision) {
          const previous = latest.state[toolCards[id]];
          const next = stored.state[toolCards[id]];
          if (confirm && previous?.status === "done" && next?.status === "done" &&
              previous.id === next.id && previous.revision === next.revision) {
            duplicate = true;
            return latest;
          }
          checkRevision(revision, latest.state.revision);
        }
        if (body.op === "apply-recommendations") {
          const card = stored.state[toolCards[id]];
          if (!card) throw new EnergyError("请重新打开当前参数卡。", 409);
          await applyRecommendations(this.file, stored, id, card, body, ctx, this.learningContext);
          await ensureActive();
        }
        await recordCardFeedback(this.file, stored, latest, id, body, ctx.actor);
        ctx.signal.throwIfAborted();
        stored.state.revision++;
        await writeJsonAtomically(this.file, stored);
        return stored;
      });
      const final = !changed ? stored : await (ctx.commitMeasurement ? ctx.commitMeasurement(commit) : commit());
      const snapshot = await this.snapshot(final);
      if (confirm) await run.finish(duplicate ? "duplicate" : "completed");
      return { ...snapshot, chatMode: "query" };
    } catch (error) {
      if (confirm) await run.fail(error);
      throw error;
    }
  }

  private async rainwater(action: string, body: Body, ctx: Context): Promise<EnergySnapshot> {
    return this.update("rainwater", body, ctx, async (stored, calculate) => {
      const { state } = stored;
      const previous = state.rainwater;
      if (action === "chat" || body.op === "start") {
        checkRevision(body.revision, state.revision);
        if (previous?.result) {
          const result = previous.result;
          appendMessage(state, "assistant", result.status === "feasible"
            ? `雨水回用测算结果：${result.city}，预计年回用 ${result.annualReuseM3.toFixed(2)} m³，设备 ${result.units} 套，投资 ${result.investment.toFixed(2)} 元。`
            : `雨水回用测算结果：${result.city}，最高年回用 ${result.maxAnnualReuseM3.toFixed(2)} m³，距目标还差 ${result.shortfallM3.toFixed(2)} m³。`);
        }
        appendMessage(state, "user", action === "chat" ? checkedText(body.message, "对话内容", 8000) : RAINWATER_TOOL_REQUEST);
        state.rainwater = this.prepare(stored, "rainwater", action === "chat" || !!ctx.measurementProjectOnly, rainwaterStart, ctx);
      } else {
        const revision = body.rainwaterRevision ?? body.revision;
        if (previous?.status === "done" && body.op === "confirm" && body.inputs === undefined && body.id === previous.id && revision === previous.revision - 1) {
          return false;
        }
        if (!previous || body.id !== previous.id || revision !== previous.revision) {
          throw new EnergyError("雨水回用参数卡已更新，请打开当前任务中的最新卡片。", 409, "ENERGY_RAINWATER_REVISION");
        }
        if (body.op === "refresh" && body.inputs === undefined) {
          state.rainwater = this.refresh(stored, "rainwater", previous, rainwaterStart, ctx);
          return true;
        }
        if (previous.status !== "choose" && previous.status !== "review") {
          throw new EnergyError("该次雨水回用测算已结束，请重新发起。", 409, "ENERGY_RAINWATER_CLOSED");
        }
        if (body.op === "apply-recommendations") {
          this.requireCurrentInputs(this.projectInputs(stored, "rainwater", previous, rainwaterStart).changed);
        } else if (body.op === "review") {
          const { data, changed } = this.projectInputs(stored, "rainwater", previous, rainwaterStart);
          this.requireCurrentInputs(changed);
          state.rainwater = reviewRainwaterOperation(previous, body.inputs, data.state.values, data.excludedInputIds);
        } else if (body.op === "edit" && previous.status === "review") {
          state.rainwater = { ...previous, status: "choose", revision: previous.revision + 1 };
        } else if (body.op === "cancel") {
          state.rainwater = { ...previous, status: "cancelled", revision: previous.revision + 1 };
        } else if (body.op === "confirm" && previous.status === "review" && body.inputs === undefined) {
          this.requireCurrentInputs(this.projectInputs(stored, "rainwater", previous, rainwaterStart).changed);
          try {
            const inputs = reviewRainwaterInputs(previous.inputs, { requireProjectInputs: previous.projectInputsRequired });
            const result = await calculate(async signal => {
              const rainfall = inputs.mode === "simulated" ? await this.rainfall.read(projectRainfallRequest(inputs), signal) : undefined;
              signal.throwIfAborted();
              return calculateRainwater(inputs, rainfall);
            });
            state.rainwater = { ...previous, status: "done", revision: previous.revision + 1, result };
          } catch (error) {
            ctx.signal.throwIfAborted();
            if (error instanceof EnergyError) throw error;
            throw new EnergyError(error instanceof Error ? error.message : "雨水回用测算失败。", 400, "ENERGY_RAINWATER_CALCULATION");
          }
        } else throw new EnergyError("请先在卡片中复核参数，再确认执行测算。", 400, "ENERGY_RAINWATER_CONFIRM");
      }
      return true;
    });
  }

  private async waterSaving(action: string, body: Body, ctx: Context): Promise<EnergySnapshot> {
    return this.update("water-saving", body, ctx, async (stored, calculate) => {
      const { state } = stored;
      const previous = state.waterSaving;
      if (action === "chat" || body.op === "start") {
        checkRevision(body.revision, state.revision);
        if (previous?.result) {
          const result = previous.result;
          appendMessage(state, "assistant", result.status === "optimal"
            ? `节水改造比选完成，预计年节水 ${result.annualSavingM3.toFixed(2)} m³，最低投资 ${result.investment.toFixed(2)} 元。`
            : `节水改造比选完成，最高年节水 ${result.annualSavingM3.toFixed(2)} m³，距目标还差 ${result.shortfallM3.toFixed(2)} m³。`);
        }
        appendMessage(state, "user", action === "chat" ? checkedText(body.message, "对话内容", 8000) : WATER_SAVING_TOOL_REQUEST);
        state.waterSaving = this.prepare(stored, "water-saving", action === "chat" || !!ctx.measurementProjectOnly, waterSavingStart, ctx);
      } else {
        const revision = body.waterSavingRevision;
        const confirmed = body.op === "confirm" && body.inputs === undefined && body.useDefaults === undefined;
        if (previous?.status === "done" && confirmed && body.id === previous.id && revision === previous.revision - 1) {
          return false;
        }
        if (!previous || body.id !== previous.id || revision !== previous.revision) {
          throw new EnergyError("节水改造参数卡已更新，请打开当前任务中的最新卡片。", 409, "ENERGY_WATER_SAVING_REVISION");
        }
        const { result: _result, preview: _preview, ...parameters } = previous;
        if (body.op === "refresh" && body.inputs === undefined) {
          state.waterSaving = this.refresh(stored, "water-saving", previous, waterSavingStart, ctx);
        } else if (body.op === "restart" && (previous.status === "done" || previous.status === "cancelled")) {
          const { changed } = this.projectInputs(stored, "water-saving", previous, waterSavingStart);
          if (changed) state.waterSaving = this.refresh(stored, "water-saving", previous, waterSavingStart, ctx);
          else {
            const previousResult = previousEnergyMeasurement(previous);
            state.waterSaving = { ...parameters, status: "choose", revision: previous.revision + 1, ...(previousResult && { previousResult }) };
          }
        } else if (previous.status !== "choose" && previous.status !== "review") {
          throw new EnergyError("该次节水改造比选已结束，请重新发起。", 409, "ENERGY_WATER_SAVING_CLOSED");
        } else if (body.op === "apply-recommendations") {
          this.requireCurrentInputs(this.projectInputs(stored, "water-saving", previous, waterSavingStart).changed);
        } else if (body.op === "review") {
          this.requireCurrentInputs(this.projectInputs(stored, "water-saving", previous, waterSavingStart).changed);
          state.waterSaving = reviewWaterSavingOperation(previous, body);
        } else if (body.op === "edit" && previous.status === "review") {
          state.waterSaving = { ...parameters, status: "choose", revision: previous.revision + 1 };
        } else if (body.op === "cancel") {
          state.waterSaving = { ...parameters, status: "cancelled", revision: previous.revision + 1 };
        } else if (confirmed && previous.status === "review") {
          this.requireCurrentInputs(this.projectInputs(stored, "water-saving", previous, waterSavingStart).changed);
          try {
            const inputs = reviewWaterSavingInputs(previous.inputs);
            const result = await calculate(signal => calculateWaterSaving(inputs, signal));
            state.waterSaving = { ...previous, status: "done", revision: previous.revision + 1, result };
          } catch (error) {
            ctx.signal.throwIfAborted();
            if (error instanceof EnergyError) throw error;
            throw new EnergyError(error instanceof Error ? error.message : "节水改造比选失败。", 500, "ENERGY_WATER_SAVING_CALCULATION");
          }
        } else throw new EnergyError("请先在卡片中复核参数，再点击确认并求解。", 400, "ENERGY_WATER_SAVING_CONFIRM");
      }
      return true;
    });
  }

  private async runReviewedMeasurement<Draft extends object, Input extends Draft, Result, Preview>(
    action: string, body: Body, ctx: Context, tool: ReviewedTool<Draft, Input, Result, Preview>,
  ): Promise<EnergySnapshot> {
    return this.update(tool.id, body, ctx, async (stored, calculate) => {
      const { state } = stored;
      const previous = tool.get(state);
      if (action === "chat" || body.op === "start") {
        checkRevision(body.revision, state.revision);
        const message = action === "chat" ? checkedText(body.message, "对话内容", 8000) : tool.command;
        appendMessage(state, "user", message);
        tool.set(state, this.prepare(stored, tool.id, action === "chat" || !!ctx.measurementProjectOnly, tool.start, ctx));
      } else {
        const revision = body[tool.revisionField];
        const confirmed = body.op === "confirm" && body.inputs === undefined;
        if (previous?.status === "done" && confirmed && body.id === previous.id && revision === previous.revision - 1) {
          return false;
        }
        if (!previous || previous.id !== body.id || previous.revision !== revision) {
          throw new EnergyError(`${tool.title}参数卡已更新，请打开当前任务中的最新卡片。`, 409, `${tool.errorPrefix}_REVISION`);
        }
        const { result: _result, preview: _preview, ...parameters } = previous;
        const next = { ...parameters, revision: previous.revision + 1 };
        if (body.op === "refresh" && body.inputs === undefined) {
          tool.set(state, this.refresh(stored, tool.id, previous, tool.start, ctx));
        } else if (body.op === "restart" && (previous.status === "done" || previous.status === "cancelled")) {
          const { changed } = this.projectInputs(stored, tool.id, previous, tool.start);
          if (changed) tool.set(state, this.refresh(stored, tool.id, previous, tool.start, ctx));
          else {
            const previousResult = previousEnergyMeasurement(previous);
            tool.set(state, { ...next, status: "choose", ...(previousResult && { previousResult }) });
          }
        } else if (previous.status !== "choose" && previous.status !== "review") {
          throw new EnergyError(`该次${tool.title}已结束，请重新发起。`, 409, `${tool.errorPrefix}_CLOSED`);
        } else if (body.op === "apply-recommendations") {
          this.requireCurrentInputs(this.projectInputs(stored, tool.id, previous, tool.start).changed);
        } else if (body.op === "review") {
          const { data, changed } = this.projectInputs(stored, tool.id, previous, tool.start);
          this.requireCurrentInputs(changed);
          try {
            if (tool.id === "lighting-optimization" && data.excludedInputIds?.has("lightingInstallationUnitCost") &&
                !String((body.inputs as Record<string, unknown> | undefined)?.installationUnitCost ?? "").trim()) {
              throw new Error("请填写并确认本次照明单盏安装及配套费用。");
            }
            const inputs = tool.review(body.inputs);
            const sources = reviewedMeasurementSources(inputs, previous);
            tool.set(state, { ...next, inputs, sources, status: "review", preview: tool.preview(inputs) });
          } catch (error) {
            throw new EnergyError(error instanceof Error ? error.message : `${tool.title}参数无效。`, 400, `${tool.errorPrefix}_INPUT`);
          }
        } else if (body.op === "edit" && previous.status === "review") {
          tool.set(state, { ...next, status: "choose" });
        } else if (body.op === "cancel") {
          tool.set(state, { ...next, status: "cancelled" });
        } else if (confirmed && previous.status === "review") {
          this.requireCurrentInputs(this.projectInputs(stored, tool.id, previous, tool.start).changed);
          try {
            const inputs = tool.review(previous.inputs);
            const result = await calculate(signal => tool.calculate(inputs, signal));
            tool.set(state, { ...next, inputs, status: "done", result });
          } catch (error) {
            ctx.signal.throwIfAborted();
            if (error instanceof EnergyError) throw error;
            throw new EnergyError(error instanceof Error ? error.message : `${tool.title}测算失败。`, 500, `${tool.errorPrefix}_CALCULATION`);
          }
        } else throw new EnergyError(`请先复核${tool.title}参数，再确认测算。`, 400, `${tool.errorPrefix}_CONFIRM`);
      }
      return true;
    });
  }

  async dispatch(action: string, body: Body, ctx: Context): Promise<EnergySnapshot | undefined> {
    const route = ctx.officeToolRoute;
    if (action === "chat" && (route?.kind === "multiple" || route?.kind === "clarify")) {
      throw new EnergyError(route.question, 400, "ENERGY_TOOL_CLARIFICATION");
    }
    const target = action === "chat" && route?.kind === "open" ? route.tool : action;
    switch (target) {
      case "water-saving": return this.waterSaving(action, body, ctx);
      case "rainwater": return this.rainwater(action, body, ctx);
      case "lighting-optimization": return this.runReviewedMeasurement(action, body, ctx, lightingOptimizationTool);
      case "monitoring-platform": return this.runReviewedMeasurement(action, body, ctx, monitoringPlatformTool);
      case "solar-pv": return this.runReviewedMeasurement(action, body, ctx, solarPvTool);
      case "transformer-efficiency": return this.runReviewedMeasurement(action, body, ctx, transformerEfficiencyTool);
    }
  }
}
