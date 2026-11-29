import { useEffect, useState, type FormEvent } from "react";
import { Check, Cloud, ExternalLink, LoaderCircle, RefreshCw, Server, ShieldCheck } from "lucide-react";
import { ApiError, api } from "../../api/client";
import type { ModelProvider, ModelSettings, ModelSettingsUpdate } from "../../types";

interface ProviderSettingsPageProps {
  token: string;
  settings: ModelSettings | null;
  loading: boolean;
  loadError: string;
  onSettingsChange: (settings: ModelSettings) => void;
}

function errorMessage(error: unknown) {
  return error instanceof ApiError
    ? error.message
    : "Could not update model settings. Check your connection and try again.";
}

export default function ProviderSettingsPage({
  token,
  settings,
  loading,
  loadError,
  onSettingsChange,
}: ProviderSettingsPageProps) {
  const [provider, setProvider] = useState<ModelProvider>("groq");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [removingKey, setRemovingKey] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!settings) return;
    setProvider(settings.provider);
    setModel(settings.model);
  }, [settings?.provider, settings?.model]);

  function chooseProvider(nextProvider: ModelProvider) {
    setProvider(nextProvider);
    setApiKey("");
    setFeedback("");
    setError("");
    if (nextProvider === settings?.provider) {
      setModel(settings.model);
    } else if (nextProvider === "ollama") {
      setModel(settings?.ollama_models[0] ?? "");
    } else {
      setModel("llama-3.3-70b-versatile");
    }
  }

  async function checkOllama() {
    setChecking(true);
    setFeedback("");
    setError("");
    try {
      const current = await api.modelSettings(token);
      onSettingsChange(current);
      setFeedback(current.ollama_available
        ? `Connected. ${current.ollama_models.length} installed ${current.ollama_models.length === 1 ? "model" : "models"} found.`
        : "Ollama is not reachable from the backend. Check that it is running on the backend host.");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setChecking(false);
    }
  }

  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!model.trim()) {
      setError(provider === "ollama" ? "Select an installed Ollama model first." : "Enter a Groq model name.");
      return;
    }
    const update: ModelSettingsUpdate = {
      provider,
      model: model.trim(),
      ...(provider === "groq" && apiKey.trim() ? { api_key: apiKey } : {}),
    };
    setSaving(true);
    setFeedback("");
    setError("");
    try {
      const saved = await api.updateModelSettings(token, update);
      onSettingsChange(saved);
      setApiKey("");
      setFeedback(`${provider === "ollama" ? "Ollama" : "Groq"} settings saved. New conversations will use this model.`);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  async function removeApiKey() {
    if (!settings?.user_api_key_configured || !window.confirm("Remove your saved Groq API key?")) return;
    setRemovingKey(true);
    setFeedback("");
    setError("");
    try {
      await api.removeGroqApiKey(token);
      const current = await api.modelSettings(token);
      onSettingsChange(current);
      setApiKey("");
      setFeedback("Your saved Groq API key was removed.");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setRemovingKey(false);
    }
  }

  const ollamaModelMissing = !!model && !!settings && !settings.ollama_models.includes(model);

  return (
    <section className="settings-page">
      <header className="settings-heading">
        <p className="eyebrow">PERSONALIZE YOUR WORKSPACE</p>
        <h1>Model settings</h1>
        <p>Choose where your conversations are processed and which model they use.</p>
      </header>

      <form className="settings-card" onSubmit={(event) => void saveSettings(event)}>
        <div className="settings-card-heading">
          <div>
            <h2>Choose a provider</h2>
            <p>Your selection is private to your account. Prompts go only to the provider you choose.</p>
          </div>
          {settings && (
            <span className="active-provider">
              Active: {settings.provider === "ollama" ? "Ollama" : "Groq"} · {settings.model}
            </span>
          )}
        </div>

        <div className="provider-options" role="group" aria-label="Model provider">
          <button
            type="button"
            className={`provider-choice ${provider === "ollama" ? "selected" : ""}`}
            aria-pressed={provider === "ollama"}
            disabled={loading || !settings || saving}
            onClick={() => chooseProvider("ollama")}
          >
            <Server size={17} />
            <span><strong>Ollama</strong><small>Local to the backend · no key</small></span>
            {provider === "ollama" && <Check size={16} />}
          </button>
          <button
            type="button"
            className={`provider-choice ${provider === "groq" ? "selected" : ""}`}
            aria-pressed={provider === "groq"}
            disabled={loading || !settings || saving}
            onClick={() => chooseProvider("groq")}
          >
            <Cloud size={17} />
            <span><strong>Groq</strong><small>Cloud provider · API key</small></span>
            {provider === "groq" && <Check size={16} />}
          </button>
        </div>

        {loading || !settings ? (
          <p className={loadError ? "settings-error" : "settings-loading"} role={loadError ? "alert" : "status"}>
            {loading ? "Loading model settings…" : loadError || "Model settings are unavailable."}
          </p>
        ) : provider === "ollama" ? (
          <div className="provider-form-section">
            <div className={`connection-status ${settings.ollama_available ? "connected" : "disconnected"}`} role="status">
              <span className="connection-dot" />
              <div>
                <strong>{settings.ollama_available ? "Ollama is reachable" : "Ollama is unavailable"}</strong>
                <p>{settings.ollama_available
                  ? `${settings.ollama_models.length} installed ${settings.ollama_models.length === 1 ? "model" : "models"} detected from the backend.`
                  : "The backend cannot reach its configured Ollama host."}</p>
              </div>
              <button className="button button-secondary connection-check" type="button" onClick={() => void checkOllama()} disabled={checking}>
                {checking ? <LoaderCircle size={14} className="spin-icon" /> : <RefreshCw size={14} />}
                {checking ? "Checking…" : "Check connection"}
              </button>
            </div>
            <label className="settings-label" htmlFor="ollama-model">Installed model</label>
            <select
              id="ollama-model"
              value={model}
              onChange={(event) => setModel(event.target.value)}
              disabled={!settings.ollama_models.length || loading || saving}
              required
            >
              {!settings.ollama_models.length && <option value="">No installed models detected</option>}
              {ollamaModelMissing && <option value={model}>{model} (not currently detected)</option>}
              {settings.ollama_models.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
            {ollamaModelMissing && <p className="field-note warning">This model is no longer detected. Choose an installed model before saving.</p>}
            <p className="field-note">“Local” means the machine or network where the backend runs, not the browser device.</p>
          </div>
        ) : (
          <div className="provider-form-section">
            <label className="settings-label" htmlFor="groq-model">Groq model</label>
            <input
              id="groq-model"
              value={model}
              onChange={(event) => setModel(event.target.value)}
              placeholder="llama-3.3-70b-versatile"
              maxLength={200}
              required
            />
            <label className="settings-label" htmlFor="groq-api-key">
              {settings.user_api_key_configured ? "Replace personal API key" : "Personal API key"}
            </label>
            <input
              id="groq-api-key"
              type="password"
              autoComplete="new-password"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={settings.user_api_key_configured ? "Enter a new key to replace the saved key" : "Enter your Groq API key"}
              maxLength={512}
            />
            <p className="field-note key-note">
              <ShieldCheck size={14} />
              {settings.user_api_key_configured
                ? "A personal key is saved. Its value is never returned or shown here."
                : settings.provider === "groq" && settings.api_key_configured
                  ? "Using the server-configured Groq key. You can optionally use your own."
                  : settings.provider === "groq" && !settings.api_key_configured
                    ? "No Groq key is configured. Add a personal key or configure a server-level key before using Groq."
                  : "Your key is sent to the backend for encrypted storage and is never shown again."}
            </p>
            {settings.user_api_key_configured && (
              <button className="remove-key-button" type="button" onClick={() => void removeApiKey()} disabled={removingKey}>
                {removingKey ? "Removing key…" : "Remove saved personal key"}
              </button>
            )}
          </div>
        )}

        {error && <p className="settings-error" role="alert">{error}</p>}
        {feedback && <p className="settings-feedback" role="status">{feedback}</p>}
        <footer className="settings-actions">
          <span>Changes apply to new conversations.</span>
          <button className="button button-primary settings-save" type="submit" disabled={loading || saving || !settings || !model.trim() || (provider === "ollama" && (!settings.ollama_available || !settings.ollama_models.includes(model)))}>
            {saving ? <LoaderCircle size={15} className="spin-icon" /> : null}
            {saving ? "Saving…" : "Save settings"}
          </button>
        </footer>
      </form>

      <section className="ollama-guide">
        <div>
          <p className="eyebrow">LOCAL MODEL SETUP</p>
          <h2>Run Ollama on your backend host</h2>
          <p>Install Ollama where the API can reach it, then download a model before selecting it above.</p>
        </div>
        <ol>
          <li>Install and start Ollama on the machine running the backend.</li>
          <li>Download a model, for example <code>ollama pull qwen3:8b</code>.</li>
          <li>If Ollama is on another host, set the backend’s <code>OLLAMA_BASE_URL</code> to a reachable address and restart the API.</li>
        </ol>
        <p className="provider-destination-note">
          Ollama sends prompts to the configured backend-host Ollama service. Groq sends prompts to Groq. Model speed and quality depend on the selected model and the backend host’s hardware.
        </p>
        <a href="https://github.com/10Sumedh01/ai-agent/blob/main/docs/OLLAMA_SETUP.md" target="_blank" rel="noreferrer">
          Read the full Ollama setup guide <ExternalLink size={14} />
        </a>
      </section>
    </section>
  );
}
