export interface HardwareProfile {
  os_name: string;
  cpu_name: string;
  cpu_cores: number;
  cpu_threads: number;
  total_ram_gb: number;
  gpu_name: string;
  vram_gb: number;
  has_cuda: boolean;
  has_apple_metal: boolean;
  recommended_tier: string;
  recommended_model: string;
  available_ollama_models: string[];
  selected_model: string;
  groq_configured?: boolean;
  gemini_configured?: boolean;
}

export interface AgentStepUpdate {
  id?: number;
  step_type: 'user' | 'thought' | 'tool_call' | 'tool_result' | 'message' | 'error' | 'complete' | 'approval' | 'stream';
  title?: string;
  content: string;
  tool_name?: string;
  tool_args?: Record<string, any>;
  tool_result?: string;
}

export interface Session {
  id: string;
  title: string;
  workspace_dir: string;
  model: string;
  created_at: string;
  updated_at: string;
  messages?: AgentStepUpdate[];
}

export interface FileTreeItem {
  name: string;
  path: string;
  abs_path?: string;
  type: 'file' | 'directory';
  size?: number;
  children?: FileTreeItem[];
}

export interface FileDetail {
  path: string;
  name: string;
  content: string;
  size: number;
  lines: number;
  extension: string;
}

export async function fetchFileContent(path: string, workspaceDir?: string): Promise<FileDetail> {
  const params = new URLSearchParams({ path });
  if (workspaceDir) {
    params.set('workspace_dir', workspaceDir);
  }
  const res = await fetch(`/api/workspace/file?${params.toString()}`);
  if (!res.ok) throw new Error('Failed to load file');
  return res.json();
}

export function getWorkspacePreviewUrl(workspacePath: string, subpath: string = 'index.html'): string {
  // Safe base64 encoding of workspace path
  const b64 = btoa(unescape(encodeURIComponent(workspacePath)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `/api/preview/${b64}/${subpath}`;
}

export async function fetchHardwareProfile(): Promise<HardwareProfile> {
  const res = await fetch('/api/hardware');
  if (!res.ok) throw new Error('Failed to fetch hardware profile');
  return res.json();
}

export async function fetchSessions(): Promise<Session[]> {
  const res = await fetch('/api/sessions');
  if (!res.ok) return [];
  return res.json();
}

export async function createSession(title: string, workspace_dir: string, model: string): Promise<Session> {
  const res = await fetch('/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, workspace_dir, model })
  });
  if (!res.ok) throw new Error('Failed to create session');
  return res.json();
}

export async function fetchSessionDetails(sessionId: string): Promise<Session> {
  const res = await fetch(`/api/sessions/${sessionId}`);
  if (!res.ok) throw new Error('Failed to fetch session details');
  return res.json();
}

export async function deleteSessionApi(sessionId: string): Promise<void> {
  await fetch(`/api/sessions/${sessionId}`, { method: 'DELETE' });
}

export async function fetchWorkspaceTree(path: string): Promise<FileTreeItem[]> {
  try {
    const res = await fetch(`/api/workspace/tree?path=${encodeURIComponent(path)}`);
    if (!res.ok) return [];
    const data = await res.json();
    return data.tree || [];
  } catch {
    return [];
  }
}

export async function ensureWorkspaceApi(path: string): Promise<any> {
  const res = await fetch('/api/workspace/ensure', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path })
  });
  return jsonOrThrow(res);
}

export async function fetchSettingsApi(): Promise<{
  groq_configured: boolean;
  groq_key_masked?: string;
  gemini_configured?: boolean;
  gemini_key_masked?: string;
}> {
  try {
    const res = await fetch('/api/settings');
    if (!res.ok) return { groq_configured: false, gemini_configured: false };
    return res.json();
  } catch {
    return { groq_configured: false, gemini_configured: false };
  }
}

export async function saveGroqKeyApi(apiKey: string): Promise<any> {
  const res = await fetch('/api/settings/groq-key', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: apiKey })
  });
  if (!res.ok) throw new Error('Failed to save Groq API key');
  return res.json();
}

export async function saveGeminiKeyApi(apiKey: string): Promise<any> {
  const res = await fetch('/api/settings/gemini-key', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: apiKey })
  });
  if (!res.ok) throw new Error('Failed to save Gemini API key');
  return res.json();
}

// ==================== Projects / Run / Download ====================

export interface DefaultWorkspaceInfo {
  path: string;
  hosted: boolean;
  platform: string;
  git_available: boolean;
  node_available: boolean;
}

export interface ProjectInfo {
  kind: 'node' | 'python' | 'static' | 'other' | 'empty';
  install: string | null;
  run: string | null;
  static: boolean;
  hint: string;
}

export interface RunProcess {
  id: string;
  workspace: string;
  command: string;
  running: boolean;
  port: number | null;
  exit_code: number | null;
  uptime: number;
  seq: number;
}

export interface BrowseResult {
  path: string;
  parent: string | null;
  dirs: { name: string; path: string; is_project: boolean }[];
  drives: string[];
  home: string;
}

async function jsonOrThrow(res: Response) {
  if (res.ok) return res.json();
  let msg = `Request failed (${res.status})`;
  try {
    const body = await res.json();
    if (body.detail) msg = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail);
  } catch {
    /* ignore */
  }
  throw new Error(msg);
}

const postJson = (url: string, body: unknown) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(jsonOrThrow);

export const fetchDefaultWorkspace = (): Promise<DefaultWorkspaceInfo> => fetch('/api/workspace/default').then(jsonOrThrow);
export const browseFolders = (path?: string): Promise<BrowseResult> =>
  fetch(`/api/workspace/browse${path ? `?path=${encodeURIComponent(path)}` : ''}`).then(jsonOrThrow);
export const detectProject = (path: string): Promise<ProjectInfo> =>
  fetch(`/api/projects/detect?path=${encodeURIComponent(path)}`).then(jsonOrThrow);
export const cloneProject = (url: string): Promise<{ path: string; name: string }> => postJson('/api/projects/clone', { url });
export const createProject = (name: string): Promise<{ path: string; name: string }> => postJson('/api/projects/new', { name });
export const uploadProjectZip = (file: File): Promise<{ path: string; name: string }> => {
  const fd = new FormData();
  fd.append('file', file);
  return fetch('/api/projects/upload', { method: 'POST', body: fd }).then(jsonOrThrow);
};
export const projectDownloadUrl = (path: string) => `/api/projects/download?path=${encodeURIComponent(path)}`;

export const startRun = (workspace_dir: string, command?: string, install = true): Promise<{ static: boolean; message?: string; process?: RunProcess; info: ProjectInfo }> =>
  postJson('/api/run/start', { workspace_dir, command: command || null, install });
export const stopRun = (workspace_dir: string, process_id?: string) => postJson('/api/run/stop', { workspace_dir, process_id });
export const fetchRunStatus = (workspace_dir: string): Promise<{ process: RunProcess | null }> =>
  fetch(`/api/run/status?workspace_dir=${encodeURIComponent(workspace_dir)}`).then(jsonOrThrow);
export const fetchRunLogs = (id: string, after: number): Promise<{ lines: string[]; seq: number; process: RunProcess }> =>
  fetch(`/api/run/${id}/logs?after=${after}`).then(jsonOrThrow);
export const runProxyUrl = (id: string) => `/api/run/${id}/proxy/`;

export const saveFileApi = (workspace_dir: string, path: string, content: string) =>
  fetch('/api/workspace/file', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspace_dir, path, content })
  }).then(jsonOrThrow);

// ==================== Checkpoints & Terminal ====================
export interface Checkpoint { id: string; label: string; kind: 'auto' | 'manual'; files: number; bytes: number; created: number }
export const fetchCheckpoints = (workspace_dir: string): Promise<{ checkpoints: Checkpoint[] }> =>
  fetch(`/api/checkpoints?workspace_dir=${encodeURIComponent(workspace_dir)}`).then(jsonOrThrow);
export const createCheckpoint = (workspace_dir: string, label: string): Promise<Checkpoint> =>
  postJson('/api/checkpoints', { workspace_dir, label });
export const restoreCheckpoint = (workspace_dir: string, id: string) =>
  postJson('/api/checkpoints/restore', { workspace_dir, id });
export const terminalExec = (workspace_dir: string, command: string): Promise<{ exit_code: number; output: string; success: boolean }> =>
  postJson('/api/terminal/exec', { workspace_dir, command });

// ==================== Chat attachments ====================
export interface Attachment { name: string; path: string; size: number; kind: 'image' | 'text' | 'pdf' | 'docx' | 'binary'; mime: string }
export const uploadAttachments = (workspace_dir: string, files: File[]): Promise<{ attachments: Attachment[]; errors: { name: string; error: string }[] }> => {
  const fd = new FormData();
  files.forEach((f) => fd.append('files', f));
  return fetch(`/api/attachments?workspace_dir=${encodeURIComponent(workspace_dir)}`, { method: 'POST', body: fd }).then(jsonOrThrow);
};

export interface StreamingState {
  text: string;
  tools: Record<string, { name: string; chars: number; path?: string; command?: string }>;
}
