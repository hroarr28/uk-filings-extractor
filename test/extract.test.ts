import { describe, expect, it, vi, afterEach } from "vitest";
import { extractFromText } from "../src/extract/extract.js";
import { OllamaClient, extractJsonObject } from "../src/gemma/client.js";
import type { PromptConfig } from "../src/schema.js";
import { FakeClient, GOOD } from "./helpers.js";

const BASE: PromptConfig = {
  version: 0,
  guidance: [],
  options: { repairOnValidationFailure: false, dropUngroundedNumbers: false },
};
const TEXT =
  "Example Widgets Limited 01234567 Net assets 30,000 Fixed assets 12,500 Current assets 40,000 Cash 15,250 Creditors 18,000 Net current assets 22,000 Total assets less current liabilities 34,500 4,500 1,200";

afterEach(() => vi.unstubAllGlobals());

describe("extractJsonObject", () => {
  it("handles fences and chatter", () => {
    expect(extractJsonObject('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJsonObject('Sure: {"a":2} done')).toEqual({ a: 2 });
    expect(() => extractJsonObject("nothing")).toThrow();
  });
});

describe("extractFromText", () => {
  it("normalises a good answer and sends a JSON schema", async () => {
    const client = new FakeClient(() => JSON.stringify(GOOD));
    const out = await extractFromText(client, BASE, TEXT);
    expect(out.extraction.companyNumber).toBe("01234567");
    expect(out.extraction.periodEnd).toBe("2026-03-31");
    expect(out.extraction.creditorsWithinOneYear).toBe(18000);
    expect(out.validation.passed).toBe(true);
    expect(out.calls).toBe(1);
    expect(typeof client.calls[0]!.options?.format).toBe("object");
    expect(client.calls[0]!.messages[1]!.content).toContain(TEXT);
  });

  it("retries once on malformed output", async () => {
    const client = new FakeClient((_m, n) => (n === 1 ? "not json" : JSON.stringify(GOOD)));
    const out = await extractFromText(client, BASE, TEXT);
    expect(out.calls).toBe(2);
    expect(out.parseError).toBeNull();
  });

  it("gives up cleanly after two malformed replies", async () => {
    const out = await extractFromText(new FakeClient(() => "{}"), BASE, TEXT);
    expect(out.parseError).not.toBeNull();
    expect(out.extraction.netAssets).toBeNull();
  });

  it("repairs a failing answer when enabled and keeps the better one", async () => {
    const bad = { ...GOOD, equity: 3000 };
    const client = new FakeClient((_m, n) => JSON.stringify(n === 1 ? bad : GOOD));
    const cfg = { ...BASE, options: { ...BASE.options, repairOnValidationFailure: true } };
    const out = await extractFromText(client, cfg, TEXT);
    expect(out.repairAttempted).toBe(true);
    expect(out.repaired).toBe(true);
    expect(out.extraction.equity).toBe(30000);
    expect(client.calls[1]!.messages.at(-1)!.content).toContain("must equal net assets");
  });

  it("does not repair when disabled", async () => {
    const client = new FakeClient(() => JSON.stringify({ ...GOOD, equity: 3000 }));
    const out = await extractFromText(client, BASE, TEXT);
    expect(out.repairAttempted).toBe(false);
    expect(out.validation.passed).toBe(false);
  });

  it("drops numbers not present in the text when enabled", async () => {
    const client = new FakeClient(() => JSON.stringify({ ...GOOD, debtors: 9999 }));
    const cfg = { ...BASE, options: { ...BASE.options, dropUngroundedNumbers: true } };
    const out = await extractFromText(client, cfg, TEXT);
    expect(out.extraction.debtors).toBeNull();
    expect(out.extraction.netAssets).toBe(30000);
  });
});

describe("OllamaClient", () => {
  it("refuses non-Gemma models", () => {
    expect(() => new OllamaClient({ model: "other-model" })).toThrow(/Gemma/);
  });

  it("calls the native chat endpoint with num_ctx and think disabled", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ message: { content: "{}" }, prompt_eval_count: 7, eval_count: 3 }),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const client = new OllamaClient({
      url: "http://ollama.test",
      model: "gemma4:31b",
      numCtx: 8192,
    });
    const res = await client.chat([{ role: "user", content: "hi" }], { format: "json" });
    expect(res.promptTokens).toBe(7);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://ollama.test/api/chat");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      model: "gemma4:31b",
      stream: false,
      think: false,
      format: "json",
      options: { num_ctx: 8192, temperature: 0 },
    });
  });

  it("surfaces server errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () => new Response(JSON.stringify({ error: "model not found" }), { status: 404 }),
      ),
    );
    await expect(new OllamaClient({ url: "http://x" }).chat([])).rejects.toThrow(/model not found/);
  });
});
