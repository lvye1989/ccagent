import type { EnergyProduct } from "./types.js";

// Type-level specifications from the lighting retrofit schedule in 总技术方案.docx, 表3-1.
// The images illustrate generic fixtures. The quoted prices are source estimates.
const fixtures: { id: string; type: string; original: number; target: number; price: number; usage: string }[] = [
  { id: "EMC-L01", type: "600 × 600 mm LED 平板灯", original: 60, target: 30, price: 180, usage: "采用 600 × 600 mm 吊顶格栅的办公室和会议室，复用合格开孔和线路。" },
  { id: "EMC-L02", type: "1.2 m LED 灯管", original: 30, target: 15, price: 28, usage: "设有 1.2 m 直管灯的办公室及公共区域。复核灯座、接线方式和配光后原位替换。" },
  { id: "EMC-L03", type: "600 × 300 mm LED 平板灯", original: 30, target: 18, price: 120, usage: "采用 600 × 300 mm 开孔的走廊和小型办公区。" },
  { id: "EMC-L04", type: "600 × 800 mm LED 吸顶灯", original: 75, target: 36, price: 180, usage: "已有同规格明装灯位的办公室和会议室，复核安装承载、照度及眩光。" },
  { id: "EMC-L05", type: "普通 LED 吸顶灯", original: 24, target: 15, price: 60, usage: "走廊、楼梯前室及一般辅助用房，按现场条件核对防护等级和照度。" },
];

export const energyProducts: EnergyProduct[] = fixtures.map(({ id, type, original, target, price, usage }) => ({
  id, type, image: `/energy/product-${id.toLowerCase()}.jpg`, usage,
  parameters: [
    { label: "参考原功率", value: `${original} W` },
    { label: "拟选功率", value: `${target} W` },
    { label: "报告参考单价", value: `${price} 元/件（含税）` },
  ],
  source: "《总技术方案》表3-1 照明节能改造配置 · 图片为类型示意",
}));
