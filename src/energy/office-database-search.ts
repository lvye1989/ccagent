import type { EnergyProjectContextRequest } from "../tools/energyProjectContextTool.js";
import type { OfficeEnergyTasks } from "./workbench.js";

export async function searchOfficeDatabase(
  tasks: OfficeEnergyTasks, taskId: string, request: EnergyProjectContextRequest,
  context: { signal: AbortSignal; assertCurrent: () => Promise<void> }, includeTaskList = false,
) {
  const data = await tasks.use(taskId, false, async workbench => {
    const query = request.query ?? "";
    if (request.collection === "rainfall") return workbench.rainfall.query({ query, id: request.id,
      year: request.year, offset: request.offset, limit: request.limit ?? (request.id ? 30 : undefined) }, context.signal);
    if (request.collection === "products") return { items: await workbench.products.search(query) };
    if (request.collection === "baseline") {
      const { projectData, approved, ...summary } = await workbench.databaseBaseline();
      const term = query.normalize("NFKC").toLowerCase();
      const fields = projectData.fields.filter(field => !term || `${field.id} ${field.label} ${field.group}`
        .normalize("NFKC").toLowerCase().includes(term));
      return { ...summary, fields: fields.slice(0, 45), totalFields: fields.length,
        approved: approved && { version: approved.version, boundary: approved.boundary, periodStart: approved.periodStart,
          periodEnd: approved.periodEnd, metrics: approved.metrics } };
    }
    if (request.collection === "projects") {
      const projects = await workbench.libraryList();
      return query ? await workbench.librarySearch(query, false, true) : { items: projects.items.filter(item => item.enabled).slice(0, 25) };
    }
    const summary = await workbench.agentContext(false, request, false);
    if (request.collection === "survey") return { ...summary, imports: (await workbench.databaseSurveySources(query, 6)).items
      .map(({ facts, notes, ...item }) => ({ ...item, facts: facts.slice(0, 12), notes: notes.slice(0, 3) })) };
    return { ...summary, ...(includeTaskList && { tasks: (await tasks.list()).tasks }) };
  });
  await context.assertCurrent();
  context.signal.throwIfAborted();
  return { taskId, ...data };
}
