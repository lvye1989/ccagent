function terms(text: string) {
  const words = text.normalize("NFKC").toLowerCase().match(/[a-z0-9_]{3,}|[\p{Script=Han}]{2,}/gu) ?? [];
  return new Set(words.flatMap(word => /^[a-z0-9_]/u.test(word) ? [word]
    : Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2))));
}

/** Rank only pointers already present in the bounded project index. Never open a path supplied by Markdown. */
export function findRelevantMemories(query: string, index: string): string[] {
  const keys = terms(query.slice(0, 2000));
  const scores = new Map<string, number>();
  for (const line of index.split("\n")) {
    const match = /^- \[([^\]]+)\]\(([\p{L}\p{N}_./-]{1,120}\.md)\)\s*(.*)$/u.exec(line);
    if (!match || match[2].startsWith("/") || match[2].includes("..")) continue;
    const hits = [...terms(match[1] + " " + match[3])].filter(term => keys.has(term)).length;
    if (hits) scores.set(match[2], hits);
  }
  return [...scores].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name]) => name);
}
