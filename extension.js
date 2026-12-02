const vscode = require('vscode');
const { randomBytes } = require('crypto');
const { parseFiles, toGraph } = require('./parse');
const { usage } = require('./usage');
const { analyze } = require('./insights');

const GLOB = '**/*.{sql,prisma,ts,mts,cts,js,mjs,cjs,java,kt,py,go,rb,rs}';
const EXCLUDE = '**/{node_modules,.git,dist,build,out,vendor,target,venv,.venv,__pycache__,.next,.nuxt,coverage,.turbo,.gradle}/**';
const SKIP = /\/(node_modules|\.git|dist|build|out|vendor|target|venv|\.venv|__pycache__|\.next|\.nuxt|coverage|\.turbo|\.gradle)\//;
const MAX_BYTES = 1e6; // generated bundles and dumps are skipped
let panel, timer, ext, watcher;
// Battery: file texts are cached and only changed files are re-read; nothing is watched while the diagram is closed,
// nothing is rescanned while its tab is hidden, and the last result is replayed when the tab comes back.
let uris = null, stale = true, last = null;
const cache = new Map(); // uri -> file text ('' when skipped)

// Name of the checked-out branch, from the built-in Git extension. '' when there's no repo.
async function branch() {
  try {
    const git = vscode.extensions.getExtension('vscode.git');
    const api = (await git?.activate())?.getAPI(1);
    return api?.repositories[0]?.state.HEAD?.name || '';
  } catch { return ''; }
}

// Reads the working tree (the current branch plus uncommitted, saved edits) and redraws.
let running = null;
// One scan at a time; a file saved mid-scan schedules one more.
function render() {
  return (running ||= scan().finally(() => { running = null; if (stale && panel?.visible) later(); }));
}
async function scan() {
  if (!panel?.visible) return; // redone when the tab is shown again
  if (!stale && last) return panel.webview.postMessage(last);
  stale = false;
  try {
    if (!uris) {
      panel.webview.postMessage({ status: 'Finding schema and code files…' });
      uris = await vscode.workspace.findFiles(GLOB, EXCLUDE, 20000); // ponytail: 20k file cap
    }
    const todo = uris.filter(u => !cache.has(u.toString())), dec = new TextDecoder();
    if (todo.length) panel?.webview.postMessage({ status: `Reading ${todo.length} files…` });
    for (let i = 0; i < todo.length; i += 64) // small batches keep disk and memory use flat
      await Promise.all(todo.slice(i, i + 64).map(async u => {
        try { cache.set(u.toString(), (await vscode.workspace.fs.stat(u)).size > MAX_BYTES ? '' : dec.decode(await vscode.workspace.fs.readFile(u))); }
        catch { cache.set(u.toString(), ''); }
      }));
    // relative, so a parent folder named `test` or `docs` doesn't hide the whole project
    const files = uris.map(u => ({ path: vscode.workspace.asRelativePath(u, false), text: cache.get(u.toString()) })).filter(f => f.text).sort((a, b) => (a.path < b.path ? -1 : 1));
    const model = parseFiles(files), graph = toGraph(model), b = await branch();
    if (!panel) return;
    panel.title = b ? `DB Diagram (${b})` : 'DB Diagram';
    last = { graph, insights: analyze(model, graph, usage(files, model)), files: files.length, branch: b };
    panel.webview.postMessage(last);
  } catch (e) {
    last = null;
    panel?.webview.postMessage({ error: String(e?.message || e) });
  }
}
const later = () => { stale = true; clearTimeout(timer); timer = setTimeout(render, 800); };

// Only while the diagram is open: one changed file drops one cache entry.
function watch() {
  watcher = vscode.workspace.createFileSystemWatcher(GLOB);
  const changed = u => { if (SKIP.test(u.path)) return; cache.delete(u.toString()); later(); };
  watcher.onDidChange(changed);
  watcher.onDidCreate(u => { if (SKIP.test(u.path)) return; uris?.push(u); changed(u); });
  watcher.onDidDelete(u => { if (SKIP.test(u.path)) return; uris = uris?.filter(x => x.toString() !== u.toString()); changed(u); });
}

function html(webview) {
  const nonce = randomBytes(16).toString('hex');
  const src = f => webview.asWebviewUri(vscode.Uri.joinPath(ext.extensionUri, 'media', f));
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src ${webview.cspSource}; font-src ${webview.cspSource};">
<link rel="stylesheet" href="${src('diagram.css')}">
</head><body>
<div id="stage"><div id="world"><svg id="edges"><defs>
  <marker id="many" viewBox="0 0 12 12" refX="12" refY="6" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M0,6 L12,0 M0,6 L12,12 M0,6 H12"/></marker>
  <marker id="one" viewBox="0 0 12 12" refX="12" refY="6" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto"><path d="M6,0 V12"/></marker>
  <marker id="oneStart" viewBox="0 0 12 12" refX="12" refY="6" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M6,0 V12"/></marker>
</defs></svg></div></div>
<div id="msg"></div>
<aside id="side" aria-label="Insights"></aside>
<header><span id="info">Reading schema…</span><input id="search" type="search" list="names" placeholder="Search tables or columns  (/)" aria-label="Search tables or columns" autocomplete="off"><datalist id="names"></datalist><span id="hits" aria-live="polite"></span><details id="filter"><summary id="filterLabel">Tables: all</summary><div class="pop">
  <input id="filterQ" type="search" placeholder="Search tables" aria-label="Search tables to filter" autocomplete="off">
  <div class="acts"><button id="filterAll">Select matching</button><button id="filterNone">Clear</button></div>
  <label class="opt"><input id="withLinked" type="checkbox" checked> Include linked tables</label>
  <div id="filterList" role="group" aria-label="Tables to show"></div>
</div></details><button id="toggle" title="Show or hide the insights panel" aria-expanded="true">Insights</button><button id="fit" title="Fit the whole diagram on screen">Fit</button><button id="reset" title="Forget dragged positions">Reset layout</button><button id="refresh">Refresh</button></header>
<script nonce="${nonce}" src="${src('layout.js')}"></script>
<script nonce="${nonce}" src="${src('diagram.js')}"></script>
</body></html>`;
}

function activate(context) {
  ext = context;
  // The status bar button is all that runs until the diagram is opened.
  const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  Object.assign(bar, { text: '$(database) DB Diagram', tooltip: 'Show the database diagram for this branch', command: 'dbDiagram.show' });
  bar.show();
  context.subscriptions.push(bar, vscode.commands.registerCommand('dbDiagram.show', () => {
    if (panel) return panel.reveal();
    panel = vscode.window.createWebviewPanel('dbDiagram', 'DB Diagram', vscode.ViewColumn.Active, {
      enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')],
    });
    panel.webview.html = html(panel.webview);
    watch();
    panel.webview.onDidReceiveMessage(m => {
      if (m === 'refresh') { uris = null; cache.clear(); stale = true; }
      render(); // 'ready': replays the last result unless something changed
    });
    panel.onDidChangeViewState(() => { if (panel?.visible && stale) render(); });
    panel.onDidDispose(() => { panel = undefined; watcher?.dispose(); watcher = undefined; uris = null; last = null; stale = true; cache.clear(); clearTimeout(timer); });
  }));
}

module.exports = { activate, deactivate() {} };
