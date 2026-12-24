// The guides as web pages, made from README.md and docs/: for the dashboard, the Start menu and the package.
// Reads only the markup those files use: headings, paragraphs, lists, tables, quotes, code, links, bold and italic.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const GUIDES = { // page -> file, title, what it is for
  use: ['README.md', 'Using Heat Watch', 'Setting up a site, every shift, what the levels mean, and what to do when something goes wrong.'],
  install: ['docs/install.md', 'Installing', 'For whoever looks after the computer and the network.'],
  wearables: ['docs/wearables.md', 'Straps and phones', 'What to buy, and what may go underground.'],
  notice: ['docs/worker-notice.md', 'Notice to workers', 'A draft to fill in and give to everyone before they are monitored.'],
  results: ['docs/validation-results.md', 'How good the warnings are', 'How they were tested, and what was not.'],
  study: ['docs/validation-protocol.md', 'Plan for a study', 'A draft, for trying Heat Watch beside your own checks.'],
  technical: ['docs/technical.md', 'Technical guide', 'Options, files, security, sending readings, and how the warning is worked out.'],
};

const STYLE = `:root { color-scheme: light dark; --page: #e9e9e7; --paper: #fff; --ink: #16181a; --soft: #4b4e52; --line: #d4d4d1; --link: #1f5fb0; }
@media (prefers-color-scheme: dark) { :root { --page: #101214; --paper: #191c1f; --ink: #eceded; --soft: #a9adb2; --line: #34383d; --link: #7db4f5; } }
body { margin: 0; background: var(--page); color: var(--ink); font: 17px/1.55 "Segoe UI", system-ui, sans-serif; }
nav { padding: 14px 24px; background: #1b2023; color: #fff; } nav a { color: #fff; font-weight: 600; text-decoration: none; }
main { box-sizing: border-box; max-width: 860px; margin: 24px auto; padding: 32px 44px 44px; background: var(--paper); border-radius: 12px; }
h1 { margin: 0 0 16px; font-size: 32px; line-height: 1.2; } h2 { margin: 36px 0 10px; padding-top: 18px; border-top: 1px solid var(--line); font-size: 23px; } h3 { margin: 24px 0 8px; font-size: 18px; }
a { color: var(--link); } li { margin: 5px 0; } small { display: block; color: var(--soft); font-size: 15px; }
table { width: 100%; margin: 14px 0; border-collapse: collapse; font-size: 15.5px; } th, td { padding: 8px 12px 8px 0; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
code { font: 14px Consolas, ui-monospace, monospace; background: var(--page); padding: 1px 5px; border-radius: 4px; overflow-wrap: anywhere; } pre { padding: 14px 16px; background: var(--page); border-radius: 8px; overflow: auto; } pre code { padding: 0; background: none; }
blockquote { margin: 16px 0; padding: 4px 20px; border-left: 5px solid #e0a800; background: var(--page); }
@media (max-width: 600px) { main { margin: 0; padding: 22px 18px; border-radius: 0; } td, th { min-width: 90px; } main { overflow-x: auto; } }
@media print { :root { --page: #fff; --paper: #fff; --ink: #000; --soft: #333; } nav { display: none; } main { max-width: none; margin: 0; padding: 0; } body { font-size: 11pt; } h2 { break-after: avoid; } tr, li { break-inside: avoid; } @page { margin: 18mm; } }
`;

const esc = text => text.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
const slug = text => text.toLowerCase().replace(/[^\w\s-]/g, '').trim().replace(/\s/g, '-');

function link(text, to) {
  if (/^https?:|^#/.test(to)) return `<a href="${to}"${to[0] === '#' ? '' : ' target="_blank" rel="noopener"'}>${text}</a>`;
  const [file, at] = to.split('#'), page = Object.keys(GUIDES).find(p => path.basename(GUIDES[p][0]) === path.basename(file));
  return page ? `<a href="${page}.html${at ? `#${at}` : ''}">${text}</a>` : text; // a file that is not a guide: its name is enough
}
function inline(text) {
  const code = [];
  const out = esc(text.replace(/`([^`]+)`/g, (_, c) => `\u0001${code.push(c) - 1}\u0001`)) // nothing inside code is markup
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, to) => link(t, to))
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(\S.*?)\*/g, '<em>$1</em>').replace(/&#38;nbsp;/g, '&nbsp;');
  return out.replace(/\u0001(\d+)\u0001/g, (_, i) => `<code>${esc(code[i])}</code>`);
}

const ITEM = /^(?:[-*]|\d+\.) +/, cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim()));
function blocks(lines) {
  const out = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i], until = test => { const from = i; while (i < lines.length && test(lines[i])) i++; return lines.slice(from, i); };
    if (!line.trim()) { i++; continue; }
    const heading = /^(#{1,4}) +(.+)$/.exec(line);
    if (heading) {
      out.push(`<h${heading[1].length} id="${slug(heading[2])}">${inline(heading[2])}</h${heading[1].length}>`);
      i++;
    } else if (line.startsWith('```')) {
      i++;
      out.push(`<pre><code>${esc(until(l => !l.startsWith('```')).join('\n'))}</code></pre>`);
      i++;
    } else if (line.startsWith('>')) {
      out.push(`<blockquote>${blocks(until(l => l.startsWith('>')).map(l => l.replace(/^> ?/, '')))}</blockquote>`);
    } else if (line.startsWith('|')) {
      const [head, , ...rows] = until(l => l.startsWith('|')).map(cells), row = (r, t) => `<tr>${r.map(c => `<${t}>${c}</${t}>`).join('')}</tr>`;
      out.push(`<table>${head.some(Boolean) ? `<thead>${row(head, 'th')}</thead>` : ''}<tbody>${rows.map(r => row(r, 'td')).join('')}</tbody></table>`);
    } else if (ITEM.test(line)) {
      const tag = /^\d/.test(line) ? 'ol' : 'ul', items = [];
      while (i < lines.length && ITEM.test(lines[i])) {
        const first = lines[i++].replace(ITEM, '');
        const rest = until(l => (l.trim() ? /^ {2}/.test(l) : /^ {2}/.test(lines[i + 1] ?? ''))).map(l => l.replace(/^ {2,3}/, ''));
        items.push(`<li>${blocks([first, ...rest]).replace(/^<p>([^]*?)<\/p>/, '$1')}</li>`);
      }
      out.push(`<${tag}>${items.join('')}</${tag}>`);
    } else {
      out.push(`<p>${inline(until(l => l.trim() && !/^(#|```|>|\|)/.test(l) && !(ITEM.test(l) && l !== line)).join(' '))}</p>`);
    }
  }
  return out.join('\n');
}
const html = markdown => blocks(markdown.replace(/\r/g, '').split('\n'));

const around = (title, content, { style = '<link rel="stylesheet" href="style.css">', home = 'index.html' } = {}) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>${style}</head>
<body>${home ? `<nav><a href="${home}">Heat Watch: all guides</a></nav>` : ''}<main>
${content}
</main></body></html>
`;

const list = (folder = '') => `<ul>${Object.entries(GUIDES).map(([page, [, title, about]]) => `<li><a href="${folder}${page}.html">${title}</a><small>${about}</small></li>`).join('')}</ul>`;

// name: a page above, 'index' or 'style'. Null when there is none.
function guide(name, options) {
  if (name === 'style') return STYLE;
  if (name === 'index') return around('Heat Watch: guides', `<h1>Heat Watch: guides</h1>${list()}`, { ...options, home: '' });
  if (!Object.hasOwn(GUIDES, name)) return null;
  return around(`Heat Watch: ${GUIDES[name][1]}`, html(fs.readFileSync(path.join(ROOT, GUIDES[name][0]), 'utf8')), options);
}

// All of them in a folder, each complete in itself.
function write(folder) {
  fs.mkdirSync(folder, { recursive: true });
  for (const name of ['index', ...Object.keys(GUIDES)]) fs.writeFileSync(path.join(folder, `${name}.html`), guide(name, { style: `<style>${STYLE}</style>` }));
}

module.exports = { GUIDES, STYLE, around, guide, html, list, write };
