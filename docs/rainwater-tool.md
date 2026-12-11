# 独立雨水回用测算工具

在 CCAGENT 合同能源对话框点击「雨水回用测算」，也可以发送「请采用雨水回用测算工具」「计算雨水回用」或「调用节水改造工具」。选择「输入项目参数」或「采用已有参数和默认值」，核对确认卡后点击「确认参数并测算」。

按逐日降雨模拟时，接入水箱的落水管所服务的屋面面积暂按屋面投影面积的三分之一填写。例如屋面投影面积为 900 m²，卡片暂填 300 m²。现场查明实际服务面积为 450 m² 时，在卡片输入 450 m²。如已进入复核，可点击「修改参数」返回。复核卡会显示本次实际采用的面积及来源。

## 独立命令

```powershell
ccagent rainwater --example --json
ccagent rainwater --input 项目.json --json
ccagent rainwater --input 项目.json --rainfall 逐日降雨.csv --json
```

在源码工作区可以用 `node --import tsx src/entrypoint/cli.ts rainwater` 加相同参数。以下是自定义逐日模拟的输入示例。可添加 `connectedRoofM2` 覆盖暂估值。

```json
{
  "mode": "simulated",
  "city": "北京市",
  "baselineM3": 1000,
  "targetRatePct": 2,
  "equipmentName": "2 m³ 回用设备",
  "unitCost": 3334,
  "maxUnits": 3,
  "roofProjectedM2": 900,
  "runoffCoefficient": 0.85,
  "firstFlushM3": 0.1,
  "tankM3": 2,
  "dailyDemandM3": 1
}
```

`targetRatePct` 按百分数填写，`2` 表示 2%。工具从 `年基准用水量 × 节水率` 得到年节水目标，反推能达标的设备数量，再按 `设备数量 × 确认单价` 计算投资。辉县示例的目标为 120.75 m³/年，匹配 16 桶，按 3,334 元/桶计为 53,344 元。

## 辉县示例分档

`sample` 模式列出 0、11、16、22 桶四档。0 桶为不建设参考档，超过安装上限的档位仍可对比，但参与选档的设备数量须在上限内。JSON 输出中的 `tiers` 和工作台结果采用同一组已确认数据。Agent 只读的 `read_result` 返回已确认的分档结果。

在参数卡选择「辉县示例」后可填写以下参数。以 JSON 调用时，将它们放入 `tierAssumptions` 对象。

| 字段 | 含义与单位 |
| --- | --- |
| `waterPrice` | 节水单价，元/m³ |
| `annualFixedOperatingCost` | 每年固定运维费，元/年 |
| `annualOperatingCostPerUnit` | 单桶年运维费，元/桶·年 |
| `analysisYears`、`discountRatePct` | 测算年限（1–40 年）、折现率（%，不低于 −99.99%） |
| `netEnergySavingKwhPerM3` | 每立方米净节能系数，kWh/m³ |
| `netCarbonReductionKgCo2ePerM3` | 每立方米净减碳系数，kgCO₂e/m³ |
| `sourceIds` | 其他来源编号数组，例如实际水费单据、运维报价或净节能与减碳系数资料的编号 |

建设档的年运维费为固定运维费加上单桶年运维费乘桶数。确认无某项运维费时将它填为 0。年净收益为年节水量乘节水单价后扣除年运维费。NPV 以第 0 年投资和测算期内每年年末等额净收益计算。静态回收期为投资除以正的年净收益，结果可能超过测算年限。年净收益为零或负值时显示「无法回收」。

年节能与年减碳分别按年节水量乘填报的净系数计算，减碳结果按吨展示。负系数对应净能耗或净排放增加。缺少计算所需的输入时，该指标显示「待核」。内置来源编号 `RAINWATER-HUIXIAN-PRESET-V1` 对应辉县示例档位，实际价格、费用和系数的依据可填入 `sourceIds`。

## 指定测算方式和降雨数据

采用已核定单套年回用量时，将 `mode` 设为 `known`，填入 `unitAnnualM3`。当每套的汇水和用水需求相互独立时，所需数量为 `目标年节水量 ÷ 单套年回用量` 向上取整。使用共享屋面的逐日模式时，由水量模拟确定最小达标数量。命令退出码 0 表示达标，2 表示目标不可达，1 表示输入或数据错误。

内置降雨使用 CHM_PRE V2.1.1 的 2016–2025 年逐日数据，覆盖中国大陆 31 个省级行政区的省会、自治区首府和直辖市，以及辉县。其他地区可导入项目的完整自然年降雨 CSV，表头为 `date,mm`，也可安装扩展数据包。降雨原数据采用 CC BY 4.0。 [城市清单](../scripts/rainfall-capital-points.csv) · [扩展数据包说明](rainfall-data-pack.md) · [国家青藏高原科学数据中心目录](https://data.tpdc.ac.cn/en/data/e5c335d9-cbb9-48a6-ba35-d67dd614bb8c) · [CHM_PRE 数据版本及授权](https://zenodo.org/records/20378336)
