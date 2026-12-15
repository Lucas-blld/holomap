import { afterEach, describe, expect, it, vi } from "vitest";
import { Enricher, groqRetryMs } from "../server/collector/enrich";

const log = { info: () => {}, warn: () => {}, error: () => {} };
const groqReply = (items: object[]) =>
  new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items }) } }] }), { status: 200 });

afterEach(() => vi.unstubAllGlobals());

describe("Groq, secours de Gemini", () => {
  it("lit le délai d'attente des messages de limite", () => {
    expect(groqRetryMs("Please try again in 7m12.5s. Need more tokens?")).toBe(432_500);
    expect(groqRetryMs("Please try again in 850ms.")).toBe(850);
    expect(groqRetryMs("Please try again in 2.1s")).toBe(2100);
    expect(groqRetryMs("rien")).toBeNull();
  });

  it("prend le relais quand Gemini refuse, par lots de 8", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes("generativelanguage")) {
        calls.push("gemini");
        return new Response(JSON.stringify({ error: { message: "API key not valid" } }), { status: 403 });
      }
      calls.push("groq");
      const user = JSON.parse(String(init.body)).messages[1].content as string;
      const n = (user.match(/^\[\d+\]/gm) ?? []).length;
      return groqReply(
        Array.from({ length: n }, (_, index) => ({
          index, title_fr: `Titre ${index}`, summary_fr: "Résumé.", title_en: `Title ${index}`, summary_en: "Summary.",
          category: "conflit", severity: 3, place: "Gaza", country_iso: "PS", event_date: "",
        })),
      );
    }));
    const e = new Enricher(
      { anthropicKey: "", claudeModel: "", geminiKey: "g", geminiModels: ["m"], groqKey: "k", groqModels: ["openai/gpt-oss-120b"], groqMaxRequestsPerRun: 8 },
      log,
    );
    const items = Array.from({ length: 10 }, (_, i) => ({ title: `Article ${i}`, sourceName: "Test" }));
    const out = await e.enrichAll(items);
    expect(calls).toEqual(["gemini", "groq", "groq"]); // 8 + 2
    expect(out.every((r) => r.fromClaude && r.titleEn.startsWith("Title"))).toBe(true);
    expect(e.failures).toBe(0);
    expect(e.label).toContain("Groq");
  }, 20_000);

  it("passe au modèle suivant quand le premier a atteint sa limite du jour", async () => {
    const models: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const model = JSON.parse(String(init.body)).model as string;
      models.push(model);
      if (model === "a")
        return new Response(JSON.stringify({ error: { message: "Rate limit reached on tokens per day (TPD). Please try again in 7m1s." } }), { status: 429 });
      return groqReply([{ index: 0, title_en: "Hello", summary_en: "World." }]);
    }));
    const e = new Enricher({ anthropicKey: "", claudeModel: "", geminiKey: "", geminiModels: [], groqKey: "k", groqModels: ["a", "b"] }, log);
    const out = await e.translateAll([{ title: "Bonjour", summary: "Le monde." }], 1);
    expect(models).toEqual(["a", "b"]);
    expect(out[0]).toEqual({ titleEn: "Hello", summaryEn: "World." });
  });
});
