import React, { useState } from 'react';
import { AgentStepUpdate } from '../services/api';
import { ChevronRight, Check, X, Loader2, Search, FileText, Pencil, Terminal, FolderOpen, Trash2, Server, Wrench, Sparkles } from 'lucide-react';

export interface ActivityItem {
  call?: AgentStepUpdate;
  result?: AgentStepUpdate;
  note?: AgentStepUpdate; // non-tool status notes
}

const short = (s: string, n = 56) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).slice(-2).join('/');

/** Friendly wording like "Reading app.js" / "Running npm install" for one tool call. */
export function describeTool(name: string, a: Record<string, any> = {}, done = false) {
  const path = a.path ? baseName(String(a.path)) : '';
  const cmd = a.command ? short(String(a.command), 52) : '';
  switch (name) {
    case 'read_file': return { icon: FileText, text: `${done ? 'Read' : 'Reading'} ${path || 'a file'}` };
    case 'write_file': return { icon: Pencil, text: `${done ? 'Wrote' : 'Writing'} ${path || 'a file'}` };
    case 'apply_diff': return { icon: Pencil, text: `${done ? 'Edited' : 'Editing'} ${path || 'a file'}` };
    case 'delete_path': return { icon: Trash2, text: `${done ? 'Deleted' : 'Deleting'} ${path || 'a path'}` };
    case 'list_dir': return { icon: FolderOpen, text: `${done ? 'Explored' : 'Exploring'} ${path || 'the project'}` };
    case 'run_command': return { icon: Terminal, text: `${done ? 'Ran' : 'Running'} ${cmd || 'a command'}` };
    case 'start_server': return { icon: Server, text: `${done ? 'Started' : 'Starting'} the app${cmd ? ` (${cmd})` : ''}` };
    case 'server_logs': return { icon: Server, text: `${done ? 'Checked' : 'Checking'} server logs` };
    case 'stop_server': return { icon: Server, text: `${done ? 'Stopped' : 'Stopping'} the app` };
    case 'search_files':
    case 'grep_code': return { icon: Search, text: `${done ? 'Searched' : 'Searching'} ${a.query || a.pattern ? `for "${short(String(a.query || a.pattern), 32)}"` : 'the project'}` };
    default: return { icon: Wrench, text: `${done ? 'Used' : 'Using'} ${name}` };
  }
}

const failed = (r?: AgentStepUpdate) => !!r && /^\s*(\[Failed|\[Denied|\[Blocked|Error)/i.test(r.content || '');

/** "Read 3 files, ran 2 commands, wrote 1 file" */
function summarize(items: ActivityItem[]) {
  const c: Record<string, number> = {};
  items.forEach((i) => i.call && (c[i.call.tool_name || 'tool'] = (c[i.call.tool_name || 'tool'] || 0) + 1));
  const parts: string[] = [];
  const add = (n: number, one: string, many: string) => n && parts.push(`${one.replace('#', String(n))}`.replace('~', n === 1 ? '' : many));
  add((c.read_file || 0), 'read # file~', 's');
  add((c.list_dir || 0) + (c.search_files || 0) + (c.grep_code || 0), 'explored # time~', 's');
  add((c.write_file || 0) + (c.apply_diff || 0), 'edited # file~', 's');
  add((c.run_command || 0), 'ran # command~', 's');
  add((c.start_server || 0) + (c.server_logs || 0) + (c.stop_server || 0), 'used the dev server', '');
  add((c.delete_path || 0), 'deleted # item~', 's');
  const known = ['read_file', 'list_dir', 'search_files', 'grep_code', 'write_file', 'apply_diff', 'run_command', 'start_server', 'server_logs', 'stop_server', 'delete_path'];
  const other = Object.entries(c).filter(([k]) => !known.includes(k)).reduce((n, [, v]) => n + v, 0);
  add(other, 'used # other tool~', 's');
  const text = parts.join(', ');
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : 'Worked on the task';
}

interface Props {
  items: ActivityItem[];
  active: boolean; // this is the live, last group of a running task
  onSelect: (s: AgentStepUpdate) => void;
}

export const ActivityGroup: React.FC<Props> = ({ items, active, onSelect }) => {
  const [open, setOpen] = useState(false);
  const [openItem, setOpenItem] = useState<number | null>(null);

  const tools = items.filter((i) => i.call);
  const last = tools[tools.length - 1];
  const running = active && (!last || !last.result);
  const live = last && !last.result ? describeTool(last.call!.tool_name || '', last.call!.tool_args || {}) : null;
  const anyFailed = tools.some((i) => failed(i.result));
  const headIcon = active ? Loader2 : anyFailed ? X : Check;
  const HeadIcon = headIcon;

  return (
    <div className="rounded-xl border border-line bg-ink-1/60 text-xs overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-ink-2/60 transition"
      >
        <HeadIcon className={`w-3.5 h-3.5 shrink-0 ${active ? 'animate-spin text-violet-300' : anyFailed ? 'text-amber-400' : 'text-emerald-400'}`} />
        <span className={`flex-1 min-w-0 truncate ${active ? 'text-fg1' : 'text-fg2'}`}>
          {running && live ? live.text + '…' : active ? 'Analysing…' : summarize(items)}
          {active && tools.length > 0 && <span className="text-fg4"> · {tools.length} step{tools.length === 1 ? '' : 's'}</span>}
        </span>
        <ChevronRight className={`w-3.5 h-3.5 text-fg4 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>

      {open && (
        <div className="border-t border-line px-2 py-1.5 space-y-0.5 fade-in">
          {items.map((it, i) => {
            if (!it.call) {
              return it.note ? (
                <div key={i} className="flex items-start gap-2 px-2 py-1 text-fg3">
                  <Sparkles className="w-3.5 h-3.5 mt-0.5 shrink-0 text-amber-400" />
                  <span className="whitespace-pre-wrap break-words">{short(it.note.content || it.note.title || '', 220)}</span>
                </div>
              ) : null;
            }
            const d = describeTool(it.call.tool_name || '', it.call.tool_args || {}, !!it.result);
            const Icon = d.icon;
            const bad = failed(it.result);
            const expanded = openItem === i;
            return (
              <div key={i}>
                <button
                  type="button"
                  onClick={() => {
                    setOpenItem(expanded ? null : i);
                    onSelect(it.result || it.call!);
                  }}
                  className="w-full flex items-center gap-2 px-2 py-1 rounded-md text-left hover:bg-ink-2/70 transition"
                >
                  <Icon className="w-3.5 h-3.5 shrink-0 text-violet-300" />
                  <span className="flex-1 min-w-0 truncate font-mono text-[11px] text-fg2">{d.text}</span>
                  {!it.result ? (
                    <Loader2 className="w-3 h-3 animate-spin text-fg4 shrink-0" />
                  ) : bad ? (
                    <X className="w-3 h-3 text-amber-400 shrink-0" />
                  ) : (
                    <Check className="w-3 h-3 text-emerald-400 shrink-0" />
                  )}
                </button>
                {expanded && (
                  <div className="ml-6 mr-1 mb-1 space-y-1">
                    {it.call.tool_name === 'run_command' && it.call.tool_args?.command && (
                      <pre className="bg-ink-0 border border-line rounded-md px-2 py-1 font-mono text-[10.5px] text-fg1 whitespace-pre-wrap break-all">$ {String(it.call.tool_args.command)}</pre>
                    )}
                    {it.result && (
                      <pre className="bg-ink-0 border border-line rounded-md px-2 py-1 font-mono text-[10.5px] text-fg3 whitespace-pre-wrap break-words max-h-48 overflow-auto">{it.result.content}</pre>
                    )}
                    <div className="text-[10px] text-fg4">Full output is also shown in the Steps tab →</div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
