type MemoryMessage = {
  role?: string;
  content?: unknown;
  tool_call_id?: string;
  reasoning_content?: string;
  tool_calls?: Array<{ id: string; function?: { name: string; arguments: string } }>;
};

export type ConversationMemory = {
  chatId: string;
  project: string;
  mode: string;
  tier: string;
  model: string;
  userId: number | null;
  keyId: number | null;
  messages: MemoryMessage[];
  baseLength: number;
  updatedAt: number;
};

export function projectIdentity(roots: string[]) {
  return roots.map((root) => root.replace(/[\\/]+$/, "").toLowerCase()).sort().join("\n");
}

export function canReuseConversation(
  saved: ConversationMemory | undefined,
  current: { chatId: string; project: string; tier: string; userId: number | null; keyId: number | null },
) {
  if (!saved || !saved.messages.length) return false;
  return saved.chatId === current.chatId
    && saved.project === current.project
    && saved.tier === current.tier
    && saved.userId === current.userId
    && saved.keyId === current.keyId;
}

function latestUser(messages: MemoryMessage[]) {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].role === "user" && typeof messages[index].content === "string") return messages[index];
  }
  return undefined;
}

/**
 * Continue a chat in the same project from its recorded tool activity.
 * The latest system instructions and the new user request are applied on top.
 */
export function continueConversation(saved: MemoryMessage[], incoming: MemoryMessage[], followUp: string) {
  const next = saved.map((message) => ({ ...message }));
  const system = incoming.find((message) => message.role === "system");
  if (system) {
    const index = next.findIndex((message) => message.role === "system");
    if (index >= 0) next[index] = { ...system };
    else next.unshift({ ...system });
  }
  const user = latestUser(incoming);
  if (user) next.push({ role: "user", content: String(user.content) + "\n\n" + followUp });
  return next;
}