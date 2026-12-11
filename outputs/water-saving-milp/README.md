# 节水改造投资优化

这套命令行工具在达到项目节水率的前提下，选择水嘴、冲厕、检漏修复和雨水回用的施工包及施工数量，使一次性投资最低。工具以混合整数线性规划（MILP）建模，用 SciPy 调用 HiGHS 求解，支持固定施工费、不同建筑的设备数量上限，以及雨水回用与器具改造的节水量重叠。

## 运行

当前工作站已在独立环境中安装依赖。从工作区根目录可直接运行。

```powershell
& "$env:LOCALAPPDATA/water-saving-milp/venv/Scripts/python.exe" outputs/water-saving-milp/water_milp.py
```

安装 Python 3.10 或更新版本后，从工作区根目录打开 PowerShell，进入工具目录，安装依赖并运行示例。

```powershell
cd outputs/water-saving-milp
python -m pip install -r requirements.txt
python water_milp.py example.json
```

也可以直接运行 `python water_milp.py` 使用脚本同目录的示例。用自己的项目测算时，复制 `example.json`，修改工程量、价格、基准用水量和节水目标，再运行 `python water_milp.py 项目.json`。接入其他软件时可运行 `python water_milp.py 项目.json --json` 获取 JSON 格式结果。

如果本机的 `python` 指向 Microsoft Store，可用已安装的 Codex Python 运行。在工具目录执行以下命令，依赖会装在独立环境中。

```powershell
$waterPython = Join-Path $env:USERPROFILE '.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe'
$waterEnv = Join-Path $env:LOCALAPPDATA 'water-saving-milp/venv'
& $waterPython -m venv $waterEnv
$waterPython = Join-Path $waterEnv 'Scripts/python.exe'
& $waterPython -m pip install -r requirements.txt
& $waterPython water_milp.py example.json
```

## 辉县办公项目示例

示例以年基准用水量 4,025 m³、节水率 3% 测算，需达到 120.75 m³/年。示例设项目固定费 600 元、预备费率 5%。下列价格用于概算，可替换为项目的实际询价。

| 类型 | 可选施工量和年节水量 | 概算价格 |
| --- | --- | --- |
| 水嘴 | 60 点可改。6 降到 4 L/min，按每天 5 分钟、每年 250 天测算，为 2.50 m³/点·年。 | 50 元/点 |
| 冲厕 | 20 套可改。单次 6 降到 5 L，按每天 30 次、每年 250 天测算，为 7.50 m³/套·年。 | 500 元/套 |
| 检漏修复 | 待确认漏点及漏量，当前可选施工量设为 0。 | 800 元/点，另有 1,500 元专项进场费 |
| 雨水回用 | 11、16、22 个储水罐对应三种互斥整套方案。采用 2025 年降雨下的较低估算，景观灌溉年替代量约为 76.60、121.49、137.12 m³。 | 分别为 36,674、49,819、60,313 元/套系统 |

按这组输入，最低投资组合为安装 **49 点水嘴限流件**，预计年节水 **122.50 m³**，节水率约 **3.04%**。水嘴改造费 2,450 元，加 600 元项目固定费，再计 5% 预备费，合计 **3,202.50 元**。

预算数据来自辉县办公节水投资组合比选工作簿。`基础参数` 工作表 C29、C35、C18、C38 对应水嘴、冲厕、修漏、雨水单价，其中雨水完整配置为 3,334 元/点。1 m³ 加装罐预算为 1,749 元/罐。整套雨水工程量、概算及回用量取自 `雨水工况` 工作表 H9:M9、H26:M26、H32:M32。 [辉县办公节水投资组合比选.xlsx](../01a25f8d-e727-76b3-84ca-e284eba3e7dd/辉县办公节水投资组合比选.xlsx)

## 项目输入

| 字段 | 填写口径 |
| --- | --- |
| `baseline_m3_per_year` | 合同约定的年基准用水量，单位为 m³/年。基准、节水量和验收使用同一计量边界。 |
| `target_saving_rate` | 节水率下限，按小数填写，如 `0.30` 表示 30%。 |
| `project_fixed_cost_cny` | 可选，项目固定费，单位为元，默认 `0`。选中任一施工包时计入一次。 |
| `contingency_rate` | 可选，预备费率，默认 `0`，如 `0.05` 表示 5%。以分项施工费和全部已计入的固定费为计算基数。 |
| `packages` | 施工包列表。可以按楼栋、楼层、设施规格、漏点或可安装的雨水回用系统拆分。 |
| `reuse_groups` | 可选。每个名称对应一个雨水可替代的基准自来水需求，单位为 m³/年。 |

### 施工包字段

| 字段 | 填写口径 |
| --- | --- |
| `id`、`name` | 唯一编号和显示名称。`name` 可省略，默认显示编号。 |
| `category` | `faucet` 水嘴、`toilet` 冲厕、`leak` 检漏修复、`rainwater` 雨水回用。 |
| `max_units` | 可施工的最大整数数量。整包只有做或不做时填 `1`。 |
| `min_units` | 可选，最低整数施工数量。某个施工包必须做时填写合同规定的最低量。 |
| `unit_cost_cny` | 每件、每处或每套的施工单价，单位为元。示例价格可修改，正式测算可用包含所需设备、安装和调试的项目报价。 |
| `fixed_cost_cny` | 可选，施工包启用后一次计入的费用，单位为元，如进场、专项检测或接管费用。 |
| `unit` | 可选，输出显示的数量单位，如 `只`、`套`、`处`。 |
| `annual_savings_m3_per_unit` | 每施工单位的年节水量，单位为 m³/年。与 `estimate` 二选一。 |
| `reuse_group` | 可选，填写 `reuse_groups` 中的名称。同一组的器具改造和漏点修复减少原有用水需求，雨水只替代其余需求。 |
| `exclusive_group` | 可选。同一互斥组最多选一个施工包，适用于同一位置的不同器具规格或不同雨水池容量方案。 |

估算参数按单个施工单位填写。已具备计量或核定结果时，可直接输入 `annual_savings_m3_per_unit`。

| 类型 | `estimate` 字段 | 年节水量计算 |
| --- | --- | --- |
| 水嘴 | `before_lpm`、`after_lpm`、`minutes_per_day`、`days_per_year` | 改造前后流量差（L/min）× 每日使用分钟 × 年使用天数 ÷ 1,000 |
| 冲厕 | `before_l_per_flush`、`after_l_per_flush`、`flushes_per_day`、`days_per_year` | 每次冲洗用水量差（L/次）× 日冲洗次数 × 年使用天数 ÷ 1,000 |
| 检漏修复 | `reduction_lpm`、`hours_per_day`、`days_per_year` | 修复减少的流量（L/min）× 每日漏损小时 × 60 × 年漏损天数 ÷ 1,000 |
| 雨水回用 | `actual_reuse_m3_per_year` | 单套系统年替代水量。设有 `reuse_group` 时，填写经供给侧核算的每套可用上限。 |

例如，把水嘴流量从 8 L/min 降到 4 L/min，每天使用 20 分钟，每年使用 250 天，单只水嘴年节水量为 `(8 − 4) × 20 × 250 ÷ 1,000 = 20 m³`。

雨水系统的供给量可根据降雨时序、汇水条件、池容和供水能力预先估算。雨水供给冲厕时，把雨水包和对应冲厕包放进同一个 `reuse_group`，组的基准需求填写改造前可被雨水替代的自来水用量。模型在供给上限和改造后剩余需求之内计入雨水替代量。服务多个用水端时，可按独立用水范围划组。只用净替代量直接填报时，应已扣除与其他可选包的重叠。雨水替代量能否计入合同节水指标，以合同的水源和计量口径为准。

## 解读结果

程序将 `baseline_m3_per_year × target_saving_rate` 转成年度节水量门槛，并在允许的施工数量与计量范围内寻找最低投资组合。输出列出入选施工包、数量、分项投资及预计年能力或节水量、计入各组的雨水替代量、合计投资和预计节水率。任何现场不可实施的组合，应通过调整候选包或输入约束体现。

达到目标并求得最低投资时，`--json` 返回 `status` 为 `optimal`，进程退出码为 `0`。可从 `selected` 读取施工包与数量，从 `investment_cny` 和 `annual_savings_m3` 读取合计投资与预计年节水量。现有施工方案无法达标时，`status` 为 `infeasible`，附带最高可达节水率和缺口，或提示约束冲突，退出码为 `2`。读取输入或求解失败时，退出码为 `1`。

把检漏的已确认修复量、实际运行时间和预期雨水替代量更新后，可以重新计算投资方案。项目的测算值由输入决定，合同验收应使用双方约定的计量和核定口径。
