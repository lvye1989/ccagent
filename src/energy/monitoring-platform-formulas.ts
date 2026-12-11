export const monitoringCostDefinitions = [
  ["monitorSoftwareCount", "monitorSoftwareUnitCost", "能源监测软件", "套"],
  ["monitorServerCount", "monitorServerUnitCost", "边缘主机及 UPS", "套"],
  ["monitorGatewayCount", "monitorGatewayUnitCost", "采集网关", "台"],
  ["monitorNewElectricMeters", "monitorElectricMeterUnitCost", "新增照明回路电表", "块"],
  ["monitorNewWaterMeters", "monitorWaterPointUnitCost", "新增用水计量补点", "处"],
  ["monitorCable", "monitorCableUnitCost", "通信线缆", "m"],
] as const;

export const monitorCostItems = monitoringCostDefinitions.map(([quantity, quote]) => [quantity, quote] as const);

export function meterCoveragePct(target: number, installed: number): number | null {
  return target === 0 ? null : installed / target * 100;
}

export function meterShortfall(target: number, installed: number): number {
  return Math.max(0, target - installed);
}

export function workItemSubtotal(quantity: number, unitPrice: () => number): number {
  return quantity === 0 ? 0 : quantity * unitPrice();
}
