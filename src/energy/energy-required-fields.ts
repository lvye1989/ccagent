export const requiredReportFacts = {
  proposal: ["projectName", "projectAddress", "owner", "buildingArea", "occupants", "baselineYearUsed",
    "baselineElectricity", "baselineElectricityCost", "baselineWater", "baselineWaterCost", "proposalTotalInvestment"],
  audit: ["projectName", "baselineYear", "historyElectricityKwh3", "historyElectricityCost3", "historyWaterM33", "historyWaterCost3"],
} as const;
