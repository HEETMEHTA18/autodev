export type Field = {
  value: string | number;
  sourceUrl: string;
  extractedAt: string;
  confidence: "declared";
  validation: "unverified";
};

export type Page = {
  url: string;
  title: string;
  description: string;
  headings: { level: number; text: string }[];
  entities: { types: string[]; fields: Record<string, Field> }[];
};

export type Scenario = "product" | "documentation";

export function retrieve(pages: Page[], scenario: Scenario, query: string) {
  const started = performance.now();
  const terms = query.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  let examined = 0;

  for (const page of pages) {
    examined += 1;
    if (scenario === "product") {
      for (const entity of page.entities) {
        if (!entity.types.includes("Product")) continue;
        const name = entity.fields.name;
        if (typeof name?.value !== "string" || !matches(terms, name.value)) continue;
        return { examined, elapsedMs: performance.now() - started, match: {
          label: name.value, source: name.sourceUrl, evidence: "Declared Product name in JSON-LD. Unverified.",
        } };
      }
      continue;
    }

    for (const heading of [page.title, ...page.headings.map(({ text }) => text)]) {
      if (!matches(terms, heading)) continue;
      return { examined, elapsedMs: performance.now() - started, match: {
        label: heading, source: page.url, evidence: "Query terms matched a title or heading from the initial HTML.",
      } };
    }
  }
  return { examined, elapsedMs: performance.now() - started, match: null };
}

function matches(terms: string[], text: string) {
  const words = new Set(text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu));
  return terms.length > 0 && terms.every((term) => words.has(term));
}
