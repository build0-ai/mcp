#!/usr/bin/env node
// Generates site/demos/<name>/index.html for every demo manifest + site/demos/index.html
const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '../../mcp-demos/demos');
const OUT = __dirname;

const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Inline markdown (escape first, then apply): `code`, **bold**, *italic*, [text](url), bare urls
function inline(s) {
  let t = esc(s);
  const codes = [];
  t = t.replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return '\u0000' + (codes.length - 1) + '\u0000'; });
  t = t.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" rel="noopener">$1</a>');
  t = t.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;])/g, '$1<a href="$2" rel="noopener">$2</a>');
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/(^|[\s(])\*([^*]+)\*(?=$|[\s).,;:!?])/g, '$1<em>$2</em>');
  t = t.replace(/\u0000(\d+)\u0000/g, (_, i) => '<code>' + codes[+i] + '</code>');
  return t;
}

// Split markdown into blocks: heading, table, list, code, para
function parseMd(md) {
  const lines = md.replace(/\r/g, '').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    let m;
    if ((m = l.match(/^```(\w*)/))) {
      const buf = []; i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      blocks.push({ t: 'code', lang: m[1], text: buf.join('\n') });
    } else if ((m = l.match(/^(#{1,6})\s+(.*)$/))) {
      blocks.push({ t: 'h', level: m[1].length, text: m[2].trim() }); i++;
    } else if (/^\s*\|/.test(l) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
      const head = cells(l); i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
      blocks.push({ t: 'table', head, rows });
    } else if (/^\s*(\d+[.)]|[-*])\s+/.test(l)) {
      const ordered = /^\s*\d+[.)]/.test(l);
      const items = [];
      while (i < lines.length) {
        const mm = lines[i].match(/^\s*(?:\d+[.)]|[-*])\s+(.*)$/);
        if (mm) { items.push(mm[1]); i++; }
        else if (/^\s{2,}\S/.test(lines[i]) && items.length) { items[items.length - 1] += ' ' + lines[i].trim(); i++; }
        else break;
      }
      blocks.push({ t: 'list', ordered, items });
    } else {
      const buf = [];
      while (i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|\s*\|)/.test(lines[i]) && !/^\s*(\d+[.)]|[-*])\s+/.test(lines[i])) buf.push(lines[i++].trim());
      blocks.push({ t: 'p', text: buf.join(' ') });
    }
  }
  return blocks;
}

function sections(blocks) {
  const secs = []; let cur = { title: null, level: 0, blocks: [] };
  for (const b of blocks) {
    if (b.t === 'h') { secs.push(cur); cur = { title: b.text, level: b.level, blocks: [] }; }
    else cur.blocks.push(b);
  }
  secs.push(cur);
  return secs;
}

const stripQ = (s) => s.replace(/^[\s"“”'*_]+|[\s"“”'*_]+$/g, '');
const words = (s) => new Set(s.toLowerCase().match(/[a-z0-9]{3,}/g) || []);

function load(name) {
  const man = JSON.parse(fs.readFileSync(path.join(SRC, name + '.json'), 'utf8'));
  const mdPath = path.join(SRC, name + '.md');
  const md = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, 'utf8') : '';
  const secs = sections(parseMd(md));
  const d = { name, man, product: man.product, tools: man.tools || [] };
  const h1 = secs.find((s) => s.level === 1) || secs[0];
  const intro = h1 ? h1.blocks.filter((b) => b.t === 'p') : [];
  d.intro = intro[0] ? intro[0].text : '';
  const find = (re) => secs.find((s) => s.title && re.test(s.title));
  const built = find(/^Built for/i);
  const toolsSec = find(/tools?,? designed for/i);
  d.persona = '';
  if (built) d.persona = built.title.replace(/^Built for\s+/i, '').replace(/\s*[—:–-]\s*jobs it handles.*$/i, '').trim();
  else if (toolsSec) { const m = toolsSec.title.match(/how (.+?) talk/i); if (m) d.persona = m[1]; }
  d.jobs = built ? built.blocks.find((b) => b.t === 'table') : null;
  d.toolAsks = toolsSec ? toolsSec.blocks.find((b) => b.t === 'table') : null;
  const tryS = find(/^Try it/i);
  d.tryTime = tryS ? (tryS.title.match(/\((.*?)\)/) || [])[1] || '' : '';
  d.try = tryS ? tryS.blocks : null;
  const prod = find(/production version adds/i);
  d.prod = prod ? prod.blocks : null;
  return d;
}

const isRead = (t) => String(t.method || '').toUpperCase() === 'GET' || t.readOnly === true;

// Pick one question + a real tool
function pickChat(d) {
  const names = new Set(d.tools.map((t) => t.name));
  const quotes = (cell) => (cell.match(/["“]([^"”]{8,140})["”]/g) || []).map(stripQ);
  const toolNamesOf = (cell) => cell.split(/[\/,]/).map((x) => x.trim()).filter((x) => names.has(x));
  // map ask -> tool from the tools table
  const askTool = [];
  if (d.toolAsks) for (const r of d.toolAsks.rows) {
    const tn = toolNamesOf(r[0] || '');
    if (tn.length) for (const q of quotes(r[1] || '')) askTool.push({ q, tool: tn[0] });
  }
  let q = null, tool = null;
  if (d.jobs) {
    const qi = d.jobs.head.findIndex((h) => /ask/i.test(h));
    const rows = d.jobs.rows.filter((r) => r[qi >= 0 ? qi : 1]);
    for (const r of rows) {
      const cand = stripQ(r[qi >= 0 ? qi : 1]);
      if (!cand) continue;
      const hit = askTool.find((a) => a.q.toLowerCase() === cand.toLowerCase());
      if (hit) { q = cand; tool = hit.tool; break; }
    }
    if (!q && rows.length) {
      // best-overlap tool for the first row
      q = stripQ(rows[0][qi >= 0 ? qi : 1]);
      const qw = words(q + ' ' + rows[0][0]);
      let best = -1;
      for (const t of d.tools) {
        const tw = words(t.name.replace(/_/g, ' ') + ' ' + (t.title || '') + ' ' + (t.description || ''));
        let s = 0; qw.forEach((w) => { if (tw.has(w)) s++; });
        if (s > best) { best = s; tool = t.name; }
      }
    }
  }
  if (!q && askTool.length) { q = askTool[0].q; tool = askTool[0].tool; }
  if (!q) { q = 'What can you show me from my ' + d.product + ' account?'; tool = d.tools[0] && d.tools[0].name; }
  if (!tool && d.tools[0]) tool = d.tools[0].name;
  return { q, tool };
}

function productionItems(blocks) {
  if (!blocks) return null;
  const paras = blocks.filter((b) => b.t === 'p').map((b) => b.text);
  if (!paras.length) return { lists: blocks.filter((b) => b.t === 'list') };
  let text = paras.join(' ').replace(/\s*Details:.*$/i, '').trim();
  text = text.replace(/\.$/, '');
  const parts = []; let depth = 0, cur = '';
  for (const ch of text) {
    if (ch === '(') depth++; if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  const items = parts.map((p) => p.replace(/^and\s+/i, '')).filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1));
  if (items.length >= 3 && items.length <= 12 && items.every((x) => x.length < 170)) return { items };
  return { paras };
}

const ICON = {
  chat: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
  tool: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/></svg>',
};

const FONTS = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n<link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500&display=swap" rel="stylesheet">';

function header(root) {
  return `<header class="header" id="hdr">
  <div class="container">
    <a class="logo" href="https://build0.ai" aria-label="Build0 home"><img src="${root}assets/logo.png" alt="Build0"></a>
    <nav aria-label="Main">
      <a class="link" href="${root}demos/">Prototypes</a>
      <a class="link" href="${root}#how">How it works</a>
      <a class="link" href="${root}index/">MCP Index</a>
      <a class="btn btn-primary" href="${root}#start">Free prototype <span class="arr">→</span></a>
    </nav>
  </div>
</header>`;
}

function footer(root, note) {
  return `<footer class="footer">
  <div class="container">
    <a class="logo" href="https://build0.ai"><img src="${root}assets/logo.png" alt="Build0" style="height:20px"></a>
    <span>© 2026 Build0 · <a href="${root}demos/">Prototypes</a> · <a href="${root}index/">MCP Index</a> · <a href="https://github.com/build0-ai/mcp-demos">GitHub</a> · <a href="mailto:team@build0.ai">team@build0.ai</a></span>
  </div>
  ${note ? `<div class="container"><p class="fine">${note}</p></div>` : ''}
</footer>
<script>addEventListener('scroll',()=>document.getElementById('hdr').classList.toggle('scrolled',scrollY>8),{passive:true})</script>`;
}

function head(title, desc, root) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<link rel="icon" href="${root}assets/logo.png">
${FONTS}
<link rel="stylesheet" href="${root}assets/brand.css">
<link rel="stylesheet" href="${root}demos/demo.css">
</head>`;
}

function renderTry(d) {
  if (!d.try) return '';
  let out = '', n = 0, codeIdx = 0;
  for (const b of d.try) {
    if (b.t === 'list') {
      for (const it of b.items) { n++; out += `<div class="step"><span class="num">${n}</span><div>${inline(it)}</div></div>\n`; }
    } else if (b.t === 'code') {
      const id = 'code' + (codeIdx++);
      out += `<div class="codebox"><div class="codebar"><span>${esc(b.lang || 'config')} · claude_desktop_config.json</span><button class="copy" type="button" data-target="${id}">Copy</button></div><pre><code id="${id}">${esc(b.text)}</code></pre></div>\n`;
    } else if (b.t === 'p') {
      out += `<p class="note-line">${inline(b.text)}</p>\n`;
    }
  }
  return out;
}

function demoPage(d) {
  const root = '../../';
  const P = d.product;
  const { q, tool } = pickChat(d);
  const lead = (d.intro.match(/^[^.]*\.(?=\s|$)/) || [d.intro])[0];
  const title = `${P} inside Claude & ChatGPT: unofficial prototype | Build0`;
  const readCount = d.tools.filter(isRead).length;
  const asks = d.tools.length - readCount;

  let body = '';
  body += `<section class="hero">
  <div class="container" style="text-align:center">
    <p class="eyebrow">Prototype · Unofficial</p>
    <h1>${esc(P)} inside Claude &amp; ChatGPT</h1>
    ${lead ? `<p class="lead">${inline(lead)}</p>` : ''}
    <div class="ctas">
      <a class="btn btn-primary btn-lg" href="#try">Try it in 2 minutes <span class="arr">→</span></a>
      <a class="btn btn-secondary btn-lg" href="${root}#start">Get the official version <span class="arr">→</span></a>
    </div>
    <p class="trust">${d.tools.length} tools · ${readCount ? readCount + ' read-only' : ''}${readCount && asks ? ' · ' : ''}${asks ? asks + ' ask before changing' : ''} · Hosted or local, with your own key</p>
    <div class="window" aria-label="Example: asking ${esc(P)} a question from Claude">
      <div class="window-inner">
        <div class="window-bar"><span class="dots"><i></i><i></i><i></i></span>Claude · connected to <strong style="color:var(--ink);font-weight:500">&nbsp;${esc(P)}</strong></div>
        <div class="chat">
          <div class="bubble user">${esc(q)}</div>
          <div><span class="toolcall">⚙ ${esc(d.man.serverName || d.name)} · <b>${esc(tool)}</b>(…)</span></div>
          <div class="result live"><span class="pulse"></span>Returns live data from your ${esc(P)} account</div>
        </div>
      </div>
    </div>
  </div>
</section>\n`;

  // Jobs
  if (d.jobs && d.jobs.rows.length) {
    const h = d.jobs.head;
    body += `<section class="block">
  <div class="container">
    <div class="section-head">
      <p class="eyebrow">Jobs to be done</p>
      <h2>Built for ${esc(d.persona || 'your team')}</h2>
      <p class="lead">The everyday questions this prototype is designed around.</p>
    </div>
    <div class="tablewrap jobs"><table class="idx"><thead><tr>${h.map((x) => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>
${d.jobs.rows.map((r) => `<tr>${h.map((x, i) => `<td data-label="${esc(x)}">${i === 0 ? '<strong>' + inline(r[i] || '') + '</strong>' : inline(r[i] || '')}</td>`).join('')}</tr>`).join('\n')}
    </tbody></table></div>
  </div>
</section>\n`;
  }

  // Tools
  if (d.tools.length) {
    body += `<section class="block alt" id="tools">
  <div class="container">
    <div class="section-head">
      <p class="eyebrow">${d.tools.length} tools</p>
      <h2>What ${esc(P)} can do in chat</h2>
      <p class="lead">Each tool maps to a real ${esc(P)} API call. Anything that changes data asks you first.</p>
    </div>
    <div class="grid tools">
${d.tools.map((t) => `      <div class="card tool"><code class="tname">${esc(t.name)}</code><h3>${esc(t.title || t.name)}</h3><p>${esc(t.description || '')}</p>${isRead(t) ? '<span class="badge ro">Read-only</span>' : '<span class="badge rw">Asks before changing</span>'}</div>`).join('\n')}
    </div>
  </div>
</section>\n`;
  }

  // Try it
  if (d.try) {
    body += `<section class="block" id="try">
  <div class="container narrow">
    <div class="section-head">
      <p class="eyebrow">Setup${d.tryTime ? ' · ' + esc(d.tryTime) : ''}</p>
      <h2>Try it</h2>
      <p class="lead">Fastest in claude.ai or ChatGPT (web and mobile). Or run it locally in Claude Desktop.</p>
    </div>
    <div class="card" style="margin-bottom:28px;box-shadow:inset 0 0 0 2px var(--accent),var(--shadow)">
      <h3>Add to Claude or ChatGPT <span class="badge-top">Hosted</span></h3>
      <p>In claude.ai: <b>Settings → Connectors → Add custom connector</b>, paste this URL, click <b>Connect</b>, then sign in with your ${esc(d.product)} credentials.</p>
      <div class="codebox"><div class="codebar"><span>Connector URL</span><button class="copy" type="button" data-copy="https://build0-mcp-gateway.vercel.app/mcp/${esc(d.name)}">Copy</button></div><pre><code style="background:none;color:#e8eaf0;padding:0;font-size:14px">https://build0-mcp-gateway.vercel.app/mcp/${esc(d.name)}</code></pre></div>
      <p style="font-size:14px">ChatGPT: Settings → Apps &amp; Connectors → Advanced → Developer mode → Create, with the same URL. Your key is encrypted into your session token and only ever sent to ${esc(d.product)}'s own API; Build0 stores nothing.</p>
    </div>
    <h3 style="margin:8px 0 14px">Or run it locally (Claude Desktop + Node.js)</h3>
    <div class="steplist">
${renderTry(d)}    </div>
  </div>
</section>\n`;
  }

  // Production
  const pi = productionItems(d.prod);
  if (pi) {
    body += `<section class="block alt">
  <div class="container narrow">
    <div class="section-head">
      <p class="eyebrow">Beyond the prototype</p>
      <h2>What the official version adds</h2>
    </div>
`;
    if (pi.items) body += `    <ul class="checklist twocol">${pi.items.map((x) => `<li>${inline(x)}</li>`).join('')}</ul>\n`;
    else if (pi.paras) body += pi.paras.map((p) => `    <p class="lead" style="text-align:center">${inline(p)}</p>\n`).join('');
    else if (pi.lists) body += pi.lists.map((l) => `    <ul class="checklist">${l.items.map((x) => `<li>${inline(x)}</li>`).join('')}</ul>\n`).join('');
    body += `  </div>
</section>\n`;
  }

  body += `<section class="block" style="padding-top:${pi ? 88 : 0}px">
  <div class="container">
    <div class="cta-band">
      <h2>Want this inside ${esc(P)} for real?</h2>
      <p class="lead">We build, host and test the official MCP server and in-chat app, with OAuth, write tools and directory listings. Free working prototype first.</p>
      <a class="btn btn-primary btn-lg" href="${root}#start">Get the official version <span class="arr">→</span></a>
    </div>
  </div>
</section>`;

  const note = `Unofficial prototype built by Build0 on ${esc(P)}'s public API. Not affiliated with ${esc(P)}. Uses your own key; Build0 stores nothing.`;
  const script = `<script>
document.querySelectorAll('.copy').forEach(function(b){b.addEventListener('click',function(){
  var txt=b.dataset.copy||document.getElementById(b.dataset.target).innerText;
  var done=function(){b.textContent='Copied';setTimeout(function(){b.textContent='Copy'},1600)};
  if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(txt).then(done,function(){fallback()})}else fallback();
  function fallback(){var r=document.createRange();r.selectNodeContents(el);var s=getSelection();s.removeAllRanges();s.addRange(r);try{document.execCommand('copy');done()}catch(e){}s.removeAllRanges()}
})});
</script>`;

  return head(title, `${P} inside Claude and ChatGPT: a free, unofficial MCP prototype with ${d.tools.length} tools. Add it to Claude or ChatGPT with your own key.`, root) +
    `\n<body>\n${header(root)}\n<main>\n${body}\n</main>\n${footer(root, note)}\n${script}\n</body>\n</html>\n`;
}

function galleryPage(demos) {
  const root = '../';
  const cards = demos.map((d) => {
    const readCount = d.tools.filter(isRead).length;
    return `      <a class="card demo-card" href="${esc(d.name)}/" data-q="${esc((d.product + ' ' + d.persona).toLowerCase())}">
        <div class="dc-top"><span class="dc-name">${esc(d.product)}</span><span class="dc-arrow">→</span></div>
        <p class="dc-persona">${esc(d.persona ? 'For ' + d.persona : 'MCP prototype')}</p>
        <div class="dc-meta"><span class="badge ro">${d.tools.length} tools</span>${readCount === d.tools.length ? '<span class="badge ro">Read-only</span>' : '<span class="badge rw">Asks before changing</span>'}</div>
      </a>`;
  }).join('\n');
  const body = `<section class="hero">
  <div class="container" style="text-align:center">
    <p class="eyebrow">Prototypes · Unofficial</p>
    <h1>SaaS products inside Claude &amp; ChatGPT</h1>
    <p class="lead">${demos.length} working prototype MCP servers built by Build0 on public APIs. Add one to Claude or ChatGPT by pasting a URL, with your own key. Try one in two minutes.</p>
    <div class="ctas">
      <a class="btn btn-primary btn-lg" href="#all">Browse prototypes <span class="arr">→</span></a>
      <a class="btn btn-secondary btn-lg" href="${root}#start">Get one for your product <span class="arr">→</span></a>
    </div>
  </div>
</section>
<section class="block" id="all" style="padding-top:24px">
  <div class="container">
    <div class="controls"><input class="input search" id="q" type="search" placeholder="Search by product or who it's for" aria-label="Search prototypes"></div>
    <div class="grid demos" id="grid">
${cards}
    </div>
    <p class="muted" id="empty" hidden style="text-align:center;margin-top:24px">No prototypes match that search.</p>
  </div>
</section>
<section class="block" style="padding-top:0">
  <div class="container">
    <div class="cta-band">
      <h2>Don't see your product?</h2>
      <p class="lead">Send us a link to your API docs. We reply within one business day and send a working prototype within a few days.</p>
      <a class="btn btn-primary btn-lg" href="${root}#start">Get a free prototype <span class="arr">→</span></a>
    </div>
  </div>
</section>`;
  const script = `<script>
var q=document.getElementById('q'),cards=[].slice.call(document.querySelectorAll('.demo-card')),empty=document.getElementById('empty');
q.addEventListener('input',function(){var v=q.value.trim().toLowerCase(),n=0;cards.forEach(function(c){var m=!v||c.dataset.q.indexOf(v)>-1;c.style.display=m?'':'none';if(m)n++});empty.hidden=n>0});
</script>`;
  return head('Prototype MCP servers: SaaS inside Claude & ChatGPT | Build0', `${demos.length} free, unofficial prototype MCP servers for SaaS products, built by Build0 on public APIs.`, root) +
    `\n<body>\n${header(root)}\n<main>\n${body}\n</main>\n${footer(root, 'Unofficial prototypes built by Build0 on each product\'s public API. Not affiliated with the products shown. Your key is never stored by Build0. <a href="https://build0-mcp-gateway.vercel.app/privacy">Privacy &amp; terms</a>')}\n${script}\n</body>\n</html>\n`;
}

const CSS = `/* Demo-page additions on top of assets/brand.css */
.hero .window{text-align:left}
.result.live{display:flex;align-items:center;gap:10px;padding:14px 16px;color:var(--muted);font-size:14.5px;background:var(--surface);border-style:dashed}
.pulse{flex:0 0 8px;height:8px;border-radius:50%;background:var(--ok);box-shadow:0 0 0 4px var(--ok-soft)}
.container.narrow{max-width:860px}
.tablewrap.jobs{max-width:960px;margin:0 auto}
.tablewrap.jobs .idx{min-width:0}
.tablewrap.jobs td,.tablewrap.jobs th{vertical-align:middle}
.grid.tools{grid-template-columns:repeat(auto-fill,minmax(300px,1fr))}
.card.tool{display:flex;flex-direction:column;align-items:flex-start;gap:8px;min-width:0}
.card.tool p{margin:0;font-size:14.5px;flex:1;overflow-wrap:anywhere}
.tname{font-family:"Geist Mono",ui-monospace,monospace;font-size:12.5px;color:var(--accent-ink);background:var(--accent-soft);padding:3px 8px;border-radius:6px;max-width:100%;overflow-wrap:anywhere}
.badge{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:500;white-space:nowrap}
.badge::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.badge.ro{background:var(--ok-soft);color:var(--ok)}
.badge.rw{background:var(--warn-soft);color:var(--warn)}
.card.tool .badge{margin-top:6px}
.steplist{display:grid;gap:14px}
.step{display:flex;gap:16px;align-items:flex-start;background:#fff;border-radius:var(--radius);padding:18px 20px;box-shadow:inset 0 0 0 1px var(--line);min-width:0}
.step>div{min-width:0;overflow-wrap:anywhere;color:var(--muted)}
.step .num{flex:0 0 28px;height:28px;border-radius:999px;background:var(--ink);color:#fff;display:grid;place-items:center;font-size:13px;font-weight:500}
.step code,.note-line code,.card code:not(.tname){font-family:"Geist Mono",ui-monospace,monospace;font-size:.88em;background:var(--surface);padding:1px 6px;border-radius:5px;color:var(--ink)}
.step a,.note-line a,.checklist a{color:var(--accent)}
.note-line{margin:0;color:var(--muted);font-size:15px}
.codebox{border-radius:var(--radius);background:#14161a;color:#e8eaf0;overflow:hidden;box-shadow:var(--shadow-lg);min-width:0;max-width:100%}
.codebar{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:10px 12px 10px 18px;border-bottom:1px solid rgb(255 255 255/.08);font-family:"Geist Mono",ui-monospace,monospace;font-size:12px;color:#9aa1b0}
.codebar span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.copy{font:inherit;font-family:"Geist",sans-serif;font-size:12.5px;font-weight:500;color:#fff;background:rgb(255 255 255/.1);border:0;border-radius:999px;padding:6px 14px;cursor:pointer;transition:background .15s}
.copy:hover{background:var(--accent)}
.codebox pre{margin:0;padding:18px;overflow-x:auto;font-family:"Geist Mono",ui-monospace,monospace;font-size:13px;line-height:1.65;-webkit-overflow-scrolling:touch}
.checklist.twocol{max-width:760px;margin:0 auto;gap:14px}
.checklist li{color:var(--ink)}
.footer .fine{margin:16px 0 0;font-size:13px;color:var(--subtle)}
.footer .container+.container{display:block}
.grid.demos{grid-template-columns:repeat(auto-fill,minmax(260px,1fr))}
.demo-card{display:flex;flex-direction:column;gap:10px;text-decoration:none;min-width:0}
.dc-top{display:flex;justify-content:space-between;align-items:baseline;gap:8px}
.dc-name{font-size:19px;font-weight:600;letter-spacing:-.02em}
.dc-arrow{color:var(--subtle);transition:transform .15s,color .15s}
.demo-card:hover .dc-arrow{transform:translateX(3px);color:var(--accent)}
.dc-persona{margin:0!important;flex:1;overflow-wrap:anywhere}
.dc-meta{display:flex;gap:8px;flex-wrap:wrap}
@media (max-width:640px){
  section.block{padding:56px 0}
  .hero{padding:48px 0 24px}
  .grid.tools{grid-template-columns:1fr}
  .tablewrap.jobs{box-shadow:none;background:none;overflow:visible}
  .tablewrap.jobs table,.tablewrap.jobs tbody,.tablewrap.jobs tr,.tablewrap.jobs td{display:block;width:100%}
  .tablewrap.jobs thead{display:none}
  .tablewrap.jobs tr{background:#fff;border-radius:14px;box-shadow:inset 0 0 0 1px var(--line);padding:12px 16px;margin-bottom:10px}
  .tablewrap.jobs td{border:0;padding:3px 0}
  .tablewrap.jobs td::before{content:attr(data-label);display:block;font-size:11.5px;color:var(--subtle);text-transform:uppercase;letter-spacing:.06em;margin-top:6px}
  .tablewrap.jobs td:first-child::before{display:none}
}
`;

// ---- main ----
const names = fs.readdirSync(SRC).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))
  .filter((n) => n !== 'petstore').sort();
const demos = [];
for (const n of names) {
  try {
    const d = load(n);
    fs.mkdirSync(path.join(OUT, n), { recursive: true });
    fs.writeFileSync(path.join(OUT, n, 'index.html'), demoPage(d));
    demos.push(d);
  } catch (e) { console.error('SKIP', n, e.message); }
}
demos.sort((a, b) => a.product.localeCompare(b.product));
fs.writeFileSync(path.join(OUT, 'demo.css'), CSS);
fs.writeFileSync(path.join(OUT, 'index.html'), galleryPage(demos));
console.log('generated', demos.length, 'demo pages + gallery');
