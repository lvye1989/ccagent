import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { calculateRainwater, defaultRainwaterInputs, reviewRainwaterInputs } from "./rainwater.js";
import { readRainfall } from "./rainwater-data.js";

export async function runRainwaterCommand(args: string[]): Promise<number> {
  try {
    const { values } = parseArgs({ args, options: {
      input: { type: "string" },
      rainfall: { type: "string" },
      example: { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    } });
    if (values.help || !args.length) {
      console.log("ccagent rainwater --example [--json]");
      console.log("ccagent rainwater --input 项目.json [--rainfall 逐日降雨.csv] [--json]");
      return 0;
    }
    if (Boolean(values.input) === Boolean(values.example)) throw new Error("请选择 --input 或 --example。");
    if (values.rainfall && !values.input) throw new Error("逐日降雨文件需搭配 --input 使用。");

    const raw: unknown = values.input ? JSON.parse(await readFile(values.input, "utf8")) : defaultRainwaterInputs;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("项目参数应为 JSON 对象。");
    const inputs = reviewRainwaterInputs(values.rainfall ? { ...raw, dailyRainCsv: await readFile(values.rainfall, "utf8") } : raw);
    const rainfall = inputs.mode === "simulated" ? await readRainfall(inputs, process.cwd()) : undefined;
    const result = calculateRainwater(inputs, rainfall);
    if (values.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`${result.city} · 基准年用水量 ${result.baselineM3} m³ × ${result.targetRatePct}% = 目标年节水量 ${result.targetM3.toFixed(2)} m³`);
      if (result.status === "feasible") {
        console.log(`年回用量 ${result.annualReuseM3.toFixed(2)} m³`);
      } else console.log(`目标不可达 · 最高年回用量 ${result.maxAnnualReuseM3.toFixed(2)} m³ · 缺口 ${result.shortfallM3.toFixed(2)} m³`);
      const unit = result.items[0]?.unit ?? "套";
      const price = result.unitCost.toLocaleString("zh-CN", { maximumFractionDigits: 20 });
      const investmentLabel = result.status === "feasible" ? "初始投资" : "上限方案投资";
      console.log(`设备数量 ${result.units}${unit} × 单价 ${price} 元/${unit} = ${investmentLabel} ${result.investment.toFixed(2)} 元`);
    }
    return result.status === "feasible" ? 0 : 2;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    return 1;
  }
}
