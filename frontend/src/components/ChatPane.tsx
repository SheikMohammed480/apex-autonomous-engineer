import React, { useState, useRef, useEffect } from 'react';
import { AgentStepUpdate, StreamingState, Attachment, uploadAttachments } from '../services/api';
import { toast } from '../toast';
import { ActivityGroup, ActivityItem, describeTool } from './ActivityGroup';
import { ShieldCheck, ShieldAlert, TerminalSquare, Paperclip, X, FileText, FileImage, File as FileIcon, UploadCloud, Send, Square, Terminal, Code, CheckCircle, AlertCircle, Loader2, Sparkles, Clock, User, Bot } from 'lucide-react';

interface Props {
  steps: AgentStepUpdate[];
  streaming: StreamingState | null;
  isRunning: boolean;
  selectedModel?: string;
  onSelectModel?: (model: string) => void;
  availableModels?: string[];
  workspace: string;
  onSendMessage: (msg: string, attachments?: Attachment[]) => void;
  onStop?: () => void;
  approvalMode: 'ask' | 'auto';
  onApprovalModeChange: (m: 'ask' | 'auto') => void;
  resolvedApprovals: Record<string, string>;
  onApproval: (id: string, decision: 'allow' | 'deny' | 'allow_session') => void;
  onSelectResult: (step: AgentStepUpdate) => void;
}

export const ChatPane: React.FC<Props> = ({
  steps,
  streaming,
  isRunning,
  selectedModel = 'gemini-3.5-flash',
  onSelectModel,
  availableModels = [],
  workspace,
  onSendMessage,
  onStop,
  approvalMode,
  onApprovalModeChange,
  resolvedApprovals,
  onApproval,
  onSelectResult
}) => {
  const [input, setInput] = useState('');
  interface Pending { id: number; name: string; status: 'uploading' | 'done' | 'error'; meta?: Attachment; preview?: string }
  const [pending, setPending] = useState<Pending[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const idCounter = useRef(0);

  const addFiles = async (list: File[]) => {
    if (!workspace || list.length === 0) return;
    const batch = list.slice(0, 10).map((f) => ({
      id: ++idCounter.current,
      f,
      item: { id: idCounter.current, name: f.name, status: 'uploading' as const, preview: f.type.startsWith('image/') ? URL.createObjectURL(f) : undefined }
    }));
    setPending((p) => [...p, ...batch.map((b) => b.item)]);
    try {
      const r = await uploadAttachments(workspace, batch.map((b) => b.f));
      setPending((p) =>
        p.flatMap((x) => {
          const idx = batch.findIndex((b) => b.id === x.id);
          if (idx < 0) return [x];
          const meta = r.attachments.find((a) => a.name === batch[idx].f.name);
          return meta ? [{ ...x, status: 'done' as const, meta }] : [];
        })
      );
      r.errors.forEach((e) => toast(`${e.name}: ${e.error}`, 'error'));
    } catch (e: any) {
      setPending((p) => p.filter((x) => !batch.some((b) => b.id === x.id)));
      toast(e.message || 'Upload failed', 'error');
    }
  };

  const removePending = (id: number) => setPending((p) => p.filter((x) => x.id !== id));
  const ready = pending.filter((p) => p.status === 'done' && p.meta).map((p) => p.meta!) ;
  const uploading = pending.some((p) => p.status === 'uploading');
  const [elapsed, setElapsed] = useState(0);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const lastStep = steps.length ? steps[steps.length - 1] : null;

  // Extract latest token count reported by engine
  const latestUsageStep = [...steps].reverse().find((s) => s.tool_args && s.tool_args.tokens_used);
  const tokensUsed = latestUsageStep?.tool_args?.tokens_used;

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [steps]);

  // follow the live text without the jitter of smooth scrolling on every token
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'auto' });
  }, [streaming?.text.length, Object.keys(streaming?.tools || {}).length]);

  // Live timer while running
  useEffect(() => {
    let timer: any;
    if (isRunning) {
      setElapsed(0);
      timer = setInterval(() => setElapsed((prev) => prev + 1), 1000);
    } else {
      clearInterval(timer);
    }
    return () => clearInterval(timer);
  }, [isRunning]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if ((!input.trim() && ready.length === 0) || isRunning || uploading) return;
    onSendMessage(input.trim() || 'Please look at the attached file(s) and tell me what you find.', ready);
    setInput('');
    setPending([]);
  };

  const handleChipClick = (prompt: string) => {
    if (isRunning) return;
    onSendMessage(prompt);
  };

  const formatTime = (sec: number) => {
    const mins = Math.floor(sec / 60);
    const s = sec % 60;
    return `${mins.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}s`;
  };

  const suggestions = [
    {
      title: 'Kanban TaskFlow Board',
      icon: '🚀',
      desc: 'Drag-and-drop, priority tags, localStorage',
      prompt: 'Build a complete modern Kanban TaskFlow Board with drag-and-drop, category columns (Todo, In Progress, Done), priority badges, search filter, and localStorage.'
    },
    {
      title: 'Trading Terminal Simulator',
      icon: '📊',
      desc: 'Candlestick canvas chart, indicators, order book',
      prompt: 'Build a modern Cyberpunk Crypto & Stock Trading Simulator with live candlestick canvas chart, orderbook, technical indicators (RSI, SMA), and automated trading bot.'
    },
    {
      title: 'Scientific Calculator App',
      icon: '🧮',
      desc: 'Math engine, history panel, hotkeys',
      prompt: 'Build a full-featured dark glassmorphism scientific calculator with calculation history panel, trigonometric functions, square roots, and full keyboard bindings.'
    },
    {
      title: '2D Retro Arcade Canvas Game',
      icon: '🎮',
      desc: 'Space shooter, particles, wave progression',
      prompt: 'Build an interactive 2D Space Shooter arcade canvas game with keyboard controls (arrow keys to move, spacebar to shoot), particle explosions, enemy waves, and high score tracking.'
    }
  ];

  // Group consecutive tool work into collapsible "activity" blocks (like ChatGPT / Claude / DeepSeek)
  type Block =
    | { kind: 'step'; step: AgentStepUpdate; idx: number }
    | { kind: 'group'; items: ActivityItem[]; key: string; last: boolean };
  const blocks: Block[] = [];
  steps.forEach((step, idx) => {
    const t = step.step_type;
    const narration = t === 'thought' && step.title === 'Reasoning';
    const init = t === 'thought' && step.title === 'Task Initialized';
    if (init) return; // internal bookkeeping, not worth showing
    const isActivity = t === 'tool_call' || t === 'tool_result' || (t === 'thought' && !narration);
    if (!isActivity) {
      blocks.push({ kind: 'step', step, idx });
      return;
    }
    let g = blocks[blocks.length - 1];
    if (!g || g.kind !== 'group') {
      g = { kind: 'group', items: [], key: `g${idx}`, last: false };
      blocks.push(g);
    }
    if (t === 'tool_call') g.items.push({ call: step });
    else if (t === 'tool_result') {
      const open = [...g.items].reverse().find((it) => it.call && !it.result && it.call.tool_name === step.tool_name);
      if (open) open.result = step;
      else g.items.push({ result: step });
    } else g.items.push({ note: step });
  });
  const lastBlock = blocks[blocks.length - 1];
  if (lastBlock && lastBlock.kind === 'group') lastBlock.last = true;
  const showAnalysing =
    isRunning && !(streaming && (streaming.text || Object.keys(streaming.tools).length > 0)) &&
    !(lastBlock && lastBlock.kind === 'group') && !(lastBlock && lastBlock.kind === 'step' && lastBlock.step.step_type === 'approval');

  return (
    <div className="flex flex-col h-full">
      {/* Stream Header */}
      <div className="px-4 py-3 border-b border-line flex items-center justify-between">
        <div className="flex items-center gap-2 font-medium text-sm text-fg0">
          <Terminal className="w-4 h-4 text-purple-400" />
          <span>Apex Execution Stream</span>
          {tokensUsed && tokensUsed > 0 && (
            <span className="text-[10px] bg-purple-950/80 border border-purple-700/60 text-purple-300 px-2 py-0.5 rounded-full font-mono">
              🪙 {tokensUsed.toLocaleString()} tokens
            </span>
          )}
        </div>
        {isRunning && (
          <div className="flex items-center gap-2 text-xs text-purple-300 bg-purple-950/60 border border-purple-700/60 px-2.5 py-1 rounded-full font-mono shadow-sm animate-pulse">
            <Loader2 className="w-3 h-3 animate-spin text-purple-400" />
            <Clock className="w-3 h-3 text-purple-400" />
            <span>{formatTime(elapsed)}</span>
          </div>
        )}
      </div>

      {/* Quick Model Switcher Pills */}
      {onSelectModel && (
        <div className="px-3 py-1.5 bg-ink-1 border-b border-line flex items-center gap-1.5 overflow-x-auto text-[11px] scrollbar-none">
          <span className="text-fg4 shrink-0 font-medium text-[10px] uppercase tracking-wider">Model:</span>
          {[
            { id: 'gemini-3.5-flash', label: 'Gemini 3.5', badge: '1M TPM', icon: '✨' },
            { id: 'gemini-3.5-flash-lite', label: 'Flash-Lite', badge: 'Fast 1M', icon: '🚀' },
            { id: 'gemini-2.5-flash', label: 'Gemini 2.5', badge: '1M TPM', icon: '⭐' },
            { id: 'qwen/qwen3.8-27b', label: 'Groq 27B', badge: '8K TPM', icon: '⚡' },
            { id: 'qwen2.5-coder:7b', label: 'Local', badge: 'Unlimited', icon: '🖥️' }
          ].map((m) => {
            const isActive = selectedModel === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => onSelectModel(m.id)}
                className={`flex items-center gap-1 px-2 py-0.5 rounded-full shrink-0 font-mono text-[10px] transition border ${
                  isActive
                    ? 'bg-purple-900/80 border-purple-500 text-fg0 shadow-sm font-semibold'
                    : 'bg-ink-2 border-line text-fg3 hover:text-fg0 hover:border-gray-500'
                }`}
                title={`Switch model to ${m.id} (${m.badge})`}
              >
                <span>{m.icon}</span>
                <span>{m.label}</span>
                <span className={`text-[9px] px-1 rounded ${isActive ? 'bg-purple-950 text-purple-200' : 'bg-ink-1 text-fg4'}`}>
                  {m.badge}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Message & Step List */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {steps.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center text-fg4 text-xs px-2 py-4">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-indigo-500 via-purple-500 to-pink-500 flex items-center justify-center mb-3 shadow-lg shadow-purple-500/25">
              <Sparkles className="w-6 h-6 text-white" />
            </div>
            <p className="font-semibold text-fg0 text-sm mb-1">Apex Agent Ready</p>
            <p className="text-fg3 max-w-xs leading-relaxed mb-6">
              Autonomous software engineer powered by hybrid cloud & local models. Select a starter task or describe what you want to build.
            </p>

            {/* Quick Starter Chips */}
            <div className="w-full grid grid-cols-1 gap-2 text-left">
              {suggestions.map((s, i) => (
                <button
                  key={i}
                  onClick={() => handleChipClick(s.prompt)}
                  disabled={isRunning}
                  className="p-2.5 rounded-lg bg-ink-1 hover:bg-ink-4 border border-line hover:border-purple-500/60 transition group flex items-start gap-2.5 text-left disabled:opacity-50"
                >
                  <span className="text-base shrink-0 p-1 rounded bg-ink-2 border border-line">
                    {s.icon}
                  </span>
                  <div className="flex-1 min-w-0">
                    <span className="font-semibold text-fg1 group-hover:text-purple-300 transition text-xs block truncate">
                      {s.title}
                    </span>
                    <span className="text-[11px] text-fg4 block truncate">
                      {s.desc}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          blocks.map((block) => {
            if (block.kind === 'group') {
              return <ActivityGroup key={block.key} items={block.items} active={isRunning && block.last && !streaming?.text} onSelect={onSelectResult} />;
            }
            const step = block.step;
            const idx = block.idx;
            const isUser = step.step_type === 'user';
            const isMessage = step.step_type === 'message';
            const isTool = step.step_type === 'tool_call' || step.step_type === 'tool_result';
            const isComplete = step.step_type === 'complete';
            const isError = step.step_type === 'error';

            if (step.step_type === 'approval') {
              const a = step.tool_args || {};
              const decided = resolvedApprovals[a.approval_id];
              return (
                <div key={idx} className={`p-3.5 rounded-xl text-xs border fade-in ${a.outside ? 'border-rose-500/60 bg-rose-500/10' : 'border-amber-500/50 bg-amber-500/10'}`}>
                  <div className="flex items-center gap-2 mb-2 font-semibold text-fg0">
                    {a.outside ? <ShieldAlert className="w-4 h-4 text-rose-400" /> : <TerminalSquare className="w-4 h-4 text-amber-400" />}
                    <span>{decided ? 'Command review' : 'Allow the agent to run this command?'}</span>
                  </div>
                  <pre className="bg-ink-0 border border-line rounded-lg px-3 py-2 font-mono text-[11px] text-fg1 whitespace-pre-wrap break-all max-h-40 overflow-auto">{step.content}</pre>
                  {Array.isArray(a.reasons) && a.reasons.length > 0 && (
                    <ul className="mt-2 space-y-0.5 text-[11px] text-fg2 list-disc pl-4">
                      {a.reasons.map((r: string, i: number) => <li key={i}>{r}</li>)}
                    </ul>
                  )}
                  {decided ? (
                    <div className={`mt-2 text-[11px] font-medium ${decided === 'deny' ? 'text-rose-400' : 'text-emerald-400'}`}>
                      {decided === 'deny' ? '✕ Denied' : decided === 'allow_session' ? '✓ Allowed for this task' : '✓ Allowed once'}
                    </div>
                  ) : (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button onClick={() => onApproval(a.approval_id, 'allow')} className="grad-btn text-xs font-semibold px-3 py-1.5 rounded-lg">Allow once</button>
                      {!a.outside && (
                        <button onClick={() => onApproval(a.approval_id, 'allow_session')} className="text-xs font-medium px-3 py-1.5 rounded-lg bg-ink-4 border border-line text-fg1 hover:border-violet-500/60">
                          Allow for this task
                        </button>
                      )}
                      <button onClick={() => onApproval(a.approval_id, 'deny')} className="text-xs font-medium px-3 py-1.5 rounded-lg text-rose-400 hover:bg-rose-500/10 border border-rose-500/40">Deny</button>
                    </div>
                  )}
                </div>
              );
            }

            if (isUser) {
              return (
                <div
                  key={idx}
                  onClick={() => onSelectResult(step)}
                  className="p-3.5 rounded-xl text-xs cursor-pointer transition border border-purple-500/50 bg-purple-500/10 text-fg1 shadow-md shadow-purple-950/30 hover:border-purple-400"
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2">
                      <div className="w-5 h-5 rounded-full bg-gradient-to-r from-purple-500 to-indigo-500 flex items-center justify-center shadow-sm">
                        <User className="w-3 h-3 text-white" />
                      </div>
                      <span className="font-semibold text-purple-200 text-xs">You</span>
                    </div>
                    <span className="text-[10px] bg-purple-900/60 text-purple-300 border border-purple-700/50 px-2 py-0.5 rounded-full font-mono">
                      User Prompt
                    </span>
                  </div>
                  <div className="text-purple-100 font-sans text-xs whitespace-pre-wrap leading-relaxed select-text">
                    {step.content}
                  </div>
                </div>
              );
            }

            if (step.step_type === 'thought' && step.title === 'Reasoning') {
              return (
                <div key={idx} className="p-3.5 rounded-xl text-xs border border-emerald-800/50 bg-emerald-500/10 text-fg1 shadow-sm">
                  <div className="flex items-center gap-2 mb-2">
                    <div className="w-5 h-5 rounded-full bg-gradient-to-r from-emerald-500 to-teal-500 flex items-center justify-center shadow-sm">
                      <Bot className="w-3 h-3 text-white" />
                    </div>
                    <span className="font-semibold text-emerald-300 text-xs">Apex Agent</span>
                  </div>
                  <div className="text-fg1 font-sans text-xs whitespace-pre-wrap leading-relaxed select-text">{step.content}</div>
                </div>
              );
            }

            if (isMessage) {
              return (
                <div
                  key={idx}
                  onClick={() => onSelectResult(step)}
                  className="p-3.5 rounded-xl text-xs cursor-pointer transition border border-emerald-800/50 bg-emerald-500/10 text-fg1 shadow-sm hover:border-emerald-700/80"
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2">
                      <div className="w-5 h-5 rounded-full bg-gradient-to-r from-emerald-500 to-teal-500 flex items-center justify-center shadow-sm">
                        <Bot className="w-3 h-3 text-white" />
                      </div>
                      <span className="font-semibold text-emerald-300 text-xs">Apex Agent</span>
                    </div>
                    <span className="text-[10px] bg-emerald-950/80 text-emerald-400 border border-emerald-800/60 px-2 py-0.5 rounded-full font-mono">
                      Assistant Response
                    </span>
                  </div>
                  <div className="text-fg1 font-sans text-xs whitespace-pre-wrap leading-relaxed select-text">
                    {step.content}
                  </div>
                </div>
              );
            }

            if (isError) {
              const suggestedModels = step.tool_args?.suggested_models || [];
              const rawDetail = step.tool_args?.raw_detail;
              return (
                <div
                  key={idx}
                  onClick={() => onSelectResult(step)}
                  className="p-3.5 rounded-xl text-xs cursor-pointer transition border border-amber-500/50 bg-amber-500/10 text-fg1 shadow-md shadow-amber-950/30"
                >
                  <div className="flex items-center justify-between mb-2 pb-2 border-b border-amber-800/40">
                    <div className="flex items-center gap-2">
                      <div className="w-5 h-5 rounded-full bg-amber-500/20 border border-amber-500/60 flex items-center justify-center text-amber-400">
                        <AlertCircle className="w-3.5 h-3.5" />
                      </div>
                      <span className="font-semibold text-amber-200 text-xs">{step.title || 'Model Quota Notice'}</span>
                    </div>
                    <span className="text-[10px] bg-amber-950/80 text-amber-400 border border-amber-700/60 px-2 py-0.5 rounded-full font-mono">
                      Token Limit / Action
                    </span>
                  </div>

                  {/* Human-Friendly Message */}
                  <div className="text-fg1 font-sans text-xs whitespace-pre-wrap leading-relaxed select-text space-y-2">
                    {step.content}
                  </div>

                  {/* 1-Click Interactive Model Switcher */}
                  {suggestedModels.length > 0 && onSelectModel && (
                    <div className="mt-3 pt-2.5 border-t border-amber-800/40">
                      <div className="text-[11px] font-semibold text-amber-300 mb-2 flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                        <span>Switch Model with 1-Click to Continue:</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {suggestedModels.map((m: any, mIdx: number) => {
                          const isCurrent = selectedModel === m.name;
                          return (
                            <button
                              key={mIdx}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectModel(m.name);
                              }}
                              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition shadow-sm border ${
                                isCurrent
                                  ? 'bg-purple-600 text-white border-purple-400 shadow-purple-600/30'
                                  : 'bg-ink-2 hover:bg-ink-4 text-fg1 hover:text-fg0 border-line hover:border-purple-500/60'
                              }`}
                            >
                              <span>{m.label}</span>
                              {m.badge && (
                                <span className="text-[9px] bg-purple-950/90 text-purple-300 border border-purple-800/60 px-1 py-0.2 rounded font-mono">
                                  {m.badge}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Expandable Technical Details */}
                  {rawDetail && (
                    <details className="mt-2.5 text-[10px] text-fg4" onClick={(e) => e.stopPropagation()}>
                      <summary className="cursor-pointer hover:text-fg3 font-mono">View raw technical details</summary>
                      <pre className="mt-1 p-2 bg-ink-1 rounded border border-line overflow-x-auto text-[10px] font-mono text-rose-300/80 whitespace-pre-wrap">
                        {rawDetail}
                      </pre>
                    </details>
                  )}
                </div>
              );
            }

            return (
              <div
                key={idx}
                onClick={() => onSelectResult(step)}
                className={`p-3 rounded-lg text-xs cursor-pointer transition border ${
                  isComplete
                    ? 'bg-emerald-950/30 border-emerald-800/50 text-emerald-200 shadow-sm'
                    : isTool
                    ? 'bg-ink-1 border-line hover:border-purple-500/60 text-fg2'
                    : 'bg-ink-2 border-line text-fg2'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="font-semibold flex items-center gap-1.5">
                    {isComplete ? (
                      <CheckCircle className="w-3.5 h-3.5 text-emerald-400" />
                    ) : isTool ? (
                      <Code className="w-3.5 h-3.5 text-blue-400" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                    )}
                    {step.title || step.step_type.toUpperCase()}
                  </span>
                  {step.tool_name && (
                    <span className="text-[10px] bg-purple-950/60 border border-purple-800/40 text-purple-300 px-1.5 py-0.2 rounded font-mono">
                      {step.tool_name}
                    </span>
                  )}
                </div>
                <div className="text-fg3 font-mono text-[11px] whitespace-pre-wrap line-clamp-3">
                  {step.content}
                </div>
              </div>
            );
          })
        )}
        {showAnalysing && (
          <div className="flex items-center gap-2 px-3 py-2 text-xs text-fg3 fade-in">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-violet-300" />
            <span className="analysing-shimmer">Analysing…</span>
          </div>
        )}
        {isRunning && streaming && (streaming.text || Object.keys(streaming.tools).length > 0) && (
          <div className="p-3.5 rounded-xl text-xs border border-emerald-800/50 bg-emerald-500/10 text-fg1 shadow-sm">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <div className="w-5 h-5 rounded-full bg-gradient-to-r from-emerald-500 to-teal-500 flex items-center justify-center shadow-sm">
                  <Bot className="w-3 h-3 text-white" />
                </div>
                <span className="font-semibold text-emerald-300 text-xs">Apex Agent</span>
              </div>
              <span className="text-[10px] bg-emerald-950/80 text-emerald-400 border border-emerald-800/60 px-2 py-0.5 rounded-full font-mono">
                Assistant Response
              </span>
            </div>
            {streaming.text && (
              <div className="text-fg1 font-sans text-xs whitespace-pre-wrap leading-relaxed select-text">
                {streaming.text}
                <span className="inline-block w-[2px] h-3.5 align-[-2px] ml-0.5 bg-emerald-400 animate-pulse" />
              </div>
            )}
            {Object.entries(streaming.tools).map(([i, t]) => {
              const d = describeTool(t.name, { path: t.path, command: t.command });
              const Icon = d.icon;
              return (
                <div key={i} className="mt-2 flex items-center gap-2 bg-ink-0/60 border border-line rounded-lg px-2.5 py-1.5 text-[11px]">
                  <Loader2 className="w-3 h-3 animate-spin text-violet-300 shrink-0" />
                  <Icon className="w-3.5 h-3.5 text-violet-300 shrink-0" />
                  <span className="text-fg2 truncate">{d.text}…</span>
                  <span className="ml-auto text-fg4 shrink-0 font-mono">{t.chars > 1024 ? `${(t.chars / 1024).toFixed(1)} KB` : `${t.chars} B`}</span>
                </div>
              );
            })}
          </div>
        )}
        {!isRunning && lastStep && (
          (lastStep.step_type === 'complete' && lastStep.title === 'Stopped') ||
          lastStep.step_type === 'error' ||
          (lastStep.step_type === 'message' && (lastStep.title || '').includes('Max Iterations'))
        ) && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs fade-in">
            <span className="text-fg1">
              {lastStep.step_type === 'error' ? 'The task ended with an error.' : lastStep.step_type === 'message' ? 'The step limit was reached.' : 'You stopped the task.'}
            </span>
            <button
              onClick={() => onSendMessage('Continue from exactly where you stopped. Do not start over or redo finished steps.')}
              className="grad-btn font-semibold px-3 py-1 rounded-lg"
            >
              Continue
            </button>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Input Form */}
      <form
        onSubmit={handleSubmit}
        className="p-3 border-t border-line relative"
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
        onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles(Array.from(e.dataTransfer.files)); }}
      >
        {dragging && (
          <div className="absolute inset-1 z-10 rounded-xl border-2 border-dashed border-violet-400 bg-violet-500/15 backdrop-blur-sm flex flex-col items-center justify-center text-violet-100 text-xs font-medium fade-in">
            <UploadCloud className="w-6 h-6 mb-1" />
            Drop files to attach
          </div>
        )}

        <div className="rounded-2xl border border-line bg-ink-1/70 focus-within:border-violet-500/70 transition">
          {pending.length > 0 && (
            <div className="flex flex-wrap gap-2 px-3 pt-3">
              {pending.map((p) => (
                <div key={p.id} className="group flex items-center gap-2 bg-ink-2 border border-line rounded-xl pl-1.5 pr-1 py-1 max-w-[190px]">
                  {p.preview ? (
                    <img src={p.preview} alt="" className="w-7 h-7 rounded-lg object-cover" />
                  ) : (
                    <div className="w-7 h-7 rounded-lg bg-violet-500/15 text-violet-300 flex items-center justify-center">
                      {p.meta?.kind === 'text' || p.meta?.kind === 'pdf' || p.meta?.kind === 'docx' ? <FileText className="w-3.5 h-3.5" /> : <FileIcon className="w-3.5 h-3.5" />}
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="text-[11px] text-fg1 truncate">{p.name}</div>
                    <div className="text-[9px] text-fg4">{p.status === 'uploading' ? 'uploading…' : p.meta ? `${(p.meta.size / 1024).toFixed(p.meta.size > 10240 ? 0 : 1)} KB` : ''}</div>
                  </div>
                  {p.status === 'uploading' ? <Loader2 className="w-3 h-3 animate-spin text-fg3 mx-1" /> : (
                    <button type="button" onClick={() => removePending(p.id)} className="text-fg4 hover:text-fg0 p-1" title="Remove">
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          <textarea
            value={input}
            rows={1}
            onChange={(e) => {
              setInput(e.target.value);
              e.target.style.height = 'auto';
              e.target.style.height = Math.min(e.target.scrollHeight, 160) + 'px';
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit(e as unknown as React.FormEvent);
              }
            }}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files);
              if (files.length) {
                e.preventDefault();
                addFiles(files.map((f, i) => (f.name === 'image.png' ? new File([f], `pasted-${Date.now()}-${i}.png`, { type: f.type }) : f)));
              }
            }}
            disabled={isRunning}
            placeholder={isRunning ? 'Apex Agent is executing...' : 'Describe what to build or fix… (attach files with 📎, drop or paste)'}
            className="w-full bg-transparent px-3.5 pt-3 pb-1 text-xs text-fg0 placeholder-fg4 focus:outline-none !shadow-none resize-none font-sans"
          />

          <div className="flex items-center justify-between px-2 pb-2">
            <div className="flex items-center gap-1">
              <input ref={fileInput} type="file" multiple hidden onChange={(e) => { addFiles(Array.from(e.target.files || [])); e.target.value = ''; }} />
              <button
                type="button"
                onClick={() => fileInput.current?.click()}
                disabled={isRunning}
                className="p-1.5 rounded-lg text-fg3 hover:text-fg0 hover:bg-white/[0.06] disabled:opacity-40"
                title="Attach files — images, PDFs, Word, code, CSV, text (up to 25 MB each)"
              >
                <Paperclip className="w-4 h-4" />
              </button>
              <span className="text-[10px] text-fg4 hidden sm:inline">Enter to send · Shift+Enter for new line</span>
            </div>
            {isRunning && onStop ? (
              <button type="button" onClick={onStop} className="bg-rose-600 hover:bg-rose-500 text-white font-medium px-3 py-1.5 rounded-xl flex items-center gap-1.5" title="Stop the agent">
                <Square className="w-3.5 h-3.5 fill-current" />
                <span className="text-xs font-semibold">Stop</span>
              </button>
            ) : (
              <button
                type="submit"
                disabled={isRunning || uploading || (!input.trim() && ready.length === 0)}
                className="grad-btn hover:brightness-110 text-white font-medium px-3.5 py-1.5 rounded-xl transition disabled:opacity-40 flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                <span className="text-xs font-semibold">Run</span>
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
};
