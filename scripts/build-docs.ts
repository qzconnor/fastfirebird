// Erzeugt die API-Website (GitHub Pages) aus README.md, docs/API.md und examples/ als eine eigenständige HTML-Seite
// (ohne Abhängigkeiten): node scripts/build-docs.ts [Ausgabeverzeichnis, Standard docs/site]
//
// Links auf andere Dateien des Repos zeigen auf GitHub, wenn GITHUB_SERVER_URL, GITHUB_REPOSITORY und GITHUB_SHA
// gesetzt sind (GitHub Actions), sonst relativ auf die Dateien im Arbeitsverzeichnis.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, process.argv[2] ?? 'docs/site');
const read = (path: string) => readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n');

const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_SHA } = process.env;
const repoBase =
  GITHUB_SERVER_URL && GITHUB_REPOSITORY ? `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/blob/${GITHUB_SHA ?? 'main'}/` : undefined;
const version = (JSON.parse(read('package.json')) as { version: string }).version;

// ---------------------------------------------------------------------------------------------------- Markdown

interface Heading {
  level: number;
  id: string;
  text: string;
  group: string;
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Anker wie GitHub: klein, ohne Satzzeichen, Leerzeichen als Bindestrich; doppelte mit -1, -2, … */
function slugger(prefix: string): (text: string) => string {
  const seen = new Map<string, number>();
  return (text) => {
    const base =
      prefix +
      text
        .toLowerCase()
        .replace(/<[^>]+>/g, '')
        .replace(/[^\p{L}\p{N}\s_-]/gu, '')
        .trim()
        .replace(/\s/g, '-');
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
}

type LinkMap = (href: string) => string;

function inline(text: string, link: LinkMap): string {
  // Code-Spannen zuerst durch Platzhalter ersetzen, damit in ihnen nichts weiter ersetzt wird,
  // Fettschrift und Links um Code (**`x`**, [`x`](…)) aber trotzdem greifen
  const spans: string[] = [];
  return escapeHtml(text.replace(/`([^`]+)`/g, (_, code: string) => `\uE000${spans.push(code) - 1}\uE000`))
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, href: string) => {
      const target = link(href.replace(/&amp;/g, '&'));
      const external = /^https?:/.test(target);
      return `<a href="${escapeHtml(target)}"${external ? ' target="_blank" rel="noopener"' : ''}>${label}</a>`;
    })
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])_([^_]+)_(?=[\s).,:;]|$)/g, '$1<em>$2</em>')
    .replace(/\uE000(\d+)\uE000/g, (_, i: string) => `<code>${escapeHtml(spans[Number(i)] as string)}</code>`);
}

const KEYWORDS =
  /^(?:import|from|export|const|let|var|await|async|function|return|if|else|for|of|in|new|try|catch|finally|throw|class|extends|type|interface|true|false|null|undefined|while|break|continue|typeof|instanceof|as)$/;

/** Einfache Hervorhebung für TypeScript und Shell: Kommentare, Texte, Zahlen, Schlüsselwörter. */
function highlight(code: string, lang: string): string {
  if (lang !== 'ts' && lang !== 'js' && lang !== 'sh') return escapeHtml(code);
  const token =
    lang === 'sh'
      ? /(#[^\n]*)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/g
      : /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`)|(\b\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?n?\b)|([A-Za-z_$][\w$]*)/g;
  let out = '';
  let last = 0;
  for (const m of code.matchAll(token)) {
    out += escapeHtml(code.slice(last, m.index));
    const [text, comment, string, number, word] = m;
    if (comment) out += `<span class="c">${escapeHtml(text)}</span>`;
    else if (string) out += `<span class="s">${escapeHtml(text)}</span>`;
    else if (number) out += `<span class="n">${escapeHtml(text)}</span>`;
    else if (word && KEYWORDS.test(word)) out += `<span class="k">${text}</span>`;
    else out += escapeHtml(text);
    last = (m.index ?? 0) + text.length;
  }
  return out + escapeHtml(code.slice(last));
}

function codeBlock(code: string, lang: string): string {
  return `<div class="code"><button class="copy" type="button" aria-label="Code kopieren">Kopieren</button><pre><code class="lang-${escapeHtml(lang)}">${highlight(code, lang)}</code></pre></div>`;
}

function table(lines: string[], link: LinkMap): string {
  const cells = (line: string) =>
    line
      .trim()
      .replace(/^\||\|$/g, '')
      .split(/(?<!\\)\|/)
      .map((c) => c.trim().replace(/\\\|/g, '|'));
  const head = cells(lines[0]);
  const align = cells(lines[1]).map((c) => (c.endsWith(':') ? (c.startsWith(':') ? 'center' : 'right') : ''));
  const row = (cs: string[], tag: string) =>
    `<tr>${cs.map((c, i) => `<${tag}${align[i] ? ` style="text-align:${align[i]}"` : ''}>${inline(c, link)}</${tag}>`).join('')}</tr>`;
  const body = lines.slice(2).map((l) => row(cells(l), 'td'));
  return `<div class="table"><table><thead>${row(head, 'th')}</thead><tbody>${body.join('')}</tbody></table></div>`;
}

function list(lines: string[], link: LinkMap): string {
  // Punkte mit Folgezeilen (eingerückt) und einer Ebene verschachtelter Listen
  const items: { text: string; children: string[] }[] = [];
  for (const line of lines) {
    const nested = /^\s{2,}[-*]\s+/.test(line);
    if (/^[-*]\s+/.test(line)) items.push({ text: line.replace(/^[-*]\s+/, ''), children: [] });
    else if (nested) items[items.length - 1]?.children.push(line.trim());
    else if (items.length) {
      const item = items[items.length - 1];
      if (item.children.length) item.children[item.children.length - 1] += ` ${line.trim()}`;
      else item.text += ` ${line.trim()}`;
    }
  }
  return `<ul>${items.map((i) => `<li>${inline(i.text, link)}${i.children.length ? list(i.children, link) : ''}</li>`).join('')}</ul>`;
}

function markdown(source: string, group: string, prefix: string, link: LinkMap, headings: Heading[]): string {
  const slug = slugger(prefix);
  const lines = source.split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^```(\w*)/);
    if (fence) {
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) code.push(lines[i]);
      i++;
      out.push(codeBlock(code.join('\n'), fence[1] || 'text'));
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      const html = inline(heading[2], link);
      const id = slug(heading[2].replace(/`/g, ''));
      const text = heading[2].replace(/`/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
      headings.push({ level, id, text, group });
      out.push(`<h${level} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true">#</a>${html}</h${level}>`);
      i++;
      continue;
    }
    if (/^---+\s*$/.test(line)) {
      out.push('<hr>');
      i++;
      continue;
    }
    if (line.startsWith('|') && /^\|?\s*:?-{3,}/.test(lines[i + 1] ?? '')) {
      const rows: string[] = [];
      while (i < lines.length && lines[i].startsWith('|')) rows.push(lines[i++]);
      out.push(table(rows, link));
      continue;
    }
    if (/^[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && lines[i].trim() !== '' && !/^(#|```|\|)/.test(lines[i])) items.push(lines[i++]);
      out.push(list(items, link));
      continue;
    }
    if (line.trim() === '') {
      i++;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() !== '' && !/^(#{1,6}\s|```|\||[-*]\s|---+\s*$)/.test(lines[i])) para.push(lines[i++]);
    out.push(`<p>${inline(para.join(' '), link)}</p>`);
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------------------------------- Inhalt

/** Link aus einer Markdown-Datei unter `from` auf ein Ziel der Seite oder eine Datei des Repos abbilden. */
function linker(from: string): LinkMap {
  return (href) => {
    if (/^(https?:|mailto:|#)/.test(href)) return href;
    const [path, hash] = href.split('#');
    const target = relative(root, resolve(root, dirname(from), path)).replace(/\\/g, '/');
    if (target === 'README.md') return hash ? `#intro-${hash}` : '#einfuehrung';
    if (target === 'docs/API.md') return hash ? `#${hash}` : '#api';
    if (target === 'examples' || target.startsWith('examples/')) return '#beispiele';
    if (repoBase) return repoBase + target + (hash ? `#${hash}` : '');
    return `${relative(outDir, join(root, target)).replace(/\\/g, '/')}${hash ? `#${hash}` : ''}`;
  };
}

const headings: Heading[] = [];

// Einführung: Kopf des README (ohne Titel) und die Abschnitte "Installation" und "Verwendung"
const readme = read('README.md');
const intro = readme
  .split(/\n## /)[0]
  .replace(/^# .*\n/, '')
  .trim();
const section = (name: string) => readme.match(new RegExp(`\\n## ${name}[^\\n]*\\n([\\s\\S]*?)(?=\\n## )`))?.[1] ?? '';
const introHtml = [
  `<h1 id="einfuehrung">fastfirebird</h1>`,
  markdown(intro, 'Einführung', 'intro-', linker('README.md'), headings),
  ...['Installation', 'Verwendung'].map((name) =>
    markdown(`## ${name}\n\n${section(name)}`, 'Einführung', 'intro-', linker('README.md'), headings),
  ),
].join('\n');
headings.unshift({ level: 2, id: 'einfuehrung', text: 'Überblick', group: 'Einführung' });

// API-Referenz: docs/API.md ohne den Titel
const api = read('docs/API.md').replace(/^# .*\n/, '');
const apiHtml = `<h1 id="api">API-Referenz</h1>\n${markdown(api, 'API-Referenz', '', linker('docs/API.md'), headings)}`;

// Beispiele: Anleitung aus examples/README.md, dann jede Datei mit ihrer Beschreibung aus der Tabelle dort
const examplesReadme = read('examples/README.md');
const descriptions = new Map([...examplesReadme.matchAll(/^\| `([^`]+)` \| ([^|]+) \|$/gm)].map((m) => [m[1], m[2].trim()] as const));
const exampleFiles = readdirSync(join(root, 'examples'))
  .filter((f) => /^\d+-.*\.ts$/.test(f))
  .sort();
const examplesIntro = examplesReadme
  .replace(/^# .*\n/, '')
  .split(/\n\| Datei/)[0]
  .trim();
const examplesHtml = [
  `<h1 id="beispiele">Beispiele</h1>`,
  markdown(examplesIntro, 'Beispiele', 'beispiele-', linker('examples/README.md'), headings),
  ...exampleFiles.map((f) => {
    const id = `beispiel-${f.replace(/\.ts$/, '')}`;
    const title = descriptions.get(f) ?? f;
    headings.push({ level: 2, id, text: title, group: 'Beispiele' });
    return `<h2 id="${id}"><a class="anchor" href="#${id}" aria-hidden="true">#</a>${escapeHtml(title)} <span class="file">${escapeHtml(f)}</span></h2>\n${codeBlock(read(`examples/${f}`).trimEnd(), 'ts')}`;
  }),
].join('\n');

// ---------------------------------------------------------------------------------------------------- Seite

/** Kurzer Eintrag für die Navigation: connect(options: …): … → connect(), Typ = … / extends … → Typ. */
const navLabel = (text: string) =>
  text
    .replace(/\(.*$/, '()')
    .replace(/\s(=|extends)\s.*$/, '')
    .replace(/<.*$/, '');

function navigation(): string {
  const groups = new Map<string, Heading[]>();
  for (const h of headings) if (h.level <= 3) (groups.get(h.group) ?? groups.set(h.group, []).get(h.group))?.push(h);
  return [...groups]
    .map(([group, hs]) => {
      const items: string[] = [];
      let open = false;
      for (const h of hs) {
        // Unter der API-Referenz: Abschnitte (h2) mit ihren Einträgen (h3); sonst nur h2
        if (h.level === 3 && group !== 'API-Referenz') continue;
        if (h.level === 2) {
          if (open) items.push('</ul></li>');
          items.push(`<li><a href="#${h.id}">${escapeHtml(h.text)}</a><ul>`);
          open = true;
        } else items.push(`<li class="sub"><a href="#${h.id}">${escapeHtml(navLabel(h.text))}</a></li>`);
      }
      if (open) items.push('</ul></li>');
      return `<div class="group"><div class="group-title">${escapeHtml(group)}</div><ul>${items.join('')}</ul></div>`;
    })
    .join('\n')
    .replace(/<ul><\/ul>/g, '');
}

const CSS = `
:root{color-scheme:light;--bg:#ffffff;--bg2:#f6f7f9;--bg3:#eef0f3;--fg:#1d2430;--fg2:#5a6372;--line:#dfe3e8;--accent:#c2410c;--accent2:#9a3412;--code:#f3f4f6;--k:#7c3aed;--s:#0f766e;--n:#b45309;--c:#6b7280;--shadow:0 1px 2px rgba(0,0,0,.06)}
[data-theme=dark]{color-scheme:dark;--bg:#0f1218;--bg2:#151a22;--bg3:#1c222c;--fg:#e4e7ec;--fg2:#9aa3b2;--line:#2a313c;--accent:#fb923c;--accent2:#fdba74;--code:#1a2029;--k:#c4b5fd;--s:#5eead4;--n:#fcd34d;--c:#8b95a5;--shadow:none}
*{box-sizing:border-box}html{scroll-padding-top:72px}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
header{position:fixed;inset:0 0 auto 0;height:56px;display:flex;align-items:center;gap:16px;padding:0 20px;background:var(--bg);border-bottom:1px solid var(--line);z-index:10}
header .brand{font-weight:700;font-size:17px;color:var(--fg)}header .brand span{color:var(--accent)}
header .tag{color:var(--fg2);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
header .spacer{flex:1}
header button,#menu{background:var(--bg2);border:1px solid var(--line);color:var(--fg);border-radius:6px;padding:5px 10px;cursor:pointer;font:inherit;font-size:13px}
#menu{display:none}
aside{position:fixed;top:56px;bottom:0;left:0;width:290px;overflow-y:auto;padding:16px 12px 40px;border-right:1px solid var(--line);background:var(--bg2)}
#search{width:100%;padding:7px 10px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg);font:inherit;font-size:14px;margin-bottom:12px}
aside ul{list-style:none;margin:0;padding:0}aside .group{margin-bottom:14px}
aside .group-title{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--fg2);padding:4px 8px}
aside a{display:block;padding:3px 8px;border-radius:5px;color:var(--fg);font-size:14px;line-height:1.4}
aside a:hover{background:var(--bg3);text-decoration:none}
aside li ul a{font-size:13px;color:var(--fg2);padding-left:20px}
aside a.active{background:var(--bg3);color:var(--accent);font-weight:600}
aside li.hidden{display:none}
main{margin-left:290px;padding:76px 48px 80px;max-width:1040px}
h1{font-size:30px;margin:56px 0 12px;padding-top:8px;border-top:1px solid var(--line)}main>section:first-child h1{border-top:0;margin-top:8px}
h2{font-size:22px;margin:40px 0 10px}h3{font-size:17px;margin:28px 0 8px}h4{font-size:15px;margin:20px 0 6px}
h1,h2,h3,h4{position:relative;line-height:1.3}
.anchor{position:absolute;left:-1.1em;opacity:0;color:var(--fg2);font-weight:400}h1:hover .anchor,h2:hover .anchor,h3:hover .anchor,h4:hover .anchor{opacity:1;text-decoration:none}
h2 .file{font-size:13px;font-weight:400;color:var(--fg2);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;margin-left:6px}
p,li{color:var(--fg)}ul{padding-left:22px}hr{border:0;border-top:1px solid var(--line);margin:32px 0}
code{font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-size:.88em;background:var(--code);padding:.12em .35em;border-radius:4px}
.code{position:relative;margin:14px 0}
pre{margin:0;padding:14px 16px;background:var(--code);border:1px solid var(--line);border-radius:8px;overflow-x:auto;line-height:1.5}
pre code{background:none;padding:0;font-size:13px}
.copy{position:absolute;top:8px;right:8px;opacity:0;background:var(--bg);border:1px solid var(--line);color:var(--fg2);border-radius:5px;font-size:12px;padding:2px 8px;cursor:pointer}
.code:hover .copy,.copy:focus{opacity:1}
.k{color:var(--k)}.s{color:var(--s)}.n{color:var(--n)}.c{color:var(--c);font-style:italic}
.table{overflow-x:auto;margin:14px 0}
table{border-collapse:collapse;width:100%;font-size:14px}
th,td{border:1px solid var(--line);padding:6px 10px;text-align:left;vertical-align:top}
th{background:var(--bg2);font-weight:600}tbody tr:nth-child(even) td{background:color-mix(in srgb,var(--bg2) 55%,transparent)}
td code{white-space:nowrap}
footer{margin-top:64px;padding-top:16px;border-top:1px solid var(--line);color:var(--fg2);font-size:13px}
@media (max-width:900px){#menu{display:inline-block}aside{transform:translateX(-100%);transition:transform .2s;z-index:9;width:84vw;max-width:320px}body.nav-open aside{transform:none}main{margin-left:0;padding:72px 18px 60px}header .tag{display:none}.anchor{display:none}}
`;

const SCRIPT = `
(() => {
  const root = document.documentElement;
  const toggle = document.getElementById('theme');
  const label = () => { toggle.textContent = root.dataset.theme === 'dark' ? 'Hell' : 'Dunkel'; };
  label();
  toggle.addEventListener('click', () => {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('theme', root.dataset.theme);
    label();
  });
  document.getElementById('menu').addEventListener('click', () => document.body.classList.toggle('nav-open'));
  document.querySelectorAll('aside a').forEach((a) => a.addEventListener('click', () => document.body.classList.remove('nav-open')));

  for (const button of document.querySelectorAll('.copy')) {
    button.addEventListener('click', async () => {
      const code = button.parentElement.querySelector('code').innerText;
      try { await navigator.clipboard.writeText(code); button.textContent = 'Kopiert'; }
      catch { button.textContent = 'Fehler'; }
      setTimeout(() => { button.textContent = 'Kopieren'; }, 1500);
    });
  }

  // Suche: Einträge der Navigation nach Text filtern, Enter springt zum ersten Treffer
  const search = document.getElementById('search');
  const entries = [...document.querySelectorAll('aside li')];
  search.addEventListener('input', () => {
    const q = search.value.trim().toLowerCase();
    for (const li of entries) li.classList.toggle('hidden', q !== '' && !li.textContent.toLowerCase().includes(q));
  });
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const hit = entries.find((li) => !li.classList.contains('hidden') && !li.querySelector('ul li:not(.hidden)'));
    hit?.querySelector('a')?.click();
  });
  addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement !== search) { e.preventDefault(); search.focus(); }
  });

  // Aktueller Abschnitt in der Navigation
  const links = new Map([...document.querySelectorAll('aside a')].map((a) => [a.getAttribute('href').slice(1), a]));
  const targets = [...document.querySelectorAll('main h1[id], main h2[id], main h3[id]')].filter((h) => links.has(h.id));
  let current;
  const update = () => {
    let active = targets[0];
    for (const h of targets) { if (h.getBoundingClientRect().top < 110) active = h; else break; }
    if (active === current) return;
    current?.classList && links.get(current.id)?.classList.remove('active');
    current = active;
    const a = links.get(active.id);
    a?.classList.add('active');
    a?.scrollIntoView({ block: 'nearest' });
  };
  addEventListener('scroll', update, { passive: true });
  update();
})();
`;

const page = `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>fastfirebird – API-Referenz</title>
<meta name="description" content="Firebird-Client für Node.js, der das Wire-Protokoll direkt spricht: Verwendung, API-Referenz und Beispiele.">
<style>${CSS}</style>
<script>document.documentElement.dataset.theme = localStorage.getItem('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');</script>
</head>
<body>
<header>
  <button id="menu" type="button" aria-label="Navigation">☰</button>
  <a class="brand" href="#einfuehrung">fast<span>firebird</span></a>
  <span class="tag">Firebird-Client für Node.js über das Wire-Protokoll · Version ${escapeHtml(version)}</span>
  <span class="spacer"></span>
  <button id="theme" type="button">Dunkel</button>
</header>
<aside>
  <input id="search" type="search" placeholder="Suchen (/)" aria-label="Navigation durchsuchen">
  <nav>${navigation()}</nav>
</aside>
<main>
<section>${introHtml}</section>
<section>${apiHtml}</section>
<section>${examplesHtml}</section>
<footer>Erzeugt aus README.md, docs/API.md und examples/ mit <code>node scripts/build-docs.ts</code>.</footer>
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'index.html'), page);
writeFileSync(join(outDir, '.nojekyll'), '');
console.log(`${relative(root, join(outDir, 'index.html'))}: ${(page.length / 1024).toFixed(0)} KB, ${headings.length} Überschriften`);
