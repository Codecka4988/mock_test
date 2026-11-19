import React from "react";
import katex from "katex";

function renderKatex(math, displayMode = false, key = 0) {
  try {
    // Escape standalone & characters when not inside a matrix/array environment
    let sanitizedMath = math.trim();
    if (!/\\begin\{(array|matrix|pmatrix|bmatrix|vmatrix|cases|aligned)\}/.test(sanitizedMath)) {
      sanitizedMath = sanitizedMath.replace(/(?<!\\)&/g, "\\&");
    }

    const html = katex.renderToString(sanitizedMath, {
      displayMode,
      throwOnError: false,
      strict: false
    });
    return <span key={key} dangerouslySetInnerHTML={{ __html: html }} />;
  } catch {
    return <span key={key}>{math}</span>;
  }
}

function renderFormattedText(rawText) {
  if (!rawText) return null;
  let str = String(rawText).trim();

  // 0. Convert escaped literal "\n" (not valid LaTeX commands like \nu, \neq, \nabla) into real newlines
  str = str.replace(/\\n(?![a-zA-Z])/g, "\n");

  // 1. Fix odd/unclosed single $ delimiters
  const withoutDouble = str.replace(/\$\$[\s\S]+?\$\$/g, "");
  const singleDollarCount = (withoutDouble.match(/\$/g) || []).length;
  if (singleDollarCount % 2 === 1) {
    str = `${str}$`;
  }

  // 2. Break out \text{...} / \textrm{...} and plain English words trapped inside inline $...$ math mode
  str = str.replace(/\$([^$\n]+?)\$/g, (fullMatch, inner) => {
    let fixed = inner.replace(/\\(?:text|textrm|mbox)\{([^{}]*)\}/g, "$$$1$$");

    fixed = fixed.replace(
      /(^|\s)([a-zA-Z]{2,}(?:\s+[a-zA-Z]{2,})*)(?=\s|$)/g,
      (m, leadSpace, words) => {
        if (/^(sin|cos|tan|cot|sec|csc|log|ln|lim|max|min|det|exp|mod)$/i.test(words.trim())) {
          return m;
        }
        return `$${leadSpace}${words} $`;
      }
    );
    return `$${fixed}$`.replace(/\$\s*\$/g, " ");
  });

  // Also unwrap any stray \text{...} outside $...$
  str = str.replace(/\\(?:text|textrm|mbox)\{([^{}]*)\}/g, "$1");

  // 3. If no $ delimiters remain and string has LaTeX commands or bare _ / ^ sub/superscripts, render as math
  if (!/\$/.test(str)) {
    const hasLatexCmd = /\\[a-zA-Z]+|[\^_](?:\{[^}]+\}|[0-9a-zA-Z+-])/.test(str);
    if (hasLatexCmd) {
      return renderKatex(str, false, 0);
    }
    return <span className="whitespace-pre-line leading-relaxed">{str}</span>;
  }

  // 4. Split by $$...$$ and $...$ blocks
  const parts = str.split(/(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$)/g);

  return (
    <span className="whitespace-pre-line leading-relaxed">
      {parts.map((part, index) => {
        if (!part) return null;

        if (part.startsWith("$$") && part.endsWith("$$")) {
          return renderKatex(part.slice(2, -2), true, index);
        }
        if (part.startsWith("$") && part.endsWith("$")) {
          return renderKatex(part.slice(1, -1), false, index);
        }

        // 5. Fallback for any stray \command or bare sub/superscript token outside $...$
        const subParts = part.split(
          /(\\[a-zA-Z]{2,}(?:\{[^}]*\})*(?:\^\{[^}]*\}|\^[0-9a-zA-Z+-]+|_\{[^}]*\}|_[0-9a-zA-Z+-]+|\([^)]*\))*|[a-zA-Z0-9\])]+(?:[\^_](?:\{[^}]+\}|[0-9a-zA-Z+-]))+)/g
        );
        return (
          <span key={index}>
            {subParts.map((sub, sIdx) =>
              sub.startsWith("\\") || /[\^_](?:\{[^}]+\}|[0-9a-zA-Z+-])/.test(sub)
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