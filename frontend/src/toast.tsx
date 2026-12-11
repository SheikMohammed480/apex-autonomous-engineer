import React, { useEffect, useState } from 'react';
import { CheckCircle2, AlertTriangle, Info, X } from 'lucide-react';

type Kind = 'success' | 'error' | 'info';
interface Item { id: number; kind: Kind; text: string }

export const toast = (text: string, kind: Kind = 'info') =>
  window.dispatchEvent(new CustomEvent('apex-toast', { detail: { text, kind } }));

export const Toaster: React.FC = () => {
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => {
    let n = 0;
    const on = (e: Event) => {
      const { text, kind } = (e as CustomEvent).detail;
      const id = ++n;
      setItems((p) => [...p.slice(-3), { id, kind, text }]);
      setTimeout(() => setItems((p) => p.filter((i) => i.id !== id)), 4200);
    };
    window.addEventListener('apex-toast', on);
    return () => window.removeEventListener('apex-toast', on);
  }, []);
  const icon = (k: Kind) =>
    k === 'success' ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : k === 'error' ? <AlertTriangle className="w-4 h-4 text-rose-400" /> : <Info className="w-4 h-4 text-sky-400" />;
  return (
    <div className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2">
      {items.map((i) => (
        <div key={i.id} className="toast-in panel !rounded-xl flex items-center gap-2.5 pl-3 pr-2 py-2.5 text-xs text-fg1 max-w-sm">
          {icon(i.kind)}
          <span className="flex-1">{i.text}</span>
          <button onClick={() => setItems((p) => p.filter((x) => x.id !== i.id))} className="text-fg4 hover:text-fg0 p-1">
            <X className="w-3 h-3" />
          </button>
        </div>
      ))}
    </div>
  );
};
