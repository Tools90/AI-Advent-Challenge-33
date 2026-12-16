import { promises as fs } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type DeepSeekUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_cache_hit_tokens?: number;
  prompt_cache_miss_tokens?: number;
};

export type TelemetryEvent = {
  timestamp: string;
  requestId: string;
  endpoint: string;
  model: string;
  status: number;
  modelCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number;
  durationMs: number;
  tools: Record<string, number>;
  errorType?: string;
  repeated: boolean;
  promptPreview?: string;
};

export type TelemetryState = {
  requestId: string;
  endpoint: string;
  startedAt: number;
  model: string;
  modelCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number;
  tools: Record<string, number>;
  errorType?: string;
  repeated: boolean;
  promptPreview?: string;
};

export type TelemetrySummary = {
  requests: number;
  errors: number;
  errorRate: number;
  repeatedRequests: number;
  totalCostUsd: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  modelCalls: number;
  avgDurationMs: number;
  p50DurationMs: number;
  p95DurationMs: number;
  tools: Record<string, number>;
};

export type TelemetryRequestView = {
  requestId: string;
  timestamp: string;
  endpoint: string;
  model: string;
  status: number;
  costUsd: number;
  durationMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  modelCalls: number;
  tools: Record<string, number>;
  errorType?: string;
  repeated: boolean;
  promptPreview?: string;
};

const moduleDir = dirname(fileURLToPath(import.meta.url));

export const TELEMETRY_FILE =
  process.env.TELEMETRY_FILE ??
  (process.env.DATA_FILE
    ? resolve(dirname(resolve(process.env.DATA_FILE)), "telemetry.jsonl")
    : resolve(moduleDir, "../data/telemetry.jsonl"));

export function createTelemetryState(
  requestId: string,
  endpoint: string,
  model: string,
  repeated: boolean,
  promptPreview?: string,
): TelemetryState {
  return {
    requestId,
    endpoint,
    startedAt: Date.now(),
    model,
    modelCalls: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    tools: {},
    repeated,
    promptPreview,
  };
}

export function estimateCostUsd(usage: DeepSeekUsage | undefined): number {
  const configuredInput = Number(process.env.DEEPSEEK_INPUT_COST_PER_1M_USD ?? "0.27");
  const configuredOutput = Number(process.env.DEEPSEEK_OUTPUT_COST_PER_1M_USD ?? "1.10");
  const inputPerMillion = Number.isFinite(configuredInput) && configuredInput >= 0 ? configuredInput : 0.27;
  const outputPerMillion = Number.isFinite(configuredOutput) && configuredOutput >= 0 ? configuredOutput : 1.10;
  const promptTokens = Math.max(0, Number(usage?.prompt_tokens ?? 0));
  const completionTokens = Math.max(0, Number(usage?.completion_tokens ?? 0));
  return roundUsd((promptTokens / 1_000_000) * inputPerMillion + (completionTokens / 1_000_000) * outputPerMillion);
}

export function applyUsageToState(state: TelemetryState, usage: DeepSeekUsage | undefined): void {
  const promptTokens = Math.max(0, Number(usage?.prompt_tokens ?? 0));
  const completionTokens = Math.max(0, Number(usage?.completion_tokens ?? 0));
  const totalTokens = Math.max(0, Number(usage?.total_tokens ?? promptTokens + completionTokens));
  state.promptTokens += promptTokens;
  state.completionTokens += completionTokens;
  state.totalTokens += totalTokens;
  state.costUsd = roundUsd(state.costUsd + estimateCostUsd(usage));
}

export function applyToolToState(state: TelemetryState, name: string): void {
  state.tools[name] = (state.tools[name] ?? 0) + 1;
}

let writeQueue: Promise<void> = Promise.resolve();

export function appendTelemetry(event: TelemetryEvent): Promise<void> {
  const line = `${JSON.stringify(event)}\n`;
  writeQueue = writeQueue
    .then(async () => {
      await fs.mkdir(dirname(TELEMETRY_FILE), { recursive: true });
      await fs.appendFile(TELEMETRY_FILE, line, "utf8");
    })
    .catch((error) => {
      console.error("failed to append telemetry event", error instanceof Error ? error.message : String(error));
    });
  return writeQueue;
}

export async function readTelemetryEvents(minutes: number): Promise<TelemetryEvent[]> {
  const since = Date.now() - Math.max(1, minutes) * 60_000;
  let raw = "";
  try {
    raw = await fs.readFile(TELEMETRY_FILE, "utf8");
  } catch {
    return [];
  }
  const events: TelemetryEvent[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Partial<TelemetryEvent>;
      if (typeof parsed.timestamp !== "string" || typeof parsed.requestId !== "string") continue;
      const timestamp = Date.parse(parsed.timestamp);
      if (Number.isNaN(timestamp) || timestamp < since) continue;
      events.push({
        timestamp: parsed.timestamp,
        requestId: parsed.requestId,
        endpoint: String(parsed.endpoint ?? "unknown"),
        model: String(parsed.model ?? "unknown"),
        status: Number(parsed.status ?? 0),
        modelCalls: Number(parsed.modelCalls ?? 0),
        promptTokens: Number(parsed.promptTokens ?? 0),
        completionTokens: Number(parsed.completionTokens ?? 0),
        totalTokens: Number(parsed.totalTokens ?? 0),
        costUsd: Number(parsed.costUsd ?? 0),
        durationMs: Number(parsed.durationMs ?? 0),
        tools: parsed.tools && typeof parsed.tools === "object" ? (parsed.tools as Record<string, number>) : {},
        errorType: typeof parsed.errorType === "string" ? parsed.errorType : undefined,
        repeated: Boolean(parsed.repeated),
        promptPreview: typeof parsed.promptPreview === "string" ? parsed.promptPreview : undefined,
      });
    } catch {
      continue;
    }
  }
  return events.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
}

function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function isErrorEvent(event: TelemetryEvent): boolean {
  return event.status >= 400 || Boolean(event.errorType);
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index] ?? 0;
}

export function summarizeTelemetry(events: TelemetryEvent[]): TelemetrySummary {
  const durations = events.map((event) => event.durationMs).sort((a, b) => a - b);
  const tools: Record<string, number> = {};
  let totalCostUsd = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let modelCalls = 0;
  for (const event of events) {
    totalCostUsd += event.costUsd;
    promptTokens += event.promptTokens;
    completionTokens += event.completionTokens;
    totalTokens += event.totalTokens;
    modelCalls += event.modelCalls;
    for (const [name, count] of Object.entries(event.tools)) {
      tools[name] = (tools[name] ?? 0) + count;
    }
  }
  const errors = events.filter(isErrorEvent).length;
  const requests = events.length;
  return {
    requests,
    errors,
    errorRate: requests ? round(errors / requests, 4) : 0,
    repeatedRequests: events.filter((event) => event.repeated).length,
    totalCostUsd: roundUsd(totalCostUsd),
    promptTokens,
    completionTokens,
    totalTokens,
    modelCalls,
    avgDurationMs: requests ? round(durations.reduce((sum, value) => sum + value, 0) / requests) : 0,
    p50DurationMs: round(percentile(durations, 0.5)),
    p95DurationMs: round(percentile(durations, 0.95)),
    tools,
  };
}

export function toRequestView(event: TelemetryEvent): TelemetryRequestView {
  return {
    requestId: event.requestId,
    timestamp: event.timestamp,
    endpoint: event.endpoint,
    model: event.model,
    status: event.status,
    costUsd: event.costUsd,
    durationMs: event.durationMs,
    promptTokens: event.promptTokens,
    completionTokens: event.completionTokens,
    totalTokens: event.totalTokens,
    modelCalls: event.modelCalls,
    tools: event.tools,
    errorType: event.errorType,
    repeated: event.repeated,
    promptPreview: event.promptPreview,
  };
}

export function topTelemetryRequests(
  events: TelemetryEvent[],
  by: "cost" | "duration",
  limit: number,
): TelemetryRequestView[] {
  const sorted = [...events].sort((a, b) => (by === "cost" ? b.costUsd - a.costUsd : b.durationMs - a.durationMs));
  return sorted.slice(0, Math.max(1, Math.min(limit, 50))).map(toRequestView);
}

export function recentTelemetryErrors(events: TelemetryEvent[], limit: number): TelemetryRequestView[] {
  return events
    .filter(isErrorEvent)
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
    .slice(0, Math.max(1, Math.min(limit, 50)))
    .map(toRequestView);
}
