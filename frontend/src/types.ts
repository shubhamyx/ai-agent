export interface User {
  id: string;
  email: string;
  role: "user" | "admin";
  is_active: boolean;
}

export interface AdminUser extends User {
  created_at: string;
  is_bootstrap_admin: boolean;
}

export interface AdminOverview {
  user_count: number;
  active_user_count: number;
  admin_count: number;
  server_groq_key_configured: boolean;
  ollama_available: boolean;
  ollama_models: string[];
}

export interface ReadinessStatus {
  status: "ready" | "not_ready";
  dependencies: Record<string, "ok" | "unavailable">;
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
}

export interface Conversation {
  id: string;
  title: string;
  created_at: string;
}

export interface Source {
  index: number;
  kind: "document" | "web";
  document_id?: string | null;
  filename?: string | null;
  page?: number | null;
  chunk_index?: number | null;
  score: number;
  snippet: string;
  url?: string | null;
  title?: string | null;
}

export interface Message {
  id: string;
  role: string;
  content: string;
  sources?: Source[] | null;
  created_at: string;
}

export interface ConversationDetail extends Conversation {
  messages: Message[];
}

export interface DocumentRecord {
  id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  status: "processing" | "ready" | "failed" | "deleting" | string;
  chunk_count: number;
  error: string | null;
  created_at: string;
}

export interface AgentTool {
  name: string;
  available: boolean;
  request_flag: string | null;
  reason: string | null;
}

export type ModelProvider = "groq" | "ollama";

export interface ModelSettings {
  provider: ModelProvider;
  model: string;
  api_key_configured: boolean;
  user_api_key_configured: boolean;
  ollama_available: boolean;
  ollama_models: string[];
}

export interface ModelSettingsUpdate {
  provider: ModelProvider;
  model: string;
  api_key?: string;
}

export interface AdminUserUpdate {
  role?: "user" | "admin";
  is_active?: boolean;
}

export interface ChatRequest {
  content: string;
  use_documents: boolean;
  use_agent: boolean;
  document_ids: string[] | null;
}
