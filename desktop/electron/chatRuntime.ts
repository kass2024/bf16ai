export type ModelTier = "standard" | "uncensored";

type CatalogEntry = { model: string; display_name?: string; category?: string };
export function tierModels(allowed: string[], catalog: CatalogEntry[]) {
  const access = new Set(allowed);
  const tiers: Record<ModelTier, string[]> = { standard: [], uncensored: [] };
  for (const item of catalog) {
    if (!access.delete(item.model)) continue;
    tiers[item.category === "uncensored" ? "uncensored" : "standard"].push(item.model);
  }
  for (const id of access) tiers[/\buncensored\b/i.test(id) ? "uncensored" : "standard"].push(id);
  return tiers;
}

export function availableTiers(tiers: Record<ModelTier, string[]>): ModelTier[] {
  return (["standard", "uncensored"] as const).filter((tier) => tiers[tier].length);
}

export function createModelRedactor(privateNames: string[]) {
  const names = [...new Set(privateNames.flatMap((name) => {
    const words = name.match(/\b(?:deepseek|openai|chatgpt|claude|anthropic|kimi|qwen|glm|gemini|moonshotai|zai-org|gpt-[\w.-]+)\b/gi) || [];
    return [name, ...words];
  }).filter((name) => name.length >= 3).map((name) => name.toLowerCase()))].sort((a,b) => b.length - a.length);
  const literal = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = names.length ? new RegExp("(?<![\\w])(?:" + names.map(literal).join("|") + ")(?![\\w])", "gi") : null;

  return (text: string, complete = true) => {
    if (!pattern) return text;
    // Withhold an unfinished private name at the tail until the next stream chunk.
    let end = text.length;
    if (!complete) {
      const lower = text.toLowerCase();
      const start = Math.max(0, lower.length - names[0].length);
      for (let index = start; index < lower.length; index++) {
        if (index && /\w/.test(lower[index - 1])) continue;
        const tail = lower.slice(index);
        if (names.some((name) => name.startsWith(tail))) {
          end = index;
          break;
        }
      }
    }
    return text.slice(0, end).replace(pattern, "Bf16Tech");
  };
}

export class ChatFailure extends Error {
  constructor(readonly reason: string, message: string, readonly status?: number) {
    super(message);
  }
}

export function gatewayFailure(status: number, detail = "", checkingKey = false): ChatFailure {
  if (status === 401 || status === 403) {
    return new ChatFailure("access", checkingKey
      ? "The API key could not access the chat catalog. Check the active key and its permissions."
      : "The service refused access to this request. Check its API-key permissions and access mode.", status);
  }
  if (status === 402) return new ChatFailure("balance", "The API balance is too low to continue.", status);
  if (status === 429) return new ChatFailure("rate-limit", "The chat service is temporarily rate-limited. Continue after it recovers.", status);
  if (status === 413 || /context length|too many tokens|prompt.{0,40}(?:large|long)|payload too large/i.test(detail)) {
    return new ChatFailure("context-limit", "The gateway could not accept the full task context. Continue from the saved project activity.", status);
  }
  if (status >= 500 && /provider.*(?:balance|credit)/i.test(detail)) {
    return new ChatFailure("provider-balance", "The upstream service could not verify enough credit to run this request.", status);
  }
  if (status >= 500) return new ChatFailure("gateway", "The chat gateway interrupted the request (HTTP " + status + ").", status);
  if (status === 400 || status === 422) return new ChatFailure("invalid-request", "The gateway rejected this chat request (HTTP " + status + ").", status);
  return new ChatFailure("gateway", "The chat request did not succeed (HTTP " + status + ").", status);
}

export function classifyChatFailure(error: unknown) {
  if (error instanceof ChatFailure) return error;
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") return new ChatFailure("timeout", "The chat service timed out.");
    if (error instanceof TypeError && /fetch|terminat|network|socket|load failed/i.test(error.message)) {
      return new ChatFailure("connection", "Studio lost its connection to the chat service.");
    }
  }
  return new ChatFailure("studio", "Studio could not continue the current chat request.");
}

type ContextMessage = {
  role?: string;
  tool_call_id?: string;
  content?: unknown;
  reasoning_content?: string;
  tool_calls?: Array<{ id: string; function?: { name: string; arguments: string } }>;
};

export function checkpointContext(messages: ContextMessage[], baseLength: number) {
  const end = messages.slice(baseLength);
  // Include only tool calls that already have a reply. Resume can therefore
  // finish a partially interrupted batch without replaying its side effects.
  let lastAssistant = end.length - 1;
  while (lastAssistant >= 0 && (end[lastAssistant].role !== "assistant" || !end[lastAssistant].tool_calls?.length)) lastAssistant--;
  if (lastAssistant < 0) return messages.slice();
  const item = end[lastAssistant];
  const replies = new Set(end.slice(lastAssistant + 1).filter((entry) => entry.role === "tool").map((entry) => entry.tool_call_id));
  const done = item.tool_calls!.filter((call) => replies.has(call.id));
  if (done.length === item.tool_calls!.length) return messages.slice();
  const head = messages.slice(0, baseLength + lastAssistant);
  return done.length ? [...head, { ...item, tool_calls: done }, ...end.slice(lastAssistant + 1)] : head;
}

const EARLIER_ACTIVITY = "Earlier activity in this project, retained after older tool output was shortened:\n";

export function compactAgentContext(messages: ContextMessage[], baseLength: number, budget = 1_380_000) {
  // Remove complete old rounds, including their tool replies. Preserve the
  // original request and at least the newest batch of completed operations.
  // Keep a short record of removed actions so later rounds retain the project logic.
  const removed: string[] = [];
  while (messages.length > 175 || Buffer.byteLength(JSON.stringify(messages)) > budget) {
    const nextRound = messages.findIndex((message, index) => index > baseLength && message.role === "assistant");
    if (nextRound < 0) break;
    for (const message of messages.slice(baseLength, nextRound)) {
      if (message.role === "system" && typeof message.content === "string" && message.content.startsWith(EARLIER_ACTIVITY)) {
        removed.push(...message.content.slice(EARLIER_ACTIVITY.length).split("\n").filter(Boolean));
      }
      if ((message.role === "user" || (message.role === "assistant" && !message.tool_calls?.length)) && typeof message.content === "string" && message.content.trim()) {
        removed.push("- " + message.role + ": " + message.content.replace(/\s+/g, " ").slice(0, 240));
      }
      for (const call of message.tool_calls || []) {
        let target = "";
        try {
          const args = JSON.parse(call.function?.arguments || "{}");
          target = String(args.path || args.to || args.from || args.command || args.query || "").replace(/\s+/g, " ").slice(0, 120);
        } catch { /* keep the tool name */ }
        removed.push("- " + (call.function?.name || "action") + (target ? " " + target : ""));
      }
    }
    messages.splice(baseLength, nextRound - baseLength);
  }
  if (removed.length) {
    messages.splice(baseLength, 0, { role: "system", content: EARLIER_ACTIVITY + removed.slice(-40).join("\n") });
  }
  if (Buffer.byteLength(JSON.stringify(messages)) <= budget) return;
  for (let index = baseLength; index < messages.length; index++) {
    const message = messages[index];
    if (message.role === "tool" && typeof message.content === "string" && message.content.length > 1800) {
      messages[index] = { ...message, content: JSON.stringify({ truncated: true, preview: message.content.slice(0, 1700) }) };
    }
  }
  if (Buffer.byteLength(JSON.stringify(messages)) > budget) {
    throw new ChatFailure("context-limit", "The task and its attachments exceed the safe chat context. Remove large attachments or start a smaller chat.");
  }
}

export function toolCallId(value: string, index: number, requestId: string, seen: Set<string>) {
  const candidate = /^[A-Za-z0-9_-]{1,128}$/.test(value) && !seen.has(value) ? value : "studio_" + requestId.slice(-16) + "_" + index;
  seen.add(candidate);
  return candidate;
}
