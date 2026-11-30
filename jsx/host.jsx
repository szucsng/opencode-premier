/* ============================================================
   OpenCode <-> Premiere Pro host script
   Exposes the global `oc` object. The CEP panel calls
   oc.call(name, argsJson); the local bridge does the same.
   ExtendScript (ES3): no JSON, no let/const, no arrows.
   ============================================================ */

var oc = {};

(function () {
  var TICKS = 254016000000;

  /* ---------- serialization ---------- */

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function esc(s) {
    s = String(s == null ? '' : s);
    var out = '"';
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      var code = s.charCodeAt(i);
      if (c === '"') out += '\\"';
      else if (c === '\\') out += '\\\\';
      else if (c === '\n') out += '\\n';
      else if (c === '\r') out += '\\r';
      else if (c === '\t') out += '\\t';
      else if (code < 32) out += ' ';
      else out += c;
    }
    return out + '"';
  }

  function j(v) {
    if (v === null || v === undefined) return 'null';
    var t = typeof v;
    if (t === 'number') return isFinite(v) ? String(v) : 'null';
    if (t === 'boolean') return v ? 'true' : 'false';
    if (t === 'string') return esc(v);
    if (v instanceof Array) {
      var arr = [];
      for (var i = 0; i < v.length; i++) arr.push(j(v[i]));
      return '[' + arr.join(',') + ']';
    }
    var parts = [];
    for (var k in v) {
      if (v.hasOwnProperty(k) && v[k] !== undefined) parts.push(esc(k) + ':' + j(v[k]));
    }
    return '{' + parts.join(',') + '}';
  }

  function ok(v) {
    if (v && typeof v === 'object' && !(v instanceof Array)) {
      v.ok = true;
      return j(v);
    }
    return j({ ok: true, result: v });
  }

  function fail(e) {
    return j({
      ok: false,
      error: String(e && e.message ? e.message : e),
      line: e && e.line ? e.line : null
    });
  }

  /* ---------- helpers ---------- */

  function r3(n) { return Math.round(Number(n) * 1000) / 1000; }

  function seconds(t) {
    try { return r3(Number(t.seconds)); } catch (e) { return null; }
  }

  function ticksToSec(t) { return r3(Number(t) / TICKS); }
  function secToTicks(s) { return String(Math.round(Number(s) * TICKS)); }

  function seqOrThrow() {
    var s = app.project.activeSequence;
    if (!s) throw new Error('Nincs aktív sequence. Nyiss meg egy timeline-t a Premiere-ben.');
    return s;
  }

  function seqFps(seq) {
    var tb = Number(seq.timebase);
    return tb > 0 ? TICKS / tb : 25;
  }

  function tcString(sec, fps) {
    var f = Math.max(1, Math.round(fps));
    var total = Math.round(Number(sec) * f);
    if (total < 0) total = 0;
    var fr = total % f;
    var s = Math.floor(total / f);
    return pad2(Math.floor(s / 3600)) + ':' + pad2(Math.floor(s / 60) % 60) + ':' + pad2(s % 60) + ':' + pad2(fr);
  }

  function normTime(v) {
    var n = seconds(v);
    return (n == null || n < 0) ? null : n;
  }

  function clipInfo(c, i) {
    var o = {
      i: i,
      name: String(c.name || ''),
      type: String(c.type || ''),
      mediaType: String(c.mediaType || ''),
      nodeId: String(c.nodeId || ''),
      start: seconds(c.start),
      end: seconds(c.end),
      duration: seconds(c.duration),
      inPoint: seconds(c.inPoint),
      outPoint: seconds(c.outPoint),
      selected: false,
      path: ''
    };
    try { o.selected = !!c.isSelected(); } catch (e) {}
    try { o.path = c.projectItem ? String(c.projectItem.getMediaPath() || '') : ''; } catch (e) {}
    return o;
  }

  function clipCount(coll) {
    if (!coll) return 0;
    var n = coll.numItems != null ? coll.numItems : coll.length;
    return Number(n) || 0;
  }

  function trackClips(track) {
    return track.clips || track.trackItems;
  }

  function trackInfo(track, i, kind) {
    var o = { index: i, name: String(track.name || (kind + (i + 1))), muted: false, clips: [] };
    try { o.muted = !!track.isMuted(); } catch (e) {}
    var clips = track.clips || track.trackItems;
    var n = clipCount(clips);
    for (var k = 0; k < n; k++) {
      var c = clips[k];
      if (c) o.clips.push(clipInfo(c, k));
    }
    return o;
  }

  function markerList(seq) {
    var out = [];
    try {
      var col = seq.markers;
      var m = col.getFirstMarker();
      var guard = 0;
      while (m && guard < 1000) {
        out.push({
          name: String(m.name || ''),
          comment: String(m.comments || ''),
          start: seconds(m.start),
          end: seconds(m.end),
          type: String(m.type || '')
        });
        m = col.getNextMarker(m);
        guard++;
      }
    } catch (e) {}
    return out;
  }

  function findProjectItem(root, mediaPath) {
    if (!root || !root.children) return null;
    for (var i = 0; i < root.children.numItems; i++) {
      var it = root.children[i];
      try {
        if (it.getMediaPath && String(it.getMediaPath()) === mediaPath) return it;
      } catch (e) {}
      if (it.children && it.children.numItems > 0) {
        var found = findProjectItem(it, mediaPath);
        if (found) return found;
      }
    }
    return null;
  }

  /* ---------- read ---------- */

  oc.timeline = function () {
    try {
      var seq = app.project.activeSequence;
      var out = {
        project: { name: String(app.project.name || ''), path: String(app.project.path || '') },
        sequences: [],
        sequence: null
      };
      var seqs = app.project.sequences;
      for (var i = 0; i < Number(seqs.numSequences); i++) {
        out.sequences.push({
          name: String(seqs[i].name),
          id: String(seqs[i].sequenceID),
          active: seq ? String(seqs[i].sequenceID) === String(seq.sequenceID) : false
        });
      }
      if (!seq) return ok(out);

      var fps = seqFps(seq);
      var s = {
        name: String(seq.name),
        id: String(seq.sequenceID),
        fps: r3(fps),
        width: Number(seq.frameSizeHorizontal),
        height: Number(seq.frameSizeVertical),
        duration: ticksToSec(seq.end),
        playhead: seconds(seq.getPlayerPosition()),
        inPoint: normTime(seq.getInPointAsTime()),
        outPoint: normTime(seq.getOutPointAsTime()),
        workIn: seconds(seq.getWorkAreaInPointAsTime()),
        workOut: seconds(seq.getWorkAreaOutPointAsTime()),
        markers: markerList(seq),
        video: [],
        audio: []
      };
      var vt = seq.videoTracks;
      var at = seq.audioTracks;
      for (var v = 0; v < Number(vt.numTracks); v++) s.video.push(trackInfo(vt[v], v, 'V'));
      for (var a = 0; a < Number(at.numTracks); a++) s.audio.push(trackInfo(at[a], a, 'A'));
      out.sequence = s;
      return ok(out);
    } catch (e) { return fail(e); }
  };

  oc.project = function () {
    try {
      function walk(item, depth) {
        var o = { name: String(item.name || ''), type: String(item.type || ''), path: '', children: [] };
        try { if (item.getMediaPath) o.path = String(item.getMediaPath() || ''); } catch (e) {}
        if (item.children && depth < 4) {
          for (var i = 0; i < item.children.numItems; i++) o.children.push(walk(item.children[i], depth + 1));
        }
        return o;
      }
      return ok({ root: walk(app.project.rootItem, 0) });
    } catch (e) { return fail(e); }
  };

  oc.selection = function () {
    try {
      var seq = seqOrThrow();
      var sel = seq.getSelection();
      var out = [];
      for (var i = 0; i < sel.length; i++) out.push(clipInfo(sel[i], i));
      return ok({ selection: out });
    } catch (e) { return fail(e); }
  };

  oc.playhead = function () {
    try { return ok({ seconds: seconds(seqOrThrow().getPlayerPosition()) }); }
    catch (e) { return fail(e); }
  };

  /* ---------- navigation ---------- */

  oc.setPlayhead = function (sec) {
    try {
      var seq = seqOrThrow();
      var v = Math.max(0, Number(sec));
      seq.setPlayerPosition(secToTicks(v));
      return ok({ seconds: r3(v) });
    } catch (e) { return fail(e); }
  };

  oc.step = function (frames) {
    try {
      var seq = seqOrThrow();
      var fps = seqFps(seq);
      var now = seconds(seq.getPlayerPosition()) || 0;
      var v = Math.max(0, now + Number(frames) / fps);
      seq.setPlayerPosition(secToTicks(v));
      return ok({ seconds: r3(v) });
    } catch (e) { return fail(e); }
  };

  /* ---------- selection ---------- */

  function clearSelection(tracks) {
    for (var t = 0; t < Number(tracks.numTracks); t++) {
      var cc = tracks[t].clips;
      var n = clipCount(cc);
      for (var q = 0; q < n; q++) {
        try { cc[q].setSelected(false, false); } catch (e) {}
      }
    }
  }

  oc.selectClip = function (args) {
    try {
      args = args || {};
      var seq = seqOrThrow();
      var isAudio = !!args.audio;
      var tracks = isAudio ? seq.audioTracks : seq.videoTracks;
      clearSelection(tracks);
      var tr = tracks[Number(args.track) || 0];
      if (!tr) throw new Error('Nincs ilyen track: ' + args.track);
      var clips = trackClips(tr);
      var item = clips[Number(args.index) || 0];
      if (!item) throw new Error('Nincs ilyen klip ezen a tracken: ' + args.index);
      item.setSelected(true, true);
      return ok({ name: String(item.name), start: seconds(item.start), end: seconds(item.end) });
    } catch (e) { return fail(e); }
  };

  oc.selectByTime = function (sec) {
    try {
      var seq = seqOrThrow();
      var t = Number(sec);
      var hit = null;
      var tracks = seq.videoTracks;
      for (var i = 0; i < Number(tracks.numTracks) && !hit; i++) {
        var clips = tracks[i].clips;
        var n = clipCount(clips);
        for (var k = 0; k < n; k++) {
          var c = clips[k];
          if (c && seconds(c.start) <= t && seconds(c.end) >= t) { hit = c; break; }
        }
      }
      if (!hit) throw new Error('Nincs klip a megadott időben: ' + sec);
      clearSelection(seq.videoTracks);
      clearSelection(seq.audioTracks);
      hit.setSelected(true, true);
      return ok({ name: String(hit.name), start: seconds(hit.start), end: seconds(hit.end) });
    } catch (e) { return fail(e); }
  };

  /* ---------- cutting ---------- */

  function qeSequence() {
    app.enableQE();
    var qs = qe.project.getActiveSequence();
    if (!qs) throw new Error('A QE API nem lát aktív sequence-t.');
    return qs;
  }

  oc.razorAt = function (sec) {
    try {
      var seq = seqOrThrow();
      var qs = qeSequence();
      var tc = tcString(sec, seqFps(seq));
      if (typeof qs.razor === 'function') qs.razor(tc);
      else if (typeof qs.razorAtTime === 'function') qs.razorAtTime(tc);
      else throw new Error('Ez a Premiere verzió nem támogatja a QE razort.');
      return ok({ at: tc, seconds: r3(Number(sec)) });
    } catch (e) { return fail(e); }
  };

  oc.razorAtPlayhead = function () {
    try {
      var seq = seqOrThrow();
      return oc.razorAt(seconds(seq.getPlayerPosition()));
    } catch (e) { return fail(e); }
  };

  oc.rippleDeleteSelected = function () {
    try {
      var seq = seqOrThrow();
      var sel = seq.getSelection();
      if (!sel || sel.length === 0) throw new Error('Nincs kijelölt klip.');
      var names = [];
      for (var i = sel.length - 1; i >= 0; i--) {
        names.push(String(sel[i].name));
        sel[i].remove(true, true);
      }
      return ok({ removed: names });
    } catch (e) { return fail(e); }
  };

  oc.deleteSelected = function () {
    try {
      var seq = seqOrThrow();
      var sel = seq.getSelection();
      if (!sel || sel.length === 0) throw new Error('Nincs kijelölt klip.');
      var names = [];
      for (var i = sel.length - 1; i >= 0; i--) {
        names.push(String(sel[i].name));
        sel[i].remove(false, true);
      }
      return ok({ removed: names });
    } catch (e) { return fail(e); }
  };

  oc.moveClip = function (args) {
    try {
      args = args || {};
      var seq = seqOrThrow();
      var tracks = args.audio ? seq.audioTracks : seq.videoTracks;
      var tr = tracks[Number(args.track) || 0];
      if (!tr) throw new Error('Nincs ilyen track.');
      var item = trackClips(tr)[Number(args.index) || 0];
      if (!item) throw new Error('Nincs ilyen klip.');
      item.move(Number(args.bySeconds) || 0);
      return ok({ name: String(item.name), start: seconds(item.start), end: seconds(item.end) });
    } catch (e) { return fail(e); }
  };

  oc.trimClip = function (args) {
    try {
      args = args || {};
      var seq = seqOrThrow();
      var tracks = args.audio ? seq.audioTracks : seq.videoTracks;
      var tr = tracks[Number(args.track) || 0];
      if (!tr) throw new Error('Nincs ilyen track.');
      var item = trackClips(tr)[Number(args.index) || 0];
      if (!item) throw new Error('Nincs ilyen klip.');
      if (args.inPoint != null) item.inPoint = { seconds: Number(args.inPoint) };
      if (args.outPoint != null) item.outPoint = { seconds: Number(args.outPoint) };
      return ok({ name: String(item.name), inPoint: seconds(item.inPoint), outPoint: seconds(item.outPoint) });
    } catch (e) { return fail(e); }
  };

  /* ---------- in/out, work area, markers ---------- */

  oc.setInOut = function (inSec, outSec) {
    try {
      var seq = seqOrThrow();
      if (inSec != null) seq.setInPoint(secToTicks(inSec));
      if (outSec != null) seq.setOutPoint(secToTicks(outSec));
      return ok({ inPoint: seconds(seq.getInPointAsTime()), outPoint: seconds(seq.getOutPointAsTime()) });
    } catch (e) { return fail(e); }
  };

  oc.setWorkArea = function (inSec, outSec) {
    try {
      var seq = seqOrThrow();
      seq.setWorkAreaInPoint(secToTicks(inSec));
      seq.setWorkAreaOutPoint(secToTicks(outSec));
      return ok({ workIn: seconds(seq.getWorkAreaInPointAsTime()), workOut: seconds(seq.getWorkAreaOutPointAsTime()) });
    } catch (e) { return fail(e); }
  };

  oc.addMarker = function (sec, name, comment) {
    try {
      var seq = seqOrThrow();
      var m = seq.markers.createMarker(Number(sec));
      if (name != null) m.name = String(name);
      if (comment != null) m.comments = String(comment);
      return ok({ name: String(m.name || ''), start: seconds(m.start) });
    } catch (e) { return fail(e); }
  };

  /* ---------- media ---------- */

  oc.importFiles = function (paths) {
    try {
      if (!paths || !paths.length) throw new Error('Nincs megadott fájl.');
      var list = [];
      for (var i = 0; i < paths.length; i++) list.push(String(paths[i]));
      var okImport = app.project.importFiles(list, true, app.project.rootItem, false);
      return ok({ imported: list, success: !!okImport });
    } catch (e) { return fail(e); }
  };

  oc.insertClip = function (path, sec, vTrack, aTrack) {
    try {
      var seq = seqOrThrow();
      var item = findProjectItem(app.project.rootItem, String(path));
      if (!item) throw new Error('A fájl nincs a projektben: ' + path + ' (előbb importáld)');
      seq.insertClip(item, secToTicks(sec), Number(vTrack) || 0, aTrack == null ? Number(vTrack) || 0 : Number(aTrack));
      return ok({ path: String(path), at: r3(Number(sec)) });
    } catch (e) { return fail(e); }
  };

  oc.overwriteClip = function (path, sec, vTrack, aTrack) {
    try {
      var seq = seqOrThrow();
      var item = findProjectItem(app.project.rootItem, String(path));
      if (!item) throw new Error('A fájl nincs a projektben: ' + path + ' (előbb importáld)');
      seq.overwriteClip(item, secToTicks(sec), Number(vTrack) || 0, aTrack == null ? Number(vTrack) || 0 : Number(aTrack));
      return ok({ path: String(path), at: r3(Number(sec)) });
    } catch (e) { return fail(e); }
  };

  oc.exportFrame = function (sec, outPath) {
    try {
      var seq = seqOrThrow();
      if (typeof seq.exportFramePNG !== 'function') throw new Error('Ez a verzió nem támogatja az exportFramePNG-t.');
      var p = String(outPath);
      seq.exportFramePNG(secToTicks(sec), p);
      return ok({ path: p });
    } catch (e) { return fail(e); }
  };

  oc.exportSequence = function (outPath, presetPath, workAreaType) {
    try {
      var seq = seqOrThrow();
      var res = seq.exportAsMediaDirect(String(outPath), String(presetPath), Number(workAreaType) || 0);
      return ok({ path: String(outPath), result: String(res || '') });
    } catch (e) { return fail(e); }
  };

  oc.saveProject = function () {
    try {
      var res = app.project.save();
      return ok({ saved: true, result: String(res || '') });
    } catch (e) { return fail(e); }
  };

  /* ---------- dispatcher ---------- */

  oc.call = function (name, argsJson) {
    try {
      var fn = oc[name];
      if (typeof fn !== 'function' || name === 'call') {
        throw new Error('Ismeretlen művelet: ' + name);
      }
      var args = [];
      if (argsJson) {
        try { args = eval('(' + argsJson + ')'); } catch (e) { throw new Error('Hibás argumentum JSON.'); }
        if (!(args instanceof Array)) args = [args];
      }
      return fn.apply(oc, args);
    } catch (e) { return fail(e); }
  };

  oc.ops = function () {
    return j({ ok: true, ops: OC_OPS });
  };

  var OC_OPS = [
    { name: 'timeline', args: [], desc: 'Teljes aktív timeline: sequence, trackek, klipek, markerek, playhead.' },
    { name: 'project', args: [], desc: 'Projekt bins/items fa.' },
    { name: 'selection', args: [], desc: 'Kijelölt klipek.' },
    { name: 'playhead', args: [], desc: 'Playhead másodpercben.' },
    { name: 'setPlayhead', args: ['seconds'], desc: 'Playhead ugrás.' },
    { name: 'step', args: ['frames'], desc: 'Playhead léptetés frame-ben (negatív is).' },
    { name: 'selectClip', args: [{ track: 0, index: 0, audio: false }], desc: 'Klip kijelölése track/index alapján.' },
    { name: 'selectByTime', args: ['seconds'], desc: 'Klip kijelölése időpont alapján.' },
    { name: 'razorAt', args: ['seconds'], desc: 'Vágás a megadott időpontban (QE razor).' },
    { name: 'razorAtPlayhead', args: [], desc: 'Vágás a playheadnél.' },
    { name: 'rippleDeleteSelected', args: [], desc: 'Kijelölt klipek ripple delete-tel.' },
    { name: 'deleteSelected', args: [], desc: 'Kijelölt klipek törlése (lift).' },
    { name: 'moveClip', args: [{ track: 0, index: 0, bySeconds: 1, audio: false }], desc: 'Klip csúsztatása másodperccel.' },
    { name: 'trimClip', args: [{ track: 0, index: 0, inPoint: 0, outPoint: 5, audio: false }], desc: 'Klip in/out pontjának állítása.' },
    { name: 'setInOut', args: ['inSeconds', 'outSeconds'], desc: 'Sequence in/out pont.' },
    { name: 'setWorkArea', args: ['inSeconds', 'outSeconds'], desc: 'Work area.' },
    { name: 'addMarker', args: ['seconds', 'name', 'comment'], desc: 'Marker létrehozása.' },
    { name: 'importFiles', args: [['/abs/path.mp4']], desc: 'Fájlok importálása a projektbe.' },
    { name: 'insertClip', args: ['/abs/path.mp4', 'seconds', 'vTrack', 'aTrack'], desc: 'Klip beszúrása (ripple).' },
    { name: 'overwriteClip', args: ['/abs/path.mp4', 'seconds', 'vTrack', 'aTrack'], desc: 'Klip felülírása.' },
    { name: 'exportFrame', args: ['seconds', '/abs/frame.png'], desc: 'Frame export PNG-be.' },
    { name: 'exportSequence', args: ['/abs/out.mp4', '/abs/preset.epr', 'workAreaType'], desc: 'Sequence renderelése presetből.' },
    { name: 'saveProject', args: [], desc: 'Projekt mentése.' }
  ];
})();
