import React, { useCallback, useEffect, useState } from 'react';
import { Checkpoint, createCheckpoint, fetchCheckpoints, restoreCheckpoint } from '../services/api';
import { toast } from '../toast';
import { History, RotateCcw, Plus, Bot, User } from 'lucide-react';

interface Props {
  workspace: string;
  agentBusy: boolean;
  onRestored: () => void;
}

const ago = (t: number) => {
  const s = Math.max(1, Math.floor(Date.now() / 1000 - t));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};

export const HistoryPanel: React.FC<Props> = ({ workspace, agentBusy, onRestored }) => {
  const [items, setItems] = useState<Checkpoint[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => {
    fetchCheckpoints(workspace).then((r) => setItems(r.checkpoints)).catch(() => setItems([]));
  }, [workspace]);
  useEffect(load, [load, agentBusy]);

  const save = async () => {
    setBusy('new');
    try {
      await createCheckpoint(workspace, 'Manual checkpoint');
      toast('Checkpoint saved', 'success');
      load();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const restore = async (c: Checkpoint) => {
    if (!window.confirm(`Restore the project to "${c.label}"?\n\nFiles changed since then will be reverted. A safety checkpoint is created first, so this can be undone.`)) return;
    setBusy(c.id);
    try {
      await restoreCheckpoint(workspace, c.id);
      toast('Project restored', 'success');
      onRestored();
      load();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="w-full h-full overflow-auto p-4">
      <div className="flex items-center justify-between mb-3">
        <div>
          <div className="text-sm font-semibold text-fg0 flex items-center gap-2"><History className="w-4 h-4 text-violet-300" /> Checkpoints</div>
          <p className="text-[11px] text-fg4 mt-0.5">A snapshot is saved automatically before every agent run. Restore one to undo what the agent did.</p>
        </div>
        <button onClick={save} disabled={busy === 'new'} className="grad-btn text-white text-xs font-medium px-3 py-1.5 rounded-lg flex items-center gap-1.5 disabled:opacity-60">
          <Plus className="w-3.5 h-3.5" /> Save checkpoint
        </button>
      </div>
      {items.length === 0 ? (
        <div className="text-center text-fg4 text-xs py-16">No checkpoints yet. Run the agent or save one manually.</div>
      ) : (
        <div className="space-y-2">
          {items.map((c) => (
            <div key={c.id} className="flex items-center gap-3 bg-ink-1 border border-line rounded-xl px-3 py-2.5 hover:border-violet-500/40">
              <div className={`w-7 h-7 rounded-lg flex items-center justify-center ${c.kind === 'auto' ? 'bg-violet-500/15 text-violet-300' : 'bg-cyan-500/15 text-cyan-300'}`}>
                {c.kind === 'auto' ? <Bot className="w-3.5 h-3.5" /> : <User className="w-3.5 h-3.5" />}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-xs text-fg1 truncate">{c.label}</div>
                <div className="text-[10px] text-fg4">{ago(c.created)} · {c.files} files · {(c.bytes / 1024).toFixed(0)} KB</div>
              </div>
              <button onClick={() => restore(c)} disabled={!!busy || agentBusy} className="text-[11px] flex items-center gap-1 text-fg2 hover:text-fg0 bg-ink-4 hover:bg-line border border-line rounded-lg px-2.5 py-1 disabled:opacity-40">
                <RotateCcw className="w-3 h-3" /> Restore
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
