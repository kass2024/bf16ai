import { useEffect, useState } from "react";

export default function EditorLoading({ content, onChange }: { content: string; onChange: (value: string) => void }) {
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setFallback(true), 4000);
    return () => window.clearTimeout(timer);
  }, []);

  if (!fallback) return <div className="editor-loading" role="status">Opening editor…</div>;
  return <div className="editor-fallback">
    <div role="status">Using the plain text editor while the code editor starts.</div>
    <textarea aria-label="File contents" value={content} onChange={(event) => onChange(event.target.value)} spellCheck={false} />
  </div>;
}
