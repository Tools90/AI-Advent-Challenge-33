import { collectDefaultMetrics, Counter, Histogram, register } from "prom-client";

collectDefaultMetrics({ register, prefix: "ai_trainer_" });

export const httpRequestsTotal = new Counter({
  name: "http_requests_total",
  help: "Total HTTP requests handled by the AI Trainer API",
  labelNames: ["method", "route", "status"],
  registers: [register],
});

export const httpRequestDurationSeconds = new Histogram({
  name: "http_request_duration_seconds",
  help: "HTTP request duration in seconds",
  labelNames: ["method", "route"],
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 120],
  registers: [register],
});

export const llmRequestsTotal = new Counter({
  name: "llm_requests_total",
  help: "Total LLM API calls",
  labelNames: ["model", "provider", "status"],
  registers: [register],
});

export const llmRequestDurationSeconds = new Histogram({
  name: "llm_request_duration_seconds",
  help: "LLM API call duration in seconds",
  labelNames: ["model", "provider"],
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 120],
  registers: [register],
});

export const llmTokensTotal = new Counter({
  name: "llm_tokens_total",
  help: "Total LLM tokens by type",
  labelNames: ["model", "type"],
  registers: [register],
});

export const llmCostUsdTotal = new Counter({
  name: "llm_cost_usd_total",
  help: "Estimated LLM cost in USD",
  labelNames: ["model"],
  registers: [register],
});

export const llmErrorsTotal = new Counter({
  name: "llm_errors_total",
  help: "Total LLM errors by type",
  labelNames: ["type"],
  registers: [register],
});

export const agentRequestsTotal = new Counter({
  name: "agent_requests_total",
  help: "Total agent requests by endpoint and status",
  labelNames: ["endpoint", "status"],
  registers: [register],
});

export const agentRequestDurationSeconds = new Histogram({
  name: "agent_request_duration_seconds",
  help: "Top-level agent request duration in seconds",
  labelNames: ["endpoint"],
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 120],
  registers: [register],
});

export const agentToolCallsTotal = new Counter({
  name: "agent_tool_calls_total",
  help: "Total agent tool calls by tool and outcome",
  labelNames: ["tool", "outcome"],
  registers: [register],
});

export const agentModelCallsTotal = new Counter({
  name: "agent_model_calls_total",
  help: "Total model calls made inside agent requests",
  labelNames: ["endpoint"],
  registers: [register],
});

export const agentRepeatedRequestsTotal = new Counter({
  name: "agent_repeated_requests_total",
  help: "Total repeated agent requests by type",
  labelNames: ["type"],
  registers: [register],
});

export { register as metricsRegister };
