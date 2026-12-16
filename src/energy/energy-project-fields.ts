export type ProjectFieldDefinition = [id: string, label: string, unit?: string, aliases?: string[]];

// These identifiers also appear in older surveys and reports. Building packs
// extend this catalogue while the existing template adapters keep the same IDs.
export const coreProjectFields: ProjectFieldDefinition[] = [
  ["projectName", "项目名称", undefined, ["项目全称"]], ["projectAddress", "项目地址", undefined, ["详细地址", "项目所在地"]],
  ["owner", "业主单位", undefined, ["用能单位", "委托方名称", "建设单位"]], ["author", "编制单位"], ["issueDate", "编制日期"],
  ["facilityUse", "项目功能", undefined, ["项目类型", "建筑用途"]], ["buildingCount", "建筑栋数", "栋", ["建筑总栋数"]],
  ["buildingArea", "总建筑面积", "㎡", ["建筑总面积", "建筑面积"]], ["heatingArea", "供暖面积", "㎡", ["供热面积", "供暖（空调）面积"]],
  ["occupants", "用能人数", "人", ["日常用能人数", "日平均用能人数"]],
  ["staffOccupants", "在编人员", "人"], ["residentOccupants", "常驻服务人员", "人"], ["visitorOccupants", "日均流动人员", "人"],
  ["buildingComposition", "建筑组成"], ["structure", "建筑结构"], ["roofType", "屋顶类型", undefined, ["屋面结构"]],
  ["powerCompany", "供电公司"], ["powerLine", "供电线路"], ["waterCompany", "供水公司"], ["waterUse", "用水用途"],
  ["fuelTypes", "其他用能品种"], ["fuelUse", "燃料用途"], ["meteringMethod", "计量数据采集方式"],
  ["electricMeterCount", "电表数量", "块"], ["waterMeterCount", "水表数量", "块"], ["heatMeterCount", "热量表数量", "块"],
];
