const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'docs/help');
const version = require('../package.json').version;
const pages = [
  { slug: 'index', title: '帮助中心', group: '开始使用', description: '按任务查找图文操作步骤' },
  { slug: 'getting-started', title: '安装与首次使用', group: '开始使用', description: '选择安装包，按需开启备份和锁定' },
  { slug: 'hosts', title: '主机连接与收藏', group: '连接与文件', description: '认证方式、服务器指纹、分组与收藏' },
  { slug: 'files', title: '终端与文件传输', group: '连接与文件', description: '传输、递归删除、压缩解压与操作记录' },
  { slug: 'forwarding', title: '端口转发', group: '网络与配置', description: '本地和远程 TCP 规则的配置与管理' },
  { slug: 'keys-snippets', title: '密钥与命令片段', group: '网络与配置', description: '导入 SSH 私钥，插入常用命令' },
  { slug: 'vpn', title: 'VPN 配置与连接', group: '网络与配置', description: '导入、手动录入、授权与连接排查' },
  { slug: 'backup-sync', title: '资源备份与工作台锁定', group: '资料与设置', description: '加密快照、备份恢复、解锁口令与密保' },
  { slug: 'troubleshooting', title: '常见问题', group: '资料与设置', description: '安装、认证、解压、钥匙串与口令问题' }
];
const escapeHTML = value => String(value).replace(/[&<>"']/g, character => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[character]));

function linkTarget(target) {
  if (target === '../../website/downloads.html') return '../downloads.html';
  if (/^https:\/\//.test(target)) return new URL(target).href;
  if (/^#[A-Za-z0-9-]+$/.test(target)) return target;
  const match = target.match(/^([a-z-]+)\.md(#[A-Za-z0-9-]+)?$/);
  if (!match || !pages.some(page => page.slug === match[1])) throw new Error(`Unsupported help link: ${target}`);
  return `${match[1]}.html${match[2] || ''}`;
}

function inline(text) {
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^\s)]+)\)/g;
  let result = ''; let offset = 0;
  for (const match of text.matchAll(pattern)) {
    result += escapeHTML(text.slice(offset, match.index));
    if (match[1]) result += `<code>${escapeHTML(match[1])}</code>`;
    else if (match[2]) result += `<strong>${escapeHTML(match[2])}</strong>`;
    else result += `<a href="${escapeHTML(linkTarget(match[4]))}">${escapeHTML(match[3])}</a>`;
    offset = match.index + match[0].length;
  }
  return result + escapeHTML(text.slice(offset));
}

function renderMarkdown(markdown, output) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const html = []; const headings = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    if (!line.trim()) { index++; continue; }
    if (/^```/.test(line)) {
      const code = []; index++;
      while (index < lines.length && !/^```\s*$/.test(lines[index])) code.push(lines[index++]);
      if (index === lines.length) throw new Error('Unclosed help code block');
      html.push(`<pre><code>${escapeHTML(code.join('\n'))}</code></pre>`); index++; continue;
    }
    const heading = line.match(/^(#{1,3}) (.+)$/);
    if (heading) {
      const level = heading[1].length;
      const id = level === 1 ? 'page-title' : `section-${headings.length + 1}`;
      if (level !== 1) headings.push({id, title:heading[2]});
      html.push(`<h${level} id="${id}">${inline(heading[2])}</h${level}>`); index++; continue;
    }
    const image = line.match(/^!\[([^\]]*)\]\(([^\s)]+)\)$/);
    if (image) {
      const filename = path.resolve(source, image[2]);
      const images = path.join(root, 'docs/images');
      if (!filename.startsWith(images + path.sep) || !/\.png$/i.test(filename) || !fs.statSync(filename).isFile()) throw new Error(`Unsupported help image: ${image[2]}`);
      const relative = path.relative(images, filename);
      const destination = path.join(output, 'assets/help', relative);
      fs.mkdirSync(path.dirname(destination), {recursive:true}); fs.copyFileSync(filename, destination);
      const url = `../assets/help/${relative.split(path.sep).join('/')}`;
      html.push(`<figure class="help-figure"><a href="${escapeHTML(url)}" aria-label="${escapeHTML(image[1])}，查看原图"><img src="${escapeHTML(url)}" alt="${escapeHTML(image[1])}" loading="lazy" decoding="async"></a><figcaption>${escapeHTML(image[1])}<span>点击图片查看原图</span></figcaption></figure>`); index++; continue;
    }
    if (line.startsWith('|') && /^\|\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|\s*$/.test(lines[index + 1] || '')) {
      const cells = row => row.trim().slice(1, -1).split('|').map(cell => inline(cell.trim()));
      const header = cells(line); const rows = []; index += 2;
      while (index < lines.length && /^\|.*\|\s*$/.test(lines[index])) {
        const values = cells(lines[index++]);
        if (values.length !== header.length) throw new Error('Invalid help table column count');
        rows.push(`<tr>${values.map(value => `<td>${value}</td>`).join('')}</tr>`);
      }
      html.push(`<div class="help-table-wrap"><table><thead><tr>${header.map(value => `<th scope="col">${value}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`); continue;
    }
    if (/^(?:- |\d+\. )/.test(line)) {
      const ordered = /^\d+\. /.test(line); const list = [];
      const marker = ordered ? /^\d+\. / : /^- /;
      while (index < lines.length && marker.test(lines[index])) list.push(`<li>${inline(lines[index++].replace(marker, ''))}</li>`);
      html.push(`<${ordered ? 'ol' : 'ul'}>${list.join('')}</${ordered ? 'ol' : 'ul'}>`); continue;
    }
    if (line.startsWith('> ')) {
      const quote = [];
      while (index < lines.length && lines[index].startsWith('> ')) quote.push(lines[index++].slice(2));
      html.push(`<blockquote><p>${inline(quote.join(' '))}</p></blockquote>`); continue;
    }
    const paragraph = [line]; index++;
    while (index < lines.length && lines[index].trim() && !/^(?:#|!\[|```|- |\d+\. |> )/.test(lines[index])) paragraph.push(lines[index++]);
    html.push(`<p>${inline(paragraph.join(' '))}</p>`);
  }
  return {html:html.join('\n'), headings};
}

function navigation(current) {
  let group; const links = [];
  for (const page of pages) {
    if (page.group !== group) { group = page.group; links.push(`<p class="help-nav-group">${escapeHTML(group)}</p>`); }
    links.push(`<a href="${page.slug}.html"${page.slug === current.slug ? ' aria-current="page"' : ''}>${escapeHTML(page.title)}</a>`);
  }
  return links.join('');
}

function buildHelp(output) {
  fs.mkdirSync(path.join(output, 'help'), {recursive:true});
  for (const [index, page] of pages.entries()) {
    const rendered = renderMarkdown(fs.readFileSync(path.join(source, `${page.slug}.md`), 'utf8'), output);
    const nav = navigation(page);
    const adjacent = [pages[index-1], pages[index+1]].map((item, position) => item ? `<a href="${item.slug}.html"><small>${position ? '下一篇' : '上一篇'}</small><span>${escapeHTML(item.title)} ${position ? '→' : '←'}</span></a>` : '<span></span>').join('');
    const contents = rendered.headings.map(heading => `<a href="#${heading.id}">${escapeHTML(heading.title)}</a>`).join('');
    const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="${escapeHTML(page.description)} — Ternest 图文使用手册"><meta name="theme-color" content="#f7f9fc"><title>${escapeHTML(page.title)} — Ternest 使用手册</title><link rel="icon" href="../assets/mark.svg" type="image/svg+xml"><link rel="stylesheet" href="../styles.css"></head>
<body><a class="skip-link" href="#main">跳到正文</a><header class="site-header wrap"><a class="brand" href="../index.html" aria-label="Ternest 首页"><img src="../assets/mark.svg" width="32" height="32" alt=""><span>Ternest</span></a><nav aria-label="主导航"><a href="../index.html#features">功能</a><a href="../downloads.html">下载</a><a href="index.html" aria-current="page">手册</a><a href="https://github.com/F1nnCheung/Ternest">GitHub ↗</a></nav></header>
<div class="help-layout wrap"><aside class="help-sidebar"><a class="help-home" href="index.html">Ternest 使用手册</a><nav aria-label="手册章节">${nav}</nav></aside><div class="help-content"><details class="help-mobile-nav"><summary>浏览手册目录</summary><nav aria-label="移动版手册章节">${nav}</nav></details><main id="main" class="help-article" tabindex="-1" aria-labelledby="page-title"><p class="product-label"><span class="connection-dot" aria-hidden="true"></span>使用手册 · v${escapeHTML(version)}</p>${rendered.html}<nav class="help-adjacent" aria-label="相邻章节">${adjacent}</nav></main></div><aside class="help-on-page"><nav aria-label="本页内容"><p>本页内容</p>${contents}</nav></aside></div>
<footer class="site-footer wrap"><a class="brand" href="../index.html"><img src="../assets/mark.svg" width="28" height="28" alt=""><span>Ternest</span></a><p>本地优先，开源共建</p><nav aria-label="页脚"><a href="../downloads.html">下载安装</a><a href="index.html">使用手册</a><a href="https://github.com/F1nnCheung/Ternest/issues">反馈问题</a></nav></footer></body></html>`;
    fs.writeFileSync(path.join(output, 'help', `${page.slug}.html`), html);
  }
  return pages.length;
}

module.exports = { buildHelp, renderMarkdown, linkTarget };
