import { promises as fs } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type ConversationMessage = {
  role: "user" | "assistant";
  content: string;
};

type ConversationRecord = {
  messages: ConversationMessage[];
  summary: string;
  summarizedMessages: number;
  updatedAt: string;
};

type ConversationFile = {
  version: number;
  sessions: Record<string, ConversationRecord>;
};

const moduleDir = dirname(fileURLToPath(import.meta.url));

export const CONVERSATIONS_FILE =
  process.env.CONVERSATIONS_FILE ??
  (process.env.DATA_FILE
    ? resolve(dirname(resolve(process.env.DATA_FILE)), "conversations.json")
    : resolve(moduleDir, "../data/conversations.json"));

export const HISTORY_RECENT_MESSAGES = Math.max(1, Number(process.env.HISTORY_RECENT_MESSAGES ?? 10));
export const HISTORY_SUMMARY_EVERY_MESSAGES = Math.max(1, Number(process.env.HISTORY_SUMMARY_EVERY_MESSAGES ?? 10));

const sessions = new Map<string, ConversationRecord>();
let loaded = false;
let mutationQueue: Promise<void> = Promise.resolve();

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = mutationQueue.then(operation, operation);
  mutationQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function normalizeMessage(raw: unknown): ConversationMessage | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (value.role !== "user" && value.role !== "assistant") return null;
  if (typeof value.content !== "string" || !value.content.trim()) return null;
  return { role: value.role, content: value.content.trim() };
}

function normalizeRecord(raw: unknown): ConversationRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (!Array.isArray(value.messages)) return null;
  const messages = value.messages.map(normalizeMessage).filter((item): item is ConversationMessage => Boolean(item));
  const summary = typeof value.summary === "string" ? value.summary : "";
  const summarizedRaw = Number(value.summarizedMessages ?? 0);
  const summarizedMessages =
    Number.isInteger(summarizedRaw) && summarizedRaw >= 0 && summarizedRaw <= messages.length ? summarizedRaw : 0;
  return {
    messages,
    summary,
    summarizedMessages,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : new Date().toISOString(),
  };
}

async function ensureLoaded(): Promise<void> {
  if (loaded) return;
  loaded = true;
  try {
    const parsed = JSON.parse(await fs.readFile(CONVERSATIONS_FILE, "utf8")) as Partial<ConversationFile>;
    if (parsed.sessions && typeof parsed.sessions === "object") {
      for (const [sessionId, raw] of Object.entries(parsed.sessions)) {
        const record = normalizeRecord(raw);
        if (record) sessions.set(sessionId, record);
      }
    }
  } catch {
    // first start
  }
}

async function persist(): Promise<void> {
  await fs.mkdir(dirname(CONVERSATIONS_FILE), { recursive: true });
  const payload: ConversationFile = {
    version: 1,
    sessions: Object.fromEntries(sessions),
  };
  const tmp = `${CONVERSATIONS_FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(payload, null, 2), "utf8");
  await fs.rename(tmp, CONVERSATIONS_FILE);
}

export async function getConversationContext(
  sessionId: string,
): Promise<{ summary: string; messages: ConversationMessage[] }> {
  await ensureLoaded();
  const record = sessions.get(sessionId);
  if (!record) return { summary: "", messages: [] };
  return {
    summary: record.summary,
    messages: record.messages.slice(record.summarizedMessages).map((message) => ({ ...message })),
  };
}

export async function appendConversationMessages(sessionId: string, messages: ConversationMessage[]): Promise<void> {
  const normalized = messages.map(normalizeMessage).filter((item): item is ConversationMessage => Boolean(item));
  if (!normalized.length) return;
  await enqueue(async () => {
    await ensureLoaded();
    const record = sessions.get(sessionId) ?? {
      messages: [],
      summary: "",
      summarizedMessages: 0,
      updatedAt: new Date().toISOString(),
    };
    record.messages.push(...normalized);
    record.updatedAt = new Date().toISOString();
    sessions.set(sessionId, record);
    await persist();
  });
}

export async function summarizeConversationIfNeeded(
  sessionId: string,
  summarize: (input: string) => Promise<string | null>,
): Promise<{ updated: boolean; summary: string; summarizedMessages: number }> {
  return enqueue(async () => {
    await ensureLoaded();
    const record = sessions.get(sessionId);
    if (!record) return { updated: false, summary: "", summarizedMessages: 0 };

    const evicted = Math.max(0, record.messages.length - HISTORY_RECENT_MESSAGES);
    if (evicted - record.summarizedMessages < HISTORY_SUMMARY_EVERY_MESSAGES) {
      return { updated: false, summary: record.summary, summarizedMessages: record.summarizedMessages };
    }

    const newMessages = record.messages.slice(record.summarizedMessages, evicted);
    const lines = [
      record.summary.trim() ? `Старое summary:\n${record.summary.trim()}\n` : "",
      "Новые вытесненные сообщения:",
      ...newMessages.map((message) => `${message.role === "user" ? "Пользователь" : "Ассистент"}: ${message.content}`),
    ];
    const nextSummary = (await summarize(lines.join("\n\n")))?.trim();
    if (!nextSummary) {
      return { updated: false, summary: record.summary, summarizedMessages: record.summarizedMessages };
    }

    record.summary = nextSummary;
    record.summarizedMessages = evicted;
    record.updatedAt = new Date().toISOString();
    sessions.set(sessionId, record);
    await persist();
    return { updated: true, summary: record.summary, summarizedMessages: record.summarizedMessages };
  });
}
