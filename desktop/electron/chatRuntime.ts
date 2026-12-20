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

export function gatewayError(status: number) {
  if (status === 401 || status === 403) return "The active API key cannot make this request. Check its access and try again.";
  if (status === 402) return "The API balance is too low. Add credit and try again.";
  if (status === 429) return "The service is busy or the API key has reached its rate limit. Try again shortly.";
  return "The chat service did not complete the request (HTTP " + status + "). Try again.";
}

export function compactAgentContext(messages: Array<{ role?: string; tool_calls?: unknown }>, baseLength: number) {
  // Remove complete old rounds, including their tool replies.
  // The original conversation and attachments remain available in each round.
  while (messages.length > 180 || Buffer.byteLength(JSON.stringify(messages)) > 1_620_000) {
    const nextRound = messages.findIndex((message, index) => index > baseLength && message.role === "assistant");
    if (nextRound < 0) break;
    messages.splice(baseLength, nextRound - baseLength);
  }
}
