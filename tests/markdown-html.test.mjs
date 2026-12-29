import test from "node:test";
import assert from "node:assert/strict";
import { escapeHtml, renderMarkdownToHtml } from "../src/markdown-html.mjs";

test("markdown-html：标题 h1-h6、段落、换行、水平线与中文", () => {
  const md = [
    "# 一级标题",
    "",
    "## 二级标题 ##",
    "",
    "### 三级标题",
    "#### 四级标题",
    "##### 五级标题",
    "###### 六级标题",
    "",
    "第一行段落",
    "第二行换行",
    "",
    "---",
    "",
    "***",
    "",
    "___",
    "",
    "中文段落：示例接口文档说明。",
  ].join("\n");
  const html = renderMarkdownToHtml(md);
  assert.ok(html.includes("<h1>一级标题</h1>"));
  assert.ok(html.includes("<h2>二级标题</h2>"));
  assert.ok(html.includes("<h3>三级标题</h3>"));
  assert.ok(html.includes("<h4>四级标题</h4>"));
  assert.ok(html.includes("<h5>五级标题</h5>"));
  assert.ok(html.includes("<h6>六级标题</h6>"));
  assert.ok(html.includes("<p>第一行段落<br>第二行换行</p>"));
  assert.equal((html.match(/<hr>/g) || []).length, 3);
  assert.ok(html.includes("<p>中文段落：示例接口文档说明。</p>"));
  assert.equal(html.includes("\n# "), false, "标题不应残留 markdown 标记");
});

test("markdown-html：加粗、斜体、删除线、行内代码与 HTML 转义", () => {
  const md =
    "**加粗** 和 __双下划线加粗__，*斜体* 和 _下划线斜体_，~~删除线~~，`inline <b> & \"code\"`，``code ` with ` backtick``，snake_case_name 保持原样，一个 \\* 星号。";
  const html = renderMarkdownToHtml(md);
  assert.ok(html.includes("<strong>加粗</strong>"));
  assert.ok(html.includes("<strong>双下划线加粗</strong>"));
  assert.ok(html.includes("<em>斜体</em>"));
  assert.ok(html.includes("<em>下划线斜体</em>"));
  assert.ok(html.includes("<del>删除线</del>"));
  assert.ok(html.includes("<code>inline &lt;b&gt; &amp; &quot;code&quot;</code>"));
  assert.ok(html.includes("<code>code ` with ` backtick</code>"));
  assert.ok(html.includes("snake_case_name"), "snake_case 标识符不应被识别为斜体");
  assert.equal(html.includes("<em>case"), false);
  assert.ok(html.includes("* 星号"));
  assert.equal(html.includes("<b>"), false, "行内代码中的 HTML 必须转义");
});

test("markdown-html：链接安全过滤与属性转义", () => {
  const md = [
    "[示例链接](https://example.test/path?a=1&b=2 \"标题\")",
    "[相对地址](/open/demo?x=1)",
    "[危险1](javascript:alert(1))",
    "[危险2](JaVaScRiPt:alert(1))",
    "[危险3](data:text/html;base64,PHNjcmlwdD4=)",
    "[危险4](vbscript:msgbox(1))",
    "[危险5](file:///etc/passwd)",
    "[换行绕过](java\nscript:alert(1))",
    "[**加粗链接**](https://example.test/bold)",
  ].join("\n\n");
  const html = renderMarkdownToHtml(md);
  assert.ok(
    html.includes(
      '<a href="https://example.test/path?a=1&amp;b=2" title="标题">示例链接</a>',
    ),
  );
  assert.ok(html.includes('<a href="/open/demo?x=1">相对地址</a>'));
  assert.ok(html.includes('<a href="https://example.test/bold"><strong>加粗链接</strong></a>'));
  assert.equal(/href="[^"]*(?:javascript|vbscript|data|file):/i.test(html), false);
  assert.equal(html.includes("<script"), false);
  // 危险链接仅保留文字，不残留危险 URL
  for (const text of ["危险1", "危险2", "危险3", "危险4", "危险5", "换行绕过"]) {
    assert.ok(html.includes(text), `应保留链接文字 ${text}`);
  }
  assert.equal(html.includes("<a>危险"), false);
  assert.equal(html.includes("href=\"\""), false);
});

test("markdown-html：段落/标题/代码/表格中的原始 HTML 与 & 均被转义，字面 <br> 保留换行", () => {
  const md = [
    "段落 <script>alert('x')</script> & <img src=x onerror=alert(1)> 中文",
    "",
    "## 标题 <b>不是标签</b>",
    "",
    "| 列 | 说明 |",
    "| --- | --- |",
    "| `<script>` | a < b & c > d<br>第二行 |",
    "",
    "```ts",
    "const html = '<div onclick=\"x\">' + a; // a < b && c > d",
    "```",
  ].join("\n");
  const html = renderMarkdownToHtml(md);
  assert.equal(html.includes("<script>alert"), false);
  assert.equal(html.includes("<img"), false);
  assert.equal(html.includes("<b>不是标签"), false);
  assert.ok(html.includes("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; &lt;img src=x onerror=alert(1)&gt; 中文"));
  assert.ok(html.includes("<h2>标题 &lt;b&gt;不是标签&lt;/b&gt;</h2>"));
  assert.ok(html.includes("<code>&lt;script&gt;</code>"));
  assert.ok(html.includes("a &lt; b &amp; c &gt; d<br>第二行"));
  assert.ok(html.includes("<pre><code class=\"language-ts\">const html = &#39;&lt;div onclick=&quot;x&quot;&gt;&#39; + a; // a &lt; b &amp;&amp; c &gt; d</code></pre>"));
});

test("markdown-html：引用块、无序/有序列表与嵌套列表", () => {
  const md = [
    "> **注意：** 引用第一行",
    "> 引用第二行",
    "",
    "- 项一",
    "- 项二 **加粗**",
    "  - 嵌套 A",
    "  - 嵌套 B",
    "- 项三",
    "",
    "1. 第一步",
    "2. 第二步",
    "   - 步骤补充",
    "3) 第三步",
    "",
    "* 星号列表",
    "+ 加号列表",
  ].join("\n");
  const html = renderMarkdownToHtml(md);
  assert.ok(html.includes("<blockquote><p><strong>注意：</strong> 引用第一行<br>引用第二行</p></blockquote>"));
  assert.ok(html.includes("<ul><li>项一</li><li>项二 <strong>加粗</strong><ul><li>嵌套 A</li><li>嵌套 B</li></ul></li><li>项三</li></ul>"));
  assert.ok(html.includes("<ol><li>第一步</li><li>第二步<ul><li>步骤补充</li></ul></li><li>第三步</li></ol>"));
  assert.ok(html.includes("<ul><li>星号列表</li><li>加号列表</li></ul>"));
});

test("markdown-html：围栏代码块（语言 class、长围栏、波浪线、HTML 转义、保留换行）", () => {
  const md = [
    "```ts",
    "export function demo(code: string): string {",
    "  // 中文注释 <tag> & \"quote\"",
    "  return code < 'x' ? code : 'y';",
    "}",
    "```",
    "",
    "```",
    "无语言代码块",
    "第二行",
    "```",
    "",
    "~~~json",
    '{"a": 1, "b": "<x>"}',
    "~~~",
    "",
    "````markdown",
    "```ts",
    "const inner = 1;",
    "```",
    "````",
  ].join("\n");
  const html = renderMarkdownToHtml(md);
  assert.ok(
    html.includes(
      '<pre><code class="language-ts">export function demo(code: string): string {\n  // 中文注释 &lt;tag&gt; &amp; &quot;quote&quot;\n  return code &lt; &#39;x&#39; ? code : &#39;y&#39;;\n}</code></pre>',
    ),
  );
  assert.ok(html.includes("<pre><code>无语言代码块\n第二行</code></pre>"));
  assert.ok(html.includes('<pre><code class="language-json">{&quot;a&quot;: 1, &quot;b&quot;: &quot;&lt;x&gt;&quot;}</code></pre>'));
  assert.ok(html.includes('<pre><code class="language-markdown">```ts\nconst inner = 1;\n```</code></pre>'));
});

test("markdown-html：GFM 表格（对齐、转义竖线、行内格式、补齐列）", () => {
  const md = [
    "| 字段 | 类型 | 对齐 |",
    "| --- | :---: | ---: |",
    "| `demoCode` | string | 左 |",
    "| a \\| b | **加粗** | 右 `x\\|y` |",
    "| 少一列 |",
    "| 多 | 出 | 的 | 列 |",
  ].join("\n");
  const html = renderMarkdownToHtml(md);
  assert.ok(html.includes("<table><thead><tr><th>字段</th><th align=\"center\">类型</th><th align=\"right\">对齐</th></tr></thead><tbody>"));
  assert.ok(html.includes("<tr><td><code>demoCode</code></td><td align=\"center\">string</td><td align=\"right\">左</td></tr>"));
  assert.ok(html.includes("<tr><td>a | b</td><td align=\"center\"><strong>加粗</strong></td><td align=\"right\">右 <code>x|y</code></td></tr>"));
  assert.ok(html.includes("<tr><td>少一列</td><td align=\"center\"></td><td align=\"right\"></td></tr>"));
  assert.ok(html.includes("<tr><td>多</td><td align=\"center\">出</td><td align=\"right\">的</td></tr>"));
  assert.equal(html.includes(">列</td>"), false, "超出的列应截断");
  assert.equal(html.includes("| ---"), false);
});

test("markdown-html：空内容与边界输入、escapeHtml", () => {
  assert.equal(renderMarkdownToHtml(""), "");
  assert.equal(renderMarkdownToHtml("   \n\n  "), "");
  assert.equal(renderMarkdownToHtml(null), "");
  assert.equal(renderMarkdownToHtml(undefined), "");
  assert.equal(renderMarkdownToHtml("纯文本无特殊语法"), "<p>纯文本无特殊语法</p>");
  assert.equal(escapeHtml(`<a href="x" title='y'>&`), "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;");
  // 标题后面紧跟非空格 # 不视为标题
  assert.equal(renderMarkdownToHtml("#hashtag"), "<p>#hashtag</p>");
  // 未闭合代码围栏也能安全渲染
  const unclosed = renderMarkdownToHtml("```ts\nconst a = 1;");
  assert.equal(unclosed, '<pre><code class="language-ts">const a = 1;</code></pre>');
});

test("markdown-html：大代码块（约 45KB markdown）转义后体积可控且无原始脚本", () => {
  const line = "const cond = a < b && c > d; // 中文注释 filler `` ` ``";
  const code = Array.from({ length: 700 }, (_, i) => `${line} ${i}`).join("\n");
  const markdown = [
    "**摘要：** 大片段性能测试",
    "",
    "### 前端调用片段（TypeScript）",
    "",
    "```ts",
    code,
    "```",
  ].join("\n");
  assert.ok(markdown.length > 30000 && markdown.length <= 60000);
  const html = renderMarkdownToHtml(markdown);
  assert.ok(html.startsWith("<p><strong>摘要：</strong> 大片段性能测试</p>"));
  assert.ok(html.includes('<pre><code class="language-ts">'));
  assert.ok(html.includes("a &lt; b &amp;&amp; c &gt; d"));
  assert.ok(html.includes("中文注释"));
  assert.equal(html.includes("<script"), false);
  // HTML 体积相对 markdown 增幅可控（转义 + 少量标签），远低于 YApi 2MB JSON 请求体上限
  assert.ok(html.length < markdown.length * 1.6, `html=${html.length} markdown=${markdown.length}`);
  assert.ok(Buffer.byteLength(html, "utf8") < 512 * 1024);
});
