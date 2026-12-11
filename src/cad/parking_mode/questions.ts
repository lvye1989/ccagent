import type { MessageParam, ToolResultBlockParam } from "@anthropic-ai/sdk/resources/messages.js";
import { z } from "zod";
import { parkingConfigurationIssue, parkingOptions, type ParkingOptions } from "./protocol.js";

export const parkingQuestionDraft = parkingOptions.partial();
const handle = z.string().regex(/^[a-f0-9]{1,16}$/i);
const scanSchema = z.object({
  id: z.string().max(5000),
  title: z.string().max(500).optional(),
  layers: z.array(z.string().max(255)).max(5000),
  selectedHandles: z.array(handle).max(256).default([]),
  metersPerUnit: z.number().positive().max(100_000).nullable().optional(),
  unitsLabel: z.string().max(80).optional(),
  boundaryCandidates: z.array(z.object({ handle, layer: z.string().max(255),
    bounds: z.array(z.array(z.number()).length(2)).length(2), vertexCount: z.number().int().min(3),
  })).max(256).default([]),
  suggestions: z.object({ boundaryLayer: z.string().optional(), boundaryHandles: z.array(handle).max(256).optional(),
    entranceLayer: z.string().optional(),
  }).default({}),
});

export interface ParkingQuestionCardRequest {
  draft: Partial<ParkingOptions>;
  drawing: z.infer<typeof scanSchema>;
  missing: string[];
}

export function parkingQuestionRequest(draft: Partial<ParkingOptions>, scan: unknown, missing: string[] = []): ParkingQuestionCardRequest {
  return { draft, drawing: scanSchema.parse(scan), missing: missing.filter(value => typeof value === "string").slice(0, 8) };
}

export function parseParkingQuestionAnswer(answer: unknown): ParkingOptions {
  if (typeof answer !== "string" || answer.length > 40_000) throw new Error("请重新填写停车排布确认卡片。");
  const options = parkingOptions.parse(JSON.parse(answer));
  const issue = parkingConfigurationIssue(options);
  if (issue) throw new Error(issue);
  const singleIncomplete = !options.levels && (!options.boundaryScope || (!options.boundaryLayer && !options.boundaryHandles?.length)
    || (!options.entranceLayer && !options.entrances?.length && !options.entranceRanges?.length));
  if (!options.metersPerUnit || singleIncomplete) {
    throw new Error("请确认场地范围、图纸单位和车辆出入口后再生成预览。");
  }
  return options;
}

export function latestParkingConfirmation(messages: readonly MessageParam[]): ParkingOptions | undefined {
  const results = new Map<string, ToolResultBlockParam>();
  for (let index = messages.length - 1; index >= 0; index--) {
    const { content } = messages[index]!;
    if (typeof content === "string") continue;
    for (const block of [...content].reverse()) {
      if (block.type === "tool_result") results.set(block.tool_use_id, block);
      if (block.type !== "tool_use" || block.name !== "CadCraftParkingQuestions") continue;
      const result = results.get(block.id);
      if (!result) continue;
      if (result.is_error || typeof result.content !== "string") return undefined;
      try {
        const reply = JSON.parse(result.content);
        if (reply?.status === "confirmed") return parseParkingQuestionAnswer(JSON.stringify(reply.options));
      } catch {
        return undefined;
      }
      return undefined;
    }
  }
}
