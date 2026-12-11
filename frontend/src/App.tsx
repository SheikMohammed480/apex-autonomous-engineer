import React, { useState, useEffect, useCallback } from 'react';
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
  const [steps, setSteps] = useState<AgentStepUpdate[]>([]);
  const [activeStep, setActiveStep] = useState<AgentStepUpdate | null>(null);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileTree, setFileTree] = useState<FileTreeItem[]>([]);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [ws, setWs] = useState<WebSocket | null>(null);
  const [env, setEnv] = useState<DefaultWorkspaceInfo | null>(null);
  const [showOpen, setShowOpen] = useState<boolean>(false);
  const [proc, setProc] = useState<RunProcess | null>(null);
  const [projectInfo, setProjectInfo] = useState<ProjectInfo | null>(null);
  const [runBusy, setRunBusy] = useState<boolean>(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [showSidebar, setShowSidebar] = useState<boolean>(true);
  const [showFiles, setShowFiles] = useState<boolean>(typeof window === 'undefined' || window.innerWidth >= 1280);
  const [approvalMode, setApprovalMode] = useState<'ask' | 'auto'>(() => (localStorage.getItem('apex-approval') === 'auto' ? 'auto' : 'ask'));
  const [resolvedApprovals, setResolvedApprovals] = useState<Record<string, string>>({});
  const workspaceRef = React.useRef<string>('');
  workspaceRef.current = activeWorkspace;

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

  // WebSocket Connection
  useEffect(() => {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws/agent`;
    const socket = new WebSocket(wsUrl);

    socket.onopen = () => console.log('Connected to Agent WebSocket');

    socket.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.error) {
          setSteps((prev) => [
            ...prev,
            { step_type: 'error', title: 'Error', content: data.error }
          ]);
          setIsRunning(false);
          return;
        }

        const step = data as AgentStepUpdate;

        // Deduplicate optimistic user prompt
        if (step.step_type === 'user') {
          setSteps((prev) => {
            const last = prev[prev.length - 1];
            if (last && last.step_type === 'user' && last.content.trim() === step.content.trim()) {
              return prev;
            }
            return [...prev, step];
          });
          return;
        }

        setSteps((prev) => [...prev, step]);
        if (step.step_type !== 'approval') setActiveStep(step);

        if (step.step_type === 'tool_result') {
          // If a file was modified or created, refresh tree
          if (step.tool_name === 'write_file' || step.tool_name === 'apply_diff') {
            refreshTree(workspaceRef.current);
          }
          if (step.tool_name && ['run_command', 'delete_path', 'start_server', 'stop_server'].includes(step.tool_name)) {
            refreshTree(workspaceRef.current);
            refreshRun();
          }
        }

        if (step.step_type === 'complete' || step.step_type === 'error') {
          setIsRunning(false);
          refreshTree(workspaceRef.current);
          refreshRun();
          fetchSessions().then(setSessions);
        }
      } catch (e) {
        console.error('Error parsing WS message:', e);
      }
    };

    setWs(socket);
    return () => socket.close();
  }, [refreshTree]);

  // Create new chat session
  const handleNewSession = async (customPath?: string) => {
    const targetPath = customPath || activeWorkspace;
    const defaultTitle = `Task in ${targetPath.split(/[\\/]/).pop() || 'Project'}`;
    try {
      const newSess = await createSession(defaultTitle, targetPath, selectedModel);
      setSessions((prev) => [newSess, ...prev]);
      setActiveSessionId(newSess.id);
      setActiveWorkspace(newSess.workspace_dir);
      setSteps([]);
      setActiveStep(null);
      setSelectedFile(null);
      refreshTree(newSess.workspace_dir);
    } catch (e) {
      console.error(e);
    }
  };

  // Select existing session
  const handleSelectSession = async (session: Session) => {
    try {
      setActiveSessionId(session.id);
      setActiveWorkspace(session.workspace_dir);
      const details = await fetchSessionDetails(session.id);
      setSteps(details.messages || []);
      if (details.messages && details.messages.length > 0) {
        setActiveStep(details.messages[details.messages.length - 1]);
      } else {
        setActiveStep(null);
      }
      setSelectedFile(null);
      refreshTree(session.workspace_dir);
    } catch (e) {
      console.error(e);
    }
  };

  // Delete session
  const handleDeleteSession = async (id: string) => {
    await deleteSessionApi(id);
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
    setResolvedApprovals((p) => ({ ...p, [id]: decision }));
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ action: 'approval', id, decision }));
  };

  const handleStopAgent = () => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ action: 'stop' }));
  };

  // Open a project chosen in the modal (folder / clone / zip / new)
  const handleOpenProject = async (path: string) => {
    try {
      await handleChangeWorkspace(path);
    } catch (e: any) {
      setRunError(e.message || String(e));
    }
  };

  // Send Prompt to Agent
  const handleSendMessage = (prompt: string, attachments: Attachment[] = []) => {
    setIsRunning(true);
    setSelectedFile(null);

    // Optimistically show user request immediately in execution stream
    const userStep: AgentStepUpdate = {
      step_type: 'user',
      title: 'User Request',
      content: prompt + (attachments.length ? '\n\n📎 ' + attachments.map((a) => a.path).join(', ') : '')
    };
    setSteps((prev) => [...prev, userStep]);
    setActiveStep(userStep);

    // Optimistically update session title in sidebar
    if (activeSessionId) {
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
    }

    const payload = {
      prompt,
      workspace_dir: activeWorkspace,
      model: selectedModel,
      session_id: activeSessionId,
      attachments,
      approval_mode: approvalMode
    };

    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    } else {
      fetch('/api/agent/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
        .then((res) => res.json())
        .then((data) => {
          if (data.steps) {
            setSteps(data.steps);
            if (data.steps.length > 0) {
              setActiveStep(data.steps[data.steps.length - 1]);
            }
          }
          refreshTree(activeWorkspace);
        })
        .catch((err) => {
          setSteps((prev) => [
            ...prev,
            { step_type: 'error', title: 'Network Error', content: String(err) }
          ]);
        })
        .finally(() => setIsRunning(false));
    }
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
