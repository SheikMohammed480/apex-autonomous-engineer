import React, { useState, useEffect, useCallback, useReducer, useRef } from 'react';
import { RunStore, Runtime } from './runs';
import { Sidebar } from './components/Sidebar';
import { HardwareBanner } from './components/HardwareBanner';
import { ChatPane } from './components/ChatPane';
import { WorkspaceViewer } from './components/WorkspaceViewer';
import { FileExplorer } from './components/FileExplorer';
import { ThemeMenu } from './components/ThemeMenu';
import { Toaster, toast } from './toast';
import { PanelLeft, PanelRight } from 'lucide-react';
import { OpenProjectModal } from './components/OpenProjectModal';
import {
  fetchHardwareProfile,
  fetchSessions,
  createSession,
  fetchSessionDetails,
  deleteSessionApi,
  fetchWorkspaceTree,
  ensureWorkspaceApi,
  fetchDefaultWorkspace,
  detectProject,
  startRun,
  stopRun,
  fetchRunStatus,
  DefaultWorkspaceInfo,
  ProjectInfo,
  RunProcess,
  HardwareProfile,
  Session,
  AgentStepUpdate,
  Attachment,
  FileTreeItem
} from './services/api';

export const App: React.FC = () => {
  const [profile, setProfile] = useState<HardwareProfile | null>(null);
  const [selectedModel, setSelectedModel] = useState<string>('qwen2.5-coder:7b');
  const [activeWorkspace, setActiveWorkspace] = useState<string>('');
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileTree, setFileTree] = useState<FileTreeItem[]>([]);
  const [env, setEnv] = useState<DefaultWorkspaceInfo | null>(null);
  const [showOpen, setShowOpen] = useState<boolean>(false);
  const [proc, setProc] = useState<RunProcess | null>(null);
  const [projectInfo, setProjectInfo] = useState<ProjectInfo | null>(null);
  const [runBusy, setRunBusy] = useState<boolean>(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [showSidebar, setShowSidebar] = useState<boolean>(true);
  const [showFiles, setShowFiles] = useState<boolean>(typeof window === 'undefined' || window.innerWidth >= 1280);
  const [approvalMode, setApprovalMode] = useState<'ask' | 'auto'>(() => (localStorage.getItem('apex-approval') === 'auto' ? 'auto' : 'ask'));
  const workspaceRef = React.useRef<string>('');
  workspaceRef.current = activeWorkspace;
  const activeIdRef = React.useRef<string | null>(null);
  activeIdRef.current = activeSessionId;
  const sessionsRef = React.useRef<Session[]>([]);
  sessionsRef.current = sessions;

  // Every chat has its own run (own WebSocket, steps, typing state) so chats can run in parallel
  const hookRef = useRef<(step: AgentStepUpdate, rt: Runtime) => void>(() => {});
  const storeRef = useRef<RunStore | null>(null);
  if (!storeRef.current) storeRef.current = new RunStore({ onStep: (step, rt) => hookRef.current(step, rt) });
  const store = storeRef.current;
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => store.subscribe(bump), [store]);

  const rt = store.get(activeSessionId);
  const steps: AgentStepUpdate[] = rt?.steps ?? [];
  const activeStep: AgentStepUpdate | null = rt?.activeStep ?? null;
  const isRunning = !!rt?.isRunning;
  const streaming = rt?.streaming ?? null;
  const resolvedApprovals = rt?.resolved ?? {};
  const runningIds = store.runningIds();
  const setActiveStep = (st: AgentStepUpdate | null) => {
    if (activeSessionId) store.setActiveStep(activeSessionId, st);
  };

  // Refresh workspace file tree
  const refreshTree = useCallback((path: string) => {
    fetchWorkspaceTree(path).then(setFileTree);
  }, []);

  // Poll the run status + project type of the active workspace
  const refreshRun = useCallback(() => {
    const path = workspaceRef.current;
    if (!path) return;
    fetchRunStatus(path)
      .then((r) => setProc((prev) => (r.process ? r.process : prev && prev.workspace !== path ? null : r.process)))
      .catch(() => {});
    detectProject(path).then(setProjectInfo).catch(() => setProjectInfo(null));
  }, []);

  useEffect(() => {
    setProc(null);
    setRunError(null);
    refreshRun();
    const t = setInterval(() => {
      const path = workspaceRef.current;
      if (path) fetchRunStatus(path).then((r) => setProc(r.process)).catch(() => {});
    }, 2000);
    return () => clearInterval(t);
  }, [activeWorkspace, refreshRun]);

  const handleRun = async (command?: string) => {
    setRunBusy(true);
    setRunError(null);
    try {
      const r = await startRun(activeWorkspace, command);
      if (r.static) {
        setRunError(r.message || 'Static site - open the Live Web Preview tab.');
      } else if (r.process) {
        setProc(r.process);
      }
      refreshTree(activeWorkspace);
    } catch (e: any) {
      setRunError(e.message || String(e));
      toast(e.message || String(e), 'error');
    } finally {
      setRunBusy(false);
    }
  };

  const handleStop = async () => {
    try {
      await stopRun(activeWorkspace, proc?.id);
      setTimeout(refreshRun, 600);
    } catch (e: any) {
      setRunError(e.message || String(e));
    }
  };

  // Initialize Hardware and Sessions
  useEffect(() => {
    fetchHardwareProfile()
      .then((data) => {
        setProfile(data);
        if (data.available_ollama_models.includes('qwen2.5-coder:7b')) {
          setSelectedModel('qwen2.5-coder:7b');
        } else {
          setSelectedModel(data.selected_model || 'qwen2.5-coder:7b');
        }
      })
      .catch((err) => console.error('Failed to load hardware profile:', err));

    fetchDefaultWorkspace()
      .then(async (info) => {
        setEnv(info);
        const list = await fetchSessions();
        setSessions(list);
        if (list.length > 0) {
          await handleSelectSession(list[0]);
        } else {
          await handleNewSession(info.path);
        }
      })
      .catch((err) => console.error('Failed to initialise workspace:', err));
  }, []);

  // Side effects of steps arriving from any chat (active or background)
  hookRef.current = (step, run) => {
    const here = run.workspace.toLowerCase() === workspaceRef.current.toLowerCase();
    if (step.step_type === 'tool_result' && here) {
      if (step.tool_name === 'write_file' || step.tool_name === 'apply_diff') refreshTree(run.workspace);
      if (step.tool_name && ['run_command', 'delete_path', 'start_server', 'stop_server'].includes(step.tool_name)) {
        refreshTree(run.workspace);
        refreshRun();
      }
    }
    if (step.step_type === 'complete' || step.step_type === 'error') {
      if (here) {
        refreshTree(run.workspace);
        refreshRun();
      }
      fetchSessions().then(setSessions);
      if (run.id !== activeIdRef.current) {
        const title = sessionsRef.current.find((x) => x.id === run.id)?.title || 'A chat';
        toast(`"${title}" ${step.step_type === 'error' ? 'stopped with an error' : step.title === 'Stopped' ? 'was stopped' : 'finished'}`, step.step_type === 'error' ? 'error' : 'success');
      }
    }
  };

  // Create new chat session
  const handleNewSession = async (customPath?: string) => {
    const targetPath = customPath || activeWorkspace;
    const defaultTitle = `Task in ${targetPath.split(/[\\/]/).pop() || 'Project'}`;
    try {
      const newSess = await createSession(defaultTitle, targetPath, selectedModel);
      setSessions((prev) => [newSess, ...prev]);
      store.ensure(newSess.id, newSess.workspace_dir, []);
      setActiveSessionId(newSess.id);
      setActiveWorkspace(newSess.workspace_dir);
      setSelectedFile(null);
      refreshTree(newSess.workspace_dir);
    } catch (e) {
      console.error(e);
    }
  };

  // Select existing session
  const handleSelectSession = async (session: Session) => {
    try {
      // a chat that is (or was) running in this page keeps its live state; otherwise load it from the database
      if (!store.has(session.id)) {
        const details = await fetchSessionDetails(session.id);
        store.ensure(session.id, session.workspace_dir, details.messages || []);
      }
      setActiveSessionId(session.id);
      setActiveWorkspace(session.workspace_dir);
      setSelectedFile(null);
      refreshTree(session.workspace_dir);
    } catch (e) {
      console.error(e);
    }
  };

  // Delete session
  const handleDeleteSession = async (id: string) => {
    store.stop(id);
    await deleteSessionApi(id);
    store.remove(id);
    const updated = sessions.filter((s) => s.id !== id);
    setSessions(updated);
    if (activeSessionId === id) {
      if (updated.length > 0) {
        handleSelectSession(updated[0]);
      } else {
        handleNewSession();
      }
    }
  };

  // Switch Workspace Folder
  const handleChangeWorkspace = async (newPath: string) => {
    await ensureWorkspaceApi(newPath);
    await handleNewSession(newPath);
  };

  const changeApprovalMode = (m: 'ask' | 'auto') => {
    setApprovalMode(m);
    localStorage.setItem('apex-approval', m);
    toast(m === 'ask' ? 'The agent will ask before running commands' : 'Auto-run on: commands run without asking (dangerous ones stay blocked)', m === 'ask' ? 'success' : 'info');
  };

  const handleApproval = (id: string, decision: 'allow' | 'deny' | 'allow_session') => {
    if (activeSessionId) store.approve(activeSessionId, id, decision);
  };

  const handleStopAgent = () => {
    if (activeSessionId) store.stop(activeSessionId);
  };

  // Open a project chosen in the modal (folder / clone / zip / new)
  const handleOpenProject = async (path: string) => {
    try {
      await handleChangeWorkspace(path);
    } catch (e: any) {
      setRunError(e.message || String(e));
    }
  };

  // Send Prompt to Agent (runs in this chat's own connection, so other chats are not affected)
  const handleSendMessage = (prompt: string, attachments: Attachment[] = []) => {
    if (!activeSessionId) return;
    setSelectedFile(null);
    if (store.otherRunningIn(activeWorkspace, activeSessionId)) {
      toast('Another chat is also working in this project folder - their file edits may overlap.', 'info');
    }

    // Optimistically update session title in sidebar
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id === activeSessionId && (s.title.startsWith('Task in ') || s.title.startsWith('Untitled'))) {
          const clean = prompt.trim().split('\n')[0];
          const title = clean.length > 36 ? clean.slice(0, 36) + '...' : clean;
          return { ...s, title };
        }
        return s;
      })
    );

    store.start(activeSessionId, {
      prompt,
      workspace_dir: activeWorkspace,
      model: selectedModel,
      attachments,
      approval_mode: approvalMode
    });
  };

  return (
    <div className="app-bg flex flex-col h-screen w-screen overflow-hidden text-fg1">
      <div className="flex items-center">
        <div className="flex-1 min-w-0">
          <HardwareBanner
            profile={profile}
            selectedModel={selectedModel}
            onSelectModel={setSelectedModel}
            onRefreshProfile={() => fetchHardwareProfile().then(setProfile)}
          />
        </div>
        <div className="flex items-center gap-1 pr-3">
          <ThemeMenu />
          <button onClick={() => setShowSidebar((v) => !v)} title="Toggle sidebar" className={`p-1.5 rounded-lg border border-line hover:text-white ${showSidebar ? 'text-violet-300 bg-violet-500/10' : 'text-fg4'}`}>
            <PanelLeft className="w-4 h-4" />
          </button>
          <button onClick={() => setShowFiles((v) => !v)} title="Toggle file explorer" className={`p-1.5 rounded-lg border border-line hover:text-white ${showFiles ? 'text-violet-300 bg-violet-500/10' : 'text-fg4'}`}>
            <PanelRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 flex overflow-hidden gap-2 p-2 pt-0">
        {showSidebar && (
          <div className="panel w-[15vw] min-w-[210px] max-w-[250px] shrink-0 h-full">
            <Sidebar
              sessions={sessions}
              activeSessionId={activeSessionId}
              runningIds={runningIds}
              activeWorkspace={activeWorkspace}
              onSelectSession={handleSelectSession}
              onNewSession={handleNewSession}
              onDeleteSession={handleDeleteSession}
              onChangeWorkspace={handleChangeWorkspace}
              onOpenProject={() => setShowOpen(true)}
            />
          </div>
        )}

        <div className="panel w-[27vw] min-w-[310px] max-w-[470px] shrink-0 h-full flex flex-col">
          <ChatPane
            steps={steps}
            streaming={streaming}
            isRunning={isRunning}
            selectedModel={selectedModel}
            onSelectModel={setSelectedModel}
            availableModels={profile?.available_ollama_models || []}
            workspace={activeWorkspace}
            onSendMessage={handleSendMessage}
            onStop={handleStopAgent}
            approvalMode={approvalMode}
            onApprovalModeChange={changeApprovalMode}
            resolvedApprovals={resolvedApprovals}
            onApproval={handleApproval}
            onSelectResult={(step) => {
              setActiveStep(step);
              setSelectedFile(null);
            }}
          />
        </div>

        <div className="panel flex-1 min-w-0 h-full">
          <WorkspaceViewer
            activeItem={activeStep}
            selectedFilePath={selectedFile}
            activeWorkspace={activeWorkspace}
            process={proc}
            projectInfo={projectInfo}
            runBusy={runBusy}
            runError={runError}
            onRun={handleRun}
            onStop={handleStop}
            onAskAgent={handleSendMessage}
            agentBusy={isRunning}
            onFileSaved={() => refreshTree(activeWorkspace)}
          />
        </div>

        {showFiles && (
          <div className="panel w-[14vw] min-w-[180px] max-w-[230px] shrink-0 h-full">
            <FileExplorer
              tree={fileTree}
              onRefresh={() => refreshTree(activeWorkspace)}
              onSelectFile={(path) => {
                setSelectedFile(path);
                setActiveStep(null);
              }}
            />
          </div>
        )}
      </div>

      {showOpen && (
        <OpenProjectModal
          env={env}
          currentPath={activeWorkspace}
          onClose={() => setShowOpen(false)}
          onOpen={handleOpenProject}
        />
      )}
      <Toaster />
    </div>
  );
};

export default App;
