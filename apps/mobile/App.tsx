import { useEffect, useRef, useState, type ComponentRef } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { createApiClient } from "@aitrainer/api-client";
import type { Exercise, PendingAction, ToolTrace, Workout } from "@aitrainer/contracts";

const api = createApiClient({
  baseUrl: process.env.EXPO_PUBLIC_API_URL ?? "http://10.0.2.2:8787",
});

type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  trace?: ToolTrace[];
  pending?: PendingAction[];
  loading?: boolean;
  error?: string;
};

type Tab = "workouts" | "chat";

const newId = () => Math.random().toString(36).slice(2);

export default function App() {
  const [workouts, setWorkouts] = useState<Workout[]>([]);
  const [exercises, setExercises] = useState<Exercise[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("workouts");
  const [sessionId] = useState(() => `mobile-${Date.now().toString(36)}-${newId()}`);
  const [online, setOnline] = useState(false);
  const [model, setModel] = useState("AI");
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);

  async function refresh() {
    const [workoutData, exerciseData, health] = await Promise.all([
      api.listWorkouts(),
      api.listExercises(),
      api.health(),
    ]);
    setWorkouts(workoutData.workouts);
    setExercises(exerciseData.exercises);
    setOnline(health.aiOnline ?? false);
    setModel(health.model);
  }

  useEffect(() => {
    void refresh();
  }, []);

  useEffect(() => {
    if (tab !== "chat") return;
    const timer = setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 50);
    return () => clearTimeout(timer);
  }, [messages, tab]);

  async function send() {
    const question = text.trim();
    if (!question || busy) return;
    setText("");
    setBusy(true);
    const assistantId = newId();
    setMessages((items) => [
      ...items,
      { id: newId(), role: "user", content: question },
      { id: assistantId, role: "assistant", content: "", loading: true },
    ]);
    try {
      const result = await api.agentChat(question, sessionId);
      setMessages((items) =>
        items.map((item) =>
          item.id === assistantId
            ? { ...item, loading: false, content: result.answer, trace: result.toolTrace, pending: result.pendingActions }
            : item,
        ),
      );
    } catch (error) {
      setMessages((items) =>
        items.map((item) =>
          item.id === assistantId
            ? { ...item, loading: false, error: error instanceof Error ? error.message : "Ошибка AI" }
            : item,
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  async function confirm(actionId: string, approve: boolean, messageId: string) {
    setConfirming(actionId);
    try {
      const result = await api.confirmAction(actionId, approve);
      setMessages((items) =>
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
    } finally {
      setConfirming(null);
    }
  }

  async function deleteWorkout(workout: Workout) {
    setDeleting(workout.id);
    try {
      await api.deleteWorkout(workout.id);
      await refresh();
    } catch (error) {
      Alert.alert("Не удалось удалить", error instanceof Error ? error.message : "Ошибка удаления тренировки");
    } finally {
      setDeleting(null);
    }
  }

  function askDeleteWorkout(workout: Workout) {
    Alert.alert(
      "Удалить тренировку?",
      `«${workout.title}» будет удалена без возможности восстановления.`,
      [
        { text: "Отмена", style: "cancel" },
        { text: "Удалить", style: "destructive", onPress: () => void deleteWorkout(workout) },
      ],
    );
  }

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <StatusBar style="light" />
      <ScrollView ref={scrollRef} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.eyebrow}>DAY 32 · MOBILE</Text>
        <Text style={styles.title}>AI-тренер</Text>
        <Text style={[styles.health, online ? styles.online : styles.offline]}>
          {online ? `AI online · ${model}` : "AI offline"}
        </Text>

        <View style={styles.tabs}>
          <Pressable
            style={[styles.tab, tab === "workouts" && styles.tabActive]}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === "workouts" }}
            onPress={() => setTab("workouts")}
          >
            <Text style={[styles.tabText, tab === "workouts" && styles.tabTextActive]}>Тренировки</Text>
          </Pressable>
          <Pressable
            style={[styles.tab, tab === "chat" && styles.tabActive]}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === "chat" }}
            onPress={() => setTab("chat")}
          >
            <Text style={[styles.tabText, tab === "chat" && styles.tabTextActive]}>Чат с помощником</Text>
          </Pressable>
        </View>

        {tab === "workouts" && (
          <View style={styles.tabPanel}>
            {workouts.length === 0 ? (
              <Text style={styles.empty}>Тренировок пока нет.</Text>
            ) : (
              workouts.map((workout) => (
                <View style={styles.workout} key={workout.id}>
                  <View style={styles.row}>
                    <Text style={styles.workoutTitle}>{workout.title}</Text>
                    <Text style={styles.status}>{workout.status}</Text>
                  </View>
                  <Text style={styles.date}>{workout.date} · {workout.id}</Text>
                  {workout.items.map((item) => (
                    <Text style={styles.item} key={`${workout.id}-${item.exerciseId}`}>
                      {exercises.find((exercise) => exercise.id === item.exerciseId)?.name ?? item.exerciseId} — {item.sets}×{item.reps}
                    </Text>
                  ))}
                  {workout.notes ? <Text style={styles.notes}>{workout.notes}</Text> : null}
                  <Pressable
                    style={[styles.deleteButton, deleting === workout.id && styles.disabled]}
                    disabled={deleting === workout.id}
                    onPress={() => askDeleteWorkout(workout)}
                  >
                    <Text style={styles.deleteText}>{deleting === workout.id ? "Удаляю…" : "Удалить"}</Text>
                  </Pressable>
                </View>
              ))
            )}
          </View>
        )}

        {tab === "chat" && (
          <View style={styles.tabPanel}>
            <View style={styles.chat}>
              {messages.length === 0 ? (
                <Text style={styles.empty}>Напишите сообщение — AI-тренер поможет с упражнениями и тренировками.</Text>
              ) : (
                messages.map((message) => (
                  <View style={[styles.msg, message.role === "user" && styles.user]} key={message.id}>
                    <Text style={styles.role}>{message.role === "user" ? "ВЫ" : "AI-ТРЕНЕР"}</Text>
                    {message.loading ? (
                      <ActivityIndicator color="#67e8f9" />
                    ) : (
                      <Text style={styles.msgText}>{message.content}</Text>
                    )}
                    {message.error ? <Text style={styles.error}>{message.error}</Text> : null}
                    {(message.trace ?? []).map((item, index) => (
                      <Text style={[styles.tool, !item.ok && styles.toolBad]} key={`${item.name}-${index}`}>
                        {item.name} {item.ok ? "✓" : "✗"} — {item.summary}
                      </Text>
                    ))}
                    {(message.pending ?? []).map((action) => (
                      <View style={styles.pending} key={action.id}>
                        <Text style={styles.pendingText}>{action.description}</Text>
                        <Text style={styles.pendingNote}>Нажмите «Подтвердить», чтобы выполнить действие. Текст в чате его не подтверждает.</Text>
                        <View style={styles.row}>
                          <Pressable
                            style={styles.primary}
                            disabled={confirming === action.id}
                            onPress={() => void confirm(action.id, true, message.id)}
                          >
                            <Text style={styles.primaryText}>Подтвердить</Text>
                          </Pressable>
                          <Pressable
                            style={styles.secondary}
                            disabled={confirming === action.id}
                            onPress={() => void confirm(action.id, false, message.id)}
                          >
                            <Text style={styles.secondaryText}>Отменить</Text>
                          </Pressable>
                        </View>
                      </View>
                    ))}
                  </View>
                ))
              )}
            </View>

            <TextInput
              style={styles.input}
              value={text}
              onChangeText={setText}
              placeholder="Например: посчитай упражнения для ног без оборудования"
              placeholderTextColor="#50627a"
              multiline
            />
            <Pressable
              style={[styles.primary, styles.wide, (busy || !text.trim()) && styles.disabled]}
              onPress={() => void send()}
              disabled={busy || !text.trim()}
            >
              <Text style={styles.primaryText}>{busy ? "Думаю…" : "Отправить"}</Text>
            </Pressable>
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#080d18" },
  content: { padding: 18, paddingBottom: 50, gap: 10 },
  eyebrow: { color: "#67e8f9", fontSize: 10, fontWeight: "700", letterSpacing: 1.5, marginTop: 18 },
  title: { color: "#e8eef8", fontSize: 40, fontWeight: "800", letterSpacing: -2 },
  health: { alignSelf: "flex-start", borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6, fontSize: 10, fontFamily: Platform.OS === "ios" ? "Courier" : "monospace" },
  online: { color: "#34d399", borderColor: "#14532d", backgroundColor: "#052e1b" },
  offline: { color: "#fb7185", borderColor: "#7f1d1d", backgroundColor: "#2b0c12" },
  tabs: { flexDirection: "row", gap: 6, marginTop: 8, padding: 4, borderWidth: 1, borderColor: "#22334a", borderRadius: 12, backgroundColor: "#0b1422" },
  tab: { flex: 1, alignItems: "center", borderRadius: 9, paddingHorizontal: 8, paddingVertical: 10 },
  tabActive: { backgroundColor: "#12345c" },
  tabText: { color: "#91a3bb", fontSize: 12, fontWeight: "700", textAlign: "center" },
  tabTextActive: { color: "#e8eef8" },
  tabPanel: { gap: 10, marginTop: 8 },
  empty: { color: "#7d91aa", fontSize: 12, lineHeight: 18 },
  section: { color: "#91a3bb", fontSize: 11, fontWeight: "700", letterSpacing: 1.3, textTransform: "uppercase", marginTop: 12 },
  workout: { padding: 13, borderWidth: 1, borderColor: "#22334a", borderRadius: 14, backgroundColor: "#0b1422", gap: 4 },
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  workoutTitle: { color: "#e8eef8", fontSize: 16, fontWeight: "700", flex: 1 },
  status: { color: "#67e8f9", fontSize: 10, fontFamily: Platform.OS === "ios" ? "Courier" : "monospace" },
  date: { color: "#697d96", fontSize: 10, fontFamily: Platform.OS === "ios" ? "Courier" : "monospace", marginBottom: 4 },
  item: { color: "#b3c1d4", fontSize: 12, lineHeight: 19 },
  notes: { color: "#7d91aa", fontSize: 11, lineHeight: 17, marginTop: 4 },
  deleteButton: { alignSelf: "flex-end", borderWidth: 1, borderColor: "#7f1d1d", backgroundColor: "#2b0c12", borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, marginTop: 4 },
  deleteText: { color: "#fca5a5", fontSize: 11, fontWeight: "700" },
  chat: { gap: 9 },
  msg: { padding: 12, borderWidth: 1, borderColor: "#22334a", borderRadius: 13, backgroundColor: "#0b1422", gap: 5 },
  user: { backgroundColor: "#12345c", borderColor: "#1d4ed8" },
  role: { color: "#67e8f9", fontSize: 9, fontWeight: "700", letterSpacing: 1 },
  msgText: { color: "#e8eef8", fontSize: 13, lineHeight: 20 },
  tool: { color: "#9fb0c6", fontSize: 10, fontFamily: Platform.OS === "ios" ? "Courier" : "monospace", padding: 5, borderWidth: 1, borderColor: "#14532d", borderRadius: 6 },
  toolBad: { color: "#fecaca", borderColor: "#7f1d1d" },
  error: { color: "#fecaca", fontSize: 12 },
  pending: { padding: 10, borderWidth: 1, borderColor: "#b7791f", borderRadius: 10, backgroundColor: "#3a220d", gap: 8 },
  pendingText: { color: "#fde68a", fontSize: 12 },
  pendingNote: { color: "#fdba74", fontSize: 10, lineHeight: 15 },
  input: { minHeight: 80, borderWidth: 1, borderColor: "#26364d", borderRadius: 11, backgroundColor: "#07101d", color: "#e8eef8", padding: 11, fontSize: 13, textAlignVertical: "top" },
  primary: { alignItems: "center", backgroundColor: "#22d3ee", borderRadius: 9, paddingHorizontal: 12, paddingVertical: 10 },
  primaryText: { color: "#04111d", fontWeight: "800", fontSize: 12 },
  secondary: { alignItems: "center", borderWidth: 1, borderColor: "#2b4d63", backgroundColor: "#0d2837", borderRadius: 9, paddingHorizontal: 12, paddingVertical: 10 },
  secondaryText: { color: "#a5f3fc", fontWeight: "700", fontSize: 12 },
  wide: { marginTop: 2 },
  disabled: { opacity: 0.5 },
});



