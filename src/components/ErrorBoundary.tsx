import React from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

function parseFriendlyErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error || 'Unexpected error');
  try {
    const parsed = JSON.parse(raw) as { error?: string; operationType?: string; path?: string };
    if (parsed && typeof parsed.error === 'string' && parsed.operationType) {
      if (parsed.error.toLowerCase().includes('permission')) {
        return 'Cloud sync permission check failed. Please sign out and sign back in with your Google account.';
      }
      if (parsed.error.toLowerCase().includes('offline')) {
        return 'Unable to reach Cloud Firestore. Check your internet connection and reload.';
      }
      return `Cloud storage error during ${parsed.operationType}: ${parsed.error}`;
    }
  } catch {
    // Not a JSON-encoded FirestoreErrorInfo
  }
  return raw || 'Something went wrong while rendering PRISM AI.';
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: parseFriendlyErrorMessage(error),
    };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    console.error('PRISM AI ErrorBoundary caught error:', error, errorInfo);
  }

  handleReload = () => {
    this.setState({ hasError: false, message: '' });
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-[100dvh] w-full bg-[#09090b] text-zinc-100 flex items-center justify-center p-6">
          <div className="w-full max-w-md rounded-2xl bg-[#111216] border border-white/10 p-6 text-center shadow-2xl">
            <div className="mx-auto mb-4 w-11 h-11 rounded-xl bg-rose-500/15 border border-rose-400/25 flex items-center justify-center">
              <AlertCircle className="w-5 h-5 text-rose-300" />
            </div>
            <h1 className="text-lg font-semibold text-white">Something went wrong</h1>
            <p className="mt-2 text-sm text-zinc-400 leading-relaxed">{this.state.message}</p>
            <button
              type="button"
              onClick={this.handleReload}
              className="mt-5 inline-flex items-center justify-center gap-2 rounded-xl bg-white text-zinc-950 hover:bg-zinc-200 px-4 py-2.5 text-sm font-medium transition-colors cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Reload PRISM AI</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
