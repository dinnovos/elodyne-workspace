import { useEffect, useState, useCallback } from "react";
import type { WidgetProps } from "../../canvas/registry/types";
import { apiGet, apiPut } from "../../lib/api/client";
import "./SettingsWidget.css";

// Only local providers are supported; add new kinds here when the backend adds them
// (see EmbeddingProviderKind in crates/elodyne-memory/src/embedding.rs).
const PROVIDERS = ["none", "ollama"] as const;
type Provider = (typeof PROVIDERS)[number];

interface SettingsResponse {
  embedding_provider: Provider;
  embedding_model: string;
  ollama_base_url: string;
  active_fingerprint: string | null;
  active_dimension: number | null;
  semantic_search_active: boolean;
}

const DEFAULT_OLLAMA_MODEL = "nomic-embed-text";
const DEFAULT_OLLAMA_URL = "http://localhost:11434";
const SAVED_BADGE_MS = 2500;

function isProvider(value: string): value is Provider {
  return (PROVIDERS as readonly string[]).includes(value);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function SettingsWidget(_props: WidgetProps) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const [provider, setProvider] = useState<Provider>("none");
  const [model, setModel] = useState("");
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState("");
  const [semanticActive, setSemanticActive] = useState(false);
  const [activeFingerprint, setActiveFingerprint] = useState<string | null>(null);
  const [activeDimension, setActiveDimension] = useState<number | null>(null);

  const applyResponse = useCallback((data: SettingsResponse) => {
    setProvider(isProvider(data.embedding_provider) ? data.embedding_provider : "none");
    setModel(data.embedding_model);
    setOllamaBaseUrl(data.ollama_base_url);
    setSemanticActive(data.semantic_search_active);
    setActiveFingerprint(data.active_fingerprint);
    setActiveDimension(data.active_dimension);
  }, []);

  const reload = useCallback(
    () => apiGet<SettingsResponse>("/api/v1/settings").then(applyResponse),
    [applyResponse],
  );

  useEffect(() => {
    let cancelled = false;
    apiGet<SettingsResponse>("/api/v1/settings")
      .then(data => { if (!cancelled) applyResponse(data); })
      .catch(err => { if (!cancelled) setError(errorMessage(err)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [applyResponse]);

  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), SAVED_BADGE_MS);
    return () => clearTimeout(timer);
  }, [saved]);

  const handleProviderChange = (next: Provider) => {
    setProvider(next);
    if (next === "ollama" && !model.trim()) setModel(DEFAULT_OLLAMA_MODEL);
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setSaved(false);
    const body: Record<string, string> = { embedding_provider: provider };
    if (provider === "ollama") {
      if (model.trim()) body.embedding_model = model.trim();
      if (ollamaBaseUrl.trim()) body.ollama_base_url = ollamaBaseUrl.trim();
    }
    try {
      applyResponse(await apiPut<SettingsResponse>("/api/v1/settings", body));
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
      // Settings may have been saved even though activation failed — show the real state.
      reload().catch(() => undefined);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="settings-root settings-loading">Cargando…</div>;
  }

  return (
    <div className="settings-root">
      <div className="settings-header">
        <span className="settings-title">Ajustes</span>
      </div>
      <div className="settings-body">
        <section className="settings-section">
          <h3 className="settings-section-title">Búsqueda semántica</h3>
          <label className="settings-label" htmlFor="settings-provider">Proveedor de embeddings</label>
          <select
            id="settings-provider"
            className="settings-select"
            value={provider}
            onChange={e => { if (isProvider(e.target.value)) handleProviderChange(e.target.value); }}
          >
            <option value="none">Ninguno (solo búsqueda por texto)</option>
            <option value="ollama">Ollama (local)</option>
          </select>

          {provider === "ollama" && (
            <>
              <p className="settings-privacy-note">
                Los embeddings se generan en tu equipo con Ollama; ninguna nota sale de tu máquina.
                Necesitas Ollama en ejecución y el modelo descargado (<code>ollama pull {model.trim() || DEFAULT_OLLAMA_MODEL}</code>).
              </p>

              <label className="settings-label" htmlFor="settings-model">Modelo</label>
              <input
                id="settings-model"
                className="settings-input"
                value={model}
                onChange={e => setModel(e.target.value)}
                placeholder={DEFAULT_OLLAMA_MODEL}
              />

              <label className="settings-label" htmlFor="settings-ollama-url">URL base de Ollama (solo localhost)</label>
              <input
                id="settings-ollama-url"
                className="settings-input"
                value={ollamaBaseUrl}
                onChange={e => setOllamaBaseUrl(e.target.value)}
                placeholder={DEFAULT_OLLAMA_URL}
              />
            </>
          )}

          {provider !== "none" && (
            <div className="settings-active-info">
              {semanticActive && activeFingerprint
                ? `Activa: ${activeFingerprint} (${activeDimension} dim)`
                : "Inactiva — Ollama no respondió con este modelo. Revisa que esté en ejecución y vuelve a guardar."}
            </div>
          )}
        </section>

        {error && <div className="settings-status settings-status--error">{error}</div>}
        {saved && <div className="settings-status settings-status--ok">Guardado</div>}

        <button
          type="button"
          className="settings-save-btn"
          onClick={handleSave}
          disabled={saving}
        >
          {saving ? "Verificando…" : "Guardar"}
        </button>
      </div>
    </div>
  );
}
