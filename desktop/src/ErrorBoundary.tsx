import { Component, type ErrorInfo, type ReactNode } from "react";

type State = { error: Error | null; detail: string };

export default class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null, detail: "" };

  static getDerivedStateFromError(error: Error): State {
    return { error, detail: error?.stack || error?.message || String(error) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const detail = [error?.stack || error?.message || String(error), info.componentStack || ""].join("\n");
    this.setState({ detail });
    try {
      void window.bf16?.logClientError?.("react-error", error?.message || "renderer error", detail);
    } catch { /* ignore logging failures */ }
  }

  reload = () => {
    window.location.reload();
  };

  resetChats = () => {
    try {
      localStorage.removeItem("bf16.chat.sessions");
      localStorage.removeItem("bf16.chat.history");
    } catch { /* ignore */ }
    window.location.reload();
  };

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="crash-screen" role="alert">
        <div className="crash-card">
          <span className="brand-mark" aria-hidden="true">B</span>
          <h1>Studio hit a rendering error</h1>
          <p>Your files on disk are safe. Reload the window to continue. If the error was caused by a very large saved conversation, clear saved chats.</p>
          <pre className="crash-detail">{this.state.detail.slice(0, 4000)}</pre>
          <div className="crash-actions">
            <button type="button" className="primary-button" onClick={this.reload}>Reload Studio</button>
            <button type="button" className="ghost-button" onClick={this.resetChats}>Clear saved chats and reload</button>
          </div>
        </div>
      </div>
    );
  }
}
