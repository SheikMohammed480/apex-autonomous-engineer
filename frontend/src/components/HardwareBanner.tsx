import React, { useState } from 'react';
import { HardwareProfile, saveGroqKeyApi, saveGeminiKeyApi } from '../services/api';
import { Cpu, HardDrive, ShieldCheck, Zap, Key, ExternalLink, Check, X, Sparkles } from 'lucide-react';

interface Props {
  profile: HardwareProfile | null;
  selectedModel: string;
  onSelectModel: (model: string) => void;
  onRefreshProfile?: () => void;
}

export const HardwareBanner: React.FC<Props> = ({
  profile,
  selectedModel,
  onSelectModel,
  onRefreshProfile
}) => {
  const [modalType, setModalType] = useState<'gemini' | 'groq' | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  if (!profile) return null;

  const handleSaveKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKeyInput.trim()) return;
    setIsSaving(true);
    setSaveError(null);
    try {
      if (modalType === 'gemini') {
        await saveGeminiKeyApi(apiKeyInput.trim());
        setSaveSuccess(true);
        onSelectModel('gemini-2.5-flash');
      } else {
        await saveGroqKeyApi(apiKeyInput.trim());
        setSaveSuccess(true);
        onSelectModel('qwen/qwen3.8-27b');
      }
      if (onRefreshProfile) onRefreshProfile();
      setTimeout(() => {
        setModalType(null);
        setSaveSuccess(false);
        setApiKeyInput('');
      }, 1200);
    } catch (err: any) {
      setSaveError(err.message || 'Failed to save API key');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <div className="px-3 py-2.5 text-xs flex items-center justify-between gap-2 overflow-hidden">
        <div className="flex items-center gap-2 flex-nowrap">
          <div className="flex items-center gap-1.5 text-fg2 bg-white/[0.03] border border-line rounded-full px-2.5 py-1">
            <HardDrive className="w-3.5 h-3.5 text-purple-400" />
            <span>RAM: <strong className="text-fg0">{profile.total_ram_gb} GB</strong></span>
          </div>

          <div className="flex items-center gap-1.5 text-fg2 bg-white/[0.03] border border-line rounded-full px-2.5 py-1">
            <Zap className="w-3.5 h-3.5 text-yellow-400" />
            <span>GPU: <strong className="text-fg0">{profile.gpu_name}</strong></span>
            {profile.vram_gb > 0 && <span className="text-fg3">({profile.vram_gb} GB VRAM)</span>}
          </div>

          <div className="hidden 2xl:flex items-center gap-1 text-emerald-400 bg-emerald-950/60 border border-emerald-800/60 rounded-full px-2.5 py-1 font-mono">
            <ShieldCheck className="w-3 h-3" />
            <span>{profile.recommended_tier}</span>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {/* Gemini Key Status & Setup Button */}
          {profile.gemini_configured ? (
            <button
              onClick={() => { setApiKeyInput(''); setModalType('gemini'); }}
              className="flex items-center gap-1.5 bg-blue-950/60 text-blue-300 border border-blue-600/60 rounded-full px-3 py-1 text-xs hover:bg-blue-900/60 transition"
              title="Google Gemini Cloud Active (1,000,000 Free TPM)"
            >
              <Sparkles className="w-3 h-3 fill-blue-300 text-blue-300" />
              <span>Gemini</span>
            </button>
          ) : (
            <button
              onClick={() => { setApiKeyInput(''); setModalType('gemini'); }}
              className="flex items-center gap-1.5 bg-blue-950/70 text-blue-300 border border-blue-500/60 rounded-full px-3 py-1 text-xs hover:bg-blue-900/70 transition font-medium"
            >
              <Key className="w-3 h-3" />
              <span>Add Gemini key</span>
            </button>
          )}

          {/* Groq Key Status & Setup Button */}
          {profile.groq_configured ? (
            <button
              onClick={() => { setApiKeyInput(''); setModalType('groq'); }}
              className="flex items-center gap-1.5 bg-emerald-950/60 text-emerald-400 border border-emerald-700/60 rounded-full px-3 py-1 text-xs hover:bg-emerald-900/60 transition"
              title="Groq Cloud Active"
            >
              <Zap className="w-3 h-3 fill-emerald-400" />
              <span>Groq</span>
            </button>
          ) : (
            <button
              onClick={() => { setApiKeyInput(''); setModalType('groq'); }}
              className="flex items-center gap-1.5 bg-amber-950/70 text-amber-300 border border-amber-600/60 rounded-full px-3 py-1 text-xs hover:bg-amber-900/70 transition font-medium"
            >
              <Key className="w-3 h-3" />
              <span>Add Groq key</span>
            </button>
          )}

          {/* Model Selector */}
          <div className="flex items-center gap-2">
            <span className="text-fg4">Model</span>
            <select
              value={selectedModel}
              onChange={(e) => onSelectModel(e.target.value)}
              className="bg-ink-1 border border-line rounded-full px-3 py-1 text-xs text-fg0 focus:outline-none focus:border-blue-500 font-mono"
            >
              {profile.available_ollama_models.map((m) => {
                const isGemini = m.includes('gemini');
                const isGroq = m.includes('openai') || m.includes('qwen3.8') || m.includes('llama') || m.includes('deepseek') || m.includes('groq');
                
                let label = `🖥️ ${m} [Local • Unlimited Tokens]`;
                if (isGemini) {
                  if (m.includes('3.5-flash-lite')) {
                    label = `🚀 ${m} [1,000,000 TPM • Ultra-Fast]`;
                  } else if (m.includes('3.5-flash')) {
                    label = `✨ ${m} [1,000,000 TPM Free • High Limit]`;
                  } else {
                    label = `✨ ${m} [1,000,000 TPM Free]`;
                  }
                } else if (isGroq) {
                  if (m.includes('120b')) {
                    label = `⚡ ${m} [Groq 6K TPM • 120B Frontier]`;
                  } else {
                    label = `⚡ ${m} [Groq 8K TPM • 500+ tok/s]`;
                  }
                }

                return (
                  <option key={m} value={m}>
                    {label} {m === profile.recommended_model ? '★ Best' : ''}
                  </option>
                );
              })}
            </select>
            {/* Active Model Token Quota Pill */}
            <span
              className="text-[10px] bg-purple-950/80 text-purple-300 border border-purple-700/60 px-2 py-0.5 rounded-full font-mono shrink-0"
              title="Token quota capacity per minute"
            >
              Quota:{' '}
              {selectedModel.includes('gemini')
                ? '1M TPM'
                : selectedModel.includes('openai') || selectedModel.includes('qwen3.8') || selectedModel.includes('groq')
                ? '8K TPM'
                : 'Unlimited'}
            </span>
          </div>
        </div>
      </div>

      {/* Cloud API Key Setup Modal */}
      {modalType && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-ink-2 border border-line rounded-xl max-w-md w-full p-5 shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-line">
              <div className="flex items-center gap-2">
                {modalType === 'gemini' ? (
                  <>
                    <div className="w-7 h-7 rounded-lg bg-blue-950/80 border border-blue-600/60 flex items-center justify-center text-blue-400">
                      <Sparkles className="w-4 h-4 fill-blue-400" />
                    </div>
                    <h3 className="text-sm font-semibold text-fg0">Google Gemini 2.5 (1M Free TPM)</h3>
                  </>
                ) : (
                  <>
                    <div className="w-7 h-7 rounded-lg bg-orange-950/80 border border-orange-700/60 flex items-center justify-center text-orange-400">
                      <Zap className="w-4 h-4 fill-orange-400" />
                    </div>
                    <h3 className="text-sm font-semibold text-fg0">Groq Cloud Integration (100% Free)</h3>
                  </>
                )}
              </div>
              <button
                onClick={() => setModalType(null)}
                className="text-fg3 hover:text-fg0 transition p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveKey} className="mt-4 space-y-4">
              {modalType === 'gemini' ? (
                <>
                  <p className="text-xs text-fg2 leading-relaxed">
                    Google Gemini 2.5 Flash provides <strong>frontier-class coding intelligence</strong> with a massive <strong>1,000,000 Tokens Per Minute quota</strong> — 125x larger than Groq, with no rate limit bottlenecks.
                  </p>

                  <div className="bg-ink-1 border border-line rounded-lg p-3 text-xs text-fg3 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-fg0 font-medium">How to get your free key:</span>
                      <a
                        href="https://aistudio.google.com/app/apikey"
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1 text-blue-400 hover:text-blue-300 underline"
                      >
                        <span>aistudio.google.com</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                    <ol className="list-decimal list-inside space-y-0.5 text-fg3 pt-1">
                      <li>Sign in with your Google account.</li>
                      <li>Click <strong>Create API Key</strong>.</li>
                      <li>Paste the key below.</li>
                    </ol>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-xs text-fg2 leading-relaxed">
                    Groq LPUs deliver <strong>300+ tokens/second</strong> running open models.
                    Produces fast code with <strong>zero CPU/GPU load</strong> on your laptop.
                  </p>

                  <div className="bg-ink-1 border border-line rounded-lg p-3 text-xs text-fg3 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-fg0 font-medium">How to get your free key:</span>
                      <a
                        href="https://console.groq.com/keys"
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1 text-blue-400 hover:text-blue-300 underline"
                      >
                        <span>console.groq.com</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                    <ol className="list-decimal list-inside space-y-0.5 text-fg3 pt-1">
                      <li>Sign in with Google / GitHub.</li>
                      <li>Click <strong>API Keys</strong> &rarr; <strong>Create API Key</strong>.</li>
                      <li>Paste the key below.</li>
                    </ol>
                  </div>
                </>
              )}

              <div>
                <label className="block text-xs font-medium text-fg2 mb-1.5">
                  {modalType === 'gemini' ? 'Google AI Studio Key' : 'Groq API Key'}
                </label>
                <input
                  type="password"
                  placeholder={modalType === 'gemini' ? 'AQ...' : 'gsk_...'}
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  className="w-full bg-ink-1 border border-line rounded-lg px-3 py-2 text-xs text-fg0 placeholder-fg4 focus:outline-none focus:border-blue-500 font-mono"
                  autoFocus
                />
              </div>

              {saveError && (
                <div className="text-xs text-red-400 bg-red-950/50 border border-red-800/60 rounded p-2">
                  {saveError}
                </div>
              )}

              {saveSuccess && (
                <div className="text-xs text-emerald-400 bg-emerald-950/50 border border-emerald-800/60 rounded p-2 flex items-center gap-1.5">
                  <Check className="w-3.5 h-3.5" />
                  <span>{modalType === 'gemini' ? 'Gemini 2.5 Flash is now active!' : 'Groq API Key saved!'}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalType(null)}
                  className="px-3 py-1.5 text-xs text-fg3 hover:text-fg0 transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSaving || !apiKeyInput.trim()}
                  className={`px-4 py-1.5 text-xs font-medium text-white rounded-lg transition disabled:opacity-50 flex items-center gap-1.5 ${
                    modalType === 'gemini'
                      ? 'bg-blue-600 hover:bg-blue-500'
                      : 'bg-orange-600 hover:bg-orange-500'
                  }`}
                >
                  {isSaving ? 'Saving...' : modalType === 'gemini' ? 'Activate Gemini 2.5' : 'Save Groq Key'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
};
