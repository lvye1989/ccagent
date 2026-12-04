/** Keep PowerPoint-specific instructions and schemas out of unrelated model requests. */
export function mentionsPresentation(value: unknown): boolean {
  if (typeof value === "string") return /powerpoint|pptx?gen|\.ppt[xm]\b|\bpptx?\b|presentation|slide[\s-]*deck|\bslides?\b|幻灯片|演示稿|演示文稿|简报|汇报稿/i.test(value);
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(mentionsPresentation);
  const fields = value as Record<string, unknown>;
  if (fields.type === "image" || fields.type === "base64") return false;
  return Object.values(fields).some(mentionsPresentation);
}

export function presentationTools<T extends { name: string }>(tools: T[], relevant: boolean): T[] {
  return relevant ? tools : tools.filter(tool => !["InspectPowerPoint", "ComposePowerPoint", "ReviewPowerPoint"].includes(tool.name));
}
