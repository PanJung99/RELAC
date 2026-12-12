import { useEffect, useRef, useState } from "react";
import { messageRuns } from "@relac/markdown";
import { canHoldToTalk, difficultyLabels } from "@relac/client";
import { api, type Character, type Message, type Settings } from "./api";
import { CharacterEditor, SettingsDialog } from "./dialogs";
import { VoiceSession, type VoicePhase } from "./voice-session";
import { Coach } from "./Coach";

const emptySettings: Settings = { llm: null, asr: null, tts: null };
const phaseNames: Record<VoicePhase, string> = {
  connecting: "正在连接",
  ready: "可以开始聊天",
  preparing: "正在打开麦克风",
  recording: "正在听你说",
  transcribing: "正在识别",
  thinking: "正在思考",
  synthesizing: "正在准备语音",
  playing: "正在说话",
  playblocked: "点击播放回复",
  disconnected: "尚未连接",
};

function MicIcon() {
  return (
    <svg
      width="25"
      height="25"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      aria-hidden="true"
    >
      <rect x="9" y="2" width="6" height="13" rx="3" />
      <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8" />
    </svg>
  );
}

export function App() {
  const [characters, setCharacters] = useState<Character[]>([]);
  const [selectedId, setSelectedId] = useState<number>();
  const [settings, setSettings] = useState<Settings>(emptySettings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editor, setEditor] = useState<Character | "new">();
  const [messages, setMessages] = useState<Message[]>([]);
  const [phase, setPhase] = useState<VoicePhase>("disconnected");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [older, setOlder] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [retry, setRetry] = useState(0);
  const voice = useRef<VoiceSession | null>(null);
  const [hold, setHold] = useState(false);
  const [cancel, setCancel] = useState(false);
  const pointer = useRef<{ id: number; y: number } | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const selected = characters.find((character) => character.id === selectedId);
  const [savingLevel, setSavingLevel] = useState(false);

  async function changeDifficulty(value: string) {
    if (!selected || savingLevel) return;
    setSavingLevel(true);
    try {
      const updated = await api<Character>(`/characters/${selected.id}`, "PATCH", { difficulty: value || null });
      setCharacters(rows => rows.map(row => row.id === updated.id ? updated : row));
    } catch (error) {
      setError(error instanceof Error ? error.message : "难度保存失败");
    } finally {
      setSavingLevel(false);
    }
  }

  const configured = Boolean(settings.llm && settings.asr && settings.tts);
  const locked = !["ready", "disconnected", "connecting"].includes(phase);

  useEffect(() => {
    if (!hold || !configured || settingsOpen || editor) return;
    let space = false;
    function down(event: KeyboardEvent) {
      if (event.code !== "Space" || event.altKey || event.ctrlKey || event.metaKey ||
          (event.target instanceof HTMLElement && (event.target.isContentEditable ||
            event.target.closest("input, textarea, select, a, button:not(.record-button)")))) return;
      event.preventDefault();
      if (event.repeat || pointer.current) return;
      space = true;
      void voice.current?.startRecording(true);
    }
    function up(event: KeyboardEvent) {
      if (event.code !== "Space" || !space) return;
      space = false;
      voice.current?.releaseHold();
    }
    function abort() {
      space = false;
      pointer.current = null;
      setCancel(false);
      voice.current?.releaseHold(true);
    }
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", abort);
    return () => {
      abort();
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", abort);
    };
  }, [hold, configured, settingsOpen, editor, selectedId]);

  async function refreshSettings() {
    setSettings(await api<Settings>("/settings"));
  }

  async function load() {
    setLoading(true);
    setError("");
    try {
      const [roles, config] = await Promise.all([
        api<Character[]>("/characters"),
        api<Settings>("/settings"),
      ]);
      setCharacters(roles);
      setSettings(config);
      setSelectedId((id) =>
        roles.some((role) => role.id === id) ? id : roles[0]?.id,
      );
    } catch (error) {
      setError(error instanceof Error ? error.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    setMessages([]);
    setHasMore(false);
    setError("");
    if (selectedId === undefined) return;
    setPhase("connecting");
    const session = new VoiceSession(selectedId, {
      phase: setPhase,
      discard: id => setMessages(rows => rows.filter(row => row.id !== id)),
      error: setError,
      history: (rows) => {
        setMessages(rows);
        setHasMore(rows.length === 50);
      },
      message: (message) =>
        setMessages((rows) =>
          [...rows.filter((row) => row.id !== message.id), message].sort(
            (a, b) => a.position - b.position,
          ),
        ),
      patch: (id, patch) =>
        setMessages((rows) =>
          rows.map((row) =>
            row.id === id
              ? {
                  ...row,
                  ...(typeof patch === "function" ? patch(row) : patch),
                }
              : row,
          ),
        ),
    });
    voice.current = session;
    return () => {
      session.dispose();
      voice.current = null;
    };
  }, [selectedId, retry]);

  const lastContent = messages.at(-1)?.content;
  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, lastContent]);

  async function loadOlder() {
    const session = voice.current;
    if (!session?.conversationId || !messages[0] || older) return;
    setOlder(true);
    try {
      const rows = await api<Message[]>(
        `/conversations/${session.conversationId}/messages?before=${messages[0].position}`,
      );
      if (voice.current !== session) return;
      setMessages((current) => [...rows, ...current]);
      setHasMore(rows.length === 50);
    } catch (error) {
      setError(error instanceof Error ? error.message : "加载失败");
    } finally {
      setOlder(false);
    }
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">
            r<span>·</span>
          </span>
          <div>
            <strong>RELAC</strong>
            <span>让对话自然发生</span>
          </div>
        </div>
        <div className="section-heading">
          <span>你的伙伴</span>
          <button
            className="icon-button"
            aria-label="添加角色"
            disabled={locked}
            onClick={() => setEditor("new")}
          >
            ＋
          </button>
        </div>
        <nav className="characters" aria-label="角色列表">
          {characters.map((character, index) => (
            <button
              key={character.id}
              className={`character-card ${character.id === selectedId ? "selected" : ""}`}
              disabled={locked && character.id !== selectedId}
              onClick={() => setSelectedId(character.id)}
            >
              <span className={`avatar tone-${index % 3}`}>
                {character.name.slice(0, 1)}
              </span>
              <span className="character-name">
                <strong>{character.name}</strong>
                <span>
                  {character.id === selectedId
                    ? "继续我们的聊天"
                    : "和 TA 聊聊"}
                </span>
              </span>
              <span className="character-arrow">↗</span>
            </button>
          ))}
          {!loading && characters.length === 0 && (
            <p className="sidebar-empty">
              从一个名字和一段设定开始，
              <br />
              创建你的第一个角色。
            </p>
          )}
        </nav>
        <button
          className="new-character"
          disabled={locked}
          onClick={() => setEditor("new")}
        >
          ＋ 创建角色
        </button>
        <div className="sidebar-footer">
          <span className="small-label">YOUR SPACE, YOUR PACE</span>
          <p>一点日常，一段对话。</p>
          <button
            className="settings-link"
            onClick={() => setSettingsOpen(true)}
          >
            ⚙ <span>服务设置</span>
            <span
              className={configured ? "config-dot configured" : "config-dot"}
            />
          </button>
        </div>
      </aside>

      <main className="main-panel">
        <header className="chat-header">
          <div>
            <span className="eyebrow">A LITTLE TIME TO TALK</span>
            <h1>
              {selected ? `和 ${selected.name} 聊一会儿` : "从一句你好开始"}
            </h1>
          </div>
          <div className="header-actions">
            {selected && <Coach key={selected.id} messages={messages} />}
            {selected && (
              <button
                className="button text-button"
                disabled={locked}
                onClick={() => setEditor(selected)}
              >
                编辑角色
              </button>
            )}
            <button
              className="button secondary"
              onClick={() => setSettingsOpen(true)}
            >
              设置
            </button>
          </div>
        </header>
        {error && (
          <div className="notice error" role="alert">
            <span>{error}</span>
            <button
              className="text-button"
              onClick={() => {
                if (phase === "disconnected" && selected)
                  setRetry((value) => value + 1);
                else void load();
              }}
            >
              重试
            </button>
          </div>
        )}
        {!configured && !loading && (
          <div className="notice setup">
            <span>先连接对话模型、语音识别和语音合成服务。</span>
            <button
              className="text-button"
              onClick={() => setSettingsOpen(true)}
            >
              去设置 ↗
            </button>
          </div>
        )}
        <section className="conversation" aria-label="聊天记录">
          {hasMore && (
            <button
              className="older-button"
              disabled={older}
              onClick={() => void loadOlder()}
            >
              {older ? "加载中…" : "查看更早的消息"}
            </button>
          )}
          {messages.length === 0 && (
            <div className="welcome">
              <div
                className={`companion-orbit ${phase === "playing" ? "speaking" : ""}`}
              >
                <div className="companion-face">
                  {selected?.name.slice(0, 1) ?? "r"}
                </div>
                <span className="orbit-spark">✦</span>
              </div>
              <span className="eyebrow">MAKE YOURSELF AT HOME</span>
              <h2>
                {loading
                  ? "正在准备你的空间…"
                  : selected
                    ? `${selected.name}，在这里等你`
                    : "一个值得期待的聊天对象"}
              </h2>
              <p>
                {selected
                  ? "今天发生了什么，或是突然想到的事。\n想说什么，就从那里开始。"
                  : "创建一个角色，赋予 TA 一点性格。\n然后，打开麦克风认识彼此。"}
              </p>
              {!selected && !loading && (
                <button
                  className="button primary"
                  onClick={() => setEditor("new")}
                >
                  创建第一个角色 ↗
                </button>
              )}
            </div>
          )}
          <div className="message-list" role="log" aria-label="对话内容">
            {messages.map((message) => (
              <article
                key={message.id}
                className={`message-row ${message.role}`}
              >
                <span className="message-avatar">
                  {message.role === "user" ? "我" : selected?.name.slice(0, 1)}
                </span>
                <div className="message-body">
                  <span className="speaker-name">
                    {message.role === "user" ? "你" : selected?.name}
                  </span>
                  <div className="message-bubble">
                    {message.role === "assistant" && message.content ? messageRuns(message.content).map((run, i) => {
                      let text = <span>{run.text}</span>;
                      if (run.code) text = <code>{text}</code>;
                      if (run.bold) text = <strong>{text}</strong>;
                      if (run.italic) text = <em>{text}</em>;
                      if (run.strike) text = <s>{text}</s>;
                      if (run.href) text = <a href={run.href} target="_blank" rel="noopener noreferrer">{text}</a>;
                      return <span key={i} className={run.quote ? "quote" : undefined}>{text}</span>;
                    }) : message.content ||
                      (message.generationStatus === "failed" ? (
                        "这次回复没有生成成功"
                      ) : (
                        <span className="thinking-dots">正在想…</span>
                      ))}
                  </div>
                  {(message.generationStatus === "failed" ||
                    message.playbackStatus === "failed") && (
                    <span className="message-status">
                      {message.generationStatus === "failed"
                        ? "生成失败"
                        : "语音未播放完成"}
                    </span>
                  )}
                </div>
              </article>
            ))}
          </div>
          <div ref={bottom} />
        </section>
        <footer className="composer">
          <div className="voice-status">
            <span
              className={`status-dot ${phase === "recording" || phase === "playing" ? "active" : ""}`}
            />
            {selected ? phaseNames[phase] : "先选择一个角色"}
            {selected && (
              <select className="difficulty" aria-label="对话难度" title="当前角色的英语对话难度"
                value={selected.difficulty ?? ""} disabled={savingLevel || locked}
                onChange={event => void changeDifficulty(event.target.value)}>
                <option value="">难度不限</option>
                {Object.entries(difficultyLabels).map(([level, label]) =>
                  <option key={level} value={level}>{level} · {label}</option>)}
              </select>
            )}
            <button className="mode-switch" disabled={!canHoldToTalk(phase)}
              onClick={event => { event.currentTarget.blur(); setHold(!hold); }}>
              切换到{hold ? "点击" : "按住"}说话
            </button>
          </div>
          <div className="voice-controls">
            <span className="sound-bars" aria-hidden="true">
              {Array.from({ length: 9 }, (_, i) => (
                <i
                  key={i}
                  style={{
                    height: `${8 + ((i * 7) % 19)}px`,
                    animationDelay: `${i * 0.09}s`,
                  }}
                />
              ))}
            </span>
            {hold && phase !== "disconnected" ? (
              <button className={`record-button hold-button ${phase === "recording" ? "is-recording" : ""}`}
                aria-disabled={!configured || !canHoldToTalk(phase)}
                onContextMenu={event => event.preventDefault()}
                onPointerDown={event => {
                  if (!configured || !canHoldToTalk(phase) || !event.isPrimary || event.button !== 0 || pointer.current) return;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  pointer.current = { id: event.pointerId, y: event.clientY };
                  void voice.current?.startRecording(true);
                }}
                onPointerMove={event => {
                  if (pointer.current?.id === event.pointerId) setCancel(pointer.current.y - event.clientY >= 60);
                }}
                onPointerUp={event => {
                  if (pointer.current?.id !== event.pointerId) return;
                  voice.current?.releaseHold(pointer.current.y - event.clientY >= 60);
                  pointer.current = null;
                  setCancel(false);
                }}
                onLostPointerCapture={event => {
                  if (pointer.current?.id !== event.pointerId) return;
                  pointer.current = null;
                  setCancel(false);
                  voice.current?.releaseHold(true);
                }}>
                <MicIcon />
                {cancel ? "松开取消" : phase === "recording" ? "松开发送" :
                  canHoldToTalk(phase) && phase !== "ready" ? "按住打断并说话" : "按住说话"}
              </button>
            ) : <button
              className={`record-button ${phase === "recording" ? "is-recording" : ""}`}
              disabled={
                !selected ||
                !configured ||
                !["ready", "recording", "playing", "playblocked", "disconnected"].includes(
                  phase,
                )
              }
              onClick={() => {
                if (phase === "recording") voice.current?.finishRecording();
                else if (phase === "playing") voice.current?.stopPlayback();
                else if (phase === "playblocked") void voice.current?.play();
                else if (phase === "disconnected")
                  setRetry((value) => value + 1);
                else void voice.current?.startRecording();
              }}
            >
              {phase === "recording" || phase === "playing" ? (
                <span className="stop-icon" />
              ) : (
                <MicIcon />
              )}
              <span>
                {phase === "recording"
                  ? "说完了，发送"
                  : phase === "playing"
                    ? "停止播放"
                    : phase === "playblocked"
                      ? "播放角色回复"
                      : phase === "disconnected" && selected
                        ? "重新连接"
                        : "点击开始说话"}
              </span>
            </button>}
            <span className="sound-bars mirrored" aria-hidden="true">
              {Array.from({ length: 9 }, (_, i) => (
                <i key={i} style={{ height: `${8 + ((i * 7) % 19)}px` }} />
              ))}
            </span>
          </div>
          <p className="composer-help">
            {hold ? "按住按钮或空格键说话，松开发送，上滑取消。" : phase === "recording"
              ? "慢慢说，说完后点击发送。"
              : phase === "playing"
                ? "可以停止播放，继续说话。"
                : "点击录音，说完后发送。无需组织完美的句子。"}
          </p>
        </footer>
      </main>
      {settingsOpen && (
        <SettingsDialog
          settings={settings}
          close={() => setSettingsOpen(false)}
          saved={refreshSettings}
        />
      )}
      {editor && (
        <CharacterEditor
          character={editor === "new" ? undefined : editor}
          close={() => setEditor(undefined)}
          saved={(character) => {
            setCharacters((current) =>
              [
                ...current.filter((item) => item.id !== character.id),
                character,
              ].sort((a, b) => a.id - b.id),
            );
            setSelectedId(character.id);
            setEditor(undefined);
          }}
        />
      )}
    </div>
  );
}
