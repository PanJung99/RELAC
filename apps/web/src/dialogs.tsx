import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, type Character, type ServiceKey, type Settings } from "./api";

export function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close(): void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog ref={dialog} onCancel={close} className="modal">
      <div className="modal-heading">
        <h2>{title}</h2>
        <button className="icon-button" aria-label="关闭" onClick={close}>
          ×
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function CharacterEditor({
  character,
  close,
  saved,
}: {
  character?: Character;
  close(): void;
  saved(character: Character): void;
}) {
  const [name, setName] = useState(character?.name ?? "");
  const [prompt, setPrompt] = useState(character?.systemPrompt ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={character ? "编辑角色" : "认识一个新角色"} close={close}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError("");
          try {
            const result = await api<Character>(
              character ? `/characters/${character.id}` : "/characters",
              character ? "PATCH" : "POST",
              { name, systemPrompt: prompt },
            );
            saved(result);
          } catch (error) {
            setError(error instanceof Error ? error.message : "保存失败");
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          角色名字
          <input
            required
            autoFocus
            maxLength={200}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="你想怎么称呼 TA？"
          />
        </label>
        <label>
          角色提示词
          <textarea
            required
            rows={7}
            maxLength={20000}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="描述 TA 的身份、性格，以及你希望 TA 如何与你交流。"
          />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="form-footer">
          <button type="button" className="button secondary" onClick={close}>
            取消
          </button>
          <button className="button primary" disabled={busy}>
            {busy ? "保存中…" : "保存角色"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

const serviceNames: Record<ServiceKey, string> = {
  llm: "对话模型",
  asr: "语音识别",
  tts: "语音合成",
};

export function SettingsDialog({
  settings,
  close,
  saved,
}: {
  settings: Settings;
  close(): void;
  saved(): Promise<void>;
}) {
  const [tab, setTab] = useState<ServiceKey>("llm");
  return (
    <Modal title="服务设置" close={close}>
      <p className="muted modal-intro">连接你自己的模型与语音服务。</p>
      <div className="tabs" role="tablist" aria-label="服务类别">
        {(["llm", "asr", "tts"] as const).map((key) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
          >
            {serviceNames[key]}
            {settings[key] && <span className="tab-dot" />}
          </button>
        ))}
      </div>
      <ServiceForm
        key={tab}
        service={tab}
        config={settings[tab]}
        saved={saved}
      />
    </Modal>
  );
}

function ServiceForm({
  service,
  config,
  saved,
}: {
  service: ServiceKey;
  config: Settings[ServiceKey];
  saved(): Promise<void>;
}) {
  const [baseURL, setBaseURL] = useState(config?.baseURL ?? "");
  const [model, setModel] = useState(config?.model ?? "");
  const [contextWindow, setContextWindow] = useState(String(config?.contextWindow ?? 32768));
  const [voice, setVoice] = useState(config?.voice ?? "");
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        setNotice("");
        try {
          await api(`/settings/${service}`, "PUT", {
            baseURL,
            model,
            ...(service === "llm" ? { contextWindow: Number(contextWindow) } : {}),
            ...(service === "tts" ? { voice } : {}),
            ...(clearKey ? { apiKey: "" } : apiKey ? { apiKey } : {}),
          });
          await saved();
          setApiKey("");
          setClearKey(false);
          setNotice("已保存");
        } catch (error) {
          setError(error instanceof Error ? error.message : "保存失败");
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        API 地址
        <input
          type="url"
          required
          value={baseURL}
          onChange={(event) => setBaseURL(event.target.value)}
          placeholder="https://your-provider.example/v1"
        />
      </label>
      <label>
        模型名称
        <input
          required
          value={model}
          onChange={(event) => setModel(event.target.value)}
          placeholder="填写服务提供的模型 ID"
        />
      </label>
      {service === "llm" && (
        <label>
          上下文窗口（Tokens）
          <input
            type="number"
            required
            min={2049}
            step={1}
            value={contextWindow}
            onChange={(event) => setContextWindow(event.target.value)}
          />
          <span className="optional">填写模型实际支持的总长度，包含预留的 2,048 个输出 Token。</span>
        </label>
      )}
      <label>
        API Key <span className="optional">可选</span>
        <input
          type="password"
          autoComplete="new-password"
          value={apiKey}
          disabled={clearKey}
          onChange={(event) => setApiKey(event.target.value)}
          placeholder={
            config?.hasApiKey
              ? "已保存密钥，留空保留"
              : "本地服务无密钥时可留空"
          }
        />
      </label>
      {config?.hasApiKey && (
        <label className="checkbox">
          <input
            type="checkbox"
            checked={clearKey}
            onChange={(event) => setClearKey(event.target.checked)}
          />
          清除已保存的密钥
        </label>
      )}
      {service === "tts" && (
        <label>
          声音名称
          <input
            required
            value={voice}
            onChange={(event) => setVoice(event.target.value)}
            placeholder="填写服务提供的 voice ID"
          />
        </label>
      )}
      <p className="field-help">支持 OpenAI 兼容接口，配置保存在当前后端。</p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <footer className="form-footer">
        <span className="saved-notice" role="status">
          {notice}
        </span>
        <button className="button primary" disabled={busy}>
          {busy ? "保存中…" : "保存设置"}
        </button>
      </footer>
    </form>
  );
}
