import React from 'react';

/** Keeps one broken panel from blanking the whole app. */
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-ink-1 text-fg1 p-6">
        <div className="panel max-w-md p-6 text-sm">
          <div className="text-base font-semibold text-fg0 mb-1">Something went wrong</div>
          <p className="text-fg3 text-xs mb-3">The interface hit an unexpected error. Your project and chat history are safe.</p>
          <pre className="text-[11px] text-rose-400 bg-ink-0 border border-line rounded-lg p-2 mb-4 whitespace-pre-wrap break-words">{this.state.error.message}</pre>
          <button onClick={() => location.reload()} className="grad-btn font-semibold text-xs px-4 py-2 rounded-lg">Reload</button>
        </div>
      </div>
    );
  }
}
