import Fastify from "fastify";
import cors from "@fastify/cors";
import dotenv from "dotenv";
import { promises as fs, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AgentRequestSchema, AgentResponseSchema, type AgentResponse, type ToolTrace } from "@aitrainer/contracts";
import {
  TELEMETRY_FILE,
  readTelemetryEvents,
  recentTelemetryErrors,
  summarizeTelemetry,
  topTelemetryRequests,
} from "./telemetry";
import {
  appendConversationMessages,
  getConversationContext,
  summarizeConversationIfNeeded,
} from "./conversation";

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
dotenv.config({ path: resolve(ROOT_DIR, ".env") });

const PORT = Number(process.env.OBSERVER_PORT ?? 8788);
const DEEPSEEK_BASE_URL = (process.env.DEEPSEEK_BASE_URL ?? "https://api.deepseek.com").replace(/\/$/, "");
const DEEPSEEK_MODEL = process.env.OBSERVER_DEEPSEEK_MODEL ?? process.env.DEEPSEEK_MODEL ?? "deepseek-chat";
const DEEPSEEK_KEY_FILE = process.env.DEEPSEEK_API_KEY_FILE ?? resolve(ROOT_DIR, "api_key.txt");
const DEEPSEEK_API_KEY =
  process.env.OBSERVER_DEEPSEEK_API_KEY?.trim() || process.env.DEEPSEEK_API_KEY?.trim() || readKeyFile(DEEPSEEK_KEY_FILE);
const PROMETHEUS_URL = (process.env.PROMETHEUS_URL ?? "http://prometheus:9090").replace(/\/$/, "");
const SELF_URL = (process.env.OBSERVER_SELF_URL ?? `http://127.0.0.1:${PORT}`).replace(/\/$/, "");
const STATE_FILE = process.env.OBSERVER_STATE_FILE ?? resolve(dirname(TELEMETRY_FILE), "observer-state.json");
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID?.trim() ?? "";
const SCHEDULER_ENABLED = process.env.OBSERVER_SCHEDULER_ENABLED !== "false";
const CHECK_INTERVAL_SECONDS = Math.max(10, Number(process.env.OBSERVER_CHECK_INTERVAL_SECONDS ?? 60));
const REPORT_INTERVAL_MINUTES = Math.max(1, envNumber("REPORT_INTERVAL_MINUTES", 10));
const DAILY_BUDGET_USD = envNumber("DAILY_BUDGET_USD", 1);
const MONTHLY_BUDGET_USD = envNumber("MONTHLY_BUDGET_USD", 10);
const ALERT_ERROR_RATE_THRESHOLD = envNumber("ALERT_ERROR_RATE_THRESHOLD", 0.2);
const ALERT_MIN_REQUESTS = envNumber("ALERT_MIN_REQUESTS", 3);
const ALERT_P95_SECONDS = envNumber("ALERT_P95_SECONDS", 15);
const ALERT_COOLDOWN_MS = envNumber("ALERT_COOLDOWN_MINUTES", 30) * 60_000;
const ALERT_WINDOW_MINUTES = envNumber("ALERT_WINDOW_MINUTES", 5);
const ALERT_STARTUP_GRACE_SECONDS = envNumber("ALERT_STARTUP_GRACE_SECONDS", 45);
const observerStartedAt = Date.now();

function readKeyFile(path: string): string {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

function envNumber(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

type PromQueryData = {
  result?: Array<{ metric?: Record<string, string>; value?: [number, string] }>;
};

type MonitoringResult = { ok: boolean; data?: unknown; error?: string };

async function queryPrometheus(query: string): Promise<{ ok: boolean; data?: PromQueryData; error?: string }> {
  try {
    const response = await fetch(`${PROMETHEUS_URL}/api/v1/query?query=${encodeURIComponent(query)}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return { ok: false, error: `Prometheus HTTP ${response.status}` };
    const payload = (await response.json()) as { data?: PromQueryData };
    return { ok: true, data: payload.data ?? {} };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function getHealthReport() {
  const result = await queryPrometheus('up{job="api"}');
  const row = result.data?.result?.[0];
  const rawValue = row?.value?.[1];
  const numeric = rawValue === undefined ? null : Number(rawValue);
  const up = numeric === null || Number.isNaN(numeric) ? null : numeric === 1;
  return {
    service: "api",
    up,
    prometheusReachable: result.ok,
    upValue: numeric !== null && !Number.isNaN(numeric) ? numeric : null,
    checkedAt: new Date().toISOString(),
    ...(result.ok ? {} : { error: result.error }),
  };
}

async function getSummary(minutes: number) {
  const events = await readTelemetryEvents(minutes);
  const summary = summarizeTelemetry(events);
  const service = await getHealthReport();
  return {
    period: {
      minutes,
      from: new Date(Date.now() - minutes * 60_000).toISOString(),
      to: new Date().toISOString(),
    },
    ...summary,
    service,
  };
}

async function monitoringRequest(path: string): Promise<MonitoringResult> {
  try {
    const response = await fetch(`${SELF_URL}${path}`, { signal: AbortSignal.timeout(10_000) });
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) return { ok: false, error: data.error ?? `HTTP ${response.status}` };
    return { ok: true, data };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

type ChatMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
};

const OBSERVER_TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "get_monitoring_summary",
      description: "Получить сводку мониторинга за период: запросы, ошибки и их долю, стоимость, токены, p50/p95 длительности, повторные запросы, вызовы инструментов и доступность API по Prometheus.",
      parameters: {
        type: "object",
        properties: {
          minutes: { type: "integer", description: "Период в минутах, по умолчанию 60" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_top_requests",
      description: "Получить самые дорогие или самые медленные запросы за период.",
      parameters: {
        type: "object",
        properties: {
          minutes: { type: "integer" },
          by: { type: "string", enum: ["cost", "duration"] },
          limit: { type: "integer" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_recent_errors",
      description: "Получить последние ошибочные запросы за период с типами ошибок и деталями.",
      parameters: {
        type: "object",
        properties: {
          minutes: { type: "integer" },
          limit: { type: "integer" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_service_health",
      description: "Проверить доступность API по данным Prometheus (up{job=\"api\"}).",
      parameters: { type: "object", properties: {} },
    },
  },
];

function observerPrompt(summary = ""): string {
  return `Ты агент-наблюдатель за сервисом AI Trainer. Ты отвечаешь на вопросы о состоянии сервиса, расходе, токенах, задержках, ошибках, вызовах инструментов и повторных запросах.
Правила:
1. Перед любым ответом о состоянии сервиса, расходе, ошибках, задержках или причинах сбоя обязательно вызови инструменты мониторинга. Не отвечай по памяти и не выдумывай цифры.
2. Для общего состояния используй get_monitoring_summary; для самых дорогих или медленных запросов — get_top_requests; для ошибок — get_recent_errors; для доступности API — get_service_health.
3. Если пользователь спрашивает «что происходит» или «почему сломалось», проверь get_service_health, get_monitoring_summary и get_recent_errors. При недоступном API скажи об этом прямо и назови время проверки.
4. В ответе указывай период, конкретные числа и при необходимости id запросов. Стоимость — оценка по настроенным тарифам.
5. Если инструмент вернул ошибку или данных нет, сообщи об этом и не строй догадок.
6. Отвечай по-русски, кратко и по делу.${summary.trim() ? `\n\nКраткое содержание предыдущей части диалога:\n${summary.trim()}` : ""}`;
}

async function observerModel(messages: ChatMessage[]): Promise<{ content: string | null; tool_calls?: ToolCall[] }> {
  if (!DEEPSEEK_API_KEY) throw new Error("API-ключ DeepSeek для наблюдателя не найден на сервере");
  const response = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${DEEPSEEK_API_KEY}` },
    body: JSON.stringify({
      model: DEEPSEEK_MODEL,
      messages,
      tools: OBSERVER_TOOL_DEFS,
      tool_choice: "auto",
      temperature: 0.1,
      max_tokens: 900,
      stream: false,
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`DeepSeek HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
  const data = (await response.json()) as { choices?: Array<{ message?: { content?: string | null; tool_calls?: ToolCall[] } }> };
  const message = data.choices?.[0]?.message;
  if (!message) throw new Error("DeepSeek вернул пустой ответ");
  return { content: message.content ?? "", tool_calls: message.tool_calls };
}

async function runObserverTool(name: string, args: Record<string, unknown>): Promise<MonitoringResult> {
  if (name === "get_monitoring_summary") {
    return monitoringRequest(`/monitoring/summary?minutes=${clampInt(args.minutes, 1, 43200, 60)}`);
  }
  if (name === "get_top_requests") {
    const by = args.by === "duration" ? "duration" : "cost";
    const limit = clampInt(args.limit, 1, 20, 5);
    return monitoringRequest(`/monitoring/top?minutes=${clampInt(args.minutes, 1, 43200, 60)}&by=${by}&limit=${limit}`);
  }
  if (name === "get_recent_errors") {
    return monitoringRequest(`/monitoring/errors?minutes=${clampInt(args.minutes, 1, 43200, 60)}&limit=${clampInt(args.limit, 1, 20, 10)}`);
  }
  if (name === "get_service_health") {
    return monitoringRequest("/monitoring/health");
  }
  return { ok: false, error: `Инструмент ${name} не поддерживается` };
}

function textSummary(value: unknown): string {
  const text = JSON.stringify(value);
  return text.length > 220 ? `${text.slice(0, 217)}...` : text;
}

async function runObserverAgent(messages: ChatMessage[], trace: ToolTrace[]): Promise<AgentResponse> {
  let current = [...messages];
  for (let step = 0; step < 6; step += 1) {
    const assistant = await observerModel(current);
    const toolCalls = assistant.tool_calls ?? [];
    if (!toolCalls.length) {
      return AgentResponseSchema.parse({
        answer: assistant.content?.trim() || "Нет данных мониторинга.",
        toolTrace: trace,
        pendingActions: [],
      });
    }
    const toolMessages: ChatMessage[] = [];
    for (const call of toolCalls) {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
      } catch {
        const error = { ok: false, error: "Аргументы инструмента не являются JSON" };
        toolMessages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(error) });
        trace.push({ name: call.function.name, args: {}, ok: false, summary: "некорректные аргументы" });
        continue;
      }
      const result = await runObserverTool(call.function.name, args);
      toolMessages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
      trace.push({
        name: call.function.name,
        args,
        ok: result.ok,
        summary: result.ok ? textSummary(result.data) : result.error ?? "ошибка",
      });
    }
    current = [
      ...current,
      { role: "assistant", content: assistant.content ?? null, tool_calls: toolCalls },
      ...toolMessages,
    ];
  }
  return AgentResponseSchema.parse({
    answer: "Не удалось завершить цепочку инструментов наблюдателя за разумное число шагов.",
    toolTrace: trace,
    pendingActions: [],
  });
}

type AlertEntry = { active: boolean; lastSentAt: number };
type ObserverState = { lastReportAt?: number; alerts: Record<string, AlertEntry> };

async function loadState(): Promise<ObserverState> {
  try {
    const parsed = JSON.parse(await fs.readFile(STATE_FILE, "utf8")) as Partial<ObserverState>;
    return {
      lastReportAt: typeof parsed.lastReportAt === "number" && Number.isFinite(parsed.lastReportAt) ? parsed.lastReportAt : undefined,
      alerts: parsed.alerts && typeof parsed.alerts === "object" ? (parsed.alerts as Record<string, AlertEntry>) : {},
    };
  } catch {
    return { alerts: {} };
  }
}

async function saveState(state: ObserverState): Promise<void> {
  await fs.mkdir(dirname(STATE_FILE), { recursive: true });
  const tmp = `${STATE_FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(state, null, 2), "utf8");
  await fs.rename(tmp, STATE_FILE);
}

async function sendTelegram(text: string): Promise<boolean> {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    console.warn("Telegram is not configured; report skipped");
    return false;
  }
  try {
    const response = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: TELEGRAM_CHAT_ID,
        text: text.slice(0, 4096),
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      console.error("Telegram send failed", response.status, (await response.text()).slice(0, 200));
      return false;
    }
    const result = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      result?: { message_id?: number; chat?: { id?: number } };
    };
    if (result.ok === false) {
      console.error("Telegram send failed", result.description ?? "unknown error");
      return false;
    }
    console.log("Telegram message sent", {
      messageId: result.result?.message_id,
      chatId: result.result?.chat?.id,
      length: text.length,
    });
    return true;
  } catch (error) {
    console.error("Telegram send failed", error instanceof Error ? error.message : String(error));
    return false;
  }
}

async function fallbackReport(kind: "periodic" | "alert", context?: string): Promise<string> {
  const minutes = kind === "periodic" ? REPORT_INTERVAL_MINUTES : ALERT_WINDOW_MINUTES;
  const summary = await getSummary(minutes);
  const topCost = topTelemetryRequests(await readTelemetryEvents(minutes), "cost", 3);
  const lines = [
    kind === "alert" && context ? `Алерт: ${context}` : `Сводка AI Trainer за последние ${minutes} мин`,
    `Запросов: ${summary.requests}, ошибок: ${summary.errors} (${(summary.errorRate * 100).toFixed(1)}%)`,
    `Стоимость: $${summary.totalCostUsd.toFixed(5)}; токены: ${summary.totalTokens}; вызовов модели: ${summary.modelCalls}`,
    `Длительность: p50 ${summary.p50DurationMs} мс, p95 ${summary.p95DurationMs} мс; повторных запросов: ${summary.repeatedRequests}`,
    `API: ${summary.service.up === false ? "недоступен (Prometheus up=0)" : summary.service.up === true ? "доступен" : "статус неизвестен (Prometheus недоступен)"}`,
  ];
  if (topCost.length) {
    lines.push(`Самые дорогие: ${topCost.map((item) => `${item.requestId} ($${item.costUsd.toFixed(5)}, ${item.durationMs} мс)`).join("; ")}`);
  }
  return lines.join("\n");
}

async function generateAgentReport(kind: "periodic" | "alert", context?: string): Promise<string> {
  const prompt =
    kind === "periodic"
      ? `Сформируй сводку мониторинга за последние ${REPORT_INTERVAL_MINUTES} минут: расход, токены, число запросов, доля ошибок, самые дорогие и самые медленные запросы, вызовы инструментов, повторные запросы, доступность сервиса. Обязательно используй инструменты мониторинга.`
      : `Сработал алерт мониторинга: ${context ?? "превышен порог"}. Проверь метрики и объясни, что произошло, по данным инструментов. Укажи период, цифры и вероятную причину только на основе метрик.`;
  try {
    const response = await runObserverAgent(
      [
        { role: "system", content: observerPrompt() },
        { role: "user", content: prompt },
      ],
      [],
    );
    return response.answer;
  } catch (error) {
    console.error("observer report generation failed", error instanceof Error ? error.message : String(error));
    return fallbackReport(kind, context);
  }
}

type AlertCondition = { type: string; triggered: boolean; message: string };

function recoveryMessage(type: string): string {
  if (type === "api_down") return "доступность API восстановлена — сервис снова отвечает (up{job=\"api\"} = 1).";
  if (type === "high_error_rate") return "доля ошибок вернулась в норму.";
  if (type === "high_latency") return "задержка p95 вернулась в норму.";
  if (type === "daily_budget") return "расход за 24 часа больше не превышает дневной бюджет.";
  if (type === "monthly_budget") return "расход за 31 день больше не превышает месячный бюджет.";
  return "состояние сервиса вернулось в норму.";
}

async function evaluateAlerts(): Promise<AlertCondition[]> {
  const windowEvents = await readTelemetryEvents(ALERT_WINDOW_MINUTES);
  const windowSummary = summarizeTelemetry(windowEvents);
  const health = await getHealthReport();
  const daySummary = summarizeTelemetry(await readTelemetryEvents(1440));
  const monthSummary = summarizeTelemetry(await readTelemetryEvents(60 * 24 * 31));
  const conditions: AlertCondition[] = [
    {
      type: "api_down",
      triggered: health.up === false,
      message: "Prometheus сообщает up{job=\"api\"} = 0: API недоступен",
    },
    {
      type: "high_error_rate",
      triggered: windowSummary.requests >= ALERT_MIN_REQUESTS && windowSummary.errorRate > ALERT_ERROR_RATE_THRESHOLD,
      message: `Доля ошибок ${(windowSummary.errorRate * 100).toFixed(1)}% за ${ALERT_WINDOW_MINUTES} мин (${windowSummary.errors}/${windowSummary.requests}), порог ${(ALERT_ERROR_RATE_THRESHOLD * 100).toFixed(0)}%`,
    },
    {
      type: "high_latency",
      triggered: windowSummary.requests >= ALERT_MIN_REQUESTS && windowSummary.p95DurationMs > ALERT_P95_SECONDS * 1000,
      message: `p95 ${windowSummary.p95DurationMs} мс за ${ALERT_WINDOW_MINUTES} мин, порог ${ALERT_P95_SECONDS * 1000} мс`,
    },
    {
      type: "daily_budget",
      triggered: daySummary.totalCostUsd > DAILY_BUDGET_USD,
      message: `Расход за 24 ч $${daySummary.totalCostUsd.toFixed(5)} превысил дневной бюджет $${DAILY_BUDGET_USD}`,
    },
    {
      type: "monthly_budget",
      triggered: monthSummary.totalCostUsd > MONTHLY_BUDGET_USD,
      message: `Расход за 31 день $${monthSummary.totalCostUsd.toFixed(5)} превысил месячный бюджет $${MONTHLY_BUDGET_USD}`,
    },
  ];
  return conditions;
}

async function checkAlerts(): Promise<void> {
  const state = await loadState();
  const conditions = await evaluateAlerts();
  const now = Date.now();
  let changed = false;
  for (const condition of conditions) {
    const entry = state.alerts[condition.type];
    if (condition.triggered) {
      if (!entry || !entry.active || now - entry.lastSentAt >= ALERT_COOLDOWN_MS) {
        const report = await generateAgentReport("alert", `${condition.type}: ${condition.message}`);
        await sendTelegram(`🚨 AI Trainer — АЛЕРТ\n${condition.message}\n\n${report}`);
        state.alerts[condition.type] = { active: true, lastSentAt: now };
        changed = true;
      }
    } else if (entry?.active) {
      await sendTelegram(`✅ AI Trainer: ${recoveryMessage(condition.type)}`);
      state.alerts[condition.type] = { active: false, lastSentAt: entry.lastSentAt };
      changed = true;
    }
  }
  if (changed) await saveState(state);
}

let tickRunning = false;

async function tick(): Promise<void> {
  if (tickRunning) return;
  tickRunning = true;
  try {
    const state = await loadState();
    const now = Date.now();
    const reportIntervalMs = REPORT_INTERVAL_MINUTES * 60_000;
    if (!state.lastReportAt || now - state.lastReportAt >= reportIntervalMs) {
      state.lastReportAt = now;
      await saveState(state);
      const report = await generateAgentReport("periodic");
      await sendTelegram(`📊 AI Trainer — сводка за ${REPORT_INTERVAL_MINUTES} мин\n\n${report}`);
    }
    if (Date.now() - observerStartedAt >= ALERT_STARTUP_GRACE_SECONDS * 1000) {
      await checkAlerts();
    }
  } catch (error) {
    console.error("observer tick failed", error instanceof Error ? error.message : String(error));
  } finally {
    tickRunning = false;
  }
}

const app = Fastify({ logger: true });
await app.register(cors, { origin: true });

app.get("/health", async () => ({
  ok: true,
  service: "observer",
  model: DEEPSEEK_MODEL,
  deepSeekConfigured: Boolean(DEEPSEEK_API_KEY),
  telegramConfigured: Boolean(TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID),
  schedulerEnabled: SCHEDULER_ENABLED,
  prometheusUrl: PROMETHEUS_URL,
}));

app.get("/monitoring/summary", async (request) => {
  const query = request.query as { minutes?: string };
  return getSummary(clampInt(query.minutes, 1, 43200, 60));
});

app.get("/monitoring/top", async (request) => {
  const query = request.query as { minutes?: string; by?: string; limit?: string };
  const minutes = clampInt(query.minutes, 1, 43200, 60);
  const by = query.by === "duration" ? "duration" : "cost";
  const limit = clampInt(query.limit, 1, 20, 5);
  const events = await readTelemetryEvents(minutes);
  return {
    period: { minutes, from: new Date(Date.now() - minutes * 60_000).toISOString(), to: new Date().toISOString() },
    by,
    requests: topTelemetryRequests(events, by, limit),
  };
});

app.get("/monitoring/errors", async (request) => {
  const query = request.query as { minutes?: string; limit?: string };
  const minutes = clampInt(query.minutes, 1, 43200, 60);
  const limit = clampInt(query.limit, 1, 20, 10);
  const events = await readTelemetryEvents(minutes);
  return {
    period: { minutes, from: new Date(Date.now() - minutes * 60_000).toISOString(), to: new Date().toISOString() },
    errors: recentTelemetryErrors(events, limit),
  };
});

app.get("/monitoring/health", async () => getHealthReport());

const SUMMARY_SYSTEM_PROMPT =
  "Ты сжимаешь историю диалога. Сохрани все конкретные детали: имена, сроки, бюджеты, ограничения, принятые решения, названия технологий и географию. Не добавляй того, чего не было. Верни только краткое summary.";

async function observerSummaryText(input: string): Promise<string | null> {
  if (!DEEPSEEK_API_KEY) return null;
  try {
    const response = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${DEEPSEEK_API_KEY}` },
      body: JSON.stringify({
        model: DEEPSEEK_MODEL,
        messages: [
          { role: "system", content: SUMMARY_SYSTEM_PROMPT },
          { role: "user", content: input },
        ],
        temperature: 0.1,
        max_tokens: 500,
        stream: false,
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as { choices?: Array<{ message?: { content?: string | null } }> };
    return data.choices?.[0]?.message?.content?.trim() || null;
  } catch {
    return null;
  }
}

async function maybeSummarizeObserverConversation(sessionId: string): Promise<void> {
  try {
    await summarizeConversationIfNeeded(sessionId, observerSummaryText);
  } catch (error) {
    console.warn("observer conversation summary failed", error instanceof Error ? error.message : String(error));
  }
}

app.post("/chat", async (request, reply) => {
  const parsed = AgentRequestSchema.safeParse(request.body);
  if (!parsed.success) return reply.status(400).send({ error: "Нужно непустое сообщение" });
  const sessionId = `observer:${parsed.data.sessionId?.trim() || `ip:${request.ip}`}`;
  const conversation = await getConversationContext(sessionId);
  const messages: ChatMessage[] = [
    { role: "system", content: observerPrompt(conversation.summary) },
    ...conversation.messages.map((message) => ({ role: message.role, content: message.content })),
    { role: "user", content: parsed.data.message },
  ];
  try {
    const result = await runObserverAgent(messages, []);
    await appendConversationMessages(sessionId, [
      { role: "user", content: parsed.data.message },
      { role: "assistant", content: result.answer },
    ]);
    await maybeSummarizeObserverConversation(sessionId);
    return result;
  } catch (error) {
    return reply.status(503).send({ error: error instanceof Error ? error.message : "Ошибка агента-наблюдателя" });
  }
});

await app.listen({ host: "0.0.0.0", port: PORT });

if (SCHEDULER_ENABLED) {
  void tick();
  setInterval(() => void tick(), CHECK_INTERVAL_SECONDS * 1000);
}
