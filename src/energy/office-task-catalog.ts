import { randomUUID } from "node:crypto";
import { lstat, readdir, readFile, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { energyBuildingTypeId } from "./energy-building-fields.js";
import { EnergyError } from "./energy-error.js";
import { OfficeDraftStore } from "./office-draft-store.js";
import { OfficeFallbackProfileSource } from "./office-fallback-profile-source.js";
import { resolveOfficeBuildingType } from "./office-report-variants.js";
import { progressId, energyWorkspaceFolder } from "./office-workbench-input.js";
import { EnergyWorkbench } from "./workbench.js";
import { captureRsi } from "./office-rsi-journal.js";


type OfficeEnergyTask = { id: string; title: string; buildingType?: string };
type OfficeEnergyCatalog = { tasks: OfficeEnergyTask[]; deleting: string[] };

const legacyOfficeTask: OfficeEnergyTask = { id: "default", title: "原有任务" };

function officeTaskId(value: unknown): value is string {
  return typeof value === "string" && (value === legacyOfficeTask.id || progressId.test(value));
}

function taskBuildingType(value: unknown) {
  if (value === undefined) return;
  if (typeof value === "string") {
    try {
      const building = resolveOfficeBuildingType(value);
      if (building) return building.id;
    } catch (error) {
      if (!(error instanceof EnergyError) || error.code !== "ENERGY_REPORT_BUILDING_TYPE") throw error;
    }
  }
  throw new EnergyError("请选择有效的建筑类型。", 422, "ENERGY_TASK_BUILDING_TYPE");
}

function taskNotFound() {
  return new EnergyError("未找到该合同能源任务。", 404, "ENERGY_TASK_NOT_FOUND");
}

function taskBusy() {
  return new EnergyError("请等待该合同能源任务处理完成后再试。", 409, "ENERGY_BUSY");
}

export function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function officeDataPath(directory: string, name: string) {
  const target = path.join(directory, name);
  const info = await lstat(target).catch(error => {
    if (!isMissing(error)) throw error;
  });
  if (!info) return;
  const resolved = await realpath(target);
  if (info.isSymbolicLink() || path.relative(await realpath(directory), resolved) !== name) {
    throw new EnergyError("合同能源数据目录无效。", 500, "ENERGY_STORAGE");
  }
  return resolved;
}

async function removeOfficePath(directory: string, name: string, recursive: boolean) {
  const target = await officeDataPath(directory, name);
  if (target) await rm(target, { recursive, force: true, maxRetries: 3, retryDelay: 100 });
}

export class OfficeEnergyTasks {
  private readonly catalog: string;
  private readonly workbenches = new Map<string, EnergyWorkbench>();
  private readonly inUse = new Map<string, number>();
  private readonly deleting = new Set<string>();
  private readonly fallbackProfiles = new OfficeFallbackProfileSource();

  constructor(private readonly accountHome: string, private readonly workspace: string, private readonly webRoot: string) {
    this.catalog = path.join(energyWorkspaceFolder(accountHome, workspace), "tasks.json");
  }

  private openWorkbench({ id, buildingType }: OfficeEnergyTask) {
    return new EnergyWorkbench(this.accountHome, this.workspace, this.webRoot, id === legacyOfficeTask.id ? undefined : id,
      (projectName, signal) => this.profilesFor(id, projectName, signal), buildingType,
      signal => this.learningPeers(id, signal));
  }

  // Read only catalogued tasks in this account and workspace. Atomic drafts
  // can be inspected without acquiring a second task lock.
  private async *learningPeers(current: string, signal: AbortSignal) {
    const { tasks, deleting } = await this.read();
    if (!tasks.some(task => task.id === current) || this.deleting.has(current)) return;
    const root = await officeDataPath(this.accountHome, "energy-proposals");
    if (!root) return;
    for (const { id, buildingType } of tasks) {
      signal.throwIfAborted();
      if (id === current || deleting.includes(id) || this.deleting.has(id)) continue;
      const folder = energyWorkspaceFolder(this.accountHome, this.workspace, id === legacyOfficeTask.id ? undefined : id);
      const owned = await officeDataPath(root, path.basename(folder));
      const file = owned && await officeDataPath(owned, "office.json");
      if (!file || !owned) continue;
      const info = await lstat(file);
      if (!info.isFile() || info.nlink !== 1) throw new EnergyError("项目参数存储异常。", 409, "ENERGY_STORAGE");
      const stored = await new OfficeDraftStore(owned).read();
      if ((stored.feedbackLog || stored.measureReviews?.length) && !this.deleting.has(id)) yield { file, stored, buildingType };
    }
  }

  private profilesFor(taskId: string, projectName: string | undefined, signal?: AbortSignal) {
    return this.fallbackProfiles.profilesFor(projectName, async () => {
      const { tasks } = await this.read();
      if (!tasks.some(task => task.id === taskId) || this.deleting.has(taskId)) return [];
      const root = await officeDataPath(this.accountHome, "energy-proposals");
      if (!root) return [];
      const directories: string[] = [];
      for (const { id } of tasks) {
        signal?.throwIfAborted();
        if (id === taskId || this.deleting.has(id)) continue;
        const folder = energyWorkspaceFolder(this.accountHome, this.workspace, id === legacyOfficeTask.id ? undefined : id);
        try {
          const owned = await officeDataPath(root, path.basename(folder));
          const schemes = owned && await officeDataPath(owned, "schemes");
          if (schemes) directories.push(schemes);
        } catch (error) {
          if (!isMissing(error) && !(error instanceof EnergyError && error.code === "ENERGY_STORAGE")) throw error;
        }
      }
      return directories;
    }, signal);
  }

  private async read(): Promise<OfficeEnergyCatalog> {
    try {
      const data = JSON.parse(await readFile(this.catalog, "utf8")) as Partial<OfficeEnergyCatalog> | OfficeEnergyTask[];
      const tasks = Array.isArray(data) ? [legacyOfficeTask, ...data] : data?.tasks;
      const deleting = Array.isArray(data) ? [] : data?.deleting;
      if (!Array.isArray(tasks) || !Array.isArray(deleting)
        || tasks.some(task => !task || !officeTaskId(task.id) || typeof task.title !== "string" ||
          task.buildingType !== undefined && (typeof task.buildingType !== "string" || !energyBuildingTypeId.test(task.buildingType)))
        || deleting.some(id => !officeTaskId(id))
        || new Set([...tasks.map(task => task.id), ...deleting]).size !== tasks.length + deleting.length) {
        throw new Error("Invalid project task catalog");
      }
      return { tasks, deleting };
    } catch (error) {
      if (isMissing(error)) return { tasks: [legacyOfficeTask], deleting: [] };
      throw new EnergyError("无法读取合同能源任务列表。", 500, "ENERGY_STORAGE");
    }
  }

  async list() {
    const { tasks, deleting } = await this.read();
    // A previous process may have stopped after committing a deletion but before removing its files.
    for (const id of deleting) {
      if (this.deleting.has(id)) continue;
      await this.taskTransaction(id, async () => {
        if ((await this.read()).deleting.includes(id)) await this.finishDeletion(id);
      }).catch(() => { /* Keep the deletion pending for a later retry. */ });
    }
    return { tasks: deleting.length ? (await this.read()).tasks : tasks };
  }

  async create(assertCurrent: () => Promise<void>, signal: AbortSignal, setup?: {
    title?: string;
    buildingType?: unknown;
    initialize?: (workbench: EnergyWorkbench) => Promise<void>;
  }) {
    const buildingType = taskBuildingType(setup?.buildingType);
    return withFileTransaction(this.catalog, async () => {
      const catalog = await this.read();
      await assertCurrent();
      signal.throwIfAborted();
      const titles = new Set(catalog.tasks.map(task => task.title));
      const title = setup?.title ?? "任务";
      let number = 1;
      while (titles.has(`${title} ${number}`)) number++;
      const task: OfficeEnergyTask = { id: randomUUID(), title: `${title} ${number}`, ...(buildingType && { buildingType }) };
      if (setup?.initialize) {
        await setup.initialize(this.openWorkbench(task));
        await assertCurrent();
        signal.throwIfAborted();
      }
      catalog.tasks.push(task);
      await writeJsonAtomically(this.catalog, catalog);
      return { taskId: task.id, tasks: catalog.tasks };
    });
  }

  async rename(id: string, value: unknown, assertCurrent: () => Promise<void>, signal: AbortSignal) {
    if (!officeTaskId(id)) throw new EnergyError("合同能源任务编号无效。");
    if (typeof value !== "string" || !value.trim() || value.trim().length > 80 || /[\u0000-\u001f\u007f]/u.test(value)) {
      throw new EnergyError("请输入 1 至 80 个字符的任务名称。");
    }
    return withFileTransaction(this.catalog, async () => {
      const catalog = await this.read();
      const task = catalog.tasks.find(item => item.id === id);
      if (!task) throw taskNotFound();
      await assertCurrent();
      signal.throwIfAborted();
      task.title = value.trim();
      await writeJsonAtomically(this.catalog, catalog);
      return { tasks: catalog.tasks };
    });
  }

  async delete(id: string, assertCurrent: () => Promise<void>, signal: AbortSignal, authorizeProtected?: () => Promise<void>) {
    if (!officeTaskId(id)) throw new EnergyError("合同能源任务编号无效。");
    if (this.inUse.has(id) || this.deleting.has(id)) throw taskBusy();
    this.deleting.add(id);
    try {
      const before = await this.read();
      if (!before.tasks.some(task => task.id === id) && !before.deleting.includes(id)) throw taskNotFound();
      return await this.taskTransaction(id, async () => {
        await withFileTransaction(this.catalog, async () => {
          const catalog = await this.read();
          await assertCurrent();
          signal.throwIfAborted();
          if (catalog.deleting.includes(id)) return;
          const index = catalog.tasks.findIndex(task => task.id === id);
          if (index < 0) throw taskNotFound();
          if (authorizeProtected && await this.openWorkbench(catalog.tasks[index]!).hasProtectedContent()) {
            await authorizeProtected();
            signal.throwIfAborted();
          }
          catalog.tasks.splice(index, 1);
          catalog.deleting.push(id);
          await writeJsonAtomically(this.catalog, catalog);
        });
        return { tasks: await this.finishDeletion(id) };
      });
    } finally {
      this.deleting.delete(id);
    }
  }

  private async finishDeletion(id: string) {
    this.workbenches.delete(id);
    const folder = energyWorkspaceFolder(this.accountHome, this.workspace, id === legacyOfficeTask.id ? undefined : id);
    try {
      const root = await officeDataPath(this.accountHome, "energy-proposals");
      if (root && id === legacyOfficeTask.id) {
        // The legacy draft shares its directory with the current task catalog.
        const owned = await officeDataPath(root, path.basename(folder));
        const draftFiles = /^office\.json(?:\.transaction(?:\.lock)?|\.[a-f0-9-]{36}\.tmp)?$/u;
        const directories = new Set(["images", "survey-staging", "project-library", "report-composition", "schemes", "mv", "feedback-log", "rsi-v1", "office.json.transaction.lock"]);
        if (owned) for (const name of await readdir(owned)) {
          if (draftFiles.test(name) || directories.has(name)) await removeOfficePath(owned, name, directories.has(name));
        }
      } else if (root) {
        await removeOfficePath(root, path.basename(folder), true);
      }
    } catch (error) {
      console.warn("合同能源任务文件未能全部清理。", error);
      throw new EnergyError("任务文件暂未全部清理，请重试。", 500, "ENERGY_STORAGE");
    }
    return withFileTransaction(this.catalog, async () => {
      const catalog = await this.read();
      catalog.deleting = catalog.deleting.filter(taskId => taskId !== id);
      await writeJsonAtomically(this.catalog, catalog);
      return catalog.tasks;
    });
  }

  // A task's request lease sits outside its data directory so another worker cannot recreate it during deletion.
  private async taskTransaction<T>(id: string, run: () => Promise<T>): Promise<T> {
    const directory = path.dirname(this.catalog);
    const root = await officeDataPath(this.accountHome, "energy-proposals");
    if (root) await officeDataPath(root, path.basename(directory));
    try {
      return await withFileTransaction(path.join(directory, `task-${id}`), run);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ELOCKED") throw taskBusy();
      throw error;
    }
  }

  async use<T>(taskId: string | null, write: boolean, run: (workbench: EnergyWorkbench) => Promise<T>): Promise<T> {
    const id = taskId ?? legacyOfficeTask.id;
    if (!officeTaskId(id)) throw new EnergyError("合同能源任务编号无效。");
    if (this.deleting.has(id)) throw taskBusy();
    this.inUse.set(id, (this.inUse.get(id) ?? 0) + 1);
    try {
      const readTask = async () => {
        const task = (await this.read()).tasks.find(task => task.id === id);
        if (!task) throw taskNotFound();
        return task;
      };
      const access = async () => {
        const task = await readTask();
        const cached = this.workbenches.get(id);
        const workbench = cached && cached.declaredBuildingType === task.buildingType ? cached : this.openWorkbench(task);
        this.workbenches.set(id, workbench);
        const folder = energyWorkspaceFolder(this.accountHome, this.workspace, id === legacyOfficeTask.id ? undefined : id);
        return captureRsi(folder, () => run(workbench));
      };
      if (!write) return await access();
      // Check again after the lease is acquired in case another process deleted the task.
      await readTask();
      return await this.taskTransaction(id, access);
    } finally {
      const remaining = this.inUse.get(id)! - 1;
      if (remaining) this.inUse.set(id, remaining);
      else this.inUse.delete(id);
    }
  }
}
