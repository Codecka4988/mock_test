import React from "react";
import katex from "katex";

function balanceBraces(expr) {
  let open = 0;
  let result = "";
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === "{") {
      open++;
      result += ch;
    } else if (ch === "}") {
      if (open > 0) {
        open--;
        result += ch;
      }
      // Drop unmatched closing braces that crash KaTeX
    } else {
      result += ch;
    }
  }
  if (open > 0) {
    result += "}".repeat(open);
  }
  return result;
}

function sanitizeMathExpression(raw) {
  let s = raw
    .trim()
    // Collapse accidental double backslashes before LaTeX commands (\\frac -> \frac)
    .replace(/\\\\([a-zA-Z]+)/g, "\\$1")
    // Normalize non-breaking spaces
    .replace(/\u00A0/g, " ")
    // Fix unbraced commands after ^ or _ (e.g., 140^\circ -> 140^{\circ})
    .replace(/([\^_])(\\[a-zA-Z]+)/g, "$1{$2}")
    // Fix common Gemini LaTeX typos
    .replace(/\\degree\b/g, "^{\\circ}")
    .replace(/\\angstrom\b/g, "\\text{\\AA}")
    .replace(/\\ohm\b/g, "\\Omega");

  if (!/\\begin\{(array|matrix|pmatrix|bmatrix|vmatrix|cases|aligned)\}/.test(s)) {
    s = s.replace(/\s*\n\s*/g, " ");
    s = s.replace(/(?<!\\)&/g, "\\&");
  }

  return balanceBraces(s);
}

function fallbackReadableText(math) {
  return math
    .replace(/\\xrightarrow(?:\[([^\]]*)\])?\{([^}]*)\}/g, (_, below, above) =>
      below ? ` —[${above} / ${below}]→ ` : ` —[${above}]→ `
    )
    .replace(/\\(?:text|textrm|mathrm|mathbf|textbf)\{([^{}]*)\}/g, "$1")
    .replace(/\\circ/g, "°")
    .replace(/\\times/g, "×")
    .replace(/\\pm/g, "±")
    .replace(/\\rightarrow|\\to/g, "→")
    .replace(/[{}]/g, "");
}

function renderKatex(math, displayMode = false, key = 0) {
  const sanitizedMath = sanitizeMathExpression(math);
  if (!sanitizedMath) return null;

  try {
    const html = katex.renderToString(sanitizedMath, {
      displayMode,
      throwOnError: true, // Catch errors so we can render clean fallback instead of red error text
      strict: false,
      trust: true
    });
    return (
      <span
        key={key}
        className={displayMode ? "block my-2 overflow-x-auto" : "inline"}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  } catch {
    // Graceful readable fallback — never show red LaTeX error dumps to candidates
    return (
      <span key={key} className="font-medium">
        {fallbackReadableText(sanitizedMath)}
      </span>
    );
  }
}

function renderFormattedText(rawText) {
  if (!rawText) return null;
  let str = String(rawText).trim();

  // 0. Convert escaped literal "\n" (not valid LaTeX commands like \nu, \neq, \nabla) into real newlines
  str = str.replace(/\\n(?![a-zA-Z])/g, "\n");

  // 1. Fix odd/unclosed single $ delimiters
  const withoutDouble = str.replace(/\$\$[\s\S]+?\$\$/g, "");
  const singleDollarCount = (withoutDouble.match(/(?<!\\)\$/g) || []).length;
  if (singleDollarCount % 2 === 1) {
    str = `${str}$`;
  }

  // 2. If no $ delimiters exist and string has LaTeX commands or bare _ / ^ sub/superscripts, render as math
  if (!/(?<!\\)\$/.test(str)) {
    const hasLatexCmd = /\\[a-zA-Z]+|[\^_](?:\{[^}]+\}|[0-9a-zA-Z+-])/.test(str);
    if (hasLatexCmd) {
      return renderKatex(str, false, 0);
    }
    return <span className="whitespace-pre-line leading-relaxed">{str}</span>;
  }

  // 3. Split by $$...$$, \[...\], $...$, and \(...\) blocks cleanly
  const parts = str.split(
    /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|(?<!\\)\$(?:\\.|[^$\\])+?(?<!\\)\$|\\\([\s\S]+?\\\))/g
  );

  return (
    <span className="whitespace-pre-line leading-relaxed">
      {parts.map((part, index) => {
        if (!part) return null;

        if (part.startsWith("$$") && part.endsWith("$$")) {
          return renderKatex(part.slice(2, -2), true, index);
        }
        if (part.startsWith("\\[") && part.endsWith("\\]")) {
          return renderKatex(part.slice(2, -2), true, index);
        }
        if (part.startsWith("$") && part.endsWith("$")) {
          return renderKatex(part.slice(1, -1), false, index);
        }
        if (part.startsWith("\\(") && part.endsWith("\\)")) {
          return renderKatex(part.slice(2, -2), false, index);
        }

        // 4. Fallback for stray bare sub/superscript tokens outside $...$
        const subParts = part.split(
          /([a-zA-Z0-9\])]+(?:[\^_](?:\{[^}]+\}|[0-9a-zA-Z+-]))+)/g
        );
        return (
          <span key={index}>
            {subParts.map((sub, sIdx) =>
              /[\^_](?:\{[^}]+\}|[0-9a-zA-Z+-])/.test(sub)
                ? renderKatex(sub, false, `${index}-${sIdx}`)
                : <span key={`${index}-${sIdx}`}>{sub}</span>
            )}
          </span>
        );
      })}
    </span>
  );
}

export default function LatexRenderer({ text }) {
  if (text === null || text === undefined) return null;
  const normalized = String(text).replace(/\\n(?![a-zA-Z])/g, "\n").trim();

  // Detect Multi-Column Match-the-Following questions (COLUMN-I / COLUMN-II / COLUMN-III or List-I / List-II)
  const colRegex = /(?:^|\n)\s*((?:COLUMN|List)\s*[-–—]?\s*(?:I{1,3}|IV|[1-4])(?:\s*\([^)]*\))?)\s*\n/gi;
  const matches = [...normalized.matchAll(colRegex)];

  if (matches.length >= 2) {
    const introText = normalized.slice(0, matches[0].index).trim();
    const columns = matches.map((match, idx) => {
      const header = match[1].trim();
      const bodyStart = match.index + match[0].length;
      const bodyEnd = idx + 1 < matches.length ? matches[idx + 1].index : normalized.length;
      const body = normalized.slice(bodyStart, bodyEnd).trim();
      return { header, body };
    });

    const gridColsClass =
      columns.length === 2
        ? "grid-cols-1 md:grid-cols-2"
        : columns.length === 3
        ? "grid-cols-1 md:grid-cols-3"
        : "grid-cols-1 md:grid-cols-2 lg:grid-cols-4";

    return (
      <div className="space-y-3">
        {introText && <div>{renderFormattedText(introText)}</div>}
        <div className={`grid ${gridColsClass} gap-6 border border-gray-300 rounded bg-gray-50/60 p-4`}>
          {columns.map((col, idx) => (
            <div key={idx} className="space-y-1.5">
              <div className="font-bold text-gray-900 border-b border-gray-300 pb-1">
                {renderFormattedText(col.header)}
              </div>
              <div className="space-y-1 text-gray-800">
                {renderFormattedText(col.body)}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return renderFormattedText(normalized);
}
