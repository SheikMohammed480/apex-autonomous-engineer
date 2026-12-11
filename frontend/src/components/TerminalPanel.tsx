import React, { useEffect, useRef, useState } from 'react';
import { terminalExec } from '../services/api';
import { Loader2 } from 'lucide-react';

interface Props { workspace: string; onDone: () => void }
interface Entry { cmd: string; out: string; ok: boolean }

export const TerminalPanel: React.FC<Props> = ({ workspace, onDone }) => {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [cmd, setCmd] = useState('');
  const [busy, setBusy] = useState(false);
  const [hist, setHist] = useState<string[]>([]);
  const [hi, setHi] = useState(-1);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { setEntries([]); }, [workspace]);
  useEffect(() => {
    end.current?.scrollIntoView();
  }, [entries, busy]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const c = cmd.trim();
    if (!c || busy) return;
    setCmd('');
    setHist((h) => [c, ...h]);
    setHi(-1);
    setBusy(true);
    try {
      const r = await terminalExec(workspace, c);
      setEntries((p) => [...p, { cmd: c, out: r.output, ok: r.success }]);
      onDone();
    } catch (err: any) {
      setEntries((p) => [...p, { cmd: c, out: err.message, ok: false }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="w-full h-full flex flex-col bg-ink-0 font-mono text-[11px]">
      <div className="flex-1 overflow-auto p-3 space-y-3">
        {entries.length === 0 && <div className="text-fg4">Run any command in <span className="text-fg2">{workspace}</span> — e.g. <span className="text-emerald-400">git status</span>, <span className="text-emerald-400">npm install</span>, <span className="text-emerald-400">python -m pytest</span>. Commands stop after 60s; use <b>Run</b> for long-running servers.</div>}
        {entries.map((en, i) => (
          <div key={i}>
            <div className="text-emerald-400">❯ {en.cmd}</div>
            <pre className={`whitespace-pre-wrap break-all leading-5 ${en.ok ? 'text-fg2' : 'text-rose-300'}`}>{en.out}</pre>
          </div>
        ))}
        {busy && <div className="text-fg4 flex items-center gap-2"><Loader2 className="w-3 h-3 animate-spin" /> running…</div>}
        <div ref={end} />
      </div>
      <form onSubmit={submit} className="flex items-center gap-2 border-t border-line px-3 py-2 bg-ink-1">
        <span className="text-emerald-400">❯</span>
        <input
          autoFocus
          value={cmd}
          onChange={(e) => setCmd(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' && hist.length) { e.preventDefault(); const n = Math.min(hi + 1, hist.length - 1); setHi(n); setCmd(hist[n]); }
            if (e.key === 'ArrowDown') { e.preventDefault(); const n = hi - 1; setHi(n); setCmd(n >= 0 ? hist[n] : ''); }
          }}
          placeholder="type a command and press Enter"
          className="flex-1 bg-transparent text-fg1 placeholder-fg4 focus:outline-none !shadow-none"
        />
      </form>
    </div>
  );
};
