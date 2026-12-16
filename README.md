# AI Trainer + Monitoring

Day 33: мониторинг AI Trainer силами код-ассистента — Prometheus, Grafana, агент-наблюдатель и Telegram-отчёты.

## Сервисы

- `api` — Fastify API AI Trainer, DeepSeek agent, tools, RAG; `/metrics` для Prometheus и JSONL-телеметрия запросов.
- `observer` — отдельный сервис агента-наблюдателя на `:8788`; работает даже при недоступном `api`.
- `prometheus` — scrape `api:8787/metrics`, хранение 15 дней.
- `grafana` — провижининг datasource и дашборда `AI Trainer — Monitoring`, доступна по `/grafana/`.
- `web` — Caddy + web UI; проксирует `/api/*`, `/health`, `/grafana/*`, `/observer/*`.

## Мониторинг

`GET /metrics` (только внутри Docker-сети) отдаёт:

- HTTP RED: `http_requests_total`, `http_request_duration_seconds`;
- LLM: `llm_requests_total`, `llm_request_duration_seconds`, `llm_tokens_total`, `llm_cost_usd_total`, `llm_errors_total`;
- agent: `agent_requests_total`, `agent_request_duration_seconds`, `agent_tool_calls_total`, `agent_model_calls_total`, `agent_repeated_requests_total`.

Персональные события запросов пишутся в `/data/telemetry.jsonl`: requestId, endpoint, модель, число вызовов модели, токены, стоимость, длительность, инструменты, ошибка, признак повтора.

Стоимость считается по `DEEPSEEK_INPUT_COST_PER_1M_USD` и `DEEPSEEK_OUTPUT_COST_PER_1M_USD`.

## Агент-наблюдатель

Web UI: вкладка «Наблюдатель» в чате. API:

- `POST /observer/chat` — чат с наблюдателем;
- `GET /observer/monitoring/summary?minutes=60`;
- `GET /observer/monitoring/top?minutes=60&by=cost&limit=5`;
- `GET /observer/monitoring/errors?minutes=60&limit=10`;
- `GET /observer/monitoring/health`.

Инструменты агента: `get_monitoring_summary`, `get_top_requests`, `get_recent_errors`, `get_service_health`. Каждый инструмент делает HTTP-запрос к monitoring API; health проверяет `up{job="api"}` через Prometheus API.

## Отчёты и алерты

Observer раз в минуту проверяет:

- `api_down` — `up{job="api"} == 0`;
- `high_error_rate` — доля ошибок выше `ALERT_ERROR_RATE_THRESHOLD` за `ALERT_WINDOW_MINUTES`;
- `high_latency` — p95 выше `ALERT_P95_SECONDS`;
- `daily_budget` — расход за 24 часа выше `DAILY_BUDGET_USD`;
- `monthly_budget` — расход за 31 день выше `MONTHLY_BUDGET_USD`.

Периодическая сводка отправляется каждые `REPORT_INTERVAL_MINUTES` минут (по умолчанию 10) и охватывает этот же интервал. Канал — Telegram Bot API (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`). Повторы алертов ограничены `ALERT_COOLDOWN_MINUTES`; первые `ALERT_STARTUP_GRACE_SECONDS` секунд после старта observer алерты не проверяются, чтобы деплой не вызывал ложных срабатываний. Состояние (включая `lastReportAt`) хранится в `/data/observer-state.json`.

## История диалога

Как в Day 9/10: последние 10 сообщений (5 пар user/assistant) идут в контекст, старые вытесненные сообщения раз в 10 сообщений сжимаются DeepSeek в `summary`. В контекст попадают `summary` + последние сообщения + ещё не суммированные вытесненные сообщения.

- `HISTORY_RECENT_MESSAGES` — размер свежего окна (по умолчанию 10 = 5 пар);
- `HISTORY_SUMMARY_EVERY_MESSAGES` — как часто обновлять summary (по умолчанию каждые 10 вытесненных сообщений);
- `CONVERSATIONS_FILE` — персистентное хранилище `/data/conversations.json`; observer использует `/data/observer-conversations.json`.

Web и mobile передают `sessionId`; web хранит его в `localStorage`, поэтому история сохраняется между перезагрузками страницы.

## Проверка отказа

```bash
docker compose -f infra/compose.yaml stop api
```

Затем спросить в чате наблюдателя: «Что происходит с сервисом за последние 15 минут?». Observer остаётся доступен и отвечает по метрикам Prometheus. Поднять обратно:

```bash
docker compose -f infra/compose.yaml start api
```

## Секреты GitHub для деплоя

`VPS_HOST`, `VPS_PORT`, `VPS_USER`, `VPS_SSH_KEY`, `DEEPSEEK_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `GRAFANA_ADMIN_PASSWORD`.

Deploy workflow останавливает старый `/opt/ai-trainer`, обновляет `/opt/ai-trainer-33`, генерирует `.env` из секретов и поднимает compose-стек.

## Локальный запуск

```powershell
npm install
$env:DEEPSEEK_API_KEY="..."
npm run dev:api
npm run dev:web
```

Локальный агент-наблюдатель:

```powershell
$env:OBSERVER_PORT="8788"
$env:PROMETHEUS_URL="http://127.0.0.1:9090"
$env:OBSERVER_SELF_URL="http://127.0.0.1:8788"
npx tsx apps/api/src/observer.ts
```
