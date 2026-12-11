import React, { useEffect, useRef, useState } from 'react';
import {
  BrowseResult,
  DefaultWorkspaceInfo,
  browseFolders,
  cloneProject,
  createProject,
  uploadProjectZip
} from '../services/api';
import { FolderOpen, GitBranch, Upload, FilePlus2, X, ArrowUp, Folder, Loader2, Package } from 'lucide-react';

interface Props {
  env: DefaultWorkspaceInfo | null;
  currentPath: string;
  onClose: () => void;
  onOpen: (path: string) => void;
}

type Tab = 'folder' | 'git' | 'zip' | 'new';

export const OpenProjectModal: React.FC<Props> = ({ env, currentPath, onClose, onOpen }) => {
  const [tab, setTab] = useState<Tab>('folder');
  const [browse, setBrowse] = useState<BrowseResult | null>(null);
  const [pathInput, setPathInput] = useState('');
  const [gitUrl, setGitUrl] = useState('');
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = (p?: string) => {
    setError(null);
    browseFolders(p)
      .then((r) => {
        setBrowse(r);
        setPathInput(r.path);
      })
      .catch((e) => setError(e.message));
  };

  useEffect(() => {
    load(currentPath || undefined);
  }, []);

  const run = async (fn: () => Promise<{ path: string }>) => {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      onOpen(r.path);
      onClose();
    } catch (e: any) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: 'folder', label: 'Open Folder', icon: <FolderOpen className="w-3.5 h-3.5" /> },
    { id: 'git', label: 'Clone from Git', icon: <GitBranch className="w-3.5 h-3.5" /> },
    { id: 'zip', label: 'Upload ZIP', icon: <Upload className="w-3.5 h-3.5" /> },
    { id: 'new', label: 'New Project', icon: <FilePlus2 className="w-3.5 h-3.5" /> }
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="w-full max-w-xl bg-ink-2 border border-line rounded-xl shadow-2xl text-xs text-fg2"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-line">
          <span className="font-semibold text-fg0 text-sm">Open a project</span>
          <button onClick={onClose} className="text-fg3 hover:text-fg0">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex gap-1 px-3 pt-3">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => {
                setTab(t.id);
                setError(null);
              }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded text-[11px] font-medium ${
                tab === t.id ? 'bg-purple-600 text-white' : 'bg-ink-1 text-fg3 hover:text-fg0'
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </div>

        <div className="p-4 min-h-[280px]">
          {tab === 'folder' && (
            <div className="space-y-2">
              {env?.hosted && (
                <p className="text-[11px] text-amber-300 bg-amber-950/40 border border-amber-800/50 rounded p-2">
                  Hosted mode: projects live on the server. Clone a repo or upload a ZIP to bring your code in.
                </p>
              )}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  load(pathInput);
                }}
                className="flex gap-1"
              >
                <button
                  type="button"
                  disabled={!browse?.parent}
                  onClick={() => browse?.parent && load(browse.parent)}
                  className="px-2 bg-ink-1 border border-line rounded disabled:opacity-30 hover:text-fg0"
                  title="Up one level"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <input
                  value={pathInput}
                  onChange={(e) => setPathInput(e.target.value)}
                  className="flex-1 bg-ink-1 border border-line rounded px-2 py-1.5 font-mono text-[11px] text-fg0 focus:outline-none focus:border-blue-500"
                  placeholder="Type a folder path and press Enter"
                />
              </form>
              {browse && browse.drives.length > 0 && (
                <div className="flex gap-1 flex-wrap">
                  {browse.drives.map((d) => (
                    <button key={d} onClick={() => load(d)} className="px-2 py-0.5 bg-ink-1 border border-line rounded hover:text-fg0">
                      {d}
                    </button>
                  ))}
                </div>
              )}
              <div className="h-44 overflow-y-auto bg-ink-1 border border-line rounded">
                {browse?.dirs.length === 0 && <div className="p-4 text-center text-fg4">No sub-folders</div>}
                {browse?.dirs.map((d) => (
                  <div
                    key={d.path}
                    onClick={() => load(d.path)}
                    onDoubleClick={() => run(async () => ({ path: d.path }))}
                    className="flex items-center gap-2 px-2.5 py-1.5 hover:bg-ink-4 cursor-pointer"
                  >
                    <Folder className="w-3.5 h-3.5 text-amber-400" />
                    <span className="truncate flex-1">{d.name}</span>
                    {d.is_project && <Package className="w-3 h-3 text-emerald-400" />}
                  </div>
                ))}
              </div>
              <button
                disabled={busy || !browse}
                onClick={() => browse && run(async () => ({ path: browse.path }))}
                className="w-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-medium py-2 rounded"
              >
                Open this folder as project
              </button>
              <p className="text-[10px] text-fg4">Click to navigate, double-click to open instantly. A green box marks folders that look like projects.</p>
            </div>
          )}

          {tab === 'git' && (
            <div className="space-y-3">
              <p className="text-fg3">Clones the repository into <span className="font-mono text-fg2">{env?.path || 'the workspaces folder'}</span> and opens it.</p>
              {env && !env.git_available && <p className="text-rose-400">git is not installed on this machine/server.</p>}
              <input
                value={gitUrl}
                onChange={(e) => setGitUrl(e.target.value)}
                placeholder="https://github.com/user/repo"
                className="w-full bg-ink-1 border border-line rounded px-2.5 py-2 font-mono text-[11px] text-fg0 focus:outline-none focus:border-blue-500"
              />
              <button
                disabled={busy || !gitUrl.trim()}
                onClick={() => run(() => cloneProject(gitUrl))}
                className="w-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-medium py-2 rounded flex items-center justify-center gap-2"
              >
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Clone &amp; Open
              </button>
              <p className="text-[10px] text-fg4">Public repositories only (private repos need credentials configured on the server).</p>
            </div>
          )}

          {tab === 'zip' && (
            <div className="space-y-3">
              <p className="text-fg3">Upload a .zip of your project (up to 200 MB). It is extracted into a new project folder.</p>
              <input
                ref={fileRef}
                type="file"
                accept=".zip"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) run(() => uploadProjectZip(f));
                }}
              />
              <button
                disabled={busy}
                onClick={() => fileRef.current?.click()}
                className="w-full border-2 border-dashed border-line hover:border-purple-500 rounded-lg py-10 text-fg3 hover:text-fg0 flex flex-col items-center gap-2"
              >
                {busy ? <Loader2 className="w-6 h-6 animate-spin" /> : <Upload className="w-6 h-6" />}
                <span>{busy ? 'Uploading...' : 'Choose a .zip file'}</span>
              </button>
            </div>
          )}

          {tab === 'new' && (
            <div className="space-y-3">
              <p className="text-fg3">Create an empty project folder and let the agent build it from scratch.</p>
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="my-app"
                className="w-full bg-ink-1 border border-line rounded px-2.5 py-2 text-[11px] text-fg0 focus:outline-none focus:border-blue-500"
              />
              <button
                disabled={busy || !newName.trim()}
                onClick={() => run(() => createProject(newName))}
                className="w-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-medium py-2 rounded"
              >
                Create &amp; Open
              </button>
            </div>
          )}

          {error && <div className="mt-3 text-rose-300 bg-rose-950/40 border border-rose-800/50 rounded p-2">{error}</div>}
        </div>
      </div>
    </div>
  );
};
