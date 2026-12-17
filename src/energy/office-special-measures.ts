import { z } from "zod";
import { EnergyError } from "./energy-error.js";

export const specialNames = {
  envelope: "围护结构保温", "solar-storage": "既有光伏配储", "hot-water": "生活热水热泵", "heat-recovery": "余热回收",
} as const;
const quantity = z.number().nonnegative().max(1e9);
const positive = quantity.positive();
const cop = positive.max(15);
const days = z.number().int().min(1).max(366);
const pct = positive.max(100);
const common = {
  baselineKwh: positive, unitPrice: positive, installation: quantity,
  sameServiceConfirmed: z.literal(true),
};
export const specialSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...common, kind:z.literal("envelope"), area:positive, beforeU:positive.max(20), afterU:positive.max(20),
    heatingDegreeDays:positive.max(20000), cop }),
  z.strictObject({ ...common, kind:z.literal("hot-water"), dailyM3:positive, days, riseC:positive.max(100),
    beforeCop:cop, afterCop:cop, auxiliaryKwh:quantity }),
  z.strictObject({ ...common, kind:z.literal("heat-recovery"), availableKw:positive, demandKw:positive,
    efficiencyPct:pct, hours:positive.max(8784), cop, auxiliaryKwh:quantity }),
  z.strictObject({ ...common, kind:z.literal("solar-storage"), usableKwh:positive, powerKw:positive,
    chargePct:pct, dischargePct:pct, days, curtailmentConfirmed:z.literal(true),
    // One representative day. The two columns are net, after direct self-consumption.
    profile:z.array(z.tuple([quantity,quantity])).length(24) }),
]);
export const specialRequest = z.strictObject({ inputs:specialSchema, maintenance:quantity,
  source:z.string().trim().min(1).max(140).regex(/^[^\u0000-\u001f]+$/u) });

function invalid(message:string):never { throw new EnergyError(message,422,"ENERGY_SPECIAL_INPUT"); }

// Screening only. All four options displace grid purchases. No electricity credit for nominal heat.
export function specialTier(x:z.infer<typeof specialSchema>, baseline?:number) {
  let saving:number, before:number, capacity:number, unit:string, detail:string;
  if (!baseline || x.baselineKwh > baseline + 1e-6) invalid("专项分表电量超过项目购电基准或缺少基准。");
  switch (x.kind) {
    case "envelope": {
      capacity = x.area; unit = "㎡";
      const factor = x.area * x.heatingDegreeDays * 24 / 1000 / x.cop;
      before = factor * x.beforeU;
      saving = factor * (x.beforeU - x.afterU);
      detail = "电采暖，按面积、传热系数差和采暖度日折算，未计制冷收益";
      break;
    }
    case "hot-water": {
      const heat = x.dailyM3 * x.days * x.riseC * 1.163;
      capacity = x.dailyM3; unit = "m³/d";
      before = heat / x.beforeCop;
      saving = before - heat / x.afterCop - x.auxiliaryKwh;
      detail = "按相同日供水量和温升计算，扣除增量辅机电耗";
      break;
    }
    case "heat-recovery": {
      capacity = Math.min(x.availableKw * x.efficiencyPct / 100, x.demandKw); unit = "kW";
      before = x.demandKw * x.hours / x.cop;
      saving = capacity * x.hours / x.cop - x.auxiliaryKwh;
      detail = "按同时段可回收热功率与热需求较小值替代电供热，扣除辅机电耗";
      break;
    }
    case "solar-storage": {
      capacity = x.usableKwh; unit = "kWh";
      let stored = 0, used = 0, load = 0, charged = 0;
      for (const [surplus, demand] of x.profile) {
        if (surplus && demand) invalid("同一小时不能同时填报净弃光与净购电。");
        load += demand;
        const charge = Math.min(surplus, x.powerKw, Math.max(0,capacity - stored) * 100 / x.chargePct);
        charged += charge;
        stored += charge * x.chargePct / 100;
        const discharge = Math.min(demand, x.powerKw, stored * x.dischargePct / 100);
        used += discharge;
        stored = Math.max(0, stored - discharge * 100 / x.dischargePct);
      }
      before = load * x.days;
      saving = used * x.days;
      detail = "仅计原本弃光，典型日从空仓开始，充入 " + charged.toFixed(2) + " kWh，日末余电不计收益，未计衰减与换电池";
      break;
    }
  }
  if (before > x.baselineKwh + 1e-6) invalid(specialNames[x.kind] + "的折算用电超过分项基准。");
  if (saving <= 0 || saving > before + 1e-6) invalid(specialNames[x.kind] + "未验证正向净节电，请核对负荷与效率。");
  const investment = capacity * x.unitPrice + x.installation;
  if (investment > 1e12) invalid("请核对工程量与单价。");
  return {capacity, capacityUnit:unit, investment, saving, detail};
}

