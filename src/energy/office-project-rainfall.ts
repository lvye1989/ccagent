import { createHash } from "node:crypto";
import { EnergyError } from "./energy-error.js";
import type { StoredEnergy } from "./office-draft-migration.js";
import type { Context, ProjectRainfallOffer } from "./office-workbench-input.js";
import { MissingRainfallCoverageError, type RainfallDatabase } from "./rainfall-database.js";
import { downloadHistoricalRainfall } from "./rainfall-download.js";
import { projectRainfallLocality } from "./rainfall-locality.js";
import { rainfallCityKey } from "./rainwater-data.js";

export class OfficeProjectRainfall {
  constructor(private readonly folder: string, private readonly rainfall: RainfallDatabase,
    private readonly read: () => Promise<StoredEnergy>) {}

  private projectRainfallTarget({ state }: StoredEnergy): ProjectRainfallOffer | undefined {
    const { projectAddress, projectName } = state.values;
    if (state.conflicts.some(conflict => conflict.resolved === undefined && (conflict.field === "projectAddress"
      || conflict.field === "projectName" && !projectAddress?.trim()))) return;
    const locality = projectRainfallLocality(projectAddress, projectName);
    if (!locality) return;
    return { locality, token: createHash("sha256").update(this.folder + "\0" + locality).digest("hex") };
  }

  async projectRainfallOffer(signal: AbortSignal): Promise<ProjectRainfallOffer | null> {
    const offer = this.projectRainfallTarget(await this.read());
    if (!offer) return null;
    try {
      await this.rainfall.read({ city: offer.locality, exactLocation: true }, signal);
      return null;
    } catch (error) {
      if (!(error instanceof MissingRainfallCoverageError)) throw error;
      return offer;
    }
  }

  async acquireProjectRainfall(offerToken: string, ctx: Pick<Context, "signal" | "assertCurrent">,
    download = downloadHistoricalRainfall) {
    const activeOffer = async () => {
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      const target = this.projectRainfallTarget(await this.read());
      if (!target || target.token !== offerToken) {
        throw new EnergyError("项目地点已更新，请重新核对后再下载降水数据。", 409, "ENERGY_RAINFALL_LOCATION_CHANGED");
      }
      return target;
    };
    const { locality } = await activeOffer();
    const lookup = () => this.rainfall.read({ city: locality, exactLocation: true }, ctx.signal);
    const profile = await lookup().catch(async error => {
      if (!(error instanceof MissingRainfallCoverageError)) throw error;
      const data = await download(locality, ctx.signal);
      if (![data.city, ...data.aliases].some(name => rainfallCityKey(name) === rainfallCityKey(locality))) {
        throw new EnergyError("下载结果的地点与本次核对的地点不符。", 502, "ENERGY_RAINFALL_SOURCE");
      }
      await this.rainfall.upload(data, { signal: ctx.signal, assertCurrent: async () => { await activeOffer(); } });
      return lookup();
    });
    return { status: "loaded" as const, locality, datasetId: profile.datasetId, years: profile.years,
      label: profile.label, sourceUrl: profile.sourceUrl,
      message: `已从降水数据库加载「${locality}」的逐日降水数据（${profile.years[0]}–${profile.years.at(-1)} 年）。来源：${profile.label}。` };
  }
}
