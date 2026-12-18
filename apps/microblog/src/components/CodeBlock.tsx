"use client";

import React, { useMemo, useState } from "react";
import { Check, Copy } from "lucide-react";

export type CodeLanguage = "typescript" | "bash" | "json";

interface Token {
  type:
    | "plain"
    | "comment"
    | "string"
    | "keyword"
    | "type"
    | "number"
    | "function"
    | "flag"
    | "operator";
  value: string;
}

const TS_KEYWORDS = new Set([
  "import",
  "from",
  "export",
  "const",
  "let",
  "var",
  "async",
  "await",
  "function",
  "return",
  "if",
  "else",
  "for",
  "of",
  "in",
  "new",
  "type",
  "interface",
  "true",
  "false",
  "null",
  "undefined",
  "try",
  "catch",
  "throw",
  "as",
  "typeof",
]);

const TS_TYPES = new Set([
  "string",
  "number",
  "boolean",
  "unknown",
  "void",
  "Promise",
  "Uint8Array",
  "TaiiEvent",
  "TaiiNetClient",
  "BlobManifest",
  "EpochKeyRing",
  "EncryptedEnvelope",
  "SpaceState",
  "Permissions",
  "StageMediaEngine",
  "Post",
  "Profile",
  "Message",
]);

function tokenizeTypeScript(code: string): Token[] {
  const tokens: Token[] = [];
  const regex =
    /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:_\d+)*(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b(?=\s*\()|\b[A-Za-z_$][A-Za-z0-9_$]*\b|[{}()[\].,:;?+-=<>!&|/*]+)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(code)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: "plain", value: code.slice(lastIndex, match.index) });
    }
    const text = match[0];
    if (text.startsWith("//") || text.startsWith("/*")) {
      tokens.push({ type: "comment", value: text });
    } else if (
      text.startsWith('"') ||
      text.startsWith("'") ||
      text.startsWith("`")
    ) {
      tokens.push({ type: "string", value: text });
    } else if (/^\d/.test(text)) {
      tokens.push({ type: "number", value: text });
    } else if (TS_KEYWORDS.has(text)) {
      tokens.push({ type: "keyword", value: text });
    } else if (TS_TYPES.has(text)) {
      tokens.push({ type: "type", value: text });
    } else if (
      /^[A-Za-z_$]/.test(text) &&
      code[match.index + text.length] === "("
    ) {
      tokens.push({ type: "function", value: text });
    } else if (/^[A-Za-z_$]/.test(text)) {
      tokens.push({ type: "plain", value: text });
    } else {
      tokens.push({ type: "operator", value: text });
    }
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < code.length) {
    tokens.push({ type: "plain", value: code.slice(lastIndex) });
  }
  return tokens;
}

function tokenizeBash(code: string): Token[] {
  const tokens: Token[] = [];
  const regex =
    /(#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|--?[a-zA-Z0-9_-]+|\b(?:bun|bunx|npm|npx|git|curl|export|sudo|systemctl)\b|[|&;<>\\])/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(code)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: "plain", value: code.slice(lastIndex, match.index) });
    }
    const text = match[0];
    if (text.startsWith("#")) {
      tokens.push({ type: "comment", value: text });
    } else if (text.startsWith('"') || text.startsWith("'")) {
      tokens.push({ type: "string", value: text });
    } else if (text.startsWith("-")) {
      tokens.push({ type: "flag", value: text });
    } else if (/^[a-z]+$/.test(text)) {
      tokens.push({ type: "keyword", value: text });
    } else {
      tokens.push({ type: "operator", value: text });
    }
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < code.length) {
    tokens.push({ type: "plain", value: code.slice(lastIndex) });
  }
  return tokens;
}

function tokenizeJson(code: string): Token[] {
  const tokens: Token[] = [];
  const regex =
    /("(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(code)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: "plain", value: code.slice(lastIndex, match.index) });
    }
    const text = match[0];
    if (text.startsWith('"')) {
      const isKey = code.slice(regex.lastIndex).trimStart().startsWith(":");
      tokens.push({ type: isKey ? "type" : "string", value: text });
    } else if (text === "true" || text === "false" || text === "null") {
      tokens.push({ type: "keyword", value: text });
    } else {
      tokens.push({ type: "number", value: text });
    }
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < code.length) {
    tokens.push({ type: "plain", value: code.slice(lastIndex) });
  }
  return tokens;
}

const TOKEN_CLASSES: Record<Token["type"], string> = {
  plain: "text-zinc-200",
  comment: "text-zinc-500 italic",
  string: "text-emerald-300",
  keyword: "text-sky-400 font-medium",
  type: "text-amber-300",
  number: "text-violet-300",
  function: "text-cyan-300",
  flag: "text-amber-300",
  operator: "text-zinc-400",
};

interface CodeBlockProps {
  code: string;
  language?: CodeLanguage;
  filename?: string;
  testId?: string;
}

/**
 * Lightweight, zero-dependency syntax-highlighted code block with copy button.
 * Keeps dark obsidian code styling cleanly legible in both Dark and Light themes (`data-keep-dark`).
 */
export function CodeBlock({
  code,
  language = "typescript",
  filename,
  testId,
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const tokens = useMemo(() => {
    const trimmed = code.trimEnd();
    if (language === "bash") return tokenizeBash(trimmed);
    if (language === "json") return tokenizeJson(trimmed);
    return tokenizeTypeScript(trimmed);
  }, [code, language]);

  const handleCopy = async () => {
    await navigator.clipboard?.writeText(code.trimEnd()).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div
      data-testid={testId}
      data-keep-dark="true"
      className="border border-zinc-800 bg-[#09090b] overflow-hidden"
    >
      <div className="flex items-center justify-between gap-2 border-b border-zinc-800 bg-[#0e0e11] px-3.5 py-2">
        <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-wider text-zinc-400">
          <span className="border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] text-emerald-400">
            {language}
          </span>
          {filename && <span className="normal-case text-zinc-300">{filename}</span>}
        </div>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 border border-zinc-700 bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-zinc-200 hover:border-zinc-500 hover:bg-zinc-800 transition"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" /> Copied
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" /> Copy
            </>
          )}
        </button>
      </div>
      <pre className="p-4 font-mono text-[12px] leading-relaxed overflow-x-auto">
        <code>
          {tokens.map((tok, idx) => (
            <span key={idx} className={TOKEN_CLASSES[tok.type]}>
              {tok.value}
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}
