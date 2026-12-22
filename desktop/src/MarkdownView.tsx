import { memo, useLayoutEffect, useRef, useState, type ReactNode } from "react";

function inline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = pattern.exec(text))) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];
    const key = keyPrefix + "_" + index++;
    if (token.startsWith("**")) nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    else if (token.startsWith("`")) nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    else if (token.startsWith("[")) {
      const parts = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (parts) nodes.push(<a key={key} href={parts[2]} onClick={(event) => { event.preventDefault(); if (/^https?:\/\//i.test(parts[2])) void window.bf16.shell.openExternal(parts[2]); }}>{parts[1]}</a>);
      else nodes.push(token);
    } else nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    last = match.index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

const KEYWORDS = new Set([
  "const", "let", "var", "function", "return", "if", "else", "for", "while", "do", "break", "continue", "switch", "case", "default",
  "class", "extends", "new", "this", "super", "import", "from", "export", "as", "async", "await", "try", "catch", "finally", "throw",
  "typeof", "instanceof", "in", "of", "true", "false", "null", "undefined", "interface", "type", "enum", "public", "private", "protected",
  "readonly", "static", "def", "lambda", "pass", "raise", "with", "yield", "None", "True", "False", "elif", "and", "or", "not",
  "param", "begin", "end", "function", "foreach", "filter", "select", "where", "echo", "Write-Output", "Get-ChildItem", "Set-Location",
  "package", "func", "struct", "map", "chan", "go", "defer", "fn", "pub", "use", "mod", "match", "impl", "Some", "Ok", "Err",
  "SELECT", "FROM", "WHERE", "INSERT", "INTO", "UPDATE", "DELETE", "CREATE", "TABLE", "JOIN", "ON", "GROUP", "BY", "ORDER",
]);

function highlightCodeLine(line: string, language: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const regex = /(\/\/.*$|#.*$|\/\*.*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$-]*\b)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  const lang = (language || "").toLowerCase();
  while ((match = regex.exec(line))) {
    if (match.index > last) nodes.push(line.slice(last, match.index));
    const token = match[0];
    let cls = "tok-plain";
    if (token.startsWith("//") || token.startsWith("#") || token.startsWith("/*")) cls = "tok-comment";
    else if (/^["'`]/.test(token)) cls = (lang === "json" && /"\s*:/.test(line.slice(match.index + token.length))) ? "tok-property" : "tok-string";
    else if (/^\d/.test(token)) cls = "tok-number";
    else if (KEYWORDS.has(token) || KEYWORDS.has(token.toLowerCase())) cls = "tok-keyword";
    else if (/^\s*\(/.test(line.slice(match.index + token.length))) cls = "tok-function";
    else if (/^[A-Z]/.test(token)) cls = "tok-type";
    else if (lang === "json") cls = "tok-property";
    nodes.push(<span key={"t" + index++} className={cls}>{token}</span>);
    last = match.index + token.length;
  }
  if (last < line.length) nodes.push(line.slice(last));
  return nodes;
}

const MAX_VISIBLE_CODE_LINES = 400;

export const CodeBlock = memo(function CodeBlock({ language, code, follow = false }: { language: string; code: string; follow?: boolean }) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (follow && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [code, follow]);
  const [copied, setCopied] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const codeLines = code.split("\n");
  const totalLines = codeLines.length;
  const truncated = !showAll && totalLines > MAX_VISIBLE_CODE_LINES;
  const visibleLines = truncated ? (follow ? codeLines.slice(-MAX_VISIBLE_CODE_LINES) : codeLines.slice(0, MAX_VISIBLE_CODE_LINES)) : codeLines;
  const firstLineNumber = truncated && follow ? totalLines - MAX_VISIBLE_CODE_LINES : 0;
  return (
    <div className="md-code">
      <div className="md-code-head">
        <span>{language || "text"}</span>
        <span className="md-code-actions">
          {totalLines > MAX_VISIBLE_CODE_LINES && (
            <button type="button" onClick={() => setShowAll((value) => !value)}>
              {showAll ? "Show first " + MAX_VISIBLE_CODE_LINES : "Show all " + totalLines + " lines"}
            </button>
          )}
          <button type="button" onClick={() => { void window.bf16.shell.copyText(code); setCopied(true); window.setTimeout(() => setCopied(false), 1400); }}>{copied ? "Copied" : "Copy"}</button>
        </span>
      </div>
      <div className="md-code-body" ref={body}>
        {truncated && follow && <div className="code-truncated">Showing the latest {MAX_VISIBLE_CODE_LINES} of {totalLines} lines while this step is running...</div>}
        {visibleLines.map((line, lineIndex) => (
          <div className="code-line" key={lineIndex}>
            <span className="code-ln">{firstLineNumber + lineIndex + 1}</span>
            <code>{highlightCodeLine(line, language)}</code>
          </div>
        ))}
        {truncated && !follow && <div className="code-truncated">Showing the first {MAX_VISIBLE_CODE_LINES} of {totalLines} lines.</div>}
      </div>
    </div>
  );
});

function MarkdownContent({ content }: { content: string }) {
  const lines = String(content || "").slice(0, 300_000).replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().startsWith("```")) {
      const language = line.trim().slice(3).trim();
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) { code.push(lines[i]); i += 1; }
      i += 1;
      blocks.push(<CodeBlock key={"code" + key++} language={language} code={code.join("\n")} />);
      continue;
    }
    if (!line.trim()) { i += 1; continue; }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = Math.min(6, heading[1].length);
      const contentNode = inline(heading[2], "h" + key);
      const headingKey = "h" + key++;
      if (level === 1) blocks.push(<h1 key={headingKey} className="md-h md-h1">{contentNode}</h1>);
      else if (level === 2) blocks.push(<h2 key={headingKey} className="md-h md-h2">{contentNode}</h2>);
      else if (level === 3) blocks.push(<h3 key={headingKey} className="md-h md-h3">{contentNode}</h3>);
      else if (level === 4) blocks.push(<h4 key={headingKey} className="md-h md-h4">{contentNode}</h4>);
      else if (level === 5) blocks.push(<h5 key={headingKey} className="md-h md-h5">{contentNode}</h5>);
      else blocks.push(<h6 key={headingKey} className="md-h md-h6">{contentNode}</h6>);
      i += 1;
      continue;
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { blocks.push(<hr key={"hr" + key++} />); i += 1; continue; }
    if (/^\s*\|.+\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1])) {
      const splitRow = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());
      const headers = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.+\|\s*$/.test(lines[i])) { rows.push(splitRow(lines[i])); i += 1; }
      blocks.push(
        <div key={"table" + key++} className="md-table-wrap">
          <table className="md-table">
            <thead><tr>{headers.map((cell, cellIndex) => <th key={cellIndex}>{inline(cell, "th" + cellIndex)}</th>)}</tr></thead>
            <tbody>{rows.map((row, rowIndex) => <tr key={rowIndex}>{headers.map((_, cellIndex) => <td key={cellIndex}>{inline(row[cellIndex] || "", "td" + rowIndex + "_" + cellIndex)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) { quote.push(lines[i].replace(/^\s*>\s?/, "")); i += 1; }
      blocks.push(<blockquote key={"quote" + key++}>{inline(quote.join("\n"), "q" + key)}</blockquote>);
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*[-*+]\s+/, "")); i += 1; }
      blocks.push(<ul key={"ul" + key++}>{items.map((item, itemIndex) => <li key={itemIndex}>{inline(item, "li" + itemIndex)}</li>)}</ul>);
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*\d+[.)]\s+/, "")); i += 1; }
      blocks.push(<ol key={"ol" + key++}>{items.map((item, itemIndex) => <li key={itemIndex}>{inline(item, "oli" + itemIndex)}</li>)}</ol>);
      continue;
    }
    const paragraph: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6})\s+|^\s*```|^\s*\|.+\|\s*$|^\s*>\s?|^\s*[-*+]\s+|^\s*\d+[.)]\s+|^\s*([-*_])\1{2,}\s*$/.test(lines[i])) {
      paragraph.push(lines[i]);
      i += 1;
    }
    blocks.push(<p key={"p" + key++}>{paragraph.map((part, partIndex) => <span key={partIndex}>{partIndex > 0 && <br />}{inline(part, "p" + key + "_" + partIndex)}</span>)}</p>);
  }
  return <div className="markdown-view">{blocks}</div>;
}

export default memo(MarkdownContent);
