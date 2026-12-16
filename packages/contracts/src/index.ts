import { z } from "zod";

export const ExerciseSchema = z.object({
  id: z.string(),
  name: z.string(),
  muscleGroup: z.string(),
  equipment: z.string(),
  level: z.string(),
  description: z.string(),
  technique: z.string(),
  durationMin: z.number(),
});

export const WorkoutItemSchema = z.object({
  exerciseId: z.string(),
  sets: z.number().int().min(1).max(10),
  reps: z.number().int().min(1).max(100),
});

export const WorkoutSchema = z.object({
  id: z.string(),
  title: z.string(),
  date: z.string(),
  status: z.enum(["planned", "done", "skipped"]),
  notes: z.string(),
  items: z.array(WorkoutItemSchema),
});

export const ToolTraceSchema = z.object({
  name: z.string(),
  args: z.record(z.unknown()),
  ok: z.boolean(),
  summary: z.string(),
  confirmationRequired: z.boolean().optional(),
});

export const PendingActionSchema = z.object({
  id: z.string(),
  tool: z.string(),
  args: z.record(z.unknown()),
  description: z.string(),
});

export const AgentRequestSchema = z.object({
  message: z.string().trim().min(1).max(4000),
  sessionId: z.string().trim().min(1).max(128).optional(),
});

export const AgentResponseSchema = z.object({
  answer: z.string(),
  toolTrace: z.array(ToolTraceSchema),
  pendingActions: z.array(PendingActionSchema),
});

export const ConfirmRequestSchema = z.object({
  actionId: z.string(),
  approve: z.boolean(),
});

export const ConfirmResponseSchema = z.object({
  ok: z.boolean(),
  answer: z.string(),
  toolTrace: z.array(ToolTraceSchema),
  pendingActions: z.array(PendingActionSchema),
});

export const InitialStateResponseSchema = z.object({
  workouts: z.array(WorkoutSchema),
  exercises: z.array(ExerciseSchema),
});

export const DeleteWorkoutResponseSchema = z.object({
  ok: z.boolean(),
  deletedId: z.string(),
});

export const HealthResponseSchema = z.object({
  ok: z.boolean(),
  model: z.string(),
  provider: z.string().optional(),
  aiOnline: z.boolean().optional(),
  error: z.string().optional(),
});

export type Exercise = z.infer<typeof ExerciseSchema>;
export type Workout = z.infer<typeof WorkoutSchema>;
export type ToolTrace = z.infer<typeof ToolTraceSchema>;
export type PendingAction = z.infer<typeof PendingActionSchema>;
export type AgentResponse = z.infer<typeof AgentResponseSchema>;
export type ConfirmResponse = z.infer<typeof ConfirmResponseSchema>;
export type InitialStateResponse = z.infer<typeof InitialStateResponseSchema>;
export type DeleteWorkoutResponse = z.infer<typeof DeleteWorkoutResponseSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
