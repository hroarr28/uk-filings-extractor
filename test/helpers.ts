import type { ChatMessage, ChatOptions, ChatResult, LlmClient } from "../src/gemma/client.js";
import { emptyExtraction, type Extraction, type RawExtraction } from "../src/schema.js";

/** Scripted stand-in for Gemma: never touches the network. */
export class FakeClient implements LlmClient {
  readonly model = "gemma-fake";
  readonly calls: { messages: ChatMessage[]; options?: ChatOptions }[] = [];
  constructor(private readonly respond: (messages: ChatMessage[], call: number) => string) {}
  async chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResult> {
    this.calls.push({ messages, options });
    return {
      content: this.respond(messages, this.calls.length),
      promptTokens: 10,
      outputTokens: 5,
      durationMs: 1,
    };
  }
}

export function raw(overrides: Partial<RawExtraction> = {}): RawExtraction {
  const { directors, ...rest } = emptyExtraction();
  return { ...rest, directors, amountsIn: "pounds", ...overrides };
}

export function extraction(overrides: Partial<Extraction> = {}): Extraction {
  return { ...emptyExtraction(), ...overrides };
}

export const GOOD = raw({
  companyNumber: "1234567",
  companyName: "Example Widgets Limited",
  periodStart: "1 April 2025",
  periodEnd: "31 March 2026",
  averageEmployees: 3,
  profitLoss: -1200,
  fixedAssets: 12500,
  currentAssets: 40000,
  cashAtBank: 15250,
  creditorsWithinOneYear: -18000,
  netCurrentAssets: 22000,
  totalAssetsLessCurrentLiabilities: 34500,
  creditorsAfterOneYear: 4500,
  provisions: 0,
  netAssets: 30000,
  equity: 30000,
  directors: ["Jane Example"],
});
