const test = require('node:test');
const assert = require('node:assert/strict');
const { renderMarkdown, linkTarget } = require('../scripts/build-help.cjs');

test('help Markdown escapes raw HTML and code while emitting local HTML chapter links', () => {
  const markdown = '# 使用手册\n\n<script>alert("fixture")</script>\n\n## 连接\n\n查看 [主机](hosts.md)、**认证**和 `ssh <host>`。\n\n1. 打开主机\n2. 核对指纹\n\n```sh\nprintf "<example>"\n```';
  const result = renderMarkdown(markdown, 'unused');
  assert.doesNotMatch(result.html, /<script>/);
  assert.match(result.html, /&lt;script&gt;/);
  assert.match(result.html, /href="hosts.html"/);
  assert.match(result.html, /<ol><li>打开主机<\/li><li>核对指纹<\/li><\/ol>/);
  assert.match(result.html, /<pre><code>printf &quot;&lt;example&gt;&quot;<\/code><\/pre>/);
  assert.deepEqual(result.headings, [{ id:'section-1', title:'连接' }]);
});

test('help links and images cannot escape supported destinations or execute scripts', () => {
  for (const value of ['javascript:alert(1)', 'data:text/html,example', '//untrusted.example', '../private.md', 'unknown.md']) assert.throws(() => linkTarget(value), /Unsupported help link/);
  assert.equal(linkTarget('../../website/downloads.html'), '../downloads.html');
  assert.equal(linkTarget('files.md#section-1'), 'files.html#section-1');
  assert.throws(() => renderMarkdown('![private](../../package.json)', 'unused'), /Unsupported help image/);
  assert.throws(() => renderMarkdown('```sh\nunclosed', 'unused'), /Unclosed help code block/);
});
