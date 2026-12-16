import { useEffect, useRef, useState } from "react";
import { createApiClient } from "@aitrainer/api-client";
import type { AgentResponse, Exercise, HealthResponse, PendingAction, ToolTrace, Workout } from "@aitrainer/contracts";

const api = createApiClient({ baseUrl: import.meta.env.VITE_API_URL ?? "" });

type ChatMode = "trainer" | "observer";

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  trace?: ToolTrace[];
  pending?: PendingAction[];
  loading?: boolean;
  error?: string;
};

function newId() {
  return Math.random().toString(36).slice(2);
}

function getOrCreateSessionId(kind: "trainer" | "observer"): string {
  const key = `ai-trainer-session-${kind}`;
  try {
    const existing = window.localStorage.getItem(key);
    if (existing) return existing;
    const created = `${kind}-${Date.now().toString(36)}-${newId()}`;
    window.localStorage.setItem(key, created);
    return created;
  } catch {
    return `${kind}-${Date.now().toString(36)}-${newId()}`;
  }
}

export function App() {
  const [workouts, setWorkouts] = useState<Workout[]>([]);
  const [exercises, setExercises] = useState<Exercise[]>([]);
  const [messagesByMode, setMessagesByMode] = useState<Record<ChatMode, ChatMessage[]>>({
    trainer: [],
    observer: [],
  });
  const [mode, setMode] = useState<ChatMode>("trainer");
  const messages = messagesByMode[mode];
  const [trainerSessionId] = useState(() => getOrCreateSessionId("trainer"));
  const [observerSessionId] = useState(() => getOrCreateSessionId("observer"));
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const chatRef = useRef<HTMLDivElement>(null);

  async function refresh() {
    const [workoutData, exerciseData, healthData] = await Promise.all([
      api.listWorkouts(),
      api.listExercises(),
      api.health(),
    ]);
    setWorkouts(workoutData.workouts);
    setExercises(exerciseData.exercises);
    setHealth(healthData);
  }

  useEffect(() => {
    void refresh().catch((reason) => setError(reason instanceof Error ? reason.message : "Ошибка загрузки"));
  }, []);

  useEffect(() => {
    const chat = chatRef.current;
    if (!chat) return;
    chat.scrollTo({ top: chat.scrollHeight, behavior: "smooth" });
  }, [messages, mode]);

  const exerciseName = (id: string) => exercises.find((item) => item.id === id)?.name ?? id;

  function updateMessages(activeMode: ChatMode, updater: (items: ChatMessage[]) => ChatMessage[]) {
    setMessagesByMode((current) => ({
      ...current,
      [activeMode]: updater(current[activeMode]),
    }));
  }

  async function observerChat(message: string, sessionId: string): Promise<AgentResponse> {
    const response = await fetch("/observer/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, sessionId }),
    });
    const data = (await response.json().catch(() => ({}))) as AgentResponse & { error?: string };
    if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
    return data;
  }

  async function send(message = text) {
    const question = message.trim();
    if (!question || busy) return;
    const activeMode = mode;
    setText("");
    setBusy(true);
    setError("");
    const assistantId = newId();
    updateMessages(activeMode, (items) => [
      ...items,
      { id: newId(), role: "user", content: question },
      { id: assistantId, role: "assistant", content: "", loading: true },
    ]);
    try {
      const result =
        activeMode === "observer"
          ? await observerChat(question, observerSessionId)
          : await api.agentChat(question, trainerSessionId);
      updateMessages(activeMode, (items) =>
        items.map((item) =>
          item.id === assistantId
            ? {
                ...item,
                loading: false,
                content: result.answer,
                trace: result.toolTrace,
                pending: result.pendingActions,
              }
            : item,
        ),
      );
    } catch (reason) {
      updateMessages(activeMode, (items) =>
        items.map((item) =>
          item.id === assistantId
            ? {
                ...item,
                loading: false,
                error: reason instanceof Error ? reason.message : activeMode === "observer" ? "Ошибка наблюдателя" : "Ошибка AI",
              }
            : item,
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  async function confirm(actionId: string, approve: boolean, messageId: string) {
    setConfirming(actionId);
    setError("");
    try {
      const result = await api.confirmAction(actionId, approve);
      updateMessages("trainer", (items) =>
        items.map((item) =>
          item.id === messageId
            ? {
                ...item,
                content: `${item.content}\n\n${result.answer}`,
                trace: [...(item.trace ?? []), ...result.toolTrace],
                pending: result.pendingActions,
              }
            : item,
        ),
      );
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Ошибка подтверждения");
    } finally {
      setConfirming(null);
    }
  }

  async function deleteWorkout(workout: Workout) {
    if (!window.confirm(`Удалить тренировку «${workout.title}»? Это действие нельзя отменить.`)) return;
    setDeleting(workout.id);
    setError("");
    try {
      await api.deleteWorkout(workout.id);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Ошибка удаления тренировки");
    } finally {
      setDeleting(null);
    }
  }

  return (
    <main className="shell">
      <header className="hero">
        <div>
          <p className="eyebrow">Day 33 · AI Trainer + Monitoring</p>
          <h1>AI-тренер</h1>
          <p className="subtitle">
            Упражнения, планы тренировок, подтверждаемые изменения и агент-наблюдатель, который отвечает по метрикам сервиса.
          </p>
        </div>
        <div className="hero-actions">
          <div className={`health ${health?.aiOnline ? "online" : "offline"}`}>
            <span className="dot" />
            {health?.aiOnline ? `AI online · ${health.model}` : "AI offline"}
          </div>
          <a className="grafana-link" href="/grafana/" target="_blank" rel="noreferrer">Grafana ↗</a>
        </div>
      </header>

      <div className="grid">
        <section className="card panel-column">
          <p className="eyebrow">Помощник</p>
          <div className="chat-head">
            <h2>{mode === "observer" ? "Чат с наблюдателем" : "Чат с AI-тренером"}</h2>
            <div className="mode-switch">
              <button className={mode === "trainer" ? "active" : ""} disabled={busy} onClick={() => { setMode("trainer"); setError(""); }}>
                AI-тренер
              </button>
              <button className={mode === "observer" ? "active" : ""} disabled={busy} onClick={() => { setMode("observer"); setError(""); }}>
                Наблюдатель
              </button>
            </div>
          </div>
          <div className="chat" ref={chatRef}>
            {messages.length === 0 && (
              <div className="empty">
                {mode === "observer"
                  ? "Спросите: «Что происходит с сервисом за последние 15 минут?» или «Сколько потратили и какие запросы самые дорогие?»"
                  : "Напишите: «Найди упражнения на спину и добавь первое в тренировку Вторник»."}
              </div>
            )}
            {messages.map((message) => (
              <div className={`msg ${message.role}`} key={message.id}>
                <div className="msg-role">{message.role === "user" ? "вы" : mode === "observer" ? "Наблюдатель" : "AI-тренер"}</div>
                {message.loading ? <div className="loading">Думаю…</div> : <div className="msg-text">{message.content}</div>}
                {message.error && <div className="alert">{message.error}</div>}
                {message.trace && message.trace.length > 0 && (
                  <details className="trace">
                    <summary>Ход выполнения</summary>
                    {message.trace.map((item, index) => (
                      <div key={`${item.name}-${index}`} className={`tool ${item.ok ? "good" : "bad"}`}>
                        <b>{item.name}</b> {item.ok ? "✓" : "✗"} — {item.summary}
                      </div>
                    ))}
                  </details>
                )}
                {message.pending?.map((action) => (
                  <div className="pending" key={action.id}>
                    <div>{action.description}</div>
                    <p className="pending-note">Нажмите «Подтвердить», чтобы выполнить действие. Текст в чате его не подтверждает.</p>
                    <button className="primary small" disabled={confirming === action.id} onClick={() => void confirm(action.id, true, message.id)}>
                      {confirming === action.id ? "Выполняю…" : "Подтвердить"}
                    </button>
                    <button className="secondary small" disabled={confirming === action.id} onClick={() => void confirm(action.id, false, message.id)}>
                      Отменить
                    </button>
                  </div>
                ))}
              </div>
            ))}
          </div>
          <form
            className="composer"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <textarea
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void send();
                }
              }}
              placeholder={mode === "observer" ? "Например: что происходит с сервисом за последние 15 минут?" : "Например: посчитай упражнения для ног без оборудования"}
              rows={3}
            />
            <button className="primary" disabled={busy || !text.trim()}>
              {busy ? "…" : "Отправить"}
            </button>
          </form>
          {error && <div className="alert">{error}</div>}
        </section>

        <aside className="card panel-column">
          <p className="eyebrow">Расписание</p>
          <h2>Тренировки</h2>
          {workouts.length === 0 ? (
            <div className="empty">Тренировок пока нет.</div>
          ) : (
            <div className="workouts">
              {workouts.map((workout) => (
                <article className="workout" key={workout.id}>
                  <div className="workout-head">
                    <h3>{workout.title}</h3>
                    <div className="workout-meta">
                      <span className={`status ${workout.status}`}>{workout.status}</span>
                      <button
                        className="secondary small danger"
                        disabled={deleting === workout.id}
                        onClick={() => void deleteWorkout(workout)}
                      >
                        {deleting === workout.id ? "Удаляю…" : "Удалить"}
                      </button>
                    </div>
                  </div>
                  <p className="date">{workout.date} · {workout.id}</p>
                  {workout.items.length > 0 && (
                    <ul>
                      {workout.items.map((item) => (
                        <li key={`${workout.id}-${item.exerciseId}`}>
                          {exerciseName(item.exerciseId)} — {item.sets}×{item.reps}
                        </li>
                      ))}
                    </ul>
                  )}
                  {workout.notes && <p className="hint">{workout.notes}</p>}
                </article>
              ))}
            </div>
          )}
          <details className="catalog">
            <summary>Каталог упражнений ({exercises.length})</summary>
            <div className="exercise-list">
              {exercises.map((exercise) => (
                <div key={exercise.id}>
                  <b>{exercise.name}</b> · {exercise.muscleGroup} · {exercise.equipment}
                </div>
              ))}
            </div>
          </details>
        </aside>
      </div>
    </main>
  );
}
