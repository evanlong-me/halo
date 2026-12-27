function parseToolArgs(raw: unknown): { args: Record<string, unknown>; parseError?: string } {
  if (raw === undefined || raw === null || raw === "") {
    return { args: {} };
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return { args: raw as Record<string, unknown> };
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return { args: {} };
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return { args: parsed as Record<string, unknown> };
      }
      return {
        args: {},
        parseError: `Expected JSON object for tool arguments, got ${Array.isArray(parsed) ? "array" : typeof parsed}`,
      };
    } catch (err) {
      return {
        args: {},
        parseError: `Malformed JSON arguments: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  return { args: {}, parseError: `Unsupported arguments payload type: ${typeof raw}` };
}

function extractOpenAIText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === "string") {
        parts.push(item);
      } else if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        if (typeof obj.text === "string") {
          parts.push(obj.text);
        }
      }
    }
    return parts.join("\n");
  }
  return "";
}


/**
 * Checks whether a streaming OpenAI tool-call arguments buffer contains a complete top-level JSON
 * object (`{...}`).
 */
export function tryParseCompleteToolArgsObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Still streaming incomplete JSON
  }
  return null;
}

export { parseToolArgs, extractOpenAIText };
