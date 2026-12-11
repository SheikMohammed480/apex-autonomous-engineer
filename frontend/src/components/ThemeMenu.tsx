import React, { useEffect, useRef, useState } from 'react';
import { Sun, Moon, Monitor, Palette, Check } from 'lucide-react';

type Mode = 'light' | 'dark' | 'system';
const ACCENTS: { id: string; label: string; color: string }[] = [
  { id: 'violet', label: 'Violet', color: '#8b5cf6' },
  { id: 'blue', label: 'Ocean', color: '#3b82f6' },
  { id: 'emerald', label: 'Emerald', color: '#10b981' },
  { id: 'rose', label: 'Rose', color: '#f43f5e' }
];

const apply = (mode: Mode, accent: string) => {
  const resolved = mode === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : mode;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.accent = accent;
};

export const ThemeMenu: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem('apex-theme') as Mode) || 'dark');
  const [accent, setAccent] = useState<string>(() => localStorage.getItem('apex-accent') || 'violet');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    apply(mode, accent);
    localStorage.setItem('apex-theme', mode);
    localStorage.setItem('apex-accent', accent);
  }, [mode, accent]);

  // follow the OS when set to "system"
  useEffect(() => {
    if (mode !== 'system') return;
    const mq = matchMedia('(prefers-color-scheme: light)');
    const on = () => apply('system', accent);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [mode, accent]);

  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const modes: { id: Mode; label: string; icon: React.ReactNode }[] = [
    { id: 'light', label: 'Light', icon: <Sun className="w-3.5 h-3.5" /> },
    { id: 'dark', label: 'Dark', icon: <Moon className="w-3.5 h-3.5" /> },
    { id: 'system', label: 'System', icon: <Monitor className="w-3.5 h-3.5" /> }
  ];

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((v) => !v)}
        title="Theme"
        className={`p-1.5 rounded-lg border border-line hover:text-fg0 ${open ? 'text-violet-300 bg-violet-500/10' : 'text-fg3'}`}
      >
        <Palette className="w-4 h-4" />
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-2 w-60 panel !rounded-xl p-3 z-50 fade-in text-xs">
          <div className="text-[10px] uppercase tracking-wider text-fg4 mb-1.5">Appearance</div>
          <div className="grid grid-cols-3 gap-1 p-1 bg-ink-1 border border-line rounded-xl">
            {modes.map((m) => (
              <button
                key={m.id}
                onClick={() => setMode(m.id)}
                className={`flex flex-col items-center gap-1 py-2 rounded-lg ${mode === m.id ? 'grad-btn' : 'text-fg3 hover:text-fg0 hover:bg-ink-4'}`}
              >
                {m.icon}
                <span className="text-[10px] font-medium">{m.label}</span>
              </button>
            ))}
          </div>

          <div className="text-[10px] uppercase tracking-wider text-fg4 mt-3 mb-1.5">Accent colour</div>
          <div className="flex gap-2">
            {ACCENTS.map((a) => (
              <button
                key={a.id}
                onClick={() => setAccent(a.id)}
                title={a.label}
                style={{ background: a.color }}
                className={`w-8 h-8 rounded-full flex items-center justify-center ring-offset-2 ring-offset-ink-2 ${accent === a.id ? 'ring-2 ring-fg2' : ''}`}
              >
                {accent === a.id && <Check className="w-4 h-4 text-white" />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
