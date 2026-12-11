type WorkbookDefault = { value: string; source: string };

export function isHuixianOfficeProject(value: string | undefined) {
  return /辉县市?(?:市委(?:市)?政府|党政机关)(?:办公)?大院/u.test(value?.normalize("NFKC").replace(/\s+/gu, "") ?? "");
}

export const officeFinanceWorkbookInvestmentReference = {
  engineering: 363_600, construction: 0, equipment: 363_600, otherConstruction: 36_360,
  contingency: 19_998, capital: 419_958, interest: 0, workingCapital: 0, total: 419_958,
};

const source = (value: number | string, cells: string, explanation = ""): WorkbookDefault => ({
  value: String(value), source: `原《测算.xlsx》${cells}${explanation ? `。${explanation}` : ""}`,
});

const investment = officeFinanceWorkbookInvestmentReference;
const workbookDefaults: Readonly<Record<string, WorkbookDefault>> = {
  financeConstructionMonths: source(3, "表01 D5", "0.25 年折合 3 个月"),
  contractYears: source(10, "表01 D6"),
  discountPct: source(4.2, "表11 E29", "项目净现值计算采用 4.2%"),
  financeEngineering: source(investment.engineering, "表02 E5", "原表基础工程费口径"),
  financeConstruction: source(investment.construction, "表02 E6", "原表引用空白建安合计得到 0，仅适用于原表投资口径"),
  financeEquipment: source(investment.equipment, "表02 E7", "原表基础工程费口径"),
  financeOtherConstruction: source(investment.otherConstruction, "表01 D14、表02 E10", "按适用工程费的 10% 计算"),
  financeOtherConstructionPct: source(10, "表01 D14"),
  contingencyPct: source(5, "表01 D15、测算前置条件 O15"),
  financeConstructionInterest: source(0, "表02 E12", "原表建设期无借款利息"),
  financeWorkingCapital: source(0, "表01 D17、表02 E13"),
  financeResidual: source(0, "表09 C31"),
  financeDepreciableBase: source(373944.902654867, "表02 F14、表09 C30", "只在原表投资及税务口径适用时采用"),
  financeDepreciationYears: source(10, "表09 E9", "按运营期摊销"),
  financeIncome: source(214811.333333333, "表06 D5、G21", "原表含税托管收入"),
  financePayroll: source(49400, "表07 D22"),
  financePower: source(37841.2582455926, "表07 D23、C38", "原表首年改造后电费估算，按审计节电量计列"),
  financeUtilities: source(13435.875, "表07 D24、D38", "原表首年改造后水气暖费，其中水费按设计节水率估算"),
  financeMaintenance: source(40000, "表07 D25", "首年含税运营成本，不含托管收入构成的历史维修费"),
  financeManagement: source(0, "表09 E12"),
  financeIncomeGrowthPct: source(0, "表06 D5:M5", "托管收入逐年沿用"),
  financeOperatingGrowthPct: source(0, "表07 D22:M25", "首年运营成本逐年沿用"),
  financeEquityPct: source(100, "表01 D27"),
  financeShareholderDebt: source(0, "表01 D33"),
  financeShareholderRatePct: source(3.5, "表01 D32"),
  financeBankRatePct: source(3.2, "表01 D34"),
  financeBankConstructionRatePct: source(6, "表05 C16"),
  financeReservePct: source(10, "表09 E24"),
  financeReserveCapPct: source(50, "表09 E24"),
  financeDividendPct: source(100, "表09 E26", "原表按可供分配利润全额分配"),
  financeVatOutputPct: source(6, "表01 D63、表06 D6"),
  financeVatConstructionPct: source(13, "表01 D57"),
  financeVatEquipmentPct: source(13, "表01 D58"),
  financeVatOtherConstructionPct: source(13, "表01 D59"),
  financeVatContingencyPct: source(0, "表02 G11", "原表实际将预备费进项税计为 0"),
  financeVatPowerPct: source(13, "表01 D65"),
  financeVatUtilitiesPct: source(9, "表01 G65"),
  financeVatMaintenancePct: source(9, "表01 D64"),
  financeVatSurtaxPct: source(12, "表01 D68"),
  financeIncomeTaxPct: source(25, "表01 D71"),
  financeLossYears: source(5, "表09 第36–40行"),
  financeVatCreditMode: source("carry", "表08-2 G40", "建设期可抵扣额结转至运营期"),
  financeInitialVatCredit: source(34675.4311926606, "表08-2 G40", "仅原表投资及税率口径适用"),
};

export function financeWorkbookDefaults(projectName: string | undefined) {
  return isHuixianOfficeProject(projectName) ? workbookDefaults : undefined;
}
