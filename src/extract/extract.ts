import { z } from "zod";
import { extractJsonObject, type ChatMessage, type LlmClient } from "../gemma/client.js";
import {
  RawExtractionSchema,
  emptyExtraction,
  type Extraction,
  type PromptConfig,
  type RawExtraction,
} from "../schema.js";
import { validateExtraction, type ValidationReport } from "../validate/validators.js";
import { buildMessages, repairMessage } from "./prompt.js";
import { normaliseRaw } from "./normalise.js";

export interface ExtractionOutcome {
  extraction: Extraction;
  validation: ValidationReport;
  /** Whether a validator-driven repair turn replaced the first answer. */
  repaired: boolean;
  repairAttempted: boolean;
  parseError: string | null;
  calls: number;
  promptTokens: number;
  outputTokens: number;
  durationMs: number;
}

const RAW_JSON_SCHEMA = z.toJSONSchema(RawExtractionSchema) as Record<string, unknown>;

async function ask(
  client: LlmClient,
  messages: ChatMessage[],
  stats: { calls: number; promptTokens: number; outputTokens: number },
): Promise<{ raw: RawExtraction | null; reply: string; error: string | null }> {
  const res = await client.chat(messages, { format: RAW_JSON_SCHEMA, temperature: 0 });
  stats.calls++;
  stats.promptTokens += res.promptTokens;
  stats.outputTokens += res.outputTokens;
  try {
    const parsed = RawExtractionSchema.safeParse(extractJsonObject(res.content));
    if (parsed.success) return { raw: parsed.data, reply: res.content, error: null };
    return { raw: null, reply: res.content, error: parsed.error.message.slice(0, 500) };
  } catch (err) {
    return { raw: null, reply: res.content, error: (err as Error).message };
  }
}

function applyGrounding(e: Extraction, v: ValidationReport): Extraction {
  if (v.ungrounded.length === 0) return e;
  const copy = { ...e };
  for (const f of v.ungrounded) copy[f] = null;
  return copy;
}

/**
 * Extract structured figures from one filing's text with Gemma, then run deterministic
 * normalisation and accounting checks. Optionally gives Gemma one chance to repair answers that
 * fail hard checks, keeping whichever answer has fewer hard failures.
 */
export async function extractFromText(
  client: LlmClient,
  config: PromptConfig,
  documentText: string,
  /** Optional page images (base64). When given, the model reads the images and documentText is used only for grounding checks. */
  images?: string[],
): Promise<ExtractionOutcome> {
  const started = Date.now();
  const stats = { calls: 0, promptTokens: 0, outputTokens: 0 };
  const messages = buildMessages(config, documentText, images);
  let first = await ask(client, messages, stats);
  if (!first.raw) {
    // One retry on malformed output, reminding the model of the error.
    first = await ask(
      client,
      [
        ...messages,
        { role: "assistant", content: first.reply },
        {
          role: "user",
          content: `That was not valid: ${first.error}. Return only the JSON object.`,
        },
      ],
      stats,
    );
  }
  if (!first.raw) {
    const extraction = emptyExtraction();
    return {
      extraction,
      validation: validateExtraction(extraction, documentText),
      repaired: false,
      repairAttempted: false,
      parseError: first.error,
      ...stats,
      durationMs: Date.now() - started,
    };
  }

  let extraction = normaliseRaw(first.raw);
  let validation = validateExtraction(extraction, documentText);
  let repaired = false;
  let repairAttempted = false;

  if (config.options.repairOnValidationFailure && !validation.passed) {
    repairAttempted = true;
    const failures = validation.checks.filter((c) => c.level === "hard" && !c.passed);
    const second = await ask(
      client,
      [...messages, { role: "assistant", content: first.reply }, repairMessage(failures)],
      stats,
    );
    if (second.raw) {
      const candidate = normaliseRaw(second.raw);
      const candidateValidation = validateExtraction(candidate, documentText);
      if (candidateValidation.hardFailures < validation.hardFailures) {
        extraction = candidate;
        validation = candidateValidation;
        repaired = true;
      }
    }
  }

  if (config.options.dropUngroundedNumbers) {
    extraction = applyGrounding(extraction, validation);
    validation = validateExtraction(extraction, documentText);
  }

  return {
    extraction,
    validation,
    repaired,
    repairAttempted,
    parseError: null,
    ...stats,
    durationMs: Date.now() - started,
  };
}
