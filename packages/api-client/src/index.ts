import type {
  AgentResponse,
  ConfirmResponse,
  DeleteWorkoutResponse,
  Exercise,
  HealthResponse,
  InitialStateResponse,
  Workout,
} from "@aitrainer/contracts";

export class ApiClientError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

export type ApiClientOptions = {
  baseUrl: string;
  fetchImpl?: typeof fetch;
};

export function createApiClient({ baseUrl, fetchImpl = fetch }: ApiClientOptions) {
  const root = baseUrl.replace(/\/$/, "");

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetchImpl(`${root}${path}`, {
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
    });
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) {
      throw new ApiClientError(data.error ?? `HTTP ${response.status}`, response.status);
    }
    return data as T;
  }

  return {
    health: () => request<HealthResponse>("/health"),
    listExercises: () => request<{ exercises: Exercise[] }>("/api/exercises"),
    listWorkouts: () => request<{ workouts: Workout[] }>("/api/workouts"),
    getInitialState: () => request<InitialStateResponse>("/api/initial-state"),
    deleteWorkout: (id: string) =>
      request<DeleteWorkoutResponse>(`/api/workouts/${encodeURIComponent(id)}`, { method: "DELETE" }),
    agentChat: (message: string, sessionId?: string) =>
      request<AgentResponse>("/api/agent/chat", {
        method: "POST",
        body: JSON.stringify({ message, ...(sessionId ? { sessionId } : {}) }),
      }),
    confirmAction: (actionId: string, approve: boolean) =>
      request<ConfirmResponse>("/api/agent/confirm", {
        method: "POST",
        body: JSON.stringify({ actionId, approve }),
      }),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
