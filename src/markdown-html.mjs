// 零依赖、安全转义的 Markdown → HTML 渲染器（用于生成 YApi 接口的 desc 字段）
// YApi 1.12.0 预览页的「备注」用 dangerouslySetInnerHTML 渲染 desc（HTML），编辑页「备注」绑定 markdown；
// 因此 desc 必须是最终 markdown 渲染后的 HTML（等价 YApi 编辑器 editor.getHtml()），两者内容一致。
//
// 支持的 Markdown 语法（覆盖 buildMarkdown 会输出的内容及常见手写描述）：
// - 标题 h1-h6（ATX `#`）、段落/换行（段落内换行转 <br>）
// - 加粗 **x** / __x__、斜体 *x* / _x_、删除线 ~~x~~、行内代码 `x` / ``x``
// - 链接 [text](url "title")（仅允许安全协议/相对地址，拒绝 javascript:/vbscript:/data:/file:）
// - 引用 `>`、有序/无序列表（含缩进嵌套）、围栏代码块（```ts / ~~~ 等 → <pre><code class="language-ts">）
// - GFM 表格（含 `\|` 转义与 :--- / :---: / ---: 对齐）、水平线 `---` / `***` / `___`
// - 所有文本与属性值经过 HTML 转义；原始 HTML 标签不会被透传执行（仅把 markdown 中显式的字面 <br> 还原为换行）

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const TOKEN_RE = /\u0000T(\d+)\u0001/g;
const ESCAPABLE_RE = /\\([\\`*_{}\[\]()#+\-.!|~])/g;
const HR_RE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;

function sanitizeUrl(raw) {
  const url = String(raw ?? "").trim();
  if (!url) return "";
  // 移除控制字符与空白后检查协议，防止 `java\nscript:` 之类绕过
  const compact = url.replace(/[\u0000-\u0020\u007f]+/g, "");
  if (/^(?:javascript|vbscript|data|file):/i.test(compact)) return "";
  return url;
}

function restoreTokens(text, tokens) {
  if (tokens.length === 0) return text;
  let out = text;
  let guard = 0;
  while (TOKEN_RE.test(out) && guard < 3) {
    TOKEN_RE.lastIndex = 0;
    out = out.replace(TOKEN_RE, (match, index) => {
      const value = tokens[Number(index)];
      return value === undefined ? match : value;
    });
    guard += 1;
  }
  return out;
}

function extractCodeSpans(source, stash) {
  let out = "";
  let i = 0;
  while (i < source.length) {
    if (source[i] !== "`") {
      out += source[i];
      i += 1;
      continue;
    }
    let runEnd = i;
    while (runEnd < source.length && source[runEnd] === "`") runEnd += 1;
    const run = runEnd - i;
    let search = runEnd;
    let closeAt = -1;
    while (search < source.length) {
      const idx = source.indexOf("`", search);
      if (idx === -1) break;
      let end = idx;
      while (end < source.length && source[end] === "`") end += 1;
      if (end - idx === run) {
        closeAt = idx;
        break;
      }
      search = end;
    }
    if (closeAt === -1) {
      out += source.slice(i, runEnd);
      i = runEnd;
      continue;
    }
    let code = source.slice(runEnd, closeAt).replace(/\n/g, " ");
    if (code.length >= 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim() !== "") {
      code = code.slice(1, -1);
    }
    out += stash(`<code>${escapeHtml(code)}</code>`);
    i = closeAt + run;
  }
  return out;
}

function renderInline(input) {
  let working = String(input ?? "");
  const tokens = [];
  const stash = (html) => {
    const index = tokens.length;
    tokens.push(html);
    return `\u0000T${index}\u0001`;
  };

  // 1) 行内代码优先（代码内的 * _ [ ] | < > 等不参与后续语法与 HTML 解析）
  working = extractCodeSpans(working, stash);

  // 2) 链接 [text](url "title")（允许 URL 中含一层成对括号，如 javascript:alert(1) 也能整体识别并拦截）
  working = working.replace(/\[([^\]\n]+)\]\(((?:[^()\n]|\([^()\n]*\))*)\)/g, (whole, label, destination) => {
    let url = destination.trim();
    let title = "";
    const withTitle = url.match(/^(\S+)\s+["']([^"']*)["']$/);
    if (withTitle) {
      url = withTitle[1];
      title = withTitle[2];
    }
    if (url.startsWith("<") && url.endsWith(">")) url = url.slice(1, -1);
    const inner = renderInline(label);
    const safe = sanitizeUrl(url);
    if (!safe) return stash(inner);
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
    return stash(`<a href="${escapeHtml(safe)}"${titleAttr}>${inner}</a>`);
  });

  // 3) 反斜杠转义的标点（如表格中的 \|）转为字面字符，避免被强调/表格语法误伤
  working = working.replace(ESCAPABLE_RE, (whole, ch) => stash(escapeHtml(ch)));

  // 4) HTML 转义；仅还原 markdown 中显式写的字面 <br>（buildMarkdown 表格单元格换行使用）
  working = escapeHtml(working).replace(/&lt;br\s*\/?&gt;/gi, "<br>");

  // 5) 删除线 / 加粗 / 斜体（顺序：粗体先于斜体；下划线斜体避免命中 snake_case）
  working = working.replace(/~~([^~\n]+?)~~/g, "<del>$1</del>");
  working = working.replace(/\*\*([\s\S]+?)\*\*/g, "<strong>$1</strong>");
  working = working.replace(/__([^_\n]+?)__/g, "<strong>$1</strong>");
  working = working.replace(/\*([^*\n]+?)\*/g, "<em>$1</em>");
  working = working.replace(/(^|[^\w])_([^_\n]+?)_(?![\w])/g, "$1<em>$2</em>");

  // 6) 段落内换行
  working = working.replace(/\n/g, "<br>");

  // 7) 还原行内代码 / 链接 / 转义字符
  return restoreTokens(working, tokens);
}

function leadingIndent(line) {
  const expanded = line.replace(/\t/g, "    ");
  const match = expanded.match(/^ */);
  return match ? match[0].length : 0;
}

function isBlank(line) {
  return /^[ \t]*$/.test(line);
}

function matchListMarker(line) {
  const match = line.match(/^([ \t]*)([-*+]|\d+[.)])[ \t]+(.*)$/);
  if (!match) return null;
  return {
    indent: match[1].replace(/\t/g, "    ").length,
    marker: match[2],
    text: match[3],
  };
}

function isOrderedMarker(marker) {
  return /^\d/.test(marker);
}

function matchFenceOpen(line) {
  const match = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
  if (!match) return null;
  // 反引号围栏的 info string 不能包含反引号（兼容行内代码）
  if (match[1][0] === "`" && match[2].includes("`")) return null;
  return { fence: match[1], info: match[2].trim() };
}

function isFenceClose(line, fence) {
  const ch = fence[0];
  const re = new RegExp(`^ {0,3}${ch === "`" ? "`" : "~"}{${fence.length},}[ \\t]*$`);
  return re.test(line);
}

function splitTableRow(line) {
  let text = line.trim();
  const cells = [];
  let current = "";
  let i = text.startsWith("|") ? 1 : 0;
  for (; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\" && text[i + 1] === "|") {
      // GFM 表格中 \| 表示字面竖线（包括行内代码中的 \|）；在此直接还原为 |，避免影响后续行内解析
      current += "|";
      i += 1;
      continue;
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim() !== "" || !text.endsWith("|")) cells.push(current.trim());
  return cells;
}

function parseAlignments(delimiterLine) {
  const cells = splitTableRow(delimiterLine);
  if (cells.length === 0) return null;
  const aligns = [];
  for (const cell of cells) {
    const clean = cell.replace(/\s+/g, "");
    if (!/^:?-+:?$/.test(clean)) return null;
    const left = clean.startsWith(":");
    const right = clean.endsWith(":");
    aligns.push(left && right ? "center" : right ? "right" : left ? "left" : "");
  }
  return aligns;
}

function isTableStart(lines, i) {
  return lines[i].includes("|") && i + 1 < lines.length && parseAlignments(lines[i + 1]) !== null;
}

function isBlockStart(lines, i) {
  const line = lines[i];
  if (isBlank(line)) return true;
  if (matchFenceOpen(line)) return true;
  if (/^ {0,3}#{1,6}(?:[ \t]+|$)/.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (/^ {0,3}>/.test(line)) return true;
  if (matchListMarker(line)) return true;
  if (isTableStart(lines, i)) return true;
  return false;
}

function dedentLines(subLines) {
  const widths = subLines.filter((line) => line.trim()).map((line) => leadingIndent(line));
  if (widths.length === 0) return subLines.map(() => "");
  const min = Math.min(...widths);
  return subLines.map((line) => {
    if (!line.trim()) return "";
    const expanded = line.replace(/\t/g, "    ");
    return expanded.slice(Math.min(min, expanded.length));
  });
}

function parseList(lines, startIndex) {
  const first = matchListMarker(lines[startIndex]);
  const baseIndent = first.indent;
  const ordered = isOrderedMarker(first.marker);
  const items = [];
  let i = startIndex;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      let next = i + 1;
      while (next < lines.length && isBlank(lines[next])) next += 1;
      if (next < lines.length) {
        const nextMarker = matchListMarker(lines[next]);
        if (
          nextMarker &&
          nextMarker.indent === baseIndent &&
          isOrderedMarker(nextMarker.marker) === ordered
        ) {
          i = next;
          continue;
        }
      }
      break;
    }
    const marker = matchListMarker(line);
    if (marker && marker.indent === baseIndent) {
      if (isOrderedMarker(marker.marker) !== ordered) break;
      items.push({ text: marker.text, sub: [] });
      i += 1;
      continue;
    }
    if (items.length > 0 && leadingIndent(line) > baseIndent) {
      items[items.length - 1].sub.push(line);
      i += 1;
      continue;
    }
    break;
  }
  const itemsHtml = items
    .map((item) => {
      let inner = renderInline(item.text);
      const dedented = dedentLines(item.sub);
      const nonEmpty = dedented.filter((line) => line.trim());
      if (nonEmpty.length > 0) {
        const hasBlock = dedented.some((line) => {
          if (isBlank(line)) return false;
          return (
            Boolean(matchListMarker(line)) ||
            Boolean(matchFenceOpen(line)) ||
            /^#{1,6}[ \t]/.test(line.trim()) ||
            /^>/.test(line.trim()) ||
            HR_RE.test(line)
          );
        });
        if (hasBlock) {
          const nested = renderBlocks(dedented);
          if (nested) inner += nested;
        } else {
          inner += `<br>${nonEmpty.map((line) => renderInline(line.trim())).join("<br>")}`;
        }
      }
      return `<li>${inner}</li>`;
    })
    .join("");
  const tag = ordered ? "ol" : "ul";
  return { html: `<${tag}>${itemsHtml}</${tag}>`, nextIndex: i };
}

function renderBlocks(lines) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i += 1;
      continue;
    }

    // 围栏代码块
    const fence = matchFenceOpen(line);
    if (fence) {
      const codeLines = [];
      i += 1;
      while (i < lines.length && !isFenceClose(lines[i], fence.fence)) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // 跳过结束围栏
      const langRaw = fence.info.split(/\s+/)[0] || "";
      const lang = langRaw.replace(/[^A-Za-z0-9_+-]/g, "");
      const classAttr = lang ? ` class="language-${lang}"` : "";
      const code = escapeHtml(codeLines.join("\n"));
      out.push(`<pre><code${classAttr}>${code}</code></pre>`);
      continue;
    }

    // 标题
    const heading = line.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/);
    if (heading) {
      const level = heading[1].length;
      const content = (heading[2] || "").replace(/[ \t]+#+[ \t]*$/, "");
      out.push(`<h${level}>${renderInline(content)}</h${level}>`);
      i += 1;
      continue;
    }

    // 水平线
    if (HR_RE.test(line)) {
      out.push("<hr>");
      i += 1;
      continue;
    }

    // GFM 表格
    if (isTableStart(lines, i)) {
      const headerCells = splitTableRow(line);
      const aligns = parseAlignments(lines[i + 1]);
      const colCount = headerCells.length;
      i += 2;
      const bodyRows = [];
      while (i < lines.length && !isBlank(lines[i]) && lines[i].includes("|")) {
        // 表格体遇到下一个块级结构（如标题/围栏/引用）时停止
        if (/^ {0,3}(?:#{1,6}[ \t]|`{3,}|~{3,}|>)/.test(lines[i])) break;
        bodyRows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const renderCell = (tag, text, index) => {
        const align = aligns[index] ? ` align="${aligns[index]}"` : "";
        return `<${tag}${align}>${renderInline(text)}</${tag}>`;
      };
      const headHtml = `<tr>${headerCells.map((cell, idx) => renderCell("th", cell, idx)).join("")}</tr>`;
      const bodyHtml = bodyRows
        .map((row) => {
          const cells = row.slice(0, colCount);
          while (cells.length < colCount) cells.push("");
          return `<tr>${cells.map((cell, idx) => renderCell("td", cell, idx)).join("")}</tr>`;
        })
        .join("");
      out.push(
        `<table><thead>${headHtml}</thead>${bodyHtml ? `<tbody>${bodyHtml}</tbody>` : ""}</table>`,
      );
      continue;
    }

    // 引用块
    if (/^ {0,3}>/.test(line)) {
      const innerLines = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
        innerLines.push(lines[i].replace(/^ {0,3}>[ \t]?/, ""));
        i += 1;
      }
      const inner = renderBlocks(innerLines);
      out.push(inner ? `<blockquote>${inner}</blockquote>` : "<blockquote></blockquote>");
      continue;
    }

    // 有序 / 无序列表
    if (matchListMarker(line)) {
      const list = parseList(lines, i);
      out.push(list.html);
      i = list.nextIndex;
      continue;
    }

    // 段落（连续非空、非块起始行；内部换行转 <br>）
    const paragraphLines = [line];
    i += 1;
    while (i < lines.length && !isBlockStart(lines, i)) {
      paragraphLines.push(lines[i]);
      i += 1;
    }
    out.push(`<p>${renderInline(paragraphLines.join("\n"))}</p>`);
  }
  return out.join("\n");
}

export function renderMarkdownToHtml(markdown) {
  const text = String(markdown ?? "").replace(/\r\n?/g, "\n");
  if (!text.trim()) return "";
  return renderBlocks(text.split("\n"));
}
