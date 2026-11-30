/* ============================================================
   OpenCode for Premiere — CEP panel
   ============================================================ */
(function () {
  'use strict';

  /* ---------- environment ---------- */

  var CEP = window.__adobe_cep__ || null;

  var nodeRequire = null;
  try { if (typeof require === 'function') nodeRequire = require; } catch (e) {}
  if (!nodeRequire) {
    try { if (window.cep_node && typeof window.cep_node.require === 'function') nodeRequire = window.cep_node.require; } catch (e) {}
  }

  var fs = null, pathMod = null, osMod = null, httpMod = null, cpMod = null, cryptoMod = null;
  if (nodeRequire) {
    try { fs = nodeRequire('fs'); } catch (e) {}
    try { pathMod = nodeRequire('path'); } catch (e) {}
    try { osMod = nodeRequire('os'); } catch (e) {}
    try { httpMod = nodeRequire('http'); } catch (e) {}
    try { cpMod = nodeRequire('child_process'); } catch (e) {}
    try { cryptoMod = nodeRequire('crypto'); } catch (e) {}
  }

  var HOME = (osMod && osMod.homedir) ? osMod.homedir() : '';
  var SERVICE_JSON = HOME ? pathMod.join(HOME, '.config', 'opencode', 'service.json') : '';
  var BRIDGE_JSON = HOME ? pathMod.join(HOME, '.config', 'opencode', 'premiere-bridge.json') : '';
  var SESSION_FILE = HOME ? pathMod.join(HOME, '.config', 'opencode', 'premiere-sessions.json') : '';
  var SKILL_PATH = HOME ? pathMod.join(HOME, '.config', 'opencode', 'skills', 'premiere', 'SKILL.md') : '';

  var BRIDGE_PORT = 47823;
  var BRIDGE_HOST = '127.0.0.1';

  /* ---------- state ---------- */

  var state = {
    server: null,
    auth: null,
    session: null,
    sessionTitle: '',
    busy: false,
    pollTimer: null,
    pollMs: 0,
    messages: [],
    notices: [],
    pending: null,
    grace: 0,
    timeline: null,
    model: null,
    models: [],
    bridgePort: null,
    bridgeToken: null,
    bridgeServer: null,
    hostInfo: null,
    lastTimelineRefresh: 0,
    refreshing: false,
    firstRender: true
  };

  /* ---------- tiny dom helpers ---------- */

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function tc(sec, fps) {
    if (sec == null || isNaN(sec)) return '--:--';
    var f = Math.max(1, Math.round(fps || 25));
    var total = Math.round(Number(sec) * f);
    if (total < 0) total = 0;
    var fr = total % f;
    var s = Math.floor(total / f);
    var mm = Math.floor(s / 60), ss = s % 60;
    return pad(mm) + ':' + pad(ss) + '.' + pad(fr);
  }

  function log() {
    var args = Array.prototype.slice.call(arguments);
    args.unshift('[OpenCode]');
    try { console.log.apply(console, args); } catch (e) {}
  }

  /* ---------- CEP bridge ---------- */

  function evalJSX(script) {
    return new Promise(function (resolve) {
      if (!CEP || typeof CEP.evalScript !== 'function') {
        resolve({ ok: false, error: 'CEP host nem elérhető.' });
        return;
      }
      CEP.evalScript(script, function (res) {
        if (res === 'EvalScript error.') {
          resolve({ ok: false, error: 'EvalScript hiba (a JSX nem futott le).' });
          return;
        }
        try { resolve(JSON.parse(res)); }
        catch (e) { resolve({ ok: false, error: String(res) }); }
      });
    });
  }

  function hostCall(name, args) {
    var script = 'oc.call(' + JSON.stringify(String(name)) + ',' + JSON.stringify(JSON.stringify(args || [])) + ')';
    return evalJSX(script);
  }

  /* ---------- http client (node) ---------- */

  function httpRequest(method, urlStr, body, headers, timeoutMs) {
    return new Promise(function (resolve, reject) {
      if (!httpMod) { reject(new Error('Nincs Node integráció.')); return; }
      var u;
      try { u = new URL(urlStr); } catch (e) { reject(e); return; }
      var opts = {
        method: method,
        hostname: u.hostname,
        port: u.port || 80,
        path: u.pathname + u.search,
        headers: {}
      };
      var h = headers || {};
      for (var k in h) if (h.hasOwnProperty(k)) opts.headers[k] = h[k];
      if (state.auth && !opts.headers.authorization) opts.headers.authorization = state.auth;

      var payload = null;
      if (body !== undefined && body !== null) {
        payload = typeof body === 'string' ? body : JSON.stringify(body);
        opts.headers['content-type'] = 'application/json';
        opts.headers['content-length'] = Buffer.byteLength(payload);
      }

      var req = httpMod.request(opts, function (res) {
        var chunks = [];
        res.on('data', function (c) { chunks.push(c); });
        res.on('end', function () {
          var text = Buffer.concat(chunks).toString('utf8');
          var json = null;
          try { json = text ? JSON.parse(text) : null; } catch (e) {}
          if (res.statusCode >= 400) {
            var msg = (json && (json.message || json.error)) || text || ('HTTP ' + res.statusCode);
            var err = new Error(msg);
            err.status = res.statusCode;
            err.body = json;
            reject(err);
            return;
          }
          resolve(json);
        });
      });
      req.setTimeout(timeoutMs || 30000, function () {
        req.destroy(new Error('Időtúllépés: ' + urlStr));
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  function api(method, p, body, timeout) {
    if (!state.server) return Promise.reject(new Error('Nincs OpenCode szerver.'));
    return httpRequest(method, state.server + p, body, null, timeout);
  }

  /* ---------- discovery ---------- */

  function run(cmd, timeout) {
    return new Promise(function (resolve, reject) {
      if (!cpMod) { reject(new Error('Nincs child_process.')); return; }
      cpMod.exec(cmd, { timeout: timeout || 20000, maxBuffer: 8 * 1024 * 1024 }, function (err, stdout, stderr) {
        if (err) { reject(new Error(String(stderr || err.message || '').trim())); return; }
        resolve(String(stdout || ''));
      });
    });
  }

  function readJSONFile(p, fallback) {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
    catch (e) { return fallback; }
  }

  function findBinary() {
    return run('command -v opencode || true').then(function (out) {
      var bin = out.trim().split('\n')[0];
      if (bin) return bin;
      var candidates = ['/opt/homebrew/bin/opencode', '/usr/local/bin/opencode', '/usr/bin/opencode'];
      for (var i = 0; i < candidates.length; i++) {
        try { if (fs.existsSync(candidates[i])) return candidates[i]; } catch (e) {}
      }
      throw new Error('Az opencode CLI nem található.');
    });
  }

  function discover() {
    return findBinary().then(function (bin) {
      return run('"' + bin + '" api GET /api/info', 25000).then(function (out) {
        var start = out.indexOf('{');
        if (start < 0) throw new Error('Üres válasz az opencode CLI-től.');
        var info = JSON.parse(out.slice(start));
        var urls = info.urls || [];
        var local = null;
        for (var i = 0; i < urls.length; i++) {
          if (/^http:\/\/127\.0\.0\.1:/.test(urls[i])) { local = urls[i]; break; }
        }
        if (!local) throw new Error('Nincs helyi OpenCode URL.');
        state.server = local;
        state.hostInfo = info;
        var svc = readJSONFile(SERVICE_JSON, null);
        if (svc && svc.password) {
          state.auth = 'Basic ' + Buffer.from('opencode:' + svc.password).toString('base64');
        }
        return info;
      });
    });
  }

  /* ---------- session ---------- */

  function projectKey() {
    var p = (state.timeline && state.timeline.project && state.timeline.project.path) || 'default';
    return p;
  }

  function readSessionStore() {
    var j = readJSONFile(SESSION_FILE, null);
    if (j && j.sessions) return j;
    return { sessions: {} };
  }

  function loadSessionId() {
    if (!SESSION_FILE) return null;
    var key = projectKey();
    var store = readSessionStore();
    if (store.sessions[key]) return store.sessions[key];
    try { return localStorage.getItem('oc.session'); } catch (e) { return null; }
  }

  function saveSessionId(id) {
    state.session = id;
    try { localStorage.setItem('oc.session', id); } catch (e) {}
    if (!SESSION_FILE) return;
    try {
      var store = readSessionStore();
      store.sessions[projectKey()] = id;
      fs.mkdirSync(pathMod.dirname(SESSION_FILE), { recursive: true });
      fs.writeFileSync(SESSION_FILE, JSON.stringify(store, null, 2));
    } catch (e) { log('session store write failed', e); }
  }

  function ensureSession(forceNew) {
    if (forceNew) {
      state.session = null;
      state.messages = [];
      try { localStorage.removeItem('oc.session'); } catch (e) {}
      try {
        var store = readSessionStore();
        delete store.sessions[projectKey()];
        fs.writeFileSync(SESSION_FILE, JSON.stringify(store, null, 2));
      } catch (e) {}
    }
    if (!state.session) state.session = loadSessionId();
    if (state.session) {
      saveSessionId(state.session);
      return api('GET', '/api/session/' + state.session).then(function (r) {
        if (r && r.data && r.data.id) return r.data;
        return createSession();
      }).catch(function () { return createSession(); });
    }
    return createSession();
  }

  function createSession() {
    var name = (state.timeline && state.timeline.sequence) ? state.timeline.sequence.name : 'Premiere';
    var body = { title: 'Premiere – ' + name, agent: 'build' };
    if (state.model) body.model = state.model;
    return api('POST', '/api/session', body, 30000).then(function (r) {
      if (!r || !r.data || !r.data.id) throw new Error('Nem sikerült sessiont létrehozni.');
      saveSessionId(r.data.id);
      state.sessionTitle = r.data.title || body.title;
      updateStatus();
      return r.data;
    });
  }

  function syncTitle(s) {
    if (!s || !s.id) return Promise.resolve();
    var seq = state.timeline && state.timeline.sequence;
    if (!seq) return Promise.resolve();
    var want = 'Premiere – ' + seq.name;
    if (s.title === want) return Promise.resolve();
    return api('PATCH', '/api/session/' + s.id, { title: want }).then(function () {
      state.sessionTitle = want;
    }).catch(function () {});
  }

  /* ---------- prompt building ---------- */

  function compactTimeline(tl) {
    if (!tl || !tl.sequence) return null;
    var s = tl.sequence;
    var out = {
      sequence: s.name,
      size: s.width + 'x' + s.height,
      fps: s.fps,
      duration: s.duration,
      playhead: s.playhead,
      inPoint: s.inPoint,
      outPoint: s.outPoint,
      workArea: [s.workIn, s.workOut],
      markers: (s.markers || []).map(function (m) { return { name: m.name, at: m.start, comment: m.comment }; }),
      video: [],
      audio: []
    };
    function lane(t) {
      return {
        track: t.index + 1,
        name: t.name,
        muted: t.muted,
        clips: (t.clips || []).map(function (c) {
          return {
            i: c.i,
            name: c.name,
            start: c.start,
            end: c.end,
            dur: c.duration,
            media: c.mediaType,
            path: c.path ? c.path.split('/').slice(-2).join('/') : ''
          };
        })
      };
    }
    (s.video || []).forEach(function (t) { out.video.push(lane(t)); });
    (s.audio || []).forEach(function (t) { out.audio.push(lane(t)); });
    return out;
  }

  function buildPrompt(text) {
    var parts = [];
    if ($('ctxToggle').checked) {
      var tl = compactTimeline(state.timeline);
      if (tl) {
        parts.push('[Aktív Premiere timeline — élő kontextus]\n```json\n' + JSON.stringify(tl) + '\n```');
      }
    }
    parts.push(text);
    if (state.bridgePort) {
      parts.push('[Premiere bridge: http://' + BRIDGE_HOST + ':' + state.bridgePort +
        ' — token: ~/.config/opencode/premiere-bridge.json — elérhető műveletek: GET /ops — skill: ' +
        SKILL_PATH + ']');
    }
    return parts.join('\n\n');
  }

  /* ---------- sending ---------- */

  function send() {
    var input = $('input');
    var text = input.value.trim();
    if (!text || state.busy) return;
    input.value = '';
    autoGrow();

    state.pending = { type: 'user', text: text, local: true };
    state.notices = [];
    state.messages = state.messages.concat([state.pending]);
    state.busy = true;
    state.grace = 5;
    renderMessages();
    updateStatus();

    ensureSession(false).then(function (s) {
      return api('POST', '/api/session/' + s.id + '/prompt', {
        text: buildPrompt(text),
        metadata: { displayText: text }
      }, 60000);
    }).then(function () {
      startPolling();
    }).catch(function (err) {
      state.busy = false;
      state.pending = null;
      appendError('Küldés sikertelen: ' + err.message);
      updateStatus();
    });
  }

  function stop() {
    if (!state.session) return;
    api('POST', '/api/session/' + state.session + '/interrupt', {}).catch(function () {});
  }

  function appendError(msg) {
    state.notices = state.notices.concat([String(msg)]);
    renderMessages();
  }

  /* ---------- polling ---------- */

  function startPolling(ms) {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollMs = ms || 750;
    state.pollTimer = setInterval(tick, state.pollMs);
    tick();
  }

  function setPollSpeed(ms) {
    if (state.pollMs === ms) return;
    startPolling(ms);
  }

  function tick() {
    if (!state.session) return;
    var sid = state.session;

    api('GET', '/api/session/' + sid + '/message?limit=80&order=desc').then(function (r) {
      if (state.session !== sid) return;
      var list = (r && r.data) ? r.data.slice().reverse() : [];
      state.messages = list;
      state.pending = null;
      renderMessages();
    }).catch(function () {});

    api('GET', '/api/session/' + sid + '/permission').then(function (r) {
      if (state.session !== sid) return;
      renderPermissions((r && r.data) || []);
    }).catch(function () {});

    api('GET', '/api/session/' + sid).then(function (r) {
      if (state.session !== sid) return;
      var t = (r && r.data && r.data.time) || {};
      var busy = !!(t.busy && (!t.idle || t.busy > t.idle));
      if (busy !== state.busy) {
        state.busy = busy;
        updateStatus();
        renderMessages();
      }
      if (!busy) {
        if (state.grace > 0) {
          state.grace--;
          return;
        }
        setPollSpeed(4000);
        refreshTimeline(true);
      } else {
        state.grace = 0;
        setPollSpeed(750);
      }
    }).catch(function () {});
  }

  /* ---------- rendering: messages ---------- */

  function md(src) {
    var parts = String(src == null ? '' : src).split('```');
    var out = '';
    for (var i = 0; i < parts.length; i++) {
      if (i % 2 === 1) {
        var body = parts[i].replace(/^[a-zA-Z0-9+#-]*\n/, '');
        out += '<pre><code>' + esc(body) + '</code></pre>';
      } else {
        out += inlineMd(parts[i]);
      }
    }
    return out;
  }

  function inlineMd(s) {
    s = esc(s);
    s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(https?:\/\/[^\s<)]+)/g, '<a href="$1">$1</a>');
    s = s.replace(/\n/g, '<br>');
    return s;
  }

  function renderTool(part) {
    var st = part.state || {};
    var status = st.status || 'running';
    var cls = status === 'completed' ? 'done' : (status === 'error' ? 'error' : 'running');
    var label = status === 'completed' ? 'kész' : (status === 'error' ? 'hiba' : 'fut');
    var summary = '';
    var input = st.input || {};
    var keys = ['command', 'path', 'filePath', 'pattern', 'query', 'url', 'name', 'description'];
    for (var i = 0; i < keys.length; i++) {
      if (input[keys[i]]) { summary = String(input[keys[i]]); break; }
    }
    if (!summary && Object.keys(input).length) summary = JSON.stringify(input);
    if (summary.length > 120) summary = summary.slice(0, 117) + '…';

    var body = '';
    try { body = JSON.stringify(input, null, 1); } catch (e) { body = String(input); }
    var outText = '';
    if (st.content && st.content.length) {
      outText = st.content.map(function (c) { return c.text || ''; }).join('\n');
      if (outText.length > 2400) outText = outText.slice(0, 2400) + '\n…';
    }

    return '<details class="tool"><summary><span class="tool-name">' + esc(part.name || 'tool') +
      '</span> <span class="tool-status ' + cls + '">' + label + '</span>' +
      (summary ? ' <span class="muted">' + esc(summary) + '</span>' : '') +
      '</summary><pre>' + esc(body) + (outText ? '\n\n→ ' + esc(outText) : '') + '</pre></details>';
  }

  function renderMessage(m) {
    if (!m) return '';
    if (m.type === 'user') {
      var txt = (m.metadata && m.metadata.displayText) || m.text || '';
      return '<div class="msg msg-user">' + esc(txt) + '</div>';
    }
    if (m.type === 'error' || m.local) {
      return '<div class="msg msg-assistant"><div class="msg-body" style="color:var(--err)">' + esc(m.text || '') + '</div></div>';
    }
    var html = '';
    var parts = m.content || [];
    var reasoning = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (!p) continue;
      if (p.type === 'text') {
        if (p.text) html += '<div class="msg-body">' + md(p.text) + '</div>';
      } else if (p.type === 'tool') {
        html += renderTool(p);
      } else if (p.type === 'reasoning') {
        if (p.text) reasoning.push(p.text);
      } else if (p.type === 'error') {
        html += '<div class="msg-body" style="color:var(--err)">' + esc(p.text || p.message || 'Hiba') + '</div>';
      }
    }
    if (reasoning.length) {
      html = '<details class="tool"><summary><span class="tool-name">gondolkodás</span></summary><pre>' +
        esc(reasoning.join('\n\n').slice(0, 4000)) + '</pre></details>' + html;
    }
    if (!html) return '';
    var meta = '';
    if (m.model && m.model.id) meta = '<div class="msg-meta">' + esc(m.model.id) + '</div>';
    return '<div class="msg msg-assistant">' + meta + html + '</div>';
  }

  function emptyState() {
    return '<div class="empty"><strong>OpenCode vagy, Premiere mellett.</strong><br>' +
      'Kérdezz a timeline-ról, kérj vágási tervet, vagy engedd, hogy a hídon keresztül vágjon.<br><br>' +
      '<span class="muted">A panel minden üzenethez hozzáfűzi az aktív sequence állapotát.</span></div>';
  }

  function thinkingRow() {
    return '<div class="thinking"><span class="bar"></span><span>dolgozik…</span></div>';
  }

  function renderMessages() {
    var el = $('messages');
    if (!el) return;
    var atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    var html = '';
    if (!state.messages.length) {
      html = emptyState();
    } else {
      for (var i = 0; i < state.messages.length; i++) {
        var m = state.messages[i];
        if (state.pending && m.local && m === state.pending) continue;
        if (m.type === 'user' && state.pending && m.text === state.pending.text && !m.id) continue;
        html += renderMessage(m);
      }
    }
    if (state.busy) html += thinkingRow();
    for (var n = 0; n < state.notices.length; n++) {
      html += '<div class="msg msg-assistant"><div class="msg-body" style="color:var(--err)">' +
        esc(state.notices[n]) + '</div></div>';
    }
    el.innerHTML = html;
    if (atBottom || state.firstRender) {
      el.scrollTop = el.scrollHeight;
      state.firstRender = false;
    }
  }

  function renderPermissions(list) {
    var box = $('permBox');
    if (!list || !list.length) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    var html = '';
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      html += '<div class="perm"><div class="perm-title">Engedély kérés: ' + esc(p.action) + '</div>' +
        '<div class="perm-res">' + esc((p.resources || []).join(', ')) + '</div>' +
        '<div class="perm-actions">' +
        '<button data-perm="' + esc(p.id) + '" data-decision="once">Egyszer</button>' +
        '<button data-perm="' + esc(p.id) + '" data-decision="always">Mindig</button>' +
        '<button class="ghost" data-perm="' + esc(p.id) + '" data-decision="reject">Elutasít</button>' +
        '</div></div>';
    }
    box.innerHTML = html;
    box.classList.remove('hidden');
  }

  /* ---------- rendering: timeline ---------- */

  function refreshTimeline(silent) {
    if (state.refreshing) return Promise.resolve();
    if (silent && Date.now() - state.lastTimelineRefresh < 1200) return Promise.resolve();
    state.refreshing = true;
    return hostCall('timeline', []).then(function (r) {
      state.refreshing = false;
      if (!r || (!r.ok && !r.sequence)) {
        if (!silent) appendError('Timeline hiba: ' + (r && r.error ? r.error : 'ismeretlen'));
        return;
      }
      state.timeline = r;
      state.lastTimelineRefresh = Date.now();
      renderTimeline();
      updateStatus();
    }).catch(function (e) {
      state.refreshing = false;
      if (!silent) appendError('Timeline hiba: ' + e.message);
    });
  }

  function renderTimeline() {
    var el = $('timeline');
    var tl = state.timeline;
    if (!tl || !tl.sequence) {
      el.innerHTML = '<div class="tl-empty">Nincs aktív sequence.<br>' +
        'Nyiss meg egy timeline-t a Premiere-ben, majd kattints a Frissítés gombra.' +
        ((tl && tl.sequences && tl.sequences.length) ? '<br><br>Megnyitva: ' + esc(tl.sequences.map(function (s) { return s.name; }).join(', ')) : '') +
        '</div>';
      $('tlInfo').textContent = '';
      return;
    }
    var s = tl.sequence;
    var dur = Math.max(0.001, s.duration || 0.001);
    var fps = s.fps || 25;

    var html = '<div class="tl-seq"><h2>' + esc(s.name) + '</h2>' +
      '<span class="meta">' + s.width + '×' + s.height + ' · ' + (Math.round(fps * 100) / 100) + ' fps · ' + tc(dur, fps) + '</span></div>';

    html += '<div class="ruler-wrap"><div></div><div class="ruler" id="ruler">';
    var ticks = 6;
    for (var i = 0; i <= ticks; i++) {
      var pct = (i / ticks) * 100;
      html += '<span class="tick" style="left:' + pct + '%"></span>';
      if (i < ticks) {
        html += '<span class="lbl" style="left:' + pct + '%">' + tc((i / ticks) * dur, fps) + '</span>';
      }
    }
    html += '</div></div>';

    html += '<div class="lanes" id="lanes">';
    var rows = [];
    (s.video || []).slice().reverse().forEach(function (t) { rows.push({ t: t, audio: false }); });
    (s.audio || []).forEach(function (t) { rows.push({ t: t, audio: true }); });

    rows.forEach(function (row) {
      var t = row.t;
      html += '<div class="lane"><div class="lane-label"><b>' + (row.audio ? 'A' : 'V') + (t.index + 1) + '</b>' +
        (t.muted ? ' <span class="muted">M</span>' : '') + '</div><div class="lane-track">';
      (t.clips || []).forEach(function (c) {
        var left = Math.max(0, (c.start || 0) / dur * 100);
        var width = Math.max(0.4, ((c.end || 0) - (c.start || 0)) / dur * 100);
        var label = c.name || '';
        html += '<div class="clip' + (row.audio ? ' audio' : '') + (c.selected ? ' selected' : '') + '"' +
          ' style="left:' + left.toFixed(3) + '%;width:' + width.toFixed(3) + '%"' +
          ' data-track="' + t.index + '" data-index="' + c.i + '" data-audio="' + (row.audio ? '1' : '0') + '"' +
          ' data-start="' + (c.start || 0) + '"' +
          ' title="' + esc(label + '\n' + tc(c.start, fps) + ' → ' + tc(c.end, fps)) + '">' + esc(label) + '</div>';
      });
      html += '</div></div>';
    });

    var ph = Math.max(0, Math.min(100, (s.playhead || 0) / dur * 100));
    html += '<div class="playhead" style="left:calc(58px + 6px + (100% - 64px) * ' + (ph / 100).toFixed(5) + ')"></div>';
    html += '</div>';

    if (s.markers && s.markers.length) {
      html += '<div class="markers-row">';
      s.markers.forEach(function (m) {
        html += '<span class="marker" data-seek="' + (m.start || 0) + '">' + esc(m.name || 'marker') + ' · ' + tc(m.start, fps) + '</span>';
      });
      html += '</div>';
    }

    el.innerHTML = html;

    var ruler = $('ruler');
    if (ruler) {
      ruler.addEventListener('click', function (ev) {
        var rect = ruler.getBoundingClientRect();
        var pct = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
        hostCall('setPlayhead', [pct * dur]).then(function () { refreshTimeline(true); });
      });
    }

    Array.prototype.forEach.call(el.querySelectorAll('.clip'), function (node) {
      node.addEventListener('click', function () {
        var track = Number(node.getAttribute('data-track'));
        var index = Number(node.getAttribute('data-index'));
        var audio = node.getAttribute('data-audio') === '1';
        var start = Number(node.getAttribute('data-start'));
        hostCall('selectClip', [{ track: track, index: index, audio: audio }]).then(function () {
          return hostCall('setPlayhead', [start]);
        }).then(function () { refreshTimeline(true); });
      });
    });

    Array.prototype.forEach.call(el.querySelectorAll('.marker'), function (node) {
      node.addEventListener('click', function () {
        hostCall('setPlayhead', [Number(node.getAttribute('data-seek'))]).then(function () { refreshTimeline(true); });
      });
    });

    var clips = 0;
    (s.video || []).forEach(function (t) { clips += (t.clips || []).length; });
    $('tlInfo').textContent = clips + ' klip · ' + ((s.video || []).length) + 'V / ' + ((s.audio || []).length) + 'A';
  }

  /* ---------- bridge ---------- */

  var OPS_INFO = 'GET /ops, /timeline, /selection, /health; POST /call {name,args}, /eval {script}';

  function startBridge() {
    if (!httpMod || !fs) {
      $('bridgeInfo').innerHTML = '<span class="dot off"></span><span>bridge: nincs Node</span>';
      return;
    }
    var cfg = readJSONFile(BRIDGE_JSON, null) || {};
    if (!cfg.token && cryptoMod) cfg.token = cryptoMod.randomBytes(24).toString('hex');
    if (!cfg.token) cfg.token = String(Date.now()) + Math.random().toString(16).slice(2);
    var port = cfg.port || BRIDGE_PORT;
    state.bridgeToken = cfg.token;

    var attempts = 0;

    function listen(p, retries) {
      var server = httpMod.createServer(handleBridge);

      server.on('error', function (err) {
        if (err && err.code === 'EADDRINUSE') {
          if (retries > 0) {
            setTimeout(function () { listen(p, retries - 1); }, 700);
            return;
          }
          if (attempts < 8) {
            attempts++;
            listen(p + 1, 0);
            return;
          }
        }
        $('bridgeInfo').innerHTML = '<span class="dot off"></span><span>bridge hiba</span>';
        log('bridge error', err);
      });

      server.listen(p, BRIDGE_HOST, function () {
        state.bridgeServer = server;
        state.bridgePort = p;
        cfg.port = p;
        try {
          fs.mkdirSync(pathMod.dirname(BRIDGE_JSON), { recursive: true });
          fs.writeFileSync(BRIDGE_JSON, JSON.stringify({ port: p, token: cfg.token, ops: OPS_INFO }, null, 2));
        } catch (e) { log('bridge cfg write failed', e); }
        $('bridgeInfo').innerHTML = '<span class="dot on"></span><span>bridge :' + p + '</span>';
        $('setBridge').textContent = 'http://' + BRIDGE_HOST + ':' + p;
        $('setBridgeHint').textContent = 'Token: ' + BRIDGE_JSON + ' — ezt olvassa az agent is.';
        updateStatus();
      });
    }

    listen(port, 2);
  }

  function sendJSON(res, code, obj) {
    var body = JSON.stringify(obj);
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type, x-oc-token, authorization',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'content-length': Buffer.byteLength(body)
    });
    res.end(body);
  }

  function readBody(req) {
    return new Promise(function (resolve, reject) {
      var chunks = [];
      var size = 0;
      req.on('data', function (c) {
        size += c.length;
        if (size > 2 * 1024 * 1024) { reject(new Error('Túl nagy kérés.')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', function () {
        var text = Buffer.concat(chunks).toString('utf8');
        if (!text) { resolve(null); return; }
        try { resolve(JSON.parse(text)); } catch (e) { reject(new Error('Hibás JSON.')); }
      });
      req.on('error', reject);
    });
  }

  function handleBridge(req, res) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': 'content-type, x-oc-token, authorization',
        'access-control-allow-methods': 'GET, POST, OPTIONS'
      });
      res.end();
      return;
    }

    var token = req.headers['x-oc-token'] || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (token !== state.bridgeToken) {
      sendJSON(res, 401, { ok: false, error: 'Érvénytelen token. Lásd: ~/.config/opencode/premiere-bridge.json' });
      return;
    }

    var url = String(req.url || '/').split('?')[0];

    if (req.method === 'GET' && url === '/health') {
      sendJSON(res, 200, { ok: true, app: 'premiere', port: state.bridgePort });
      return;
    }
    if (req.method === 'GET' && url === '/ops') {
      hostCall('ops', []).then(function (r) { sendJSON(res, 200, r); });
      return;
    }
    if (req.method === 'GET' && url === '/timeline') {
      hostCall('timeline', []).then(function (r) { sendJSON(res, 200, r); });
      return;
    }
    if (req.method === 'GET' && url === '/selection') {
      hostCall('selection', []).then(function (r) { sendJSON(res, 200, r); });
      return;
    }
    if (req.method === 'POST' && (url === '/call' || url === '/eval')) {
      readBody(req).then(function (body) {
        if (!body) { sendJSON(res, 400, { ok: false, error: 'Üres kérés.' }); return; }
        if (url === '/call') {
          if (!body.name) { sendJSON(res, 400, { ok: false, error: 'Hiányzó name.' }); return; }
          var args = body.args == null ? [] : body.args;
          return hostCall(body.name, args instanceof Array ? args : [args]).then(function (r) {
            sendJSON(res, 200, r);
          });
        }
        var script = String(body.script || '');
        if (!script) { sendJSON(res, 400, { ok: false, error: 'Hiányzó script.' }); return; }
        return evalJSX(script).then(function (r) { sendJSON(res, 200, r); });
      }).catch(function (e) {
        sendJSON(res, 400, { ok: false, error: e.message });
      });
      return;
    }

    sendJSON(res, 404, { ok: false, error: 'Ismeretlen végpont. Elérhető: ' + OPS_INFO });
  }

  /* ---------- status / chrome ---------- */

  function updateStatus() {
    var dot = $('statusDot');
    var bdot = $('bridgeInfo').querySelector('.dot');

    if (dot) {
      dot.className = 'pulse ' + (!state.server ? 'off' : (state.busy ? 'busy' : 'on'));
    }
    if (bdot) {
      bdot.className = 'dot ' + (state.bridgePort ? 'on' : 'off');
    }

    var parts = [];
    if (state.server) parts.push('server ' + state.server.replace('http://', ''));
    if (state.session) parts.push(state.session);
    $('serverInfo').textContent = parts.join(' · ');

    var tl = state.timeline;
    if (tl && tl.sequence) {
      $('ctxInfo').textContent = tl.sequence.name + ' · ' + tc(tl.sequence.duration, tl.sequence.fps);
    } else {
      $('ctxInfo').textContent = 'nincs timeline';
    }

    $('btnSend').disabled = state.busy;
    $('btnStop').classList.toggle('hidden', !state.busy);
    $('setSession').textContent = state.session || '–';
    if (state.hostInfo) {
      $('setHost').textContent = 'Premiere ' + (state.hostInfo.version || '?') + ' · ' + (state.hostInfo.hostname || '');
    }
  }

  function loadModels() {
    return api('GET', '/api/model').then(function (r) {
      var arr = (r && r.data) ? r.data : [];
      state.models = arr;
      var sel = $('setModel');
      var html = '<option value="">Alapértelmezett</option>';
      var current = state.model ? state.model.providerID + '/' + state.model.id : '';
      arr.forEach(function (m) {
        var val = m.providerID + '/' + m.id;
        html += '<option value="' + esc(val) + '"' + (val === current ? ' selected' : '') + '>' +
          esc((m.name || m.id) + '  ·  ' + m.providerID) + '</option>';
      });
      sel.innerHTML = html;
    }).catch(function () {});
  }

  /* ---------- settings ---------- */

  function openSettings() {
    $('settings').classList.remove('hidden');
    $('setServer').value = state.server || '';
    if (state.bridgePort) $('setBridge').textContent = 'http://' + BRIDGE_HOST + ':' + state.bridgePort;
    if (!state.models.length) loadModels();
  }

  function closeSettings() {
    $('settings').classList.add('hidden');
  }

  /* ---------- boot ---------- */

  function bind() {
    $('btnSend').addEventListener('click', send);
    $('btnStop').addEventListener('click', stop);
    $('btnSettings').addEventListener('click', openSettings);
    $('btnCloseSettings').addEventListener('click', closeSettings);

    $('input').addEventListener('keydown', function (ev) {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
        ev.preventDefault();
        send();
      }
    });
    $('input').addEventListener('input', autoGrow);

    Array.prototype.forEach.call(document.querySelectorAll('.chip'), function (chip) {
      chip.addEventListener('click', function () {
        var p = chip.getAttribute('data-prompt') || '';
        $('input').value = p;
        autoGrow();
        $('input').focus();
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (tab) {
      tab.addEventListener('click', function () {
        var name = tab.getAttribute('data-tab');
        Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) { t.classList.remove('active'); });
        tab.classList.add('active');
        $('view-chat').classList.toggle('hidden', name !== 'chat');
        $('view-timeline').classList.toggle('hidden', name !== 'timeline');
        if (name === 'timeline') refreshTimeline(false);
      });
    });

    $('btnRefresh').addEventListener('click', function () { refreshTimeline(false); });
    $('btnSendTl').addEventListener('click', function () {
      refreshTimeline(true).then(function () {
        $('input').value = 'Nézd meg az aktív timeline-t, és mondd meg, hol vágjál rajta.';
        $('input').focus();
        $('tabs').querySelector('[data-tab="chat"]').click();
      });
    });

    $('permBox').addEventListener('click', function (ev) {
      var btn = ev.target.closest ? ev.target.closest('button[data-perm]') : null;
      if (!btn) return;
      var id = btn.getAttribute('data-perm');
      var decision = btn.getAttribute('data-decision');
      if (!state.session) return;
      api('POST', '/api/session/' + state.session + '/permission/' + id + '/reply', { decision: decision })
        .then(function () { renderPermissions([]); })
        .catch(function (e) { appendError('Engedély hiba: ' + e.message); });
    });

    $('btnNewSession').addEventListener('click', function () {
      ensureSession(true).then(function () {
        state.messages = [];
        renderMessages();
        closeSettings();
        updateStatus();
      }).catch(function (e) { appendError('Session hiba: ' + e.message); });
    });

    $('btnReconnect').addEventListener('click', function () {
      reconnect().then(function () { closeSettings(); });
    });

    $('setModel').addEventListener('change', function () {
      var val = $('setModel').value;
      if (!val) { state.model = null; return; }
      var bits = val.split('/');
      state.model = { providerID: bits[0], id: bits.slice(1).join('/') };
      if (state.session) {
        api('POST', '/api/session/' + state.session + '/model', { model: state.model })
          .catch(function () { state.session = null; });
      }
    });

    $('btnCopyBridge').addEventListener('click', function () {
      var txt = $('setBridge').textContent;
      try { nodeRequire('electron').clipboard.writeText(txt); } catch (e) {
        try {
          var ta = document.createElement('textarea');
          ta.value = txt;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
        } catch (err) {}
      }
    });

    document.addEventListener('click', function (ev) {
      var a = ev.target.closest ? ev.target.closest('a') : null;
      if (a && a.href) {
        ev.preventDefault();
        try { window.cep.util.openURLInDefaultBrowser(a.href); } catch (e) {}
      }
    });
  }

  function autoGrow() {
    var ta = $('input');
    ta.style.height = 'auto';
    ta.style.height = Math.min(160, ta.scrollHeight) + 'px';
  }

  function reconnect() {
    state.server = null;
    state.auth = null;
    state.bridgePort = null;
    state.models = [];
    updateStatus();
    return discover().then(function () {
      return loadModels();
    }).then(function () {
      return refreshTimeline(true);
    }).then(function () {
      return ensureSession(false);
    }).then(function () {
      updateStatus();
      if (state.session) startPolling();
    }).catch(function (e) {
      appendError('Kapcsolódás sikertelen: ' + e.message);
    });
  }

  function boot() {
    bind();
    renderMessages();
    updateStatus();
    startBridge();

    window.addEventListener('beforeunload', function () {
      try { if (state.bridgeServer) state.bridgeServer.close(); } catch (e) {}
    });

    if (!CEP) {
      appendError('Ez a panel csak Premiere Pro-ban fut.');
      return;
    }

    hostCall('ops', []).then(function (r) {
      if (!r || !r.ok) log('host script hiba', r);
    });

    discover().then(function () {
      updateStatus();
      return loadModels();
    }).then(function () {
      return refreshTimeline(true);
    }).then(function () {
      return ensureSession(false);
    }).then(function (s) {
      updateStatus();
      startPolling(750);
      return syncTitle(s);
    }).catch(function (e) {
      appendError('OpenCode kapcsolódás: ' + e.message + '\nEllenőrizd, hogy fut az OpenCode (opencode).');
    });

    setInterval(function () {
      if (!$('view-timeline').classList.contains('hidden')) {
        if (Date.now() - state.lastTimelineRefresh > 4000) refreshTimeline(true);
      }
    }, 1000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

})();
