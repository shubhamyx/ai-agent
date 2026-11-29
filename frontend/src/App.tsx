import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowUp,
  Bot,
  Check,
  ChevronDown,
  FileText,
  LogOut,
  Menu,
  MessageSquare,
  MoreHorizontal,
  Moon,
  Paperclip,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Settings2,
  Sparkles,
  Square,
  Sun,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import { API_BASE_URL, ApiError, api, setUnauthorizedHandler, streamMessage } from "./api/client";
import type {
  AgentTool,
  Conversation,
  ConversationDetail,
  DocumentRecord,
  Message,
  ModelSettings,
  Source,
  TokenResponse,
  User,
} from "./types";
import ProviderSettingsPage from "./features/settings/ProviderSettingsPage";
import AdminPage from "./features/admin/AdminPage";

type View = "chat" | "documents" | "settings" | "admin";
type Theme = "light" | "dark";
const ACCESS_TOKEN_STORAGE_KEY = "orbit-access-token";

function getStoredAccessToken(): string | null {
  try {
    return window.sessionStorage.getItem(ACCESS_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

function persistAccessToken(token: string | null) {
  try {
    if (token) {
      window.sessionStorage.setItem(ACCESS_TOKEN_STORAGE_KEY, token);
    } else {
      window.sessionStorage.removeItem(ACCESS_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Authentication still works for the current page when storage is unavailable.
  }
}

function getInitialTheme(): Theme {
  try {
    const savedTheme = window.localStorage.getItem("orbit-theme");
    if (savedTheme === "light" || savedTheme === "dark") return savedTheme;
  } catch {
    // Theme selection still works for the current session when storage is unavailable.
  }
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function isTokenResponse(value: User | TokenResponse): value is TokenResponse {
  return "access_token" in value;
}

function messageFromText(role: string, content: string): Message {
  return { id: crypto.randomUUID(), role, content, created_at: new Date().toISOString() };
}

function displayError(error: unknown) {
  if (error instanceof ApiError) return error.message;
  if (error instanceof TypeError) {
    const origin = typeof window === "undefined" ? "the frontend origin" : window.location.origin;
    return `Cannot reach the FastAPI API at ${API_BASE_URL}. Confirm the backend is running there and that backend/.env CORS_ALLOWED_ORIGINS includes "${origin}", then restart the backend.`;
  }
  return "Something went wrong. Check your connection and try again.";
}

function ThemeToggle({ theme, onToggle }: { theme: Theme; onToggle: () => void }) {
  const nextTheme = theme === "dark" ? "light" : "dark";
  return (
    <button
      className="theme-toggle"
      type="button"
      aria-label={`Switch to ${nextTheme} mode`}
      aria-pressed={theme === "dark"}
      title={`Switch to ${nextTheme} mode`}
      onClick={onToggle}
    >
      {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
    </button>
  );
}

function App() {
  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  const [token, setToken] = useState<string | null>(getStoredAccessToken);
  const [sessionLoading, setSessionLoading] = useState(() => token !== null);
  const [user, setUser] = useState<User | null>(null);
  const [view, setView] = useState<View>("chat");
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversation, setConversation] = useState<ConversationDetail | null>(null);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [tools, setTools] = useState<AgentTool[]>([]);
  const [modelSettings, setModelSettings] = useState<ModelSettings | null>(null);
  const [loadingModelSettings, setLoadingModelSettings] = useState(false);
  const [modelSettingsError, setModelSettingsError] = useState("");
  const [messageText, setMessageText] = useState("");
  const [authError, setAuthError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [useDocuments, setUseDocuments] = useState(false);
  const [selectedDocumentIds, setSelectedDocumentIds] = useState<string[]>([]);
  const [useAgent, setUseAgent] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [streamSources, setStreamSources] = useState<Source[]>([]);
  const [uploading, setUploading] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [conversationOffset, setConversationOffset] = useState(0);
  const [documentOffset, setDocumentOffset] = useState(0);
  const [loadingMoreConversations, setLoadingMoreConversations] = useState(false);
  const [loadingMoreDocuments, setLoadingMoreDocuments] = useState(false);
  const [hasMoreConversations, setHasMoreConversations] = useState(false);
  const [hasMoreDocuments, setHasMoreDocuments] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const readyDocuments = documents.filter((document) => document.status === "ready");

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem("orbit-theme", theme);
    } catch {
      // Theme selection remains active until the page is closed.
    }
  }, [theme]);

  const expireSession = useCallback(() => {
    abortRef.current?.abort();
    persistAccessToken(null);
    setToken(null);
    setSessionLoading(false);
    setUser(null);
    setConversation(null);
    setConversations([]);
    setDocuments([]);
    setSelectedDocumentIds([]);
    setUseDocuments(false);
    setModelSettings(null);
    setModelSettingsError("");
    setError("Your session expired. Please sign in again.");
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(expireSession);
    return () => setUnauthorizedHandler(() => {});
  }, [expireSession]);

  const loadConversations = useCallback(async (activeToken: string) => {
    const data = await api.conversations(activeToken);
    setConversations(data);
    setConversationOffset(data.length);
    setHasMoreConversations(data.length === 50);
    if (selectedConversationId && !data.some((item) => item.id === selectedConversationId)) {
      setSelectedConversationId(null);
      setConversation(null);
    }
  }, [selectedConversationId]);

  const loadDocuments = useCallback(async (activeToken: string) => {
    const data = await api.documents(activeToken);
    setDocuments(data);
    setDocumentOffset(data.length);
    setHasMoreDocuments(data.length === 50);
  }, []);

  useEffect(() => {
    if (!token) return;
    let active = true;
    setLoadingModelSettings(true);
    api.modelSettings(token)
      .then((settings) => {
        if (active) {
          setModelSettings(settings);
          setModelSettingsError("");
        }
      })
      .catch((cause: unknown) => {
        if (active) {
          setModelSettingsError(displayError(cause));
          setError(displayError(cause));
        }
      })
      .finally(() => {
        if (active) setLoadingModelSettings(false);
      });
    const profileRequest = api.me(token).then((profile) => {
      if (!active) return;
      setUser(profile);
    });
    const workspaceRequest = Promise.all([
      api.conversations(token),
      api.documents(token),
      api.tools(token),
    ]).then(([chats, files, availableTools]) => {
      if (!active) return;
      setConversations(chats);
      setConversationOffset(chats.length);
      setHasMoreConversations(chats.length === 50);
      setDocuments(files);
      setDocumentOffset(files.length);
      setHasMoreDocuments(files.length === 50);
      setTools(availableTools);
    });
    Promise.all([profileRequest, workspaceRequest])
      .then(() => {
        if (!active) return;
        setError("");
      })
      .catch((cause: unknown) => {
        if (active) setError(displayError(cause));
      })
      .finally(() => {
        if (active) setSessionLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  useEffect(() => {
    if (!token || !selectedConversationId) {
      setConversation(null);
      return;
    }
    let active = true;
    api.conversation(token, selectedConversationId)
      .then((data) => {
        if (active) setConversation(data);
      })
      .catch((cause: unknown) => {
        if (active) setError(displayError(cause));
      });
    return () => {
      active = false;
    };
  }, [token, selectedConversationId]);

  useEffect(() => {
    if (!token || !documents.some((document) => document.status === "processing")) return;
    const timer = window.setInterval(() => {
      void loadDocuments(token).catch((cause: unknown) => setError(displayError(cause)));
    }, 4000);
    return () => window.clearInterval(timer);
  }, [token, documents, loadDocuments]);

  async function handleAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAuthBusy(true);
    setAuthError("");
    try {
      let accessToken: string;
      if (authMode === "register") {
        const registered = await api.register(authEmail.trim(), authPassword);
        accessToken = isTokenResponse(registered)
          ? registered.access_token
          : (await api.login(authEmail.trim(), authPassword)).access_token;
      } else {
        accessToken = (await api.login(authEmail.trim(), authPassword)).access_token;
      }
      persistAccessToken(accessToken);
      setSessionLoading(true);
      setToken(accessToken);
      setAuthPassword("");
    } catch (cause) {
      setAuthError(displayError(cause));
    } finally {
      setAuthBusy(false);
    }
  }

  async function signOut() {
    if (token) {
      try {
        await api.logout(token);
      } catch {
        // The client must discard its token even when the informational endpoint is unavailable.
      }
    }
    abortRef.current?.abort();
    persistAccessToken(null);
    setToken(null);
    setSessionLoading(false);
    setUser(null);
    setConversation(null);
    setSelectedConversationId(null);
    setConversations([]);
    setDocuments([]);
    setSelectedDocumentIds([]);
    setUseDocuments(false);
    setModelSettings(null);
    setModelSettingsError("");
    setMessageText("");
    setError("");
  }

  async function createConversation() {
    if (!token) return;
    setError("");
    try {
      const created = await api.createConversation(token);
      setConversations((current) => [created, ...current]);
      setSelectedConversationId(created.id);
      setConversation({ ...created, messages: [] });
      setView("chat");
      setSidebarOpen(false);
      setMessageText("");
    } catch (cause) {
      setError(displayError(cause));
    }
  }

  async function loadMoreConversations() {
    if (!token || loadingMoreConversations) return;
    setLoadingMoreConversations(true);
    try {
      const next = await api.conversations(token, conversationOffset);
      setConversations((current) => [...current, ...next]);
      setConversationOffset((current) => current + next.length);
      setHasMoreConversations(next.length === 50);
    } catch (cause) {
      setError(displayError(cause));
    } finally {
      setLoadingMoreConversations(false);
    }
  }

  async function loadMoreDocuments() {
    if (!token || loadingMoreDocuments) return;
    setLoadingMoreDocuments(true);
    try {
      const next = await api.documents(token, documentOffset);
      setDocuments((current) => [...current, ...next]);
      setDocumentOffset((current) => current + next.length);
      setHasMoreDocuments(next.length === 50);
    } catch (cause) {
      setError(displayError(cause));
    } finally {
      setLoadingMoreDocuments(false);
    }
  }

  async function renameConversation(id: string) {
    if (!token || !renameValue.trim()) return;
    try {
      const renamed = await api.renameConversation(token, id, renameValue.trim());
      setConversations((current) => current.map((item) => item.id === id ? renamed : item));
      setConversation((current) => current?.id === id ? { ...current, title: renamed.title } : current);
      setRenaming(null);
    } catch (cause) {
      setError(displayError(cause));
    }
  }

  async function deleteConversation(id: string) {
    if (!token || !window.confirm("Delete this conversation and all its messages?")) return;
    try {
      await api.deleteConversation(token, id);
      setConversations((current) => current.filter((item) => item.id !== id));
      if (selectedConversationId === id) {
        setSelectedConversationId(null);
        setConversation(null);
      }
    } catch (cause) {
      setError(displayError(cause));
    }
  }

  async function submitMessage(event?: FormEvent) {
    event?.preventDefault();
    const text = messageText.trim();
    if (!text || !token || busy) return;
    let targetId = selectedConversationId;
    setError("");
    setBusy(true);
    setStreamText("");
    setStreamSources([]);

    try {
      if (!targetId) {
        const created = await api.createConversation(token);
        targetId = created.id;
        setConversations((current) => [created, ...current]);
        setSelectedConversationId(created.id);
        setConversation({ ...created, messages: [] });
      }

      setMessageText("");
      const userMessage = messageFromText("user", text);
      setConversation((current) => current ? { ...current, messages: [...current.messages, userMessage] } : current);
      const payload = {
        content: text,
        use_documents: useDocuments,
        use_agent: useAgent,
        document_ids: selectedDocumentIds.length ? selectedDocumentIds : null,
      };

      if (useAgent) {
        const answer = await api.sendMessage(token, targetId, payload);
        setConversation((current) => current ? { ...current, messages: [...current.messages, answer] } : current);
      } else {
        const controller = new AbortController();
        abortRef.current = controller;
        const pending = messageFromText("assistant", "");
        setConversation((current) => current ? { ...current, messages: [...current.messages, pending] } : current);
        await streamMessage(token, targetId, payload, controller.signal, (name, data) => {
          if (name === "token" && typeof data.text === "string") {
            setStreamText((current) => current + data.text);
            setConversation((current) => {
              if (!current) return current;
              return {
                ...current,
                messages: current.messages.map((item) =>
                  item.id === pending.id ? { ...item, content: item.content + data.text } : item,
                ),
              };
            });
          } else if (name === "sources" && Array.isArray(data.sources)) {
            const sources = data.sources as Source[];
            setStreamSources(sources);
            setConversation((current) => current ? {
              ...current,
              messages: current.messages.map((item) => item.id === pending.id ? { ...item, sources } : item),
            } : current);
          } else if (name === "error") {
            setError(typeof data.detail === "string" ? data.detail : "The response could not be completed.");
          }
        });
      }
      await Promise.all([loadConversations(token), api.conversation(token, targetId).then(setConversation)]);
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === "AbortError")) setError(displayError(cause));
      if (targetId) {
        try {
          setConversation(await api.conversation(token, targetId));
          await loadConversations(token);
        } catch (refreshError) {
          if (!(refreshError instanceof DOMException && refreshError.name === "AbortError")) {
            setError(displayError(refreshError));
          }
        }
      }
    } finally {
      setBusy(false);
      setStreamText("");
      setStreamSources([]);
      abortRef.current = null;
    }
  }

  function cancelStream() {
    abortRef.current?.abort();
  }

  async function uploadFile(file?: File) {
    if (!token || !file) return;
    setUploading(true);
    setError("");
    try {
      const uploaded = await api.uploadDocument(token, file);
      setDocuments((current) => [uploaded, ...current]);
      setView("documents");
    } catch (cause) {
      setError(displayError(cause));
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function retryDocument(id: string) {
    if (!token) return;
    try {
      const updated = await api.retryDocument(token, id);
      setDocuments((current) => current.map((item) => item.id === id ? updated : item));
    } catch (cause) {
      setError(displayError(cause));
    }
  }

  async function deleteDocument(document: DocumentRecord) {
    if (!token || !window.confirm(`Delete "${document.filename}" and its indexed content?`)) return;
    try {
      await api.deleteDocument(token, document.id);
      setDocuments((current) => current.filter((item) => item.id !== document.id));
      setSelectedDocumentIds((current) => current.filter((id) => id !== document.id));
    } catch (cause) {
      setError(displayError(cause));
      await loadDocuments(token).catch(() => undefined);
    }
  }

  if (token && !user) {
    return (
      <main className="session-restore">
        <section className="auth-form">
          {sessionLoading ? (
            <p role="status">Restoring your workspace…</p>
          ) : (
            <>
              <h2>Couldn’t restore your workspace</h2>
              <p className="auth-subtitle" role="alert">{error || "Check your connection and try again."}</p>
              <button className="button button-primary auth-submit" type="button" onClick={() => window.location.reload()}>
                Try again
              </button>
              <button className="session-signout" type="button" onClick={() => void signOut()}>
                Sign in again
              </button>
            </>
          )}
        </section>
      </main>
    );
  }

  if (!token) {
    return (
      <main className="auth-page">
        <section className="auth-visual" aria-label="Welcome">
          <div className="auth-brand"><span className="brand-mark"><Sparkles size={17} /></span> orbit</div>
          <div className="auth-pitch">
            <p className="eyebrow">YOUR THINKING, IN GOOD COMPANY</p>
            <h1>A little more<br />clarity, every day.</h1>
            <p>Bring your ideas and documents together. Ask better questions and keep every conversation close.</p>
          </div>
          <div className="auth-quote">
            <span className="quote-stars">✳</span>
            <p>“A calmer space to think through the things that matter.”</p>
            <small>YOUR PERSONAL AI WORKSPACE</small>
          </div>
          <div className="auth-visual-footer">Private by design <span>·</span> Made for curious minds</div>
        </section>
        <section className="auth-panel">
          <div className="auth-topline">AI workspace <ThemeToggle theme={theme} onToggle={() => setTheme((current) => current === "dark" ? "light" : "dark")} /></div>
          <form className="auth-form" onSubmit={handleAuth}>
            <div className="auth-mobile-brand"><span className="brand-mark"><Sparkles size={17} /></span> orbit</div>
            <span className="auth-kicker">{authMode === "login" ? "WELCOME BACK" : "A FRESH START"}</span>
            <h2>{authMode === "login" ? "Sign in to your space" : "Create your account"}</h2>
            <p className="auth-subtitle">
              {authMode === "login" ? "Your thoughts are right where you left them." : "A thoughtful place for your ideas and conversations."}
            </p>
            <label htmlFor="email">Email address</label>
            <input id="email" type="email" autoComplete="email" placeholder="you@example.com" value={authEmail} onChange={(event) => setAuthEmail(event.target.value)} required />
            <div className="label-row"><label htmlFor="password">Password</label>{authMode === "login" && <span>At least 8 characters</span>}</div>
            <input id="password" type="password" autoComplete={authMode === "login" ? "current-password" : "new-password"} minLength={8} maxLength={72} placeholder="••••••••••" value={authPassword} onChange={(event) => setAuthPassword(event.target.value)} required />
            {(authError || error) && <p className="inline-error" role="alert">{authError || error}</p>}
            <button className="button button-primary auth-submit" type="submit" disabled={authBusy}>
              {authBusy ? <span className="spinner" /> : authMode === "login" ? "Continue to Orbit" : "Create account"}
              {!authBusy && <ArrowUp className="button-arrow" size={16} />}
            </button>
            <p className="auth-switch">
              {authMode === "login" ? "New to Orbit?" : "Already have an account?"}{" "}
              <button type="button" onClick={() => { setAuthMode(authMode === "login" ? "register" : "login"); setAuthError(""); }}>
                {authMode === "login" ? "Create an account" : "Sign in"}
              </button>
            </p>
            <p className="auth-privacy"><span>◈</span> Your conversations are private and secured.</p>
          </form>
          <div className="auth-panel-footer">© 2025 Orbit Workspace <span>·</span> A quiet corner of the internet</div>
        </section>
      </main>
    );
  }

  const messages = conversation?.messages ?? [];
  const isEmptyChat = messages.length === 0;
  return (
    <div className="app-shell">
      <aside className={`sidebar ${sidebarOpen ? "sidebar-open" : ""}`}>
        <div className="sidebar-brand">
          <span className="brand-mark"><Sparkles size={16} /></span><span>orbit</span>
          <button className="icon-button mobile-close" aria-label="Close sidebar" onClick={() => setSidebarOpen(false)}><X size={18} /></button>
        </div>
        <div className="workspace-label">WORKSPACE</div>
        <nav className="primary-nav" aria-label="Main navigation">
          <button className={view === "chat" ? "nav-item active" : "nav-item"} onClick={() => { setView("chat"); setSidebarOpen(false); }}>
            <MessageSquare size={17} /> Chat
          </button>
          <button className={view === "documents" ? "nav-item active" : "nav-item"} onClick={() => { setView("documents"); setSidebarOpen(false); }}>
            <FileText size={17} /> Documents
            {documents.some((item) => item.status === "processing") && <span className="nav-indicator" />}
          </button>
          <button className={view === "settings" ? "nav-item active" : "nav-item"} onClick={() => { setView("settings"); setSidebarOpen(false); }}>
            <Settings2 size={17} /> Model settings
          </button>
          {user?.role === "admin" && (
            <button className={view === "admin" ? "nav-item active" : "nav-item"} onClick={() => { setView("admin"); setSidebarOpen(false); }}>
              <ShieldCheck size={17} /> Admin panel
            </button>
          )}
        </nav>

        {view === "chat" && (
          <section className="conversation-nav" aria-label="Conversations">
            <div className="section-heading">
              <span>YOUR CHATS</span>
              <button className="icon-button small-icon" onClick={createConversation} aria-label="New conversation"><Plus size={16} /></button>
            </div>
            <button className="new-chat-button" onClick={createConversation}><Plus size={15} /> New conversation</button>
            <div className="chat-list">
              {conversations.map((item) => (
                <div key={item.id} className={`chat-list-row ${selectedConversationId === item.id ? "selected" : ""}`}>
                  {renaming === item.id ? (
                    <form className="rename-form" onSubmit={(event) => { event.preventDefault(); void renameConversation(item.id); }}>
                      <input autoFocus aria-label="Conversation name" value={renameValue} onChange={(event) => setRenameValue(event.target.value)} onKeyDown={(event) => event.key === "Escape" && setRenaming(null)} />
                      <button className="icon-button small-icon" type="submit" aria-label="Save name"><Check size={14} /></button>
                    </form>
                  ) : (
                    <>
                      <button className="chat-link" onClick={() => { setSelectedConversationId(item.id); setView("chat"); setSidebarOpen(false); }}>
                        <MessageSquare size={15} /><span>{item.title}</span>
                      </button>
                      <button className="icon-button chat-more" aria-label={`Options for ${item.title}`} onClick={() => { setSelectedConversationId(item.id); setMenuOpen(menuOpen ? false : true); }}>
                        <MoreHorizontal size={16} />
                      </button>
                      {menuOpen && selectedConversationId === item.id && (
                        <div className="chat-context-menu">
                          <button onClick={() => { setRenameValue(item.title); setRenaming(item.id); setMenuOpen(false); }}>Rename</button>
                          <button className="danger-text" onClick={() => { setMenuOpen(false); void deleteConversation(item.id); }}>Delete</button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              ))}
              {conversations.length === 0 && <p className="sidebar-empty">Your conversations will appear here.</p>}
            </div>
            {hasMoreConversations && (
              <button className="load-more-link" onClick={() => void loadMoreConversations()} disabled={loadingMoreConversations}>
                {loadingMoreConversations ? "Loading…" : "Load older chats"}
              </button>
            )}
          </section>
        )}

        <div className="sidebar-bottom">
          <div className="profile-card">
            <div className="avatar">{(user?.email[0] ?? "U").toUpperCase()}</div>
            <div className="profile-info"><strong>{user?.email.split("@")[0] ?? "Your account"}</strong><span>{user?.email}</span></div>
            <button className="icon-button logout-button" onClick={signOut} aria-label="Sign out"><LogOut size={16} /></button>
          </div>
        </div>
      </aside>

      {sidebarOpen && <button className="sidebar-scrim" aria-label="Close sidebar" onClick={() => setSidebarOpen(false)} />}
      <main className="main-panel">
        <header className="topbar">
          <button className="icon-button menu-button" aria-label="Open sidebar" onClick={() => setSidebarOpen(true)}><Menu size={19} /></button>
          <div className="breadcrumb"><span>Workspace</span><span className="crumb-slash">/</span><strong>{view === "chat" ? "Chat" : view === "documents" ? "Documents" : view === "settings" ? "Model settings" : "Admin panel"}</strong></div>
          <div className="topbar-right">
            {view === "chat" && modelSettings && <span className="model-indicator">{modelSettings.provider === "ollama" ? "Ollama" : "Groq"} · {modelSettings.model}</span>}
            <ThemeToggle theme={theme} onToggle={() => setTheme((current) => current === "dark" ? "light" : "dark")} />
            <button className="avatar top-avatar" aria-label="Account">{(user?.email[0] ?? "U").toUpperCase()}</button>
          </div>
        </header>

        {error && <div className="global-error" role="alert"><span>{error}</span><button aria-label="Dismiss error" onClick={() => setError("")}><X size={16} /></button></div>}

        {view === "documents" ? (
          <section className="documents-page">
            <div className="page-heading-row">
              <div><p className="eyebrow">YOUR KNOWLEDGE BASE</p><h1>Documents <span className="count-badge">{documents.length}</span></h1><p className="page-description">Give Orbit the context it needs to help you think things through.</p></div>
              <button className="button button-primary upload-button" onClick={() => fileInputRef.current?.click()} disabled={uploading}>
                {uploading ? <span className="spinner" /> : <Upload size={16} />} {uploading ? "Uploading…" : "Add documents"}
              </button>
              <input ref={fileInputRef} className="sr-only" aria-label="Upload a document" type="file" accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown" onChange={(event) => void uploadFile(event.target.files?.[0])} />
            </div>
            <div className="upload-hint"><FileText size={15} /> PDF, TXT or Markdown <span>·</span> up to 10 MB per file <span>·</span> Files are processed securely</div>
            {documents.length === 0 ? (
              <div className="empty-documents">
                <div className="empty-illustration"><FileText size={28} /></div>
                <h2>A little context goes a long way</h2>
                <p>Upload notes, reports, or reference material. Ask questions about your files right from a conversation.</p>
                <button className="button button-secondary" onClick={() => fileInputRef.current?.click()}><Upload size={15} /> Upload your first document</button>
              </div>
            ) : (
              <div className="document-table-wrap">
                <div className="table-caption"><span>{documents.length} {documents.length === 1 ? "document" : "documents"}</span><button className="icon-button" aria-label="Refresh documents" onClick={() => token && void loadDocuments(token)}><RefreshCw size={15} /></button></div>
                <div className="document-table" role="table" aria-label="Your documents">
                  <div className="document-row document-header" role="row"><span role="columnheader">DOCUMENT</span><span role="columnheader">STATUS</span><span role="columnheader">ADDED</span><span role="columnheader">SIZE</span><span role="columnheader" /></div>
                  {documents.map((document) => (
                    <div className="document-row" role="row" key={document.id}>
                      <div className="document-name" role="cell"><span className={`file-icon ${document.filename.toLowerCase().endsWith(".pdf") ? "pdf" : "text"}`}><FileText size={17} /></span><span><strong>{document.filename}</strong><small>{document.chunk_count} {document.chunk_count === 1 ? "section" : "sections"}</small></span></div>
                      <div role="cell"><span className={`document-status ${document.status}`}><i />{document.status === "processing" ? "Processing" : document.status === "ready" ? "Ready" : document.status === "failed" ? "Needs attention" : "Deleting"}</span>{document.error && <small className="document-error">{document.error}</small>}</div>
                      <span role="cell" className="muted-cell">{new Date(document.created_at).toLocaleDateString()}</span>
                      <span role="cell" className="muted-cell">{formatBytes(document.size_bytes)}</span>
                      <span role="cell" className="document-actions">
                        {document.status === "failed" && <button className="icon-button" aria-label={`Retry ${document.filename}`} onClick={() => void retryDocument(document.id)}><RefreshCw size={15} /></button>}
                        <button className="icon-button delete-icon" aria-label={`Delete ${document.filename}`} onClick={() => void deleteDocument(document)}><Trash2 size={15} /></button>
                      </span>
                    </div>
                  ))}
                </div>
                {hasMoreDocuments && <button className="load-more-documents" onClick={() => void loadMoreDocuments()} disabled={loadingMoreDocuments}>{loadingMoreDocuments ? "Loading…" : "Load more documents"} <ChevronDown size={15} /></button>}
              </div>
            )}
            <div className="privacy-note"><span>◈</span><div><strong>Your documents stay yours.</strong><p>Only you can access your uploads. Orbit uses them to answer your questions and never shares them with other users.</p></div></div>
            <div className="tool-availability">
              <div><Bot size={17} /><strong>Connected tools</strong><span>Tool availability</span></div>
              {tools.length ? tools.map((tool) => <span className={`tool-chip ${tool.available ? "available" : ""}`} key={tool.name}><i />{tool.name}{!tool.available && tool.reason ? <small title={tool.reason}>Unavailable</small> : null}</span>) : <span className="muted-cell">Sign in to check tool availability</span>}
            </div>
            <p className="tool-hint">Calculator availability is shown above. Document search needs “Use documents” in chat; web search depends on the server’s configuration.</p>
          </section>
        ) : view === "settings" ? (
          <ProviderSettingsPage
            token={token}
            settings={modelSettings}
            loading={loadingModelSettings}
            loadError={modelSettingsError}
            onSettingsChange={setModelSettings}
          />
        ) : view === "admin" && user?.role === "admin" ? (
          <AdminPage token={token} currentUserId={user.id} />
        ) : (
          <section className={`chat-workspace ${isEmptyChat ? "chat-empty" : ""}`}>
            <div className="chat-scroll-area">
              {isEmptyChat ? (
                <div className="welcome-panel">
                  <div className="welcome-mark"><Sparkles size={22} /></div>
                  <span className="eyebrow">A THOUGHTFUL SPACE TO BEGIN</span>
                  <h1>Good to see you{user?.email ? `, ${user.email.split("@")[0]}` : ""}.</h1>
                  <p>What would you like to work through today?</p>
                  <div className="suggestion-grid">
                    <button onClick={() => setMessageText("Help me untangle an idea I've been thinking about.")}><span className="suggestion-icon lavender"><Sparkles size={17} /></span><strong>Untangle an idea</strong><small>Think through a tricky problem</small><ArrowUp size={15} /></button>
                    <button onClick={() => { setView("documents"); }}><span className="suggestion-icon peach"><FileText size={17} /></span><strong>Explore my documents</strong><small>Find what matters in your files</small><ArrowUp size={15} /></button>
                    <button onClick={() => setMessageText("Help me make a clear, practical plan for my next steps.")}><span className="suggestion-icon mint"><Check size={17} /></span><strong>Make a gentle plan</strong><small>Turn a big goal into small steps</small><ArrowUp size={15} /></button>
                  </div>
                  <div className="welcome-footnote"><span className="online-dot" /> A little progress is still progress.</div>
                </div>
              ) : (
                <div className="message-list" aria-live="polite">
                  <div className="conversation-title"><span className="conversation-title-icon"><MessageSquare size={15} /></span><h1>{conversation?.title ?? "Conversation"}</h1><span className="conversation-date">{conversation?.created_at ? new Date(conversation.created_at).toLocaleDateString() : ""}</span></div>
                  {messages.map((message, index) => (
                    <article key={message.id} className={`message ${message.role === "user" ? "user-message" : "assistant-message"}`}>
                      {message.role === "assistant" && <div className="assistant-avatar"><Sparkles size={14} /></div>}
                      <div className="message-content">
                        {message.role === "user" ? <p>{message.content}</p> : <div className="markdown-body"><ReactMarkdown>{message.content || (busy && index === messages.length - 1 ? " " : "")}</ReactMarkdown></div>}
                        {message.sources?.length ? <Sources sources={message.sources} /> : null}
                        {message.role === "assistant" && message.content && <div className="message-meta"><span>Orbit</span><span>·</span><time>{new Date(message.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time></div>}
                      </div>
                    </article>
                  ))}
                  {busy && streamText === "" && !useAgent && <div className="thinking-state"><div className="assistant-avatar"><Sparkles size={14} /></div><span className="typing-indicator"><i /><i /><i /></span><span>Finding the right words…</span></div>}
                  {busy && useAgent && <div className="thinking-state"><div className="assistant-avatar"><Bot size={14} /></div><span className="typing-indicator"><i /><i /><i /></span><span>Thinking with your tools…</span></div>}
                  {streamSources.length > 0 && !messages.some((item) => item.sources?.length) && <Sources sources={streamSources} />}
                  <div ref={(node) => {
                    if (node && typeof node.scrollIntoView === "function") {
                      node.scrollIntoView({ behavior: "smooth", block: "end" });
                    }
                  }} />
                </div>
              )}
            </div>

            <div className="composer-wrap">
              {useAgent && <div className="agent-notice"><Bot size={14} /> Agent mode uses available tools and does not support streaming. <button onClick={() => setUseAgent(false)}>Turn off</button></div>}
              <form className="composer" onSubmit={(event) => void submitMessage(event)}>
                <textarea
                  aria-label="Message Orbit"
                  placeholder={selectedConversationId ? "Ask anything, or share what's on your mind…" : "Write a message to start a new conversation…"}
                  value={messageText}
                  onChange={(event) => setMessageText(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void submitMessage();
                    }
                  }}
                  rows={2}
                  disabled={busy}
                />
                <div className="composer-bottom">
                  <div className="composer-options">
                    <button
                      type="button"
                      className={`composer-option ${useDocuments ? "selected" : ""}`}
                      aria-pressed={useDocuments}
                      aria-expanded={useDocuments}
                      aria-controls={useDocuments ? "document-picker" : undefined}
                      disabled={busy}
                      onClick={() => setUseDocuments((value) => !value)}
                      title={readyDocuments.length ? "Search your ready documents" : "No ready documents yet"}
                    >
                      <Paperclip size={14} /> <span>Use documents</span>
                    </button>
                    <button type="button" className={`composer-option ${useAgent ? "selected" : ""}`} aria-pressed={useAgent} disabled={busy} onClick={() => setUseAgent((value) => !value)} title="Agent mode uses available tools and sends a non-streaming response"><Bot size={14} /> <span>Agent mode</span></button>
                  </div>
                  <div className="composer-actions">
                    <span className="keyboard-hint">Shift + Enter for a new line</span>
                    {busy && !useAgent ? <button className="send-button stop-button" type="button" onClick={cancelStream} aria-label="Stop response"><Square size={14} fill="currentColor" /></button> : busy ? <button className="send-button stop-button" type="button" aria-label="Agent response in progress" disabled><span className="spinner" /></button> : <button className="send-button" type="submit" aria-label="Send message" disabled={!messageText.trim()}><Send size={16} /></button>}
                  </div>
                </div>
                {useDocuments && (
                  <div className="document-picker" id="document-picker" role="group" aria-label="Documents to search">
                    <p>
                      {readyDocuments.length === 0
                        ? "No ready documents are available yet."
                        : selectedDocumentIds.length
                          ? `${selectedDocumentIds.length} selected. Leave all unchecked to search all ready documents.`
                          : `All ${readyDocuments.length} ready document${readyDocuments.length === 1 ? "" : "s"} will be searched, or choose specific files.`}
                    </p>
                    {readyDocuments.length ? (
                      <div className="document-picker-list">
                        {readyDocuments.map((document) => (
                          <label className="document-picker-item" key={document.id}>
                            <input
                              type="checkbox"
                              checked={selectedDocumentIds.includes(document.id)}
                              onChange={(event) => setSelectedDocumentIds((current) => (
                                event.target.checked
                                  ? [...current, document.id]
                                  : current.filter((id) => id !== document.id)
                              ))}
                            />
                            <span>{document.filename}</span>
                          </label>
                        ))}
                      </div>
                    ) : (
                      <button className="document-picker-open" type="button" onClick={() => setView("documents")}>
                        Open documents
                      </button>
                    )}
                  </div>
                )}
              </form>
              <p className="composer-disclaimer">Orbit can make mistakes. Check important information before you act.</p>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function Sources({ sources }: { sources: Source[] }) {
  if (sources.length === 0) return null;
  return (
    <div className="sources-block">
      <p className="sources-heading"><span /> Sources</p>
      <div className="sources-grid">
        {sources.map((source) => (
          <article className="source-card" key={`${source.kind}-${source.index}-${source.document_id ?? source.url ?? ""}`}>
            <span className={`source-number ${source.kind}`}>{source.index}</span>
            <div>
              {source.kind === "web" && source.url
                ? <a href={source.url} target="_blank" rel="noreferrer">{source.title || source.url}</a>
                : <strong>{source.filename || "Document source"}{source.page ? ` · page ${source.page}` : ""}</strong>}
              <p>{source.snippet}</p>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}

export default App;
