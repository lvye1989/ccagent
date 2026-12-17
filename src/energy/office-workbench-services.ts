import path from "node:path";
import { getPlatformHome } from "../platform/account.js";
import { EnergyError } from "./energy-error.js";
import { OfficeCoefficientLibrary } from "./office-coefficient-library.js";
import { OfficeRetrievalCatalog } from "./office-data-retrieval.js";
import { OfficeDraftCommands } from "./office-draft-commands.js";
import type { StoredEnergy } from "./office-draft-migration.js";
import { OfficeDraftStore } from "./office-draft-store.js";
import { OfficeHeatSourceComparison } from "./office-heat-source-comparison.js";
import { OfficeLibrary } from "./office-library.js";
import { OfficeMeasurementService } from "./office-measurement-service.js";
import type { LearningPeers } from "./office-learning-peers.js";
import { OfficeProductDatabase } from "./office-product-database.js";
import { OfficeProjectExecution } from "./office-project-execution.js";
import { OfficeProjectLibrary } from "./office-project-library.js";
import { OfficeProjectRainfall } from "./office-project-rainfall.js";
import { OfficeProjectWeather } from "./office-project-weather.js";
import { OfficeProposalEditor } from "./office-proposal-editor.js";
import { evaluateEnergy } from "./office-proposal-evaluation.js";
import { officeProposalSnapshot } from "./office-proposal-read-model.js";
import { OfficeReportComposition } from "./office-report-composition.js";
import { OfficeReportDelivery } from "./office-report-delivery.js";
import { OfficeStudy } from "./office-study.js";
import { OfficeSurveyEvidence } from "./office-survey-evidence.js";
import { OfficeSurveyImport } from "./office-survey-import.js";
import { OfficeSurveyStaging } from "./office-survey-staging.js";
import { officeConfirmedToolArchive } from "./office-tool-runtime.js";
import { energyWorkspaceFolder, progressId } from "./office-workbench-input.js";
import { OfficeWorkbenchProgress } from "./office-workbench-progress.js";
import { RainfallDatabase } from "./rainfall-database.js";
import { WeatherDatabase } from "./weather-database.js";

type WorkbenchOptions = {
  accountHome: string;
  workspace: string;
  webRoot: string;
  taskId?: string;
  profilesFor?: ConstructorParameters<typeof OfficeSurveyEvidence>[2];
  declaredBuildingType?: string;
  peers?: LearningPeers;
};

function workspaceDatabases(workspaceFolder: string, workspace: string) {
  const database = path.join(workspaceFolder, "database");
  return {
    retrievalCatalog: new OfficeRetrievalCatalog(path.join(database, "retrieval-catalog")),
    coefficients: new OfficeCoefficientLibrary(path.join(database, "coefficients.json")),
    products: new OfficeProductDatabase(path.join(database, "products.json")),
    rainfall: new RainfallDatabase(path.join(database, "rainfall.json"), workspace),
    weather: new WeatherDatabase(path.join(database, "weather.json")),
  };
}

function reportServices(options: WorkbenchOptions, folder: string, workspaceFolder: string,
  draft: OfficeDraftStore, library: OfficeLibrary, survey: OfficeSurveyImport, study: OfficeStudy) {
  const { webRoot, declaredBuildingType } = options;
  const read = () => draft.read();
  const templateKey = path.basename(workspaceFolder);
  const reportComposition = new OfficeReportComposition(path.join(folder, "report-composition"),
    path.join(getPlatformHome(), "energy-report-templates", `${templateKey}.json`),
    path.join(webRoot, "energy", "office-template.docx"),
    (values, dependencies, financeValues) => evaluateEnergy(values, financeValues, dependencies, false), declaredBuildingType);
  const projectLibrary = new OfficeProjectLibrary(folder, library, reportComposition, survey, read);
  const reportDelivery = new OfficeReportDelivery({
    file: draft.file, webRoot, read, imagePath: id => draft.imagePath(id), study,
    library, survey, projectLibrary, reportComposition, declaredBuildingType,
  });
  return { projectLibrary, reportDelivery, reportComposition };
}

export function createOfficeWorkbenchServices(options: WorkbenchOptions) {
  const { accountHome, workspace, webRoot, taskId, profilesFor, declaredBuildingType } = options;
  if (taskId !== undefined && !progressId.test(taskId)) throw new EnergyError("合同能源任务编号无效。");
  const folder = energyWorkspaceFolder(accountHome, workspace, taskId);
  const workspaceFolder = energyWorkspaceFolder(accountHome, workspace);
  const draft = new OfficeDraftStore(folder);
  const read = () => draft.read();
  const surveyEvidence = new OfficeSurveyEvidence(draft.file, read, profilesFor);
  const surveyStaging = new OfficeSurveyStaging(path.join(folder, "survey-staging"));
  const library = new OfficeLibrary(path.join(folder, "project-library"));
  const { weather, ...databases } = workspaceDatabases(workspaceFolder, workspace);
  const { products, rainfall } = databases;
  const snapshot = async (stored: StoredEnergy) => officeProposalSnapshot(stored, (await products.list()).items);
  const projectWeather = new OfficeProjectWeather(folder, weather, read);
  const study = new OfficeStudy(folder, workspace);
  const confirmedToolArchive = officeConfirmedToolArchive(accountHome);
  const heatSourceComparison = new OfficeHeatSourceComparison(folder, confirmedToolArchive);
  const execution = new OfficeProjectExecution(folder, workspace, () => surveyEvidence.databaseBaseline(), rainfall,
    path.join(workspaceFolder, "customer-outcomes.json"));
  const projectRainfall = new OfficeProjectRainfall(folder, rainfall, read);
  const survey = new OfficeSurveyImport(workspace, surveyStaging, library);
  const draftCommands = new OfficeDraftCommands(new OfficeProposalEditor(webRoot, library, products, survey, declaredBuildingType), survey);
  const learningContext = { taskId, buildingType: declaredBuildingType, peers: options.peers };
  const measurements = new OfficeMeasurementService(draft.file, rainfall, read, snapshot, confirmedToolArchive, learningContext);
  return {
    learningContext,
    draft, snapshot, surveyEvidence, surveyStaging, library, ...databases, projectWeather, projectRainfall,
    study, heatSourceComparison, execution, draftCommands, measurements, progress: new OfficeWorkbenchProgress(),
    ...reportServices(options, folder, workspaceFolder, draft, library, survey, study),
  };
}
