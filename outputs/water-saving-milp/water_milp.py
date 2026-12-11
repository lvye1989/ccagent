"""Choose the lowest-investment water-saving retrofit plan with SciPy/HiGHS."""

import argparse
from collections import defaultdict
from dataclasses import dataclass
import json
import math
from pathlib import Path
import sys

import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp


CATEGORIES = {"faucet": "水嘴", "toilet": "冲厕", "leak": "检漏修复", "rainwater": "雨水回用"}
DEFAULT_UNITS = {"faucet": "点", "toilet": "套", "leak": "点", "rainwater": "套"}


@dataclass(frozen=True)
class Package:
    id: str
    category: str
    name: str
    unit: str
    min_units: int
    max_units: int
    unit_cost: float
    fixed_cost: float
    annual_savings: float
    reuse_group: str | None
    exclusive_group: str | None

    @property
    def shares_rainwater_demand(self):
        return self.category == "rainwater" and self.reuse_group is not None


@dataclass(frozen=True)
class Project:
    baseline: float
    target_rate: float
    fixed_cost: float
    contingency_rate: float
    reuse_groups: dict[str, float]
    packages: list[Package]

    @property
    def target(self):
        return self.baseline * self.target_rate


def nonnegative(value, field, maximum=None):
    if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
        raise ValueError(f"{field} 应为有限非负数字")
    if maximum is not None and value > maximum:
        raise ValueError(f"{field} 不能超过 {maximum}")
    return float(value)


def count(value, field):
    if type(value) is not int or value < 0:
        raise ValueError(f"{field} 应为非负整数")
    return value


def nonempty_text(value, field):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field} 应为非空文本")
    return value.strip()


def object_input(value, field):
    if not isinstance(value, dict):
        raise ValueError(f"{field} 应为 JSON 对象")
    return value


def savings_per_unit(row, category, prefix):
    direct = "annual_savings_m3_per_unit"
    if (direct in row) == ("estimate" in row):
        raise ValueError(f"{prefix} 需要填写 {direct} 或 estimate 中的一种")
    if direct in row:
        return nonnegative(row[direct], f"{prefix}.{direct}")

    estimate = object_input(row["estimate"], f"{prefix}.estimate")

    def number(key, maximum=None):
        return nonnegative(estimate.get(key), f"{prefix}.estimate.{key}", maximum)

    if category == "rainwater":
        return number("actual_reuse_m3_per_year")

    days = number("days_per_year", 366)
    if category == "faucet":
        reduction = number("before_lpm") - number("after_lpm")
        liters_per_day = reduction * number("minutes_per_day", 1440)
    elif category == "toilet":
        reduction = number("before_l_per_flush") - number("after_l_per_flush")
        liters_per_day = reduction * number("flushes_per_day")
    else:
        reduction = number("reduction_lpm")
        liters_per_day = reduction * number("hours_per_day", 24) * 60

    if reduction < 0:
        raise ValueError(f"{prefix}.estimate 改造后用水参数不能高于改造前")
    return nonnegative(liters_per_day * days / 1000, f"{prefix} 换算年节水量")


def read_project(path):
    raw = object_input(json.loads(path.read_text(encoding="utf-8-sig")), "项目")
    baseline = nonnegative(raw.get("baseline_m3_per_year"), "baseline_m3_per_year")
    if baseline == 0:
        raise ValueError("baseline_m3_per_year 应大于 0")
    target_rate = nonnegative(raw.get("target_saving_rate"), "target_saving_rate", 1)
    fixed_cost = nonnegative(raw.get("project_fixed_cost_cny", 0), "project_fixed_cost_cny")
    contingency = nonnegative(raw.get("contingency_rate", 0), "contingency_rate", 1)
    groups = object_input(raw.get("reuse_groups", {}), "reuse_groups")
    reuse_groups = {
        name: nonnegative(demand, f"reuse_groups.{name}", baseline)
        for name, demand in groups.items()
    }
    rows = raw.get("packages")
    if not isinstance(rows, list) or not rows:
        raise ValueError("packages 应包含至少一个施工包")

    packages = []
    ids = set()
    for index, row in enumerate(rows, start=1):
        prefix = f"施工包 {index}"
        row = object_input(row, prefix)
        package_id = nonempty_text(row.get("id"), f"{prefix}.id")
        if package_id in ids:
            raise ValueError(f"施工包 id 重复：{package_id}")
        ids.add(package_id)
        prefix = f"施工包 {package_id}"
        category = nonempty_text(row.get("category"), f"{prefix}.category")
        if category not in CATEGORIES:
            raise ValueError(f"{prefix}.category 应为 {', '.join(CATEGORIES)} 之一")
        minimum = count(row.get("min_units", 0), f"{prefix}.min_units")
        maximum = count(row.get("max_units"), f"{prefix}.max_units")
        if minimum > maximum:
            raise ValueError(f"{prefix}.min_units 不能大于 max_units")
        reuse_group = None
        if "reuse_group" in row:
            reuse_group = nonempty_text(row["reuse_group"], f"{prefix}.reuse_group")
            if reuse_group not in reuse_groups:
                raise ValueError(f"{prefix}.reuse_group 未定义：{reuse_group}")
        exclusive_group = None
        if "exclusive_group" in row:
            exclusive_group = nonempty_text(row["exclusive_group"], f"{prefix}.exclusive_group")
        packages.append(Package(
            id=package_id,
            category=category,
            name=nonempty_text(row.get("name", package_id), f"{prefix}.name"),
            unit=nonempty_text(row.get("unit", DEFAULT_UNITS[category]), f"{prefix}.unit"),
            min_units=minimum,
            max_units=maximum,
            unit_cost=nonnegative(row.get("unit_cost_cny"), f"{prefix}.unit_cost_cny"),
            fixed_cost=nonnegative(row.get("fixed_cost_cny", 0), f"{prefix}.fixed_cost_cny"),
            annual_savings=savings_per_unit(row, category, prefix),
            reuse_group=reuse_group,
            exclusive_group=exclusive_group,
        ))
    return Project(baseline, target_rate, fixed_cost, contingency, reuse_groups, packages)


def optimize(project, maximize_savings=False):
    packages = project.packages
    n = len(packages)
    project_enabled = 2 * n
    # Vector order: integer quantities, package activation flags, project flag, group rain totals.
    group_columns = {name: i for i, name in enumerate(project.reuse_groups, project_enabled + 1)}
    size = project_enabled + 1 + len(group_columns)
    lower = np.array([p.min_units for p in packages] + [0] * (n + 1 + len(group_columns)))
    upper = np.array([p.max_units for p in packages] + [1] * (n + 1)
                     + list(project.reuse_groups.values()))
    integrality = np.ones(size, dtype=int)
    integrality[project_enabled + 1:] = 0
    cost = np.array([p.unit_cost for p in packages] + [p.fixed_cost for p in packages]
                    + [project.fixed_cost] + [0] * len(group_columns))
    savings = np.zeros(size)
    rows, minimums, maximums = [], [], []

    def constrain(terms, minimum=-np.inf, maximum=np.inf):
        row = np.zeros(size)
        for column, coefficient in terms:
            row[column] = coefficient
        rows.append(row)
        minimums.append(minimum)
        maximums.append(maximum)

    exclusive_groups = defaultdict(list)
    group_reductions = defaultdict(list)
    group_supply = defaultdict(list)
    for i, package in enumerate(packages):
        enabled = n + i
        constrain([(i, 1), (enabled, -package.max_units)], maximum=0)
        constrain([(enabled, 1), (i, -1)], maximum=0)
        constrain([(enabled, 1), (project_enabled, -1)], maximum=0)
        if package.exclusive_group is not None:
            exclusive_groups[package.exclusive_group].append((enabled, 1))

        if package.shares_rainwater_demand:
            group_supply[package.reuse_group].append((i, -package.annual_savings))
        else:
            savings[i] = package.annual_savings
            if package.reuse_group is not None:
                group_reductions[package.reuse_group].append((i, package.annual_savings))

    constrain([(project_enabled, 1)] + [(n + i, -1) for i in range(n)], maximum=0)
    for members in exclusive_groups.values():
        constrain(members, maximum=1)
    for group, column in group_columns.items():
        savings[column] = 1
        constrain([(column, 1)] + group_supply[group], maximum=0)
        constrain([(column, 1)] + group_reductions[group], maximum=project.reuse_groups[group])

    # Uniform contingency scales every investment equally, so it does not change the minimizer.
    constrain(enumerate(savings), minimum=0 if maximize_savings else project.target,
              maximum=project.baseline)
    return milp(
        c=-savings if maximize_savings else cost,
        integrality=integrality,
        bounds=Bounds(lower, upper),
        constraints=LinearConstraint(np.array(rows), minimums, maximums),
        options={"mip_rel_gap": 0.0},
    )


def optimal_quantities(result, project):
    if result.status != 0 or result.x is None:
        raise RuntimeError(f"求解器未证明最优（状态 {result.status}）：{result.message}")
    return [int(round(value)) for value in result.x[:len(project.packages)]]


def plan_details(project, quantities):
    selected = []
    direct_savings = 0.0
    group_reductions = defaultdict(float)
    group_supply = defaultdict(float)
    for package, quantity in zip(project.packages, quantities):
        if quantity == 0:
            continue
        amount = quantity * package.annual_savings
        if package.shares_rainwater_demand:
            group_supply[package.reuse_group] += amount
        else:
            direct_savings += amount
            if package.reuse_group is not None:
                group_reductions[package.reuse_group] += amount
        selected.append({
            "id": package.id, "category": package.category, "name": package.name,
            "quantity": quantity, "unit": package.unit, "unit_cost_cny": package.unit_cost,
            "fixed_cost_cny": package.fixed_cost,
            "subtotal_cny": quantity * package.unit_cost + package.fixed_cost,
            "annual_savings_m3_per_unit": package.annual_savings,
            "annual_savings_or_supply_limit_m3": amount,
            "shared_rainwater_demand": package.shares_rainwater_demand,
        })

    remaining_baseline = max(0, project.baseline - direct_savings)
    rainwater_groups = {}
    for group, supply in group_supply.items():
        remaining_demand = max(0, project.reuse_groups[group] - group_reductions[group])
        credited = min(supply, remaining_demand, remaining_baseline)
        remaining_baseline -= credited
        rainwater_groups[group] = {
            "available_m3_per_year": supply,
            "remaining_demand_m3_per_year": remaining_demand,
            "credited_m3_per_year": credited,
        }
    credited_savings = min(project.baseline, direct_savings + sum(
        group["credited_m3_per_year"] for group in rainwater_groups.values()
    ))
    fixed_cost = project.fixed_cost if selected else 0
    base_cost = sum(row["subtotal_cny"] for row in selected) + fixed_cost
    contingency_cost = base_cost * project.contingency_rate
    return {
        "selected": selected,
        "rainwater_groups": rainwater_groups,
        "annual_savings_m3": credited_savings,
        "saving_rate": credited_savings / project.baseline,
        "project_fixed_cost_cny": fixed_cost,
        "contingency_cny": contingency_cost,
        "investment_cny": base_cost + contingency_cost,
    }


def solve(project):
    outcome = {"baseline_m3_per_year": project.baseline, "target_saving_rate": project.target_rate,
               "target_savings_m3": project.target}
    result = optimize(project)
    if result.status == 2:
        best_savings = optimize(project, maximize_savings=True)
        if best_savings.status == 2:
            return dict(outcome, status="infeasible", reason="施工下限、互斥或水量约束相互冲突")
        best = plan_details(project, optimal_quantities(best_savings, project))
        return dict(outcome, status="infeasible",
                    max_savings_m3=best["annual_savings_m3"], max_saving_rate=best["saving_rate"],
                    shortfall_m3=max(0, project.target - best["annual_savings_m3"]))

    plan = plan_details(project, optimal_quantities(result, project))
    if plan["annual_savings_m3"] + 1e-6 < project.target:
        raise RuntimeError("取整后复核未达到节水目标")
    return dict(outcome, status="optimal", **plan)


def print_plan(plan):
    print(f'基准取水量 {plan["baseline_m3_per_year"]:,.3f} m³/年，'
          f'目标 {plan["target_saving_rate"]:.2%}（{plan["target_savings_m3"]:,.3f} m³/年）')
    if plan["status"] == "infeasible":
        if "reason" in plan:
            print(f'无可行方案。{plan["reason"]}。')
        else:
            print(f'无可行方案。最高可达 {plan["max_saving_rate"]:.2%}，'
                  f'还差 {plan["shortfall_m3"]:,.3f} m³/年。')
        return

    for package in plan["selected"]:
        water_label = "供水上限" if package["shared_rainwater_demand"] else "节水量"
        print(f'  {CATEGORIES[package["category"]]} · {package["name"]}：'
              f'{package["quantity"]:,}{package["unit"]} × {package["unit_cost_cny"]:,.2f} 元'
              f' + 固定费 {package["fixed_cost_cny"]:,.2f} 元'
              f' = {package["subtotal_cny"]:,.2f} 元，'
              f'{water_label} {package["annual_savings_or_supply_limit_m3"]:,.3f} m³/年')
    for group, water in plan["rainwater_groups"].items():
        print(f'  {group}计入雨水替代 {water["credited_m3_per_year"]:,.3f} m³/年'
              f'（改造后剩余需求 {water["remaining_demand_m3_per_year"]:,.3f} m³/年）')
    if not plan["selected"]:
        print("  无需施工")
    print(f'预计年节水 {plan["annual_savings_m3"]:,.3f} m³（{plan["saving_rate"]:.2%}）')
    print(f'最低初始投资 {plan["investment_cny"]:,.2f} 元'
          f'（含项目共用费用 {plan["project_fixed_cost_cny"]:,.2f} 元，'
          f'预备费 {plan["contingency_cny"]:,.2f} 元）')


def main():
    parser = argparse.ArgumentParser(description="计算达到节水率目标的最低投资施工组合")
    parser.add_argument("project", type=Path, nargs="?",
                        default=Path(__file__).with_name("example.json"), help="项目参数 JSON")
    parser.add_argument("--json", action="store_true", help="输出可供其他程序读取的 JSON")
    args = parser.parse_args()
    try:
        plan = solve(read_project(args.project))
    except (OSError, ValueError, RuntimeError) as error:
        print(f"无法计算：{error}", file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps(plan, ensure_ascii=False, indent=2))
    else:
        print_plan(plan)
    return 0 if plan["status"] == "optimal" else 2


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    raise SystemExit(main())
