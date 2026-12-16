import Fastify from "fastify";
import cors from "@fastify/cors";
import dotenv from "dotenv";
import MiniSearch from "minisearch";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  agentModelCallsTotal,
  agentRepeatedRequestsTotal,
  agentRequestDurationSeconds,
  agentRequestsTotal,
  agentToolCallsTotal,
  httpRequestDurationSeconds,
  httpRequestsTotal,
  llmCostUsdTotal,
  llmErrorsTotal,
  llmRequestDurationSeconds,
  llmRequestsTotal,
  llmTokensTotal,
  metricsRegister,
} from "./metrics";
import {
  appendTelemetry,
  applyToolToState,
  applyUsageToState,
  createTelemetryState,
  estimateCostUsd,
  type DeepSeekUsage,
  type TelemetryEvent,
  type TelemetryState,
} from "./telemetry";
import {
  appendConversationMessages,
  getConversationContext,
  summarizeConversationIfNeeded,
} from "./conversation";
import {
  AgentRequestSchema,
  AgentResponseSchema,
  ConfirmRequestSchema,
  ConfirmResponseSchema,
  DeleteWorkoutResponseSchema,
  ExerciseSchema,
  InitialStateResponseSchema,
  WorkoutSchema,
  type AgentResponse,
  type Exercise,
  type PendingAction,
  type ToolTrace,
  type Workout,
} from "@aitrainer/contracts";

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
dotenv.config({ path: resolve(ROOT_DIR, ".env") });

const PORT = Number(process.env.PORT ?? 8787);
const DATA_FILE = process.env.DATA_FILE ?? resolve(dirname(fileURLToPath(import.meta.url)), "../data/trainer.json");
const DEEPSEEK_BASE_URL = (process.env.DEEPSEEK_BASE_URL ?? "https://api.deepseek.com").replace(/\/$/, "");
const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL ?? "deepseek-chat";
const DEEPSEEK_KEY_FILE = process.env.DEEPSEEK_API_KEY_FILE ?? resolve(ROOT_DIR, "api_key.txt");
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY?.trim() || readKeyFile(DEEPSEEK_KEY_FILE);

function readKeyFile(path: string): string {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

const EXERCISES: Exercise[] = [
  { id: "ex-1", name: "Приседания с собственным весом", muscleGroup: "ноги", equipment: "без оборудования", level: "новичок", description: "Базовое упражнение для ног и ягодиц.", technique: "Стопы на ширине плеч, спина прямая, таз уходит назад, колени смотрят по направлению носков.", durationMin: 8 },
  { id: "ex-2", name: "Выпады назад", muscleGroup: "ноги", equipment: "без оборудования", level: "новичок", description: "Одно из лучших упражнений для ног и баланса.", technique: "Шаг назад, оба колена сгибаются до 90 градусов, корпус держится вертикально.", durationMin: 8 },
  { id: "ex-3", name: "Жим ногами в тренажёре", muscleGroup: "ноги", equipment: "тренажёр", level: "новичок", description: "Упражнение для мышц передней поверхности бедра.", technique: "Стопы на платформе, колени не блокировать в верхней точке, поясница прижата.", durationMin: 10 },
  { id: "ex-4", name: "Ягодичный мост", muscleGroup: "ноги", equipment: "без оборудования", level: "новичок", description: "Активирует ягодицы и заднюю поверхность бедра.", technique: "Лёжа на спине, стопы у таза, поднимай таз до прямой линии, вверху сжимай ягодицы.", durationMin: 6 },
  { id: "ex-5", name: "Тяга гантели в наклоне", muscleGroup: "спина", equipment: "гантели", level: "новичок", description: "Упражнение для широчайших мышц спины.", technique: "Наклонись с прямой спиной, тяни гантель к поясу, локоть идёт вдоль корпуса.", durationMin: 10 },
  { id: "ex-6", name: "Подтягивания на перекладине", muscleGroup: "спина", equipment: "без оборудования", level: "средний", description: "Силовое упражнение для спины и рук.", technique: "Хват чуть шире плеч, тянись грудью к перекладине, без раскачивания.", durationMin: 8 },
  { id: "ex-7", name: "Тяга верхнего блока", muscleGroup: "спина", equipment: "тренажёр", level: "новичок", description: "Безопасная альтернатива подтягиваниям.", technique: "Сядь, зафиксируй бёдра, тяни рукоять к верхней части груди, сводя лопатки.", durationMin: 10 },
  { id: "ex-8", name: "Лодочка на животе", muscleGroup: "спина", equipment: "без оборудования", level: "новичок", description: "Укрепляет разгибатели спины без нагрузки на позвоночник.", technique: "Лёжа на животе, одновременно подними руки и ноги, смотри в пол, не запрокидывай голову.", durationMin: 6 },
  { id: "ex-9", name: "Отжимания от пола", muscleGroup: "грудь", equipment: "без оборудования", level: "новичок", description: "Базовое упражнение для груди, плеч и трицепсов.", technique: "Корпус одной линией, ладони под грудью, опускайся до угла 90 градусов, локти под 45 градусов.", durationMin: 8 },
  { id: "ex-10", name: "Жим гантелей лёжа", muscleGroup: "грудь", equipment: "гантели", level: "средний", description: "Развивает грудные мышцы и трицепсы.", technique: "Лёжа на скамье, гантели над грудью, опускай до уровня груди, не разводи локти слишком широко.", durationMin: 10 },
  { id: "ex-11", name: "Жим штанги лёжа", muscleGroup: "грудь", equipment: "штанга", level: "средний", description: "Силовое упражнение для верхней части тела.", technique: "Лопатки сведены, стопы на полу, опускай штангу к нижней части груди, жми вверх по дуге.", durationMin: 12 },
  { id: "ex-12", name: "Планка", muscleGroup: "кор", equipment: "без оборудования", level: "новичок", description: "Статическое упражнение для мышц корпуса.", technique: "Локти под плечами, тело одной линией, живот подтянут, не прогибай поясницу.", durationMin: 5 },
  { id: "ex-13", name: "Скручивания на пресс", muscleGroup: "кор", equipment: "без оборудования", level: "новичок", description: "Упражнение для прямых мышц живота.", technique: "Лёжа на спине, поясница прижата, поднимай лопатки за счёт пресса, не тяни голову руками.", durationMin: 6 },
  { id: "ex-14", name: "Боковая планка", muscleGroup: "кор", equipment: "без оборудования", level: "средний", description: "Укрепляет косые мышцы живота и стабилизаторы.", technique: "Локоть под плечом, тело одной линией, таз не опускай.", durationMin: 5 },
  { id: "ex-15", name: "Махи гантелями в стороны", muscleGroup: "плечи", equipment: "гантели", level: "новичок", description: "Проработка среднего пучка дельтовидных мышц.", technique: "Спина прямая, поднимай руки до уровня плеч, лёгкий наклон корпуса вперёд.", durationMin: 8 },
  { id: "ex-16", name: "Жим гантелей стоя", muscleGroup: "плечи", equipment: "гантели", level: "средний", description: "Упражнение для плеч и трицепсов.", technique: "Гантели у плеч, корпус напряжён, жми вверх без прогиба в пояснице.", durationMin: 10 },
  { id: "ex-17", name: "Сгибания рук с гантелями", muscleGroup: "руки", equipment: "гантели", level: "новичок", description: "Упражнение для бицепсов.", technique: "Локти прижаты к корпусу, поднимай гантели без раскачивания.", durationMin: 8 },
  { id: "ex-18", name: "Обратные отжимания от скамьи", muscleGroup: "руки", equipment: "без оборудования", level: "новичок", description: "Упражнение для трицепсов.", technique: "Руки на краю скамьи, локти назад, опускайся до 90 градусов, не проваливай плечи.", durationMin: 8 },
  { id: "ex-19", name: "Растяжка кошки-коровы", muscleGroup: "растяжка", equipment: "без оборудования", level: "новичок", description: "Мягкая мобилизация позвоночника.", technique: "На четвереньках поочерёдно округляй и прогибай спину в медленном темпе.", durationMin: 5 },
  { id: "ex-20", name: "Наклон к прямым ногам", muscleGroup: "растяжка", equipment: "без оборудования", level: "новичок", description: "Растяжка задней поверхности бедра.", technique: "Тянись тазом назад, спина остаётся прямой, колени слегка согнуты.", durationMin: 5 },
];

const KNOWLEDGE = [
  { id: "k-1", source: "knowledge/warmup.md", title: "Разминка", text: "Перед силовой тренировкой сделай 5–10 минут лёгкого кардио, затем суставную разминку и два подхода подготовительных упражнений с лёгким весом. Разминка повышает температуру мышц и снижает риск травмы." },
  { id: "k-2", source: "knowledge/back.md", title: "Тренировка спины", text: "Для спины сочетают горизонтальные тяги к поясу и вертикальные тяги сверху. Начинающим подходят тяга гантели в наклоне, тяга верхнего блока и лодочка. Следи за нейтральной спиной и не раскачивай корпус." },
  { id: "k-3", source: "knowledge/recovery.md", title: "Восстановление", text: "Мышцам нужны 48–72 часа отдыха после силовой нагрузки. Сон 7–9 часов, белок в каждом приёме пищи и лёгкая прогулка ускоряют восстановление. Боль в суставе — повод остановиться." },
  { id: "k-4", source: "knowledge/safety.md", title: "Безопасность", text: "Если упражнение вызывает острую боль, головокружение или нехватку дыхания, прекрати подход. Начинай с минимального веса, следи за техникой и при травме обратись к врачу." },
  { id: "k-5", source: "knowledge/program.md", title: "План недели", text: "Сбалансированный план на неделю: две силовые тренировки всего тела, одна кардио-сессия и один день растяжки. Между силовыми оставляй минимум один день отдыха." },
  { id: "k-6", source: "knowledge/legs.md", title: "Ноги", text: "Для ног эффективны приседания, выпады, ягодичный мост и жим ногами. Новичкам достаточно двух подходов по 8–12 повторений без утяжеления." },
];

const seedWorkouts = (): Workout[] => [
  {
    id: "w-back",
    title: "Вторник — спина",
    date: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    status: "planned",
    notes: "Фокус на технике и лопатках.",
    items: [
      { exerciseId: "ex-5", sets: 3, reps: 10 },
      { exerciseId: "ex-7", sets: 3, reps: 12 },
    ],
  },
  {
    id: "w-morning",
    title: "Утренняя зарядка",
    date: new Date().toISOString().slice(0, 10),
    status: "done",
    notes: "Лёгкая разминка и растяжка.",
    items: [
      { exerciseId: "ex-12", sets: 3, reps: 1 },
      { exerciseId: "ex-19", sets: 2, reps: 8 },
    ],
  },
];

const ragDocs = [
  ...KNOWLEDGE,
  ...EXERCISES.map((exercise) => ({
    id: exercise.id,
    source: `exercise/${exercise.id}`,
    title: exercise.name,
    text: `${exercise.description} Группа мышц: ${exercise.muscleGroup}. Оборудование: ${exercise.equipment}. Уровень: ${exercise.level}. Техника: ${exercise.technique}`,
  })),
];

const searchIndex = new MiniSearch({
  fields: ["title", "text"],
  storeFields: ["source", "title", "text"],
  searchOptions: { boost: { title: 2 }, prefix: true, fuzzy: 0.2 },
});
searchIndex.addAll(ragDocs);

function knowledgeSearch(query: string, limit = 3) {
  return searchIndex.search(query).slice(0, limit).map((item) => ({
    source: String(item.source),
    title: String(item.title),
    text: String(item.text),
  }));
}

const app = Fastify({ logger: true });
await app.register(cors, { origin: true });

const requestStartTimes = new WeakMap<object, bigint>();
app.addHook("onRequest", async (request) => {
  requestStartTimes.set(request, process.hrtime.bigint());
});
app.addHook("onResponse", async (request, reply) => {
  const started = requestStartTimes.get(request);
  const durationSeconds = started ? Number(process.hrtime.bigint() - started) / 1_000_000_000 : 0;
  const route = (request as unknown as { routeOptions?: { url?: string } }).routeOptions?.url ?? "unmatched";
  const status = String(reply.statusCode);
  httpRequestsTotal.inc({ method: request.method, route, status });
  httpRequestDurationSeconds.observe({ method: request.method, route }, durationSeconds);
});

type ChatMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
};

type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

type PendingRecord = {
  action: PendingAction;
  messages: ChatMessage[];
  toolCallId: string;
  createdAt: number;
  sessionId?: string;
};

const pendingStore = new Map<string, PendingRecord>();
const recentRequestKeys = new Map<string, number>();

function isRepeatedRequest(key: string, windowMs = 60_000): boolean {
  const now = Date.now();
  for (const [entryKey, timestamp] of recentRequestKeys) {
    if (now - timestamp > windowMs * 5) recentRequestKeys.delete(entryKey);
  }
  const previous = recentRequestKeys.get(key);
  const repeated = typeof previous === "number" && now - previous <= windowMs;
  recentRequestKeys.set(key, now);
  return repeated;
}

function requestHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

async function loadWorkouts(): Promise<Workout[]> {
  try {
    const data = JSON.parse(await fs.readFile(DATA_FILE, "utf8")) as { workouts?: Workout[] };
    if (Array.isArray(data.workouts) && data.workouts.length) return data.workouts;
  } catch {
    // first start
  }
  const seeded = seedWorkouts();
  await saveWorkouts(seeded);
  return seeded;
}

async function saveWorkouts(workouts: Workout[]): Promise<void> {
  await fs.mkdir(dirname(DATA_FILE), { recursive: true });
  const tmp = `${DATA_FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ workouts }, null, 2), "utf8");
  await fs.rename(tmp, DATA_FILE);
}

const TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "search_exercises",
      description: "Найти упражнения по текстовому запросу и/или группе мышц, оборудованию, уровню.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          muscleGroup: { type: "string" },
          equipment: { type: "string" },
          level: { type: "string" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "filter_exercises",
      description: "Отфильтровать каталог упражнений по группе мышц, оборудованию и уровню.",
      parameters: {
        type: "object",
        properties: {
          muscleGroup: { type: "string" },
          equipment: { type: "string" },
          level: { type: "string" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "count_exercises",
      description: "Посчитать количество упражнений по фильтрам.",
      parameters: {
        type: "object",
        properties: {
          muscleGroup: { type: "string" },
          equipment: { type: "string" },
          level: { type: "string" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_knowledge",
      description: "RAG-поиск по методическим материалам, разминке, технике, восстановлению и безопасности.",
      parameters: {
        type: "object",
        required: ["query"],
        properties: { query: { type: "string" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_workouts",
      description: "Показать существующие тренировки с id, названием, датой и упражнениями.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "create_workout",
      description: "Создать тренировку, при необходимости сразу с упражнениями. Изменяет данные и требует подтверждения. Если пользователь просит создать тренировку и добавить упражнения, сначала найди упражнения read-инструментами и передай их все в items, чтобы подтвердить всё одним действием.",
      parameters: {
        type: "object",
        required: ["title", "date"],
        properties: {
          title: { type: "string" },
          date: { type: "string" },
          notes: { type: "string" },
          items: {
            type: "array",
            items: {
              type: "object",
              required: ["exerciseId", "sets", "reps"],
              properties: {
                exerciseId: { type: "string" },
                sets: { type: "integer" },
                reps: { type: "integer" },
              },
            },
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_workout",
      description: "Изменить тренировку по id. Изменяет данные и требует подтверждения.",
      parameters: {
        type: "object",
        required: ["id"],
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          date: { type: "string" },
          status: { type: "string", enum: ["planned", "done", "skipped"] },
          notes: { type: "string" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "add_exercise_to_workout",
      description: "Добавить упражнение в тренировку. Изменяет данные и требует подтверждения.",
      parameters: {
        type: "object",
        required: ["workoutId", "exerciseId", "sets", "reps"],
        properties: {
          workoutId: { type: "string" },
          exerciseId: { type: "string" },
          sets: { type: "integer" },
          reps: { type: "integer" },
        },
      },
    },
  },
];

function normalize(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function matchesExercise(exercise: Exercise, args: Record<string, unknown>): boolean {
  const query = normalize(args.query);
  if (query && !`${exercise.name} ${exercise.description} ${exercise.technique} ${exercise.muscleGroup}`.toLowerCase().includes(query)) {
    return false;
  }
  for (const key of ["muscleGroup", "equipment", "level"] as const) {
    const value = normalize(args[key]);
    if (value && !normalize(exercise[key]).includes(value)) return false;
  }
  return true;
}

function textSummary(value: unknown): string {
  const text = JSON.stringify(value);
  return text.length > 220 ? `${text.slice(0, 217)}...` : text;
}

function exerciseForTool(exercise: Exercise) {
  return exercise;
}

function normalizeWorkoutItems(value: unknown): Workout["items"] | { error: string } {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return { error: "items должен быть массивом" };
  const items: Workout["items"] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") return { error: "Некорректное упражнение в items" };
    const entry = raw as Record<string, unknown>;
    const exercise = EXERCISES.find((item) => item.id === entry.exerciseId);
    if (!exercise) return { error: `Упражнение не найдено: ${String(entry.exerciseId ?? "")}` };
    const sets = Number(entry.sets);
    const reps = Number(entry.reps);
    if (!Number.isInteger(sets) || !Number.isInteger(reps) || sets < 1 || sets > 10 || reps < 1 || reps > 100) {
      return { error: "sets и reps должны быть целыми числами в допустимых пределах" };
    }
    const existing = items.find((item) => item.exerciseId === exercise.id);
    if (existing) {
      existing.sets = sets;
      existing.reps = reps;
    } else {
      items.push({ exerciseId: exercise.id, sets, reps });
    }
  }
  return items;
}

function validatePending(tool: string, args: Record<string, unknown>, workouts: Workout[]): PendingAction | { error: string } {
  if (tool === "create_workout") {
    const title = normalize(args.title);
    const date = normalize(args.date);
    if (!title || !date) return { error: "Для создания тренировки нужны title и date" };
    const items = normalizeWorkoutItems(args.items);
    if ("error" in items) return items;
    const exercisesSummary = items.length
      ? ` с упражнениями: ${items
          .map((item) => `${EXERCISES.find((exercise) => exercise.id === item.exerciseId)?.name ?? item.exerciseId} ${item.sets}×${item.reps}`)
          .join(", ")}`
      : "";
    return {
      id: randomUUID(),
      tool,
      args: { ...args, items },
      description: `Создать тренировку «${args.title}» на ${args.date}${exercisesSummary}`,
    };
  }
  if (tool === "update_workout") {
    const workout = workouts.find((item) => item.id === args.id);
    if (!workout) return { error: "Тренировка не найдена" };
    return {
      id: randomUUID(),
      tool,
      args,
      description: `Изменить тренировку «${workout.title}» (${workout.id})`,
    };
  }
  if (tool === "add_exercise_to_workout") {
    const workout = workouts.find((item) => item.id === args.workoutId);
    if (!workout) return { error: "Тренировка не найдена" };
    const exercise = EXERCISES.find((item) => item.id === args.exerciseId);
    if (!exercise) return { error: "Упражнение не найдено" };
    const sets = Number(args.sets);
    const reps = Number(args.reps);
    if (!Number.isInteger(sets) || !Number.isInteger(reps) || sets < 1 || reps < 1) {
      return { error: "sets и reps должны быть положительными целыми числами" };
    }
    return {
      id: randomUUID(),
      tool,
      args,
      description: `Добавить «${exercise.name}» в тренировку «${workout.title}»: ${sets}×${reps}`,
    };
  }
  return { error: "Неизвестный изменяющий инструмент" };
}

async function executeReadTool(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  if (name === "search_exercises" || name === "filter_exercises") {
    const items = EXERCISES.filter((exercise) => matchesExercise(exercise, args)).map(exerciseForTool);
    return { ok: true, data: { count: items.length, exercises: items } };
  }
  if (name === "count_exercises") {
    const count = EXERCISES.filter((exercise) => matchesExercise(exercise, args)).length;
    return { ok: true, data: { count } };
  }
  if (name === "search_knowledge") {
    const query = normalize(args.query);
    if (!query) return { ok: false, error: "Нужен поисковый запрос" };
    return { ok: true, data: { results: knowledgeSearch(query) } };
  }
  if (name === "list_workouts") {
    return { ok: true, data: { workouts: await loadWorkouts() } };
  }
  return { ok: false, error: `Инструмент ${name} не поддерживается` };
}

async function applyPending(action: PendingAction): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const workouts = await loadWorkouts();
  if (action.tool === "create_workout") {
    const items = normalizeWorkoutItems(action.args.items);
    const workout: Workout = {
      id: randomUUID(),
      title: String(action.args.title),
      date: String(action.args.date),
      status: "planned",
      notes: String(action.args.notes ?? ""),
      items: "error" in items ? [] : items,
    };
    workouts.unshift(workout);
    await saveWorkouts(workouts);
    return { ok: true, data: { workout } };
  }
  if (action.tool === "update_workout") {
    const workout = workouts.find((item) => item.id === action.args.id);
    if (!workout) return { ok: false, error: "Тренировка не найдена" };
    if (typeof action.args.title === "string") workout.title = action.args.title;
    if (typeof action.args.date === "string") workout.date = action.args.date;
    if (typeof action.args.notes === "string") workout.notes = action.args.notes;
    if (action.args.status === "planned" || action.args.status === "done" || action.args.status === "skipped") {
      workout.status = action.args.status;
    }
    await saveWorkouts(workouts);
    return { ok: true, data: { workout } };
  }
  if (action.tool === "add_exercise_to_workout") {
    const workout = workouts.find((item) => item.id === action.args.workoutId);
    if (!workout) return { ok: false, error: "Тренировка не найдена" };
    const exercise = EXERCISES.find((item) => item.id === action.args.exerciseId);
    if (!exercise) return { ok: false, error: "Упражнение не найдено" };
    const item = { exerciseId: exercise.id, sets: Number(action.args.sets), reps: Number(action.args.reps) };
    const existing = workout.items.find((entry) => entry.exerciseId === exercise.id);
    if (existing) {
      existing.sets = item.sets;
      existing.reps = item.reps;
    } else {
      workout.items.push(item);
    }
    await saveWorkouts(workouts);
    return { ok: true, data: { workout, exercise: exercise.name } };
  }
  return { ok: false, error: "Неизвестное действие" };
}

function classifyAiError(error: unknown): string {
  if (error && typeof error === "object" && "errorType" in error && typeof (error as { errorType?: unknown }).errorType === "string") {
    return (error as { errorType: string }).errorType;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("API-ключ")) return "config_error";
  if (message.includes("HTTP 429")) return "rate_limit";
  if (error instanceof Error && error.name === "TimeoutError") return "timeout";
  if (message.toLowerCase().includes("timeout") || message.toLowerCase().includes("aborted")) return "timeout";
  return "provider_error";
}

function observeModelCall(
  telemetry: TelemetryState | undefined,
  result: { ok: boolean; durationMs: number; usage?: DeepSeekUsage; errorType?: string },
): void {
  const model = DEEPSEEK_MODEL;
  const status = result.ok ? "ok" : "error";
  llmRequestsTotal.inc({ model, provider: "deepseek", status });
  llmRequestDurationSeconds.observe({ model, provider: "deepseek" }, result.durationMs / 1000);
  if (telemetry) {
    telemetry.modelCalls += 1;
    agentModelCallsTotal.inc({ endpoint: telemetry.endpoint });
  }
  if (result.usage) {
    const promptTokens = Math.max(0, Number(result.usage.prompt_tokens ?? 0));
    const completionTokens = Math.max(0, Number(result.usage.completion_tokens ?? 0));
    const totalTokens = Math.max(0, Number(result.usage.total_tokens ?? promptTokens + completionTokens));
    llmTokensTotal.inc({ model, type: "prompt" }, promptTokens);
    llmTokensTotal.inc({ model, type: "completion" }, completionTokens);
    llmTokensTotal.inc({ model, type: "total" }, totalTokens);
    llmCostUsdTotal.inc({ model }, estimateCostUsd(result.usage));
    if (telemetry) applyUsageToState(telemetry, result.usage);
  }
  if (!result.ok) {
    llmErrorsTotal.inc({ type: result.errorType ?? "provider_error" });
  }
}

function trackToolCall(telemetry: TelemetryState | undefined, name: string, outcome: "ok" | "error" | "pending"): void {
  agentToolCallsTotal.inc({ tool: name, outcome });
  if (telemetry) applyToolToState(telemetry, name);
}

async function finishAgentTelemetry(telemetry: TelemetryState, status: number): Promise<void> {
  const durationMs = Date.now() - telemetry.startedAt;
  const failed = status >= 400 || Boolean(telemetry.errorType);
  agentRequestsTotal.inc({ endpoint: telemetry.endpoint, status: failed ? "error" : "ok" });
  agentRequestDurationSeconds.observe({ endpoint: telemetry.endpoint }, durationMs / 1000);
  const event: TelemetryEvent = {
    timestamp: new Date().toISOString(),
    requestId: telemetry.requestId,
    endpoint: telemetry.endpoint,
    model: telemetry.model,
    status,
    modelCalls: telemetry.modelCalls,
    promptTokens: telemetry.promptTokens,
    completionTokens: telemetry.completionTokens,
    totalTokens: telemetry.totalTokens,
    costUsd: telemetry.costUsd,
    durationMs,
    tools: telemetry.tools,
    errorType: telemetry.errorType,
    repeated: telemetry.repeated,
    promptPreview: telemetry.promptPreview,
  };
  await appendTelemetry(event);
}

async function deepSeekChat(
  messages: ChatMessage[],
  telemetry?: TelemetryState,
): Promise<{ content: string | null; tool_calls?: ToolCall[] }> {
  const startedAt = Date.now();
  try {
    if (!DEEPSEEK_API_KEY) {
      const error = Object.assign(new Error("API-ключ DeepSeek не найден на сервере"), { errorType: "config_error" });
      throw error;
    }
    const response = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${DEEPSEEK_API_KEY}` },
      body: JSON.stringify({
        model: DEEPSEEK_MODEL,
        messages,
        tools: TOOL_DEFS,
        tool_choice: "auto",
        temperature: 0.1,
        max_tokens: 900,
        stream: false,
      }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) {
      const error = Object.assign(new Error(`DeepSeek HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`), {
        errorType: response.status === 429 ? "rate_limit" : "provider_error",
      });
      throw error;
    }
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null; tool_calls?: ToolCall[] } }>;
      usage?: DeepSeekUsage;
    };
    const message = data.choices?.[0]?.message;
    if (!message) {
      const error = Object.assign(new Error("DeepSeek вернул пустой ответ"), { errorType: "provider_error" });
      throw error;
    }
    observeModelCall(telemetry, { ok: true, durationMs: Date.now() - startedAt, usage: data.usage });
    return { content: message.content ?? "", tool_calls: message.tool_calls };
  } catch (error) {
    observeModelCall(telemetry, { ok: false, durationMs: Date.now() - startedAt, errorType: classifyAiError(error) });
    throw error;
  }
}

const SUMMARY_SYSTEM_PROMPT =
  "Ты сжимаешь историю диалога. Сохрани все конкретные детали: имена, сроки, бюджеты, ограничения, принятые решения, названия технологий и географию. Не добавляй того, чего не было. Верни только краткое summary.";

async function summarizeConversationText(input: string, telemetry?: TelemetryState): Promise<string | null> {
  if (!DEEPSEEK_API_KEY) return null;
  const startedAt = Date.now();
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
    if (!response.ok) {
      observeModelCall(telemetry, {
        ok: false,
        durationMs: Date.now() - startedAt,
        errorType: response.status === 429 ? "rate_limit" : "provider_error",
      });
      return null;
    }
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
      usage?: DeepSeekUsage;
    };
    observeModelCall(telemetry, { ok: true, durationMs: Date.now() - startedAt, usage: data.usage });
    return data.choices?.[0]?.message?.content?.trim() || null;
  } catch (error) {
    observeModelCall(telemetry, { ok: false, durationMs: Date.now() - startedAt, errorType: classifyAiError(error) });
    return null;
  }
}

async function maybeSummarizeConversation(sessionId: string, telemetry?: TelemetryState): Promise<void> {
  try {
    await summarizeConversationIfNeeded(sessionId, (input) => summarizeConversationText(input, telemetry));
  } catch (error) {
    console.warn("conversation summary failed", error instanceof Error ? error.message : String(error));
  }
}

function systemPrompt(ragContext: string, summary = ""): string {
  return `Ты AI-тренер внутри приложения. Помогаешь с упражнениями, тренировками и восстановлением.
Используй инструменты для операций сервиса; не выдумывай данные. Если не хватает обязательных данных, задай уточняющий вопрос.
Изменяющие операции (create_workout, update_workout, add_exercise_to_workout) backend выполнит только после подтверждения пользователя. Если пользователь просит изменить данные, обязательно вызови соответствующий инструмент изменения; backend сам создаст запрос на подтверждение, не ограничивайся текстовым вопросом. Если пользователь просит создать тренировку и добавить в неё упражнения, сначала найди подходящие упражнения read-инструментами, затем передай их все в create_workout в поле items — пользователь должен подтвердить создание тренировки с упражнениями одним действием. Не создавай пустую тренировку и не используй add_exercise_to_workout для новой тренировки, если упражнения можно было включить в create_workout. Если запрос содержит несколько шагов (например, создать тренировку, найти упражнения и добавить их), выполняй шаги по порядку; после подтверждения изменения продолжай оставшиеся шаги.
Если инструмент вернул ошибку, сообщи пользователю точную проблему.
История диалога — только контекст, а не источник истины о данных сервиса. Перед ответом о существующих тренировках и перед изменением существующей тренировки проверяй актуальные данные через list_workouts. Если в истории сказано, что тренировка создана, но в list_workouts её нет — значит, действие не выполнено; сообщи об этом.
Сообщение «Нужно подтверждение: ...» в истории означает, что действие ещё НЕ выполнено, а только ожидает нажатия кнопки. Если пользователь пишет подтверждение текстом («подтверждаю», «да, создавай» и т.п.), НЕ считай действие выполненным: снова вызови соответствующий инструмент изменения, чтобы backend создал новую карточку подтверждения. Никогда не утверждай, что тренировка создана/изменена/удалена или упражнение добавлено, пока не получен результат выполнения после нажатия кнопки «Подтвердить».
Никогда не пиши фразы «Нужно подтверждение», «Ожидает подтверждения» или описание карточки подтверждения обычным текстом: эта фраза формируется только backend при реальном вызове инструмента изменения. Если нужно изменить данные, вызови инструмент; если инструмент не вызван, не изображай подтверждение.
Отвечай по-русски, кратко и по делу. Если используешь методические материалы, укажи источник в квадратных скобках.
Методические материалы:
${ragContext || "нет"}${summary.trim() ? `\n\nКраткое содержание предыдущей части диалога:\n${summary.trim()}` : ""}`;
}

function confirmationFallback(result: { ok: boolean; data?: unknown; error?: string }): string {
  if (!result.ok) return `Не удалось выполнить действие: ${result.error ?? "неизвестная ошибка"}`;
  const data = result.data as { workout?: Workout; exercise?: string } | undefined;
  if (data?.workout && data.exercise) {
    return `Упражнение «${data.exercise}» добавлено в тренировку «${data.workout.title}».`;
  }
  if (data?.workout) return `Тренировка «${data.workout.title}» сохранена.`;
  return "Действие выполнено.";
}

async function runAgent(
  messages: ChatMessage[],
  trace: ToolTrace[],
  allowWrite = true,
  telemetry?: TelemetryState,
  sessionId?: string,
): Promise<AgentResponse> {
  let current = [...messages];
  for (let step = 0; step < 6; step += 1) {
    const assistant = await deepSeekChat(current, telemetry);
    const toolCalls = assistant.tool_calls ?? [];
    if (!toolCalls.length) {
      return AgentResponseSchema.parse({
        answer: assistant.content?.trim() || "Готово.",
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
        trackToolCall(telemetry, call.function.name, "error");
        const error = { ok: false, error: "Аргументы инструмента не являются JSON" };
        toolMessages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(error) });
        trace.push({ name: call.function.name, args: {}, ok: false, summary: "некорректные аргументы" });
        continue;
      }
      const writeTool = ["create_workout", "update_workout", "add_exercise_to_workout"].includes(call.function.name);
      if (writeTool) {
        if (!allowWrite) {
          trackToolCall(telemetry, call.function.name, "error");
          const error = { ok: false, error: "Изменения требуют подтверждения пользователя" };
          toolMessages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(error) });
          trace.push({ name: call.function.name, args, ok: false, summary: "требуется подтверждение" });
          continue;
        }
        const workouts = await loadWorkouts();
        const prepared = validatePending(call.function.name, args, workouts);
        if ("error" in prepared) {
          trackToolCall(telemetry, call.function.name, "error");
          const error = { ok: false, error: prepared.error };
          toolMessages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(error) });
          trace.push({ name: call.function.name, args, ok: false, summary: prepared.error });
          continue;
        }
        const pendingMessages: ChatMessage[] = [
          ...current,
          { role: "assistant", content: assistant.content ?? null, tool_calls: [call] },
        ];
        pendingStore.set(prepared.id, {
          action: prepared,
          messages: pendingMessages,
          toolCallId: call.id,
          createdAt: Date.now(),
          sessionId,
        });
        trackToolCall(telemetry, call.function.name, "pending");
        trace.push({ name: call.function.name, args, ok: true, summary: "ожидает подтверждения", confirmationRequired: true });
        return AgentResponseSchema.parse({
          answer: `Нужно подтверждение: ${prepared.description}`,
          toolTrace: trace,
          pendingActions: [prepared],
        });
      }
      const result = await executeReadTool(call.function.name, args);
      trackToolCall(telemetry, call.function.name, result.ok ? "ok" : "error");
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
    answer: "Не удалось завершить цепочку инструментов за разумное число шагов.",
    toolTrace: trace,
    pendingActions: [],
  });
}

const UNBACKED_PENDING_PATTERN = /(нужно подтверждение|ожидает подтверждения|требуется подтверждение)/i;

function isUnbackedPending(result: AgentResponse): boolean {
  return result.pendingActions.length === 0 && UNBACKED_PENDING_PATTERN.test(result.answer);
}

async function runChatAgent(
  messages: ChatMessage[],
  telemetry: TelemetryState,
  sessionId: string,
): Promise<AgentResponse> {
  let result = await runAgent(messages, [], true, telemetry, sessionId);
  if (!isUnbackedPending(result)) return result;
  const retryMessages: ChatMessage[] = [
    ...messages,
    { role: "assistant", content: result.answer },
    {
      role: "system",
      content:
        "Ты написал текст подтверждения, но не вызвал инструмент изменения, поэтому карточка подтверждения не создана. Если пользователь просит создать, изменить, удалить данные или добавить упражнение, прямо сейчас вызови соответствующий инструмент изменения. Не пиши «Нужно подтверждение» обычным текстом.",
    },
  ];
  result = await runAgent(retryMessages, [], true, telemetry, sessionId);
  if (isUnbackedPending(result)) {
    return {
      answer: "Не удалось сформировать карточку подтверждения. Повторите запрос, пожалуйста.",
      toolTrace: result.toolTrace,
      pendingActions: [],
    };
  }
  return result;
}

async function health() {
  if (!DEEPSEEK_API_KEY) return { ok: false, model: DEEPSEEK_MODEL, provider: "deepseek", aiOnline: false, error: "API-ключ DeepSeek не найден на сервере" };
  try {
    const response = await fetch(`${DEEPSEEK_BASE_URL}/models`, {
      headers: { Authorization: `Bearer ${DEEPSEEK_API_KEY}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { ok: false, model: DEEPSEEK_MODEL, provider: "deepseek", aiOnline: false, error: `DeepSeek HTTP ${response.status}` };
    return { ok: true, model: DEEPSEEK_MODEL, provider: "deepseek", aiOnline: true };
  } catch (error) {
    return { ok: false, model: DEEPSEEK_MODEL, provider: "deepseek", aiOnline: false, error: error instanceof Error ? error.message : String(error) };
  }
}

app.get("/health", async () => health());

app.get("/metrics", async (_request, reply) => {
  reply.header("Content-Type", metricsRegister.contentType);
  return metricsRegister.metrics();
});

app.get("/api/exercises", async () => ({ exercises: EXERCISES }));

app.get("/api/workouts", async () => ({ workouts: await loadWorkouts() }));

app.get("/api/initial-state", async () =>
  InitialStateResponseSchema.parse({ workouts: seedWorkouts(), exercises: EXERCISES }),
);

app.delete("/api/workouts/:id", async (request, reply) => {
  const parsed = z.object({ id: z.string().min(1) }).safeParse(request.params);
  if (!parsed.success) return reply.status(400).send({ error: "Некорректный id тренировки" });
  const workouts = await loadWorkouts();
  const index = workouts.findIndex((item) => item.id === parsed.data.id);
  if (index === -1) return reply.status(404).send({ error: "Тренировка не найдена" });
  const [deleted] = workouts.splice(index, 1);
  if (!deleted) return reply.status(404).send({ error: "Тренировка не найдена" });
  await saveWorkouts(workouts);
  return DeleteWorkoutResponseSchema.parse({ ok: true, deletedId: deleted.id });
});

app.post("/api/agent/chat", async (request, reply) => {
  const parsed = AgentRequestSchema.safeParse(request.body);
  if (!parsed.success) return reply.status(400).send({ error: "Нужно непустое сообщение" });
  const sessionId = parsed.data.sessionId?.trim() || `ip:${request.ip}`;
  const repeated = isRepeatedRequest(`chat:${sessionId}:${requestHash(parsed.data.message.trim().toLowerCase())}`);
  if (repeated) agentRepeatedRequestsTotal.inc({ type: "chat" });
  const telemetry = createTelemetryState(String(request.id), "chat", DEEPSEEK_MODEL, repeated, parsed.data.message.slice(0, 160));
  const rag = knowledgeSearch(parsed.data.message, 3)
    .map((item) => `[${item.source}] ${item.title}: ${item.text}`)
    .join("\n");
  const conversation = await getConversationContext(sessionId);
  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt(rag, conversation.summary) },
    ...conversation.messages.map((message) => ({ role: message.role, content: message.content })),
    { role: "user", content: parsed.data.message },
  ];
  try {
    const result = await runChatAgent(messages, telemetry, sessionId);
    const historyAnswer = result.pendingActions.length
      ? `Ожидает подтверждения пользователя (действие НЕ выполнено): ${result.answer}`
      : result.answer;
    await appendConversationMessages(sessionId, [
      { role: "user", content: parsed.data.message },
      { role: "assistant", content: historyAnswer },
    ]);
    await maybeSummarizeConversation(sessionId, telemetry);
    await finishAgentTelemetry(telemetry, 200);
    return result;
  } catch (error) {
    telemetry.errorType = classifyAiError(error);
    await finishAgentTelemetry(telemetry, 503);
    return reply.status(503).send({ error: error instanceof Error ? error.message : "Ошибка AI-помощника" });
  }
});

app.post("/api/agent/confirm", async (request, reply) => {
  const parsed = ConfirmRequestSchema.safeParse(request.body);
  if (!parsed.success) return reply.status(400).send({ error: "Некорректное подтверждение" });
  const repeated = isRepeatedRequest(`confirm:${parsed.data.actionId}`);
  if (repeated) agentRepeatedRequestsTotal.inc({ type: "confirm" });
  const telemetry = createTelemetryState(String(request.id), "confirm", DEEPSEEK_MODEL, repeated);
  const record = pendingStore.get(parsed.data.actionId);
  if (!record) {
    telemetry.errorType = "action_not_found";
    await finishAgentTelemetry(telemetry, 404);
    return reply.status(404).send({ error: "Действие не найдено или уже истекло" });
  }
  pendingStore.delete(parsed.data.actionId);
  if (!parsed.data.approve) {
    if (record.sessionId) {
      await appendConversationMessages(record.sessionId, [{ role: "assistant", content: "Действие отменено." }]);
      await maybeSummarizeConversation(record.sessionId, telemetry);
    }
    await finishAgentTelemetry(telemetry, 200);
    return ConfirmResponseSchema.parse({ ok: true, answer: "Действие отменено.", toolTrace: [], pendingActions: [] });
  }
  const result = await applyPending(record.action);
  if (!result.ok) telemetry.errorType = "action_failed";
  const trace: ToolTrace[] = [
    {
      name: record.action.tool,
      args: record.action.args,
      ok: result.ok,
      summary: result.ok ? "выполнено после подтверждения" : result.error ?? "ошибка",
    },
  ];
  const messages: ChatMessage[] = [
    ...record.messages,
    { role: "tool", tool_call_id: record.toolCallId, content: JSON.stringify(result) },
    {
      role: "system",
      content: "Пользователь подтвердил действие. Изменение уже выполнено backend. Не повторяй уже выполненное действие и не проси подтвердить его ещё раз. Если в исходном запросе пользователя остались другие шаги (например, найти упражнения и добавить их в тренировку), продолжи выполнение через инструменты; для новых изменений backend создаст отдельное подтверждение.",
    },
  ];
  try {
    const final = await runAgent(messages, trace, true, telemetry, record.sessionId);
    if (record.sessionId) {
      const historyAnswer = final.pendingActions.length
        ? `Ожидает подтверждения пользователя (действие НЕ выполнено): ${final.answer}`
        : final.answer;
      await appendConversationMessages(record.sessionId, [{ role: "assistant", content: historyAnswer }]);
      await maybeSummarizeConversation(record.sessionId, telemetry);
    }
    await finishAgentTelemetry(telemetry, 200);
    return ConfirmResponseSchema.parse({ ok: result.ok, answer: final.answer, toolTrace: final.toolTrace, pendingActions: final.pendingActions });
  } catch (error) {
    request.log.warn({ err: error, actionId: parsed.data.actionId }, "AI confirmation follow-up failed");
    telemetry.errorType = "ai_followup_failed";
    const fallbackAnswer = confirmationFallback(result);
    if (record.sessionId) {
      await appendConversationMessages(record.sessionId, [{ role: "assistant", content: fallbackAnswer }]);
      await maybeSummarizeConversation(record.sessionId, telemetry);
    }
    await finishAgentTelemetry(telemetry, 200);
    return ConfirmResponseSchema.parse({
      ok: result.ok,
      answer: fallbackAnswer,
      toolTrace: trace,
      pendingActions: [],
    });
  }
});

app.setErrorHandler((error, _request, reply) => {
  _request.log.error(error);
  const status = typeof (error as { statusCode?: unknown }).statusCode === "number" ? (error as { statusCode: number }).statusCode : 500;
  reply.status(status).send({ error: error instanceof Error ? error.message : "Внутренняя ошибка" });
});

await app.listen({ host: "0.0.0.0", port: PORT });



