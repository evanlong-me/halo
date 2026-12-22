/**
 * Pure probability parsing and normalization helpers for Halo's Decision Client.
 * Kept side-effect-free for fast unit testing and clean separation from HTTP transport.
 */

import type { TokenUsage } from "./client";
import type { DecisionChoice, DecisionRequest } from "./decision-types";

const OPTION_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export interface ParsedDecisionAnswer {
  choiceId: string;
  confidence: number;
  probabilities: Record<string, number>;
  usage?: TokenUsage;
}

function asNonNegInt(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/**
 * Extracts normalized `TokenUsage` across Google Gemini Decisions, Gemini generateContent,
 * OpenAI Decisions / Chat Completions, TypeSafe Jev, OpenRouter, and Anthropic responses,
 * falling back to a conservative input-only estimate when a proxy omits usage telemetry.
 */
export function extractDecisionUsage(
  data: Record<string, unknown>,
  req: DecisionRequest,
): TokenUsage {
  const usage = (data.usage ?? data.usageMetadata) as Record<string, unknown> | undefined;
  if (usage && typeof usage === "object") {
    const inputDetails = (usage.input_tokens_details ?? usage.prompt_tokens_details) as
      | Record<string, unknown>
      | undefined;
    const inputTokens =
      asNonNegInt(usage.total_input_tokens) ||
      asNonNegInt(usage.input_tokens) ||
      asNonNegInt(usage.prompt_tokens) ||
      asNonNegInt(usage.promptTokenCount);
    const outputTokens =
      asNonNegInt(usage.total_output_tokens) ||
      asNonNegInt(usage.output_tokens) ||
      asNonNegInt(usage.completion_tokens) ||
      asNonNegInt(usage.candidatesTokenCount);
    const cachedTokens =
      asNonNegInt(usage.cached_tokens) ||
      asNonNegInt(usage.cachedContentTokenCount) ||
      asNonNegInt(usage.cache_read_input_tokens) ||
      asNonNegInt(inputDetails?.cached_tokens);
    const reportedTotal =
      asNonNegInt(usage.total_tokens) || asNonNegInt(usage.totalTokenCount);
    const totalTokens = Math.max(reportedTotal, inputTokens + outputTokens);
    if (totalTokens > 0) {
      return {
        inputTokens,
        outputTokens,
        totalTokens,
        cachedTokens: Math.min(inputTokens, cachedTokens),
        estimated: false,
      };
    }
  }

  // Fallback estimate when a gateway omits usage fields
  const textChars =
    req.stateText.length +
    req.question.length +
    req.choices.reduce((acc, c) => acc + c.id.length + c.label.length + 6, 0);
  const imageTokens = req.frameBase64?.trim() ? 258 : 0;
  const estInput = Math.max(16, Math.ceil(textChars / 2.6) + imageTokens);
  return {
    inputTokens: estInput,
    outputTokens: 0,
    totalTokens: estInput,
    cachedTokens: 0,
    estimated: true,
  };
}

export function choiceLetters(choices: ReadonlyArray<DecisionChoice>): string[] {
  return choices.map((_, i) => OPTION_LETTERS[i] ?? String(i + 1));
}

/**
 * Computes a restricted softmax distribution exclusively over valid choice letters or IDs
 * from a provider's `top_logprobs` list (`{ token, logprob }`).
 */
export function computeRestrictedSoftmaxFromLogprobs(
  choices: ReadonlyArray<DecisionChoice>,
  topLogprobs: ReadonlyArray<{ token?: string; logprob?: number }>,
): ParsedDecisionAnswer | null {
  if (choices.length === 0 || topLogprobs.length === 0) return null;
  const letters = choiceLetters(choices);
  const tokenToChoiceId = new Map<string, string>();
  for (let i = 0; i < choices.length; i += 1) {
    tokenToChoiceId.set(letters[i].toUpperCase(), choices[i].id);
    tokenToChoiceId.set(choices[i].id.toUpperCase(), choices[i].id);
  }

  const bestLogprob = new Map<string, number>();
  for (const entry of topLogprobs) {
    if (typeof entry.token !== "string" || typeof entry.logprob !== "number") continue;
    if (!Number.isFinite(entry.logprob)) continue;
    const norm = entry.token.trim().replace(/^[^A-Za-z0-9_-]+|[^A-Za-z0-9_-]+$/g, "").toUpperCase();
    const matchedId = tokenToChoiceId.get(norm);
    if (!matchedId) continue;
    const prev = bestLogprob.get(matchedId);
    if (prev === undefined || entry.logprob > prev) {
      bestLogprob.set(matchedId, entry.logprob);
    }
  }

  if (bestLogprob.size === 0) return null;

  let maxLp = -Infinity;
  for (const lp of bestLogprob.values()) {
    if (lp > maxLp) maxLp = lp;
  }

  const weights = new Map<string, number>();
  let totalWeight = 0;
  for (const c of choices) {
    const lp = bestLogprob.get(c.id);
    const w = lp === undefined ? 0 : Math.exp(lp - maxLp);
    weights.set(c.id, w);
    totalWeight += w;
  }
  if (totalWeight <= 0) return null;

  const probabilities: Record<string, number> = {};
  let winnerId = choices[0].id;
  let winnerProb = -1;
  for (const c of choices) {
    const p = (weights.get(c.id) ?? 0) / totalWeight;
    probabilities[c.id] = Number(p.toFixed(4));
    if (p > winnerProb) {
      winnerProb = p;
      winnerId = c.id;
    }
  }
  return {
    choiceId: winnerId,
    confidence: Number(winnerProb.toFixed(4)),
    probabilities,
  };
}

/**
 * Resolves a discrete choice from compact text output (letter `A`/`B`, choice ID, or JSON).
 */
export function resolveChoiceFromLetterOrText(
  choices: ReadonlyArray<DecisionChoice>,
  rawText: string,
): ParsedDecisionAnswer | null {
  if (choices.length === 0) return null;
  const clean = rawText.trim();
  if (!clean) return null;

  const letters = choiceLetters(choices);
  let matchedId: string | null = null;

  if (clean.startsWith("{")) {
    try {
      const parsed = JSON.parse(clean) as Record<string, unknown>;
      const rawVal = String(parsed.choice ?? parsed.id ?? parsed.answer ?? "").trim();
      if (rawVal) {
        const byId = choices.find((c) => c.id.toLowerCase() === rawVal.toLowerCase());
        if (byId) matchedId = byId.id;
        else {
          const idx = letters.indexOf(rawVal.toUpperCase());
          if (idx >= 0) matchedId = choices[idx].id;
        }
      }
    } catch {
      // fall through to token parsing
    }
  }

  // Exact choice ID match first (handles `text/x.enum` returning choice ID directly)
  if (!matchedId) {
    const exactId = choices.find((c) => c.id.toLowerCase() === clean.toLowerCase());
    if (exactId) matchedId = exactId.id;
  }

  // Leading single option letter (`A`, `A)`, `B.`)
  if (!matchedId) {
    const m = /^\s*([A-Z])(?:[\s).:\]]|$)/.exec(clean.toUpperCase());
    if (m) {
      const idx = letters.indexOf(m[1]);
      if (idx >= 0) matchedId = choices[idx].id;
    }
  }

  // Substring choice ID match inside response text
  if (!matchedId) {
    const low = clean.toLowerCase();
    for (const c of choices) {
      if (low.includes(c.id.toLowerCase())) {
        matchedId = c.id;
        break;
      }
    }
  }

  if (!matchedId) return null;

  const probabilities: Record<string, number> = {};
  const residual = choices.length > 1 ? 0.15 / (choices.length - 1) : 0;
  for (const c of choices) {
    probabilities[c.id] = Number((c.id === matchedId ? 0.85 : residual).toFixed(4));
  }
  return { choiceId: matchedId, confidence: 0.85, probabilities };
}

/**
 * Parses native Decision API responses across Google Gemini Decisions, OpenAI Decisions,
 * and TypeSafe AI Jev (`answers.decision`, `answers[0]`, or flat `{ choice, probabilities }`).
 */
export function parseNativeDecisionResponse(
  choices: ReadonlyArray<DecisionChoice>,
  data: Record<string, unknown>,
): ParsedDecisionAnswer | null {
  let node: Record<string, unknown> | undefined;
  const answers = data.answers ?? data.results ?? data.output;

  if (Array.isArray(answers)) {
    node =
      (answers.find(
        (item) => item && typeof item === "object" && (item as Record<string, unknown>).name === "decision",
      ) as Record<string, unknown> | undefined) ??
      (answers[0] as Record<string, unknown> | undefined);
  } else if (answers && typeof answers === "object") {
    const map = answers as Record<string, unknown>;
    node = ("decision" in map ? map.decision : Object.values(map)[0]) as
      | Record<string, unknown>
      | undefined;
  } else {
    node = data;
  }

  if (!node || typeof node !== "object") return null;

  const rawProbs = (node.probabilities ?? node.probs ?? node.distribution) as
    | Record<string, unknown>
    | undefined;
  const probabilities: Record<string, number> = {};

  if (rawProbs && typeof rawProbs === "object") {
    let sum = 0;
    for (const c of choices) {
      const v = Number(rawProbs[c.id] ?? rawProbs[c.label] ?? 0);
      const safe = Number.isFinite(v) && v > 0 ? v : 0;
      probabilities[c.id] = safe;
      sum += safe;
    }
    if (sum > 0) {
      let winnerId = choices[0].id;
      let winnerProb = -1;
      for (const c of choices) {
        const p = probabilities[c.id] / sum;
        probabilities[c.id] = Number(p.toFixed(4));
        if (p > winnerProb) {
          winnerProb = p;
          winnerId = c.id;
        }
      }
      const explicitConf = Number(node.confidence);
      const confidence =
        Number.isFinite(explicitConf) && explicitConf > 0 && explicitConf <= 1
          ? Number(explicitConf.toFixed(4))
          : Number(winnerProb.toFixed(4));
      return { choiceId: winnerId, confidence, probabilities };
    }
  }

  const rawValue = String(node.choice ?? node.value ?? node.selected ?? "").trim();
  if (!rawValue) return null;
  const matched = choices.find(
    (c) =>
      c.id.toLowerCase() === rawValue.toLowerCase() ||
      c.label.toLowerCase() === rawValue.toLowerCase(),
  );
  if (!matched) return null;
  const conf = Number(node.confidence ?? node.probability ?? 0.9);
  const clampedConf = Number.isFinite(conf) ? Math.min(1, Math.max(0, conf)) : 0.9;
  const rest = choices.length > 1 ? (1 - clampedConf) / (choices.length - 1) : 0;
  for (const c of choices) {
    probabilities[c.id] = Number((c.id === matched.id ? clampedConf : rest).toFixed(4));
  }
  return {
    choiceId: matched.id,
    confidence: Number(clampedConf.toFixed(4)),
    probabilities,
  };
}

export function buildCompactDecisionPrompt(req: DecisionRequest): string {
  const letters = choiceLetters(req.choices);
  const optionLines = req.choices
    .map((c, i) => `${letters[i]}) [${c.id}] ${c.label}`)
    .join("\n");
  return [
    `STATE:\n${req.stateText.trim()}`,
    `QUESTION:\n${req.question.trim()}`,
    `OPTIONS:\n${optionLines}`,
    "Reply with ONLY the single option letter (e.g. A).",
  ].join("\n\n");
}
