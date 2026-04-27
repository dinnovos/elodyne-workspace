import { useEffect, useRef, useState } from "react";
import type { PreferencesMap } from "../types";
import { SelectField } from "../SelectField";

interface Model  { id: string; label: string; }
interface Provider { id: string; label: string; models: Model[]; }

const PROVIDERS: Provider[] = [
  {
    id: "gemini", label: "Google Gemini",
    models: [
      { id: "gemini-2.5-flash",                  label: "Gemini 2.5 Flash" },
      { id: "gemini-2.5-flash-preview-04-17",    label: "Gemini 2.5 Flash Preview" },
      { id: "gemini-2.5-pro-preview-06-05",      label: "Gemini 2.5 Pro Preview" },
      { id: "gemini-3-flash-preview",            label: "Gemini 3 Flash (preview)" },
      { id: "gemini-3.1-flash-lite-preview",     label: "Gemini 3.1 Flash Lite (preview)" },
      { id: "gemini-2.0-flash",                  label: "Gemini 2.0 Flash" },
      { id: "gemini-2.0-flash-lite",             label: "Gemini 2.0 Flash Lite" },
      { id: "gemini-1.5-pro",                    label: "Gemini 1.5 Pro" },
    ],
  },
  {
    id: "openai", label: "OpenAI",
    models: [
      { id: "gpt-4o",               label: "GPT-4o" },
      { id: "gpt-4o-mini",          label: "GPT-4o Mini" },
      { id: "gpt-4-turbo",          label: "GPT-4 Turbo" },
      { id: "o1",                   label: "o1" },
      { id: "o1-mini",              label: "o1 Mini" },
      { id: "o3-mini",              label: "o3 Mini" },
    ],
  },
  {
    id: "anthropic", label: "Anthropic",
    models: [
      { id: "claude-opus-4-7",             label: "Claude Opus 4.7" },
      { id: "claude-sonnet-4-6",           label: "Claude Sonnet 4.6" },
      { id: "claude-haiku-4-5-20251001",   label: "Claude Haiku 4.5" },
      { id: "claude-3-5-sonnet-20241022",  label: "Claude 3.5 Sonnet" },
      { id: "claude-3-5-haiku-20241022",   label: "Claude 3.5 Haiku" },
    ],
  },
  {
    id: "groq", label: "Groq",
    models: [
      { id: "llama-3.3-70b-versatile",  label: "Llama 3.3 70B Versatile" },
      { id: "llama-3.1-8b-instant",     label: "Llama 3.1 8B Instant" },
      { id: "mixtral-8x7b-32768",       label: "Mixtral 8x7B" },
      { id: "gemma2-9b-it",             label: "Gemma2 9B" },
    ],
  },
  {
    id: "mistral", label: "Mistral AI",
    models: [
      { id: "mistral-large-latest",  label: "Mistral Large" },
      { id: "mistral-medium-latest", label: "Mistral Medium" },
      { id: "mistral-small-latest",  label: "Mistral Small" },
      { id: "open-mistral-7b",       label: "Mistral 7B (open)" },
    ],
  },
  {
    id: "xai", label: "xAI Grok",
    models: [
      { id: "grok-3",      label: "Grok 3" },
      { id: "grok-3-mini", label: "Grok 3 Mini" },
      { id: "grok-2",      label: "Grok 2" },
    ],
  },
  {
    id: "ollama", label: "Ollama (local)",
    models: [
      { id: "llama3.3",   label: "Llama 3.3" },
      { id: "llama3.2",   label: "Llama 3.2" },
      { id: "mistral",    label: "Mistral" },
      { id: "codellama",  label: "CodeLlama" },
      { id: "qwen2.5",    label: "Qwen 2.5" },
    ],
  },
];

const PROVIDER_OPTIONS = PROVIDERS.map(p => ({ value: p.id, label: p.label }));

function providerById(id: string): Provider | undefined {
  return PROVIDERS.find(p => p.id === id);
}

const DEFAULT_OLLAMA_URL = "http://localhost:11434";

// ── Ollama model detection ─────────────────────────────────────────────────

type DetectState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ok"; models: string[] }
  | { status: "error"; message: string };

async function detectOllamaModels(baseUrl: string): Promise<string[]> {
  const url = baseUrl.replace(/\/$/, "") + "/api/tags";
  const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`Ollama respondió ${res.status}`);
  const json = await res.json() as { models?: { name: string }[] };
  return (json.models ?? []).map(m => m.name);
}

// ── Component ──────────────────────────────────────────────────────────────

interface Props {
  preferences: PreferencesMap;
  saving: boolean;
  onSave: (updates: Record<string, string | number>) => void;
  onChange: (key: string, value: string | number) => void;
}

export function GeneralTab({ preferences, saving, onSave, onChange }: Props) {
  const providerName = String(preferences["provider.name"]  ?? "gemini");
  const currentModel = String(preferences["provider.model"] ?? "");
  const baseUrl      = String(preferences["provider.base_url"] ?? "");

  const isOllama = providerName === "ollama";
  const effectiveBaseUrl = isOllama ? (baseUrl || DEFAULT_OLLAMA_URL) : baseUrl;

  const provider    = providerById(providerName);
  const staticModels = provider?.models ?? [];

  // ── Ollama detection state ───────────────────────────────────────────────
  const [detect, setDetect]         = useState<DetectState>({ status: "idle" });
  const [customModel, setCustomModel] = useState("");
  const detectUrlRef = useRef("");

  // Auto-detect when provider switches to Ollama or base URL changes
  useEffect(() => {
    if (!isOllama) { setDetect({ status: "idle" }); return; }

    const url = effectiveBaseUrl;
    if (detectUrlRef.current === url && detect.status === "ok") return;
    detectUrlRef.current = url;

    setDetect({ status: "loading" });
    detectOllamaModels(url)
      .then(models => setDetect({ status: "ok", models }))
      .catch(err   => setDetect({ status: "error", message: String(err.message ?? err) }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOllama, effectiveBaseUrl]);

  // Build the model list for the selector
  const ollamaOptions: { value: string; label: string }[] =
    detect.status === "ok" && detect.models.length > 0
      ? detect.models.map(m => ({ value: m, label: m }))
      : staticModels.map(m => ({ value: m.id, label: m.label }));

  const modelInList =
    isOllama
      ? ollamaOptions.some(o => o.value === currentModel)
      : staticModels.some(m => m.id === currentModel);

  const modelOptions = [
    ...(!modelInList && currentModel ? [{ value: currentModel, label: currentModel }] : []),
    ...(isOllama ? ollamaOptions : staticModels.map(m => ({ value: m.id, label: m.label }))),
  ];

  // ── Handlers ─────────────────────────────────────────────────────────────

  function handleProviderChange(newId: string) {
    const first = providerById(newId)?.models[0]?.id ?? "";
    onChange("provider.name",  newId);
    onChange("provider.model", first);
    if (newId !== "ollama") onChange("provider.base_url", "");
  }

  function handleAddCustomModel() {
    const m = customModel.trim();
    if (!m) return;
    onChange("provider.model", m);
    setCustomModel("");
  }

  function handleRefreshOllama() {
    detectUrlRef.current = "";
    setDetect({ status: "loading" });
    detectOllamaModels(effectiveBaseUrl)
      .then(models => setDetect({ status: "ok", models }))
      .catch(err   => setDetect({ status: "error", message: String(err.message ?? err) }));
  }

  function handleSave() {
    const updates: Record<string, string | number> = {
      "provider.name":            providerName,
      "provider.model":           currentModel,
      "provider.base_url":        isOllama ? effectiveBaseUrl : "",
      "provider.temperature":     Number(preferences["provider.temperature"]     ?? 0.7),
      "provider.max_tokens":      Number(preferences["provider.max_tokens"]      ?? 500),
      "identity.language":        String(preferences["identity.language"]        ?? "en"),
      "conversation.max_history": Number(preferences["conversation.max_history"] ?? 20),
    };
    onSave(updates);
  }

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div className="settings-section">
      {/* Provider */}
      <div className="settings-group">
        <label className="settings-label">Proveedor</label>
        <SelectField
          value={providerName}
          options={PROVIDER_OPTIONS}
          onChange={handleProviderChange}
        />
      </div>

      {/* Ollama-specific fields */}
      {isOllama && (
        <>
          <div className="general-ollama-banner">
            <span className="general-ollama-banner-icon">⚠</span>
            <span>
              Ollama debe estar ejecutándose localmente antes de usar este proveedor.
              Inicia Ollama con <code>ollama serve</code> o abre la app de escritorio.
            </span>
          </div>

          <div className="settings-group">
            <label className="settings-label">
              URL del servidor Ollama
              <span className="settings-hint">(por defecto: {DEFAULT_OLLAMA_URL})</span>
            </label>
            <div className="general-ollama-url-row">
              <input
                className="settings-input"
                value={baseUrl || DEFAULT_OLLAMA_URL}
                onChange={e => onChange("provider.base_url", e.target.value)}
                placeholder={DEFAULT_OLLAMA_URL}
              />
              <button
                type="button"
                className="general-ollama-refresh-btn"
                onClick={handleRefreshOllama}
                title="Volver a detectar modelos"
              >
                {detect.status === "loading" ? "…" : "↻"}
              </button>
            </div>
          </div>
        </>
      )}

      {/* Model */}
      <div className="settings-group">
        <label className="settings-label">
          Modelo
          {isOllama && detect.status === "loading" && (
            <span className="settings-hint">detectando…</span>
          )}
          {isOllama && detect.status === "ok" && (
            <span className="settings-hint">{detect.models.length} instalado{detect.models.length !== 1 ? "s" : ""}</span>
          )}
          {isOllama && detect.status === "error" && (
            <span className="settings-hint general-ollama-hint-warn">Ollama no detectado</span>
          )}
        </label>

        {isOllama && detect.status === "error" ? (
          // Fallback: free-text input when Ollama is not running
          <input
            className="settings-input"
            value={currentModel}
            onChange={e => onChange("provider.model", e.target.value)}
            placeholder="llama3.3, mistral, codellama…"
          />
        ) : (
          <SelectField
            value={currentModel}
            options={modelOptions}
            onChange={val => onChange("provider.model", val)}
          />
        )}

        {/* Add custom model when Ollama IS running (complement the selector) */}
        {isOllama && detect.status === "ok" && (
          <div className="general-ollama-custom-row">
            <input
              className="settings-input"
              value={customModel}
              onChange={e => setCustomModel(e.target.value)}
              placeholder="Añadir modelo personalizado…"
              onKeyDown={e => e.key === "Enter" && handleAddCustomModel()}
            />
            <button
              type="button"
              className="general-ollama-refresh-btn"
              onClick={handleAddCustomModel}
              disabled={!customModel.trim()}
              title="Usar este modelo"
            >
              +
            </button>
          </div>
        )}
      </div>

      {/* Temperature */}
      <div className="settings-group">
        <label className="settings-label">
          Temperatura
          <span className="settings-hint">(0.0 – 2.0)</span>
        </label>
        <input
          className="settings-input settings-input--sm"
          type="number"
          min={0} max={2} step={0.1}
          value={Number(preferences["provider.temperature"] ?? 0.7)}
          onChange={e => onChange("provider.temperature", parseFloat(e.target.value))}
        />
      </div>

      {/* Max tokens */}
      <div className="settings-group">
        <label className="settings-label">Máx. tokens respuesta</label>
        <input
          className="settings-input settings-input--sm"
          type="number"
          min={64} max={32768} step={64}
          value={Number(preferences["provider.max_tokens"] ?? 500)}
          onChange={e => onChange("provider.max_tokens", parseInt(e.target.value, 10))}
        />
      </div>

      {/* Language */}
      <div className="settings-group">
        <label className="settings-label">Idioma del agente</label>
        <SelectField
          value={String(preferences["identity.language"] ?? "en")}
          options={[
            { value: "en", label: "English" },
            { value: "es", label: "Español" },
            { value: "pt", label: "Português" },
            { value: "fr", label: "Français" },
            { value: "de", label: "Deutsch" },
          ]}
          onChange={val => onChange("identity.language", val)}
        />
      </div>

      {/* Max history */}
      <div className="settings-group">
        <label className="settings-label">Historial máx. (mensajes)</label>
        <input
          className="settings-input settings-input--sm"
          type="number"
          min={4} max={200} step={4}
          value={Number(preferences["conversation.max_history"] ?? 20)}
          onChange={e => onChange("conversation.max_history", parseInt(e.target.value, 10))}
        />
      </div>

      <button className="settings-save-btn" onClick={handleSave} disabled={saving}>
        {saving ? "Guardando…" : "Guardar cambios"}
      </button>
      <p className="settings-hint" style={{ marginTop: 8 }}>
        Los cambios aplican en la próxima sesión de chat.
      </p>
    </div>
  );
}
