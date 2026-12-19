/**
 * Per-chat run store. Every chat session gets its own WebSocket, step list, live-typing state and
 * approval state, so several chats can run at the same time and keep running while you look at another one.
 */
import { AgentStepUpdate, StreamingState, Attachment } from './services/api';

export interface Runtime {
  id: string;
  workspace: string;
  steps: AgentStepUpdate[];
  activeStep: AgentStepUpdate | null;
  streaming: StreamingState | null;
  isRunning: boolean;
  resolved: Record<string, string>;
  ws: WebSocket | null;
  // typewriter pacer
  target: { text: string; tools: StreamingState['tools'] };
  shown: number;
  queue: any[];
  timer: number | null;
}

export interface RunHooks {
  /** called after every real (non-stream) step has been applied */
  onStep: (step: AgentStepUpdate, rt: Runtime) => void;
}

export interface StartPayload {
  prompt: string;
  workspace_dir: string;
  model: string;
  attachments: Attachment[];
  approval_mode: 'ask' | 'auto';
}

export class RunStore {
  private runtimes = new Map<string, Runtime>();
  private listeners = new Set<() => void>();
  constructor(private hooks: RunHooks) {}

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
  private notify() {
    this.listeners.forEach((l) => l());
  }

  get(id: string | null | undefined): Runtime | undefined {
    return id ? this.runtimes.get(id) : undefined;
  }
  has(id: string) {
    return this.runtimes.has(id);
  }
  runningIds(): Set<string> {
    const s = new Set<string>();
    this.runtimes.forEach((r) => r.isRunning && s.add(r.id));
    return s;
  }
  /** is another chat currently running in the same project folder? */
  otherRunningIn(workspace: string, exceptId: string): boolean {
    let found = false;
    this.runtimes.forEach((r) => {
      if (r.id !== exceptId && r.isRunning && r.workspace.toLowerCase() === workspace.toLowerCase()) found = true;
    });
    return found;
  }

  ensure(id: string, workspace: string, steps: AgentStepUpdate[] = []): Runtime {
    let rt = this.runtimes.get(id);
    if (!rt) {
      rt = {
        id, workspace, steps, activeStep: steps.length ? steps[steps.length - 1] : null,
        streaming: null, isRunning: false, resolved: {}, ws: null,
        target: { text: '', tools: {} }, shown: 0, queue: [], timer: null
      };
      this.runtimes.set(id, rt);
      this.notify();
    }
    return rt;
  }

  setActiveStep(id: string, step: AgentStepUpdate | null) {
    const rt = this.runtimes.get(id);
    if (rt) {
      rt.activeStep = step;
      this.notify();
    }
  }

  remove(id: string) {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    this.clearTimer(rt);
    try { rt.ws?.close(); } catch { /* ignore */ }
    this.runtimes.delete(id);
    this.notify();
  }

  // ---- actions -------------------------------------------------------------------------------
  start(id: string, p: StartPayload) {
    const rt = this.ensure(id, p.workspace_dir);
    if (rt.isRunning) return;
    rt.workspace = p.workspace_dir;
    this.reset(rt);
    rt.isRunning = true;
    const userStep: AgentStepUpdate = {
      step_type: 'user',
      title: 'User Request',
      content: p.prompt + (p.attachments.length ? '\n\n📎 ' + p.attachments.map((a) => a.path).join(', ') : '')
    };
    rt.steps = [...rt.steps, userStep];
    rt.activeStep = userStep;
    this.notify();

    const payload = JSON.stringify({ ...p, session_id: id });
    const open = (socket: WebSocket) => socket.send(payload);
    if (rt.ws && rt.ws.readyState === WebSocket.OPEN) {
      open(rt.ws);
      return;
    }
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(`${proto}//${window.location.host}/ws/agent`);
    rt.ws = socket;
    socket.onopen = () => open(socket);
    socket.onmessage = (ev) => this.onMessage(rt, ev);
    socket.onclose = () => {
      if (rt.ws === socket) rt.ws = null;
      if (rt.isRunning) this.fail(rt, 'Connection to the server was lost. Press Continue to resume.');
    };
    socket.onerror = () => { /* onclose follows */ };
  }

  stop(id: string) {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    this.skipTyping(rt);
    if (rt.ws && rt.ws.readyState === WebSocket.OPEN) rt.ws.send(JSON.stringify({ action: 'stop' }));
  }

  approve(id: string, approvalId: string, decision: 'allow' | 'deny' | 'allow_session') {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    rt.resolved = { ...rt.resolved, [approvalId]: decision };
    if (rt.ws && rt.ws.readyState === WebSocket.OPEN) rt.ws.send(JSON.stringify({ action: 'approval', id: approvalId, decision }));
    this.notify();
  }

  // ---- message handling + typewriter pacing ---------------------------------------------------
  private onMessage(rt: Runtime, event: MessageEvent) {
    try {
      const data = JSON.parse(event.data);
      if (data.error) {
        this.flush(rt);
        this.fail(rt, data.error);
        return;
      }
      const step = data as AgentStepUpdate;

      if (step.step_type === 'stream') {
        if (rt.queue.length > 0) rt.queue.push(step);
        else {
          this.applyStream(rt, step);
          this.ensureTimer(rt);
        }
        return;
      }
      // errors and Stop must never lag behind the typewriter
      if (step.step_type === 'error' || step.title === 'Stopped') {
        const partial = step.title === 'Stopped' && rt.queue.length === 0 ? rt.target.text.trim() : '';
        this.flush(rt);
        if (partial) {
          this.applyStep(rt, { step_type: 'message', title: 'Assistant Response (interrupted)', content: partial + ' …[interrupted]' });
        }
        this.applyStep(rt, step);
        return;
      }
      if (this.revealing(rt) || rt.queue.length > 0) {
        rt.queue.push(step);
        this.ensureTimer(rt);
      } else {
        this.applyStep(rt, step);
      }
    } catch (e) {
      console.error('Error parsing WS message:', e);
    }
  }

  private fail(rt: Runtime, message: string) {
    rt.steps = [...rt.steps, { step_type: 'error', title: 'Error', content: message }];
    rt.isRunning = false;
    rt.streaming = null;
    this.clearTimer(rt);
    this.notify();
  }

  private applyStep(rt: Runtime, step: AgentStepUpdate) {
    // a non-stream step means the model call is finished: retire the live bubble
    rt.target = { text: '', tools: {} };
    rt.shown = 0;
    rt.streaming = null;

    if (step.step_type === 'user') {
      const last = rt.steps[rt.steps.length - 1];
      if (!(last && last.step_type === 'user' && last.content.trim() === step.content.trim())) {
        rt.steps = [...rt.steps, step];
      }
      this.notify();
      return;
    }
    rt.steps = [...rt.steps, step];
    if (step.step_type !== 'approval') rt.activeStep = step;
    if (step.step_type === 'complete' || step.step_type === 'error') rt.isRunning = false;
    this.notify();
    this.hooks.onStep(step, rt);
  }

  private applyStream(rt: Runtime, step: AgentStepUpdate) {
    if (step.tool_args?.reset) {
      rt.target = { text: '', tools: {} };
      rt.shown = 0;
    }
    rt.target.text += step.content || '';
    rt.target.tools = { ...rt.target.tools, ...(step.tool_args?.tools || {}) };
  }

  private revealing(rt: Runtime) {
    return rt.shown < rt.target.text.length;
  }

  // ~100 chars/s, speeding up only when a long reply has piled up
  private tick(rt: Runtime) {
    if (this.revealing(rt)) {
      const backlog = rt.target.text.length - rt.shown;
      rt.shown = Math.min(rt.target.text.length, rt.shown + Math.max(3, Math.ceil(backlog / 120)));
    }
    while (!this.revealing(rt) && rt.queue.length > 0) {
      const next = rt.queue.shift();
      if (next.step_type === 'stream') this.applyStream(rt, next);
      else this.applyStep(rt, next);
    }
    if (this.revealing(rt) || Object.keys(rt.target.tools).length > 0) {
      rt.streaming = { text: rt.target.text.slice(0, rt.shown), tools: rt.target.tools };
    }
    this.notify();
    if (!this.revealing(rt) && rt.queue.length === 0) this.clearTimer(rt);
  }

  private ensureTimer(rt: Runtime) {
    if (rt.timer === null) rt.timer = window.setInterval(() => this.tick(rt), 30);
  }
  private clearTimer(rt: Runtime) {
    if (rt.timer !== null) {
      window.clearInterval(rt.timer);
      rt.timer = null;
    }
  }

  /** apply everything immediately (Stop, errors, new request) */
  private flush(rt: Runtime) {
    const q = rt.queue;
    rt.queue = [];
    q.forEach((m) => (m.step_type === 'stream' ? this.applyStream(rt, m) : this.applyStep(rt, m)));
    rt.target = { text: '', tools: {} };
    rt.shown = 0;
    rt.streaming = null;
    this.clearTimer(rt);
  }
  private reset(rt: Runtime) {
    this.flush(rt);
  }

  /** Stop pressed while text is still being typed: show everything received so far right away */
  private skipTyping(rt: Runtime) {
    rt.shown = rt.target.text.length;
    while (rt.queue.length > 0) {
      const next = rt.queue.shift();
      if (next.step_type === 'stream') {
        this.applyStream(rt, next);
        rt.shown = rt.target.text.length;
      } else {
        this.applyStep(rt, next);
      }
    }
    if (rt.target.text || Object.keys(rt.target.tools).length > 0) {
      rt.streaming = { text: rt.target.text, tools: rt.target.tools };
    }
    this.notify();
  }
}
