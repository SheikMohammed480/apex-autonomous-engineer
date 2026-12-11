import React, { useState, useEffect } from 'react';
import {
  AgentStepUpdate,
  FileDetail,
  ProjectInfo,
  RunProcess,
  fetchFileContent,
  fetchRunLogs,
  saveFileApi,
  getWorkspacePreviewUrl,
  projectDownloadUrl,
  runProxyUrl
} from '../services/api';
import {
  FileCode,
  TerminalSquare,
  Copy,
  Check,
  Globe,
  RotateCw,
  ExternalLink,
  Code2,
  Monitor,
  Tablet,
  Smartphone,
  Eye,
  Play,
  Square,
  Download,
  ScrollText,
  Loader2,
  Bug,
  Pencil,
  Save,
  History
} from 'lucide-react';
import { HistoryPanel } from './HistoryPanel';
import { TerminalPanel } from './TerminalPanel';
import { toast } from '../toast';

interface Props {
  activeItem: AgentStepUpdate | null;
  selectedFilePath: string | null;
  activeWorkspace: string;
  process: RunProcess | null;
  projectInfo: ProjectInfo | null;
  runBusy: boolean;
  runError: string | null;
  onRun: (command?: string) => void;
  onStop: () => void;
  onAskAgent: (prompt: string) => void;
  agentBusy: boolean;
  onFileSaved: () => void;
}

export const WorkspaceViewer: React.FC<Props> = ({
  activeItem,
  selectedFilePath,
  activeWorkspace,
  process,
  projectInfo,
  runBusy,
  runError,
  onRun,
  onStop,
  onAskAgent,
  agentBusy,
  onFileSaved
}) => {
  const [activeTab, setActiveTab] = useState<'preview' | 'code' | 'inspector' | 'logs' | 'terminal' | 'history'>('preview');
  const [commandInput, setCommandInput] = useState('');
  const [logLines, setLogLines] = useState<string[]>([]);
  const logSeq = React.useRef(0);
  const logEnd = React.useRef<HTMLDivElement>(null);
  const isLive = !!(process && process.running);
  const [consoleErrors, setConsoleErrors] = useState<string[]>([]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);

  // Collect runtime errors reported by the previewed page
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.data && typeof e.data.apexConsole === 'string') {
        setConsoleErrors((prev) => (prev.includes(e.data.apexConsole) ? prev : [...prev, e.data.apexConsole].slice(-20)));
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  const hasLogError = logLines.some((l) => /Traceback \(most recent|\bError\b|ERR!|Exception|SyntaxError|ModuleNotFound|EADDRINUSE|failed to/i.test(l));
  const crashed = !!process && !process.running && process.exit_code !== null && process.exit_code !== 0;

  const debugWithAgent = () => {
    const parts: string[] = ['Please debug my project and fix the problem. Run it again to verify the fix.'];
    if (logLines.length) parts.push('Server output (last lines):\n```\n' + logLines.slice(-60).join('\n') + '\n```');
    if (consoleErrors.length) parts.push('Browser console errors from the preview:\n```\n' + consoleErrors.join('\n') + '\n```');
    onAskAgent(parts.join('\n\n'));
  };

  const saveEdit = async () => {
    if (!fileDetail) return;
    setSaving(true);
    try {
      await saveFileApi(activeWorkspace, fileDetail.path, draft);
      setFileDetail({ ...fileDetail, content: draft, lines: draft.split('\n').length, size: draft.length });
      setEditing(false);
      toast('Saved ' + fileDetail.name, 'success');
      setPreviewKey((k) => k + 1);
      setConsoleErrors([]);
      onFileSaved();
    } catch (e: any) {
      toast(e.message || 'Save failed', 'error');
    } finally {
      setSaving(false);
      setTimeout(() => setSaveMsg(null), 2500);
    }
  };
  const [fileDetail, setFileDetail] = useState<FileDetail | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [previewKey, setPreviewKey] = useState(0);
  const [viewportMode, setViewportMode] = useState<'desktop' | 'tablet' | 'mobile'>('desktop');

  // Load file content whenever selectedFilePath changes
  useEffect(() => {
    if (selectedFilePath) {
      setFileLoading(true);
      fetchFileContent(selectedFilePath, activeWorkspace)
        .then((data) => {
          setFileDetail(data);
          setActiveTab('code');
        })
        .catch((err) => {
          console.error('Failed to load file:', err);
          setFileDetail(null);
        })
        .finally(() => setFileLoading(false));
    }
  }, [selectedFilePath, activeWorkspace]);

  // Opening another project always starts on the live preview
  useEffect(() => {
    setActiveTab('preview');
    setFileDetail(null);
    setEditing(false);
    setConsoleErrors([]);
  }, [activeWorkspace]);

  // Stream logs of the running process
  useEffect(() => {
    setLogLines([]);
    logSeq.current = 0;
    if (!process) return;
    let cancelled = false;
    const tick = () => {
      fetchRunLogs(process.id, logSeq.current)
        .then((r) => {
          if (cancelled) return;
          if (r.lines.length) setLogLines((prev) => [...prev, ...r.lines].slice(-1500));
          logSeq.current = r.seq;
        })
        .catch(() => {});
    };
    tick();
    const t = setInterval(tick, 1200);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [process?.id]);

  useEffect(() => {
    if (activeTab === 'logs') logEnd.current?.scrollIntoView();
  }, [logLines, activeTab]);

  // Jump to the live preview the moment the app opens its port
  useEffect(() => {
    if (process?.running && process.port) {
      setActiveTab('preview');
      setPreviewKey((k) => k + 1);
    }
  }, [process?.id, process?.port]);

  // When a tool call step is clicked, automatically show inspector
  useEffect(() => {
    if (activeItem && !selectedFilePath) {
      setActiveTab('inspector');
    }
  }, [activeItem]);

  const handleCopy = () => {
    let text = '';
    if (activeTab === 'code' && fileDetail) {
      text = fileDetail.content;
    } else {
      text = activeItem?.tool_result || activeItem?.content || '';
    }
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // Determine smart preview folder
  const targetPreviewWorkspace = React.useMemo(() => {
    if (selectedFilePath) {
      const norm = selectedFilePath.replace(/\\/g, '/');
      const parts = norm.split('/');
      parts.pop();
      const folder = parts.join('/');
      if (folder && (folder.includes(':') || folder.startsWith('/'))) return folder;
      if (folder) return `${activeWorkspace.replace(/\\/g, '/')}/${folder}`;
    }
    return activeWorkspace;
  }, [selectedFilePath, activeWorkspace]);

  const previewUrl =
    process && process.running && process.port
      ? runProxyUrl(process.id)
      : getWorkspacePreviewUrl(targetPreviewWorkspace, 'index.html');

  // Viewport width styling
  const viewportWidthClass =
    viewportMode === 'mobile'
      ? 'max-w-[390px] border-x border-line shadow-2xl'
      : viewportMode === 'tablet'
      ? 'max-w-[768px] border-x border-line shadow-2xl'
      : 'w-full';

  return (
    <div className="flex flex-col h-full bg-ink-1">
      {/* Top Bar with Mode Tabs & Action Tools */}
      <div className="px-3 py-2 bg-ink-2/80 border-b border-line flex items-center justify-between gap-2 flex-wrap">
        {/* Navigation Tabs */}
        <div className="flex items-center gap-0.5 bg-ink-1 p-1 rounded-xl border border-line">
          {([
            ['preview', 'Preview', <Globe key="i" className="w-3.5 h-3.5" />],
            ['code', 'Code', <Code2 key="i" className="w-3.5 h-3.5" />],
            ['inspector', 'Steps', <Eye key="i" className="w-3.5 h-3.5" />],
            ['logs', 'Logs', <ScrollText key="i" className="w-3.5 h-3.5" />],
            ['terminal', 'Terminal', <TerminalSquare key="i" className="w-3.5 h-3.5" />],
            ['history', 'History', <History key="i" className="w-3.5 h-3.5" />]
          ] as [typeof activeTab, string, React.ReactNode][]).map(([id, label, icon]) => (
            <button
              key={id}
              onClick={() => setActiveTab(id)}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition ${
                activeTab === id ? 'grad-btn text-white' : 'text-fg3 hover:text-fg0 hover:bg-ink-4'
              }`}
            >
              {icon}
              <span>{label}</span>
              {id === 'logs' && isLive && <span className="w-1.5 h-1.5 rounded-full bg-emerald-300 animate-pulse" />}
              {id === 'code' && fileDetail && activeTab === 'code' && (
                <span className="text-[9px] bg-white/20 px-1 rounded uppercase font-mono">{fileDetail.extension}</span>
              )}
            </button>
          ))}
        </div>

        {/* Tab-Specific Action Controls */}
        <div className="flex items-center gap-2">
          {activeTab === 'preview' && (
            <>
              {/* Responsive Screen Sizers */}
              <div className="flex items-center bg-ink-1 border border-line rounded p-0.5 text-fg3">
                <button
                  onClick={() => setViewportMode('desktop')}
                  className={`p-1 rounded ${viewportMode === 'desktop' ? 'bg-ink-4 text-fg0' : 'hover:text-fg0'}`}
                  title="Desktop View"
                >
                  <Monitor className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => setViewportMode('tablet')}
                  className={`p-1 rounded ${viewportMode === 'tablet' ? 'bg-ink-4 text-fg0' : 'hover:text-fg0'}`}
                  title="Tablet View"
                >
                  <Tablet className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => setViewportMode('mobile')}
                  className={`p-1 rounded ${viewportMode === 'mobile' ? 'bg-ink-4 text-fg0' : 'hover:text-fg0'}`}
                  title="Mobile View"
                >
                  <Smartphone className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Reload Button */}
              <button
                onClick={() => {
                  setPreviewKey((k) => k + 1);
                  setConsoleErrors([]);
                }}
                className="text-fg3 hover:text-fg0 bg-ink-4 hover:bg-line border border-line rounded p-1.5 transition"
                title="Reload Live App"
              >
                <RotateCw className="w-3.5 h-3.5" />
              </button>

              {/* Open in Full Tab */}
              <a
                href={previewUrl}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1 text-xs text-purple-300 hover:text-fg0 bg-purple-950/60 hover:bg-purple-900/60 border border-purple-700/60 rounded px-2.5 py-1 transition font-medium"
                title="Open in Dedicated Tab"
              >
                <span>Open Full</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </>
          )}

          {activeTab === 'code' && fileDetail && (
            <div className="flex items-center gap-3 text-xs text-fg3">
              <span className="font-mono text-[11px] text-fg3">
                {fileDetail.lines} lines &bull; {(fileDetail.size / 1024).toFixed(1)} KB
              </span>
              {saveMsg && <span className="text-emerald-400 text-[11px]">{saveMsg}</span>}
              {editing ? (
                <>
                  <button
                    disabled={saving}
                    onClick={saveEdit}
                    className="text-white flex items-center gap-1 text-[11px] bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 rounded"
                  >
                    <Save className="w-3 h-3" />
                    <span>{saving ? 'Saving...' : 'Save'}</span>
                  </button>
                  <button onClick={() => setEditing(false)} className="text-fg3 hover:text-fg0 text-[11px]">
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  onClick={() => {
                    setDraft(fileDetail.content);
                    setEditing(true);
                  }}
                  className="text-fg3 hover:text-fg0 flex items-center gap-1 text-[11px] bg-ink-4 px-2.5 py-1 rounded border border-line transition"
                >
                  <Pencil className="w-3 h-3" />
                  <span>Edit</span>
                </button>
              )}
              <button
                onClick={handleCopy}
                className="text-fg3 hover:text-fg0 flex items-center gap-1 text-[11px] bg-ink-4 px-2.5 py-1 rounded border border-line transition"
              >
                {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copied ? 'Copied' : 'Copy Code'}</span>
              </button>
            </div>
          )}

          {activeTab === 'inspector' && (
            <button
              onClick={handleCopy}
              className="text-fg3 hover:text-fg0 flex items-center gap-1 text-[11px] bg-ink-4 px-2.5 py-1 rounded border border-line transition"
            >
              {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              <span>{copied ? 'Copied' : 'Copy Output'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Run / Download Bar */}
      <div className="px-3 py-1.5 bg-ink-1 border-b border-line flex items-center gap-2 text-xs">
        {isLive ? (
          <button
            onClick={onStop}
            className="flex items-center gap-1.5 bg-rose-600 hover:bg-rose-500 text-white font-medium px-3 py-1 rounded"
          >
            <Square className="w-3 h-3 fill-current" />
            <span>Stop</span>
          </button>
        ) : (
          <button
            disabled={runBusy}
            onClick={() => onRun(commandInput.trim() || undefined)}
            className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-medium px-3 py-1 rounded"
          >
            {runBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3 fill-current" />}
            <span>Run</span>
          </button>
        )}
        <input
          value={isLive ? process!.command : commandInput}
          disabled={isLive}
          onChange={(e) => setCommandInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !isLive && onRun(commandInput.trim() || undefined)}
          placeholder={projectInfo?.run ? `auto: ${projectInfo.run}` : projectInfo?.static ? 'Static site - previewed directly' : 'Run command (e.g. npm run dev)'}
          className="flex-1 min-w-0 bg-ink-2 border border-line rounded px-2 py-1 font-mono text-[11px] text-fg1 focus:outline-none focus:border-blue-500 disabled:opacity-70"
        />
        <span className="text-[10px] text-fg4 whitespace-nowrap hidden 2xl:inline">
          {isLive
            ? process!.port
              ? `running on :${process!.port}`
              : 'starting...'
            : process
            ? `exited (${process.exit_code})`
            : projectInfo?.hint || ''}
        </span>
        {(consoleErrors.length > 0 || hasLogError || crashed) && (
          <button
            disabled={agentBusy}
            onClick={debugWithAgent}
            className="flex items-center gap-1 text-amber-200 bg-amber-900/40 hover:bg-amber-800/50 border border-amber-700/60 disabled:opacity-50 rounded px-2.5 py-1 font-medium whitespace-nowrap"
            title="Send the errors to the agent to fix"
          >
            <Bug className="w-3 h-3" />
            <span>Fix with agent{consoleErrors.length ? ` (${consoleErrors.length})` : ''}</span>
          </button>
        )}
        <a
          href={projectDownloadUrl(activeWorkspace)}
          className="flex items-center gap-1 text-fg2 hover:text-fg0 bg-ink-4 hover:bg-line border border-line rounded px-2.5 py-1 font-medium whitespace-nowrap"
          title="Download the whole project as a .zip"
        >
          <Download className="w-3 h-3" />
          <span className="hidden xl:inline">Download ZIP</span>
        </a>
      </div>
      {runError && (
        <div className="px-3 py-1.5 text-[11px] text-rose-300 bg-rose-950/40 border-b border-rose-800/50">{runError}</div>
      )}

      {/* Main View Area */}
      <div className="flex-1 overflow-hidden relative">
        {/* TAB 1: LIVE INTERACTIVE PREVIEW */}
        {activeTab === 'preview' && (
          <div className="w-full h-full bg-ink-0 flex items-center justify-center p-2">
            <div className={`h-full ${viewportWidthClass} transition-all duration-300 rounded-lg overflow-hidden border border-line bg-white relative`}>
              {activeWorkspace && <iframe
                key={previewKey}
                src={previewUrl}
                title="Apex Agent Live Preview"
                className="w-full h-full border-0"
                sandbox="allow-scripts allow-same-origin allow-forms allow-modals"
              />}
            </div>
          </div>
        )}

        {/* TAB 2: CODE VIEWER WITH LINE NUMBERS */}
        {activeTab === 'code' && (
          <div className="w-full h-full overflow-auto bg-ink-1 font-mono text-xs">
            {fileLoading ? (
              <div className="h-full flex items-center justify-center text-fg4">
                <span>Loading file...</span>
              </div>
            ) : !fileDetail ? (
              <div className="h-full flex flex-col items-center justify-center text-fg4 p-8 text-center">
                <FileCode className="w-10 h-10 mb-2 text-fg4" />
                <p className="font-medium text-fg3">No File Selected</p>
                <p className="text-fg4 text-xs mt-1">
                  Click any file in the <strong>Workspace Files</strong> panel on the right to inspect its code.
                </p>
              </div>
            ) : editing ? (
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
                    e.preventDefault();
                    saveEdit();
                  }
                }}
                spellCheck={false}
                className="w-full h-full bg-ink-1 text-fg1 font-mono text-[11px] leading-5 p-3 focus:outline-none resize-none"
              />
            ) : (
              <div className="flex min-w-full">
                {/* Line Numbers Gutter */}
                <div className="bg-ink-2 border-r border-line py-3 px-2 text-right select-none text-fg4 font-mono text-[11px] shrink-0 min-w-[45px]">
                  {fileDetail.content.split('\n').map((_, i) => (
                    <div key={i} className="leading-5">
                      {i + 1}
                    </div>
                  ))}
                </div>

                {/* Formatted Code Block */}
                <pre className="p-3 text-fg1 font-mono text-[11px] leading-5 overflow-x-auto flex-1 whitespace-pre">
                  {fileDetail.content}
                </pre>
              </div>
            )}
          </div>
        )}

        {activeTab === 'terminal' && <TerminalPanel workspace={activeWorkspace} onDone={onFileSaved} />}
        {activeTab === 'history' && (
          <HistoryPanel
            workspace={activeWorkspace}
            agentBusy={agentBusy}
            onRestored={() => {
              onFileSaved();
              setPreviewKey((k) => k + 1);
              setFileDetail(null);
            }}
          />
        )}

        {/* TAB 4: LIVE PROCESS LOGS */}
        {activeTab === 'logs' && (
          <div className="w-full h-full overflow-auto bg-ink-0 p-3 font-mono text-[11px] leading-5 text-fg2">
            {!process ? (
              <div className="h-full flex flex-col items-center justify-center text-fg4 text-center">
                <ScrollText className="w-10 h-10 mb-2 text-fg4" />
                <p className="font-medium text-fg3">Nothing running</p>
                <p className="text-xs mt-1">Press <strong>Run</strong> to start the project; its output streams here.</p>
              </div>
            ) : (
              <>
                <div className="text-emerald-400 mb-1">$ {process.command}</div>
                {logLines.map((l, i) => (
                  <div key={i} className="whitespace-pre-wrap break-all">{l}</div>
                ))}
                <div ref={logEnd} />
              </>
            )}
          </div>
        )}

        {/* TAB 3: STEP INSPECTOR & DIFF VIEWER */}
        {activeTab === 'inspector' && (
          <div className="w-full h-full overflow-auto p-4 bg-ink-1">
            {!activeItem ? (
              <div className="h-full flex flex-col items-center justify-center text-fg4 p-8 text-center">
                <TerminalSquare className="w-10 h-10 mb-2 text-fg4" />
                <p className="font-medium text-fg3">No Step Selected</p>
                <p className="text-fg4 text-xs mt-1">
                  Click on any step card in the <strong>Apex Execution Stream</strong> to view its parameters and output.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center justify-between pb-2 border-b border-line">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-fg0 text-sm">{activeItem.title || 'Step Detail'}</span>
                    {activeItem.tool_name && (
                      <span className="bg-purple-950/70 border border-purple-700/60 text-purple-300 px-2 py-0.5 rounded font-mono text-xs">
                        {activeItem.tool_name}
                      </span>
                    )}
                  </div>
                </div>

                {activeItem.tool_args && (
                  <div>
                    <span className="text-[11px] font-semibold text-fg3 uppercase tracking-wider block mb-1">
                      Tool Arguments:
                    </span>
                    <pre className="bg-ink-2 border border-line rounded-lg p-3 text-xs font-mono text-emerald-300 overflow-x-auto">
                      {JSON.stringify(activeItem.tool_args, null, 2)}
                    </pre>
                  </div>
                )}

                <div>
                  <span className="text-[11px] font-semibold text-fg3 uppercase tracking-wider block mb-1">
                    Output:
                  </span>
                  <pre className="bg-ink-2 border border-line rounded-lg p-3 text-xs font-mono text-fg1 overflow-x-auto whitespace-pre-wrap leading-relaxed">
                    {activeItem.tool_result || activeItem.content || ''}
                  </pre>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
