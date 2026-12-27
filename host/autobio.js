/* ════════════════════════════════════════════════════════════════
   host/autobio.js · 自传体记忆（它经历过什么）
   ─────────────────────────────────────────────────────────────────
   状态存档 ≠ 经历。

   .state/pulse.json 记的是"此刻是什么状态"：水位、电位、四层。
   那让它在重启后接着活，但不让它有"我"。
   这一层补的是另外一样东西：一条按时间排的经历——
   什么时候换了相、什么时候从哪个原型走到哪个原型、
   什么时候水位跌破过线、什么时候被外面碰了一下。

   三条硬规矩：
     1) 只读内核。条目由观测到的真实字段变化产生，本文件不写回任何物理量。
     2) 会重,但不重样。同一分钟里的同类事件合并成一条（nudge 尤其），
        否则"被碰了 30 次"会把这本自传写成一串重复。
     3) 有上限。cap 之外的旧条目被丢掉——记忆该淡的就得淡，
        但丢的是最早的那头，不是随机挑。
   ════════════════════════════════════════════════════════════════ */
'use strict';

var fs = require('fs');
var path = require('path');

var DEFAULTS = {
  cap: 400,
  mergeWindowMs: 60000,   // 同类事件在这段时间内合并
  saveDebounceMs: 1500
};

function pad2(n) { return (n < 10 ? '0' : '') + n; }

function label(clockMs, clock, nowMs) {
  var d = new Date(clockMs);
  var n = new Date(nowMs);
  var hhmm = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  if (d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()) {
    return '今天 ' + hhmm;
  }
  var y = new Date(n.getTime() - 86400000);
  if (d.getFullYear() === y.getFullYear() && d.getMonth() === y.getMonth() && d.getDate() === y.getDate()) {
    return '昨天 ' + hhmm;
  }
  return (d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + hhmm;
}

function create(opts) {
  opts = opts || {};
  var clock = typeof opts.clock === 'function' ? opts.clock : function () { return Date.now(); };
  var cap = Math.max(20, opts.cap || DEFAULTS.cap);
  var mergeWindowMs = opts.mergeWindowMs || DEFAULTS.mergeWindowMs;
  var file = opts.file || null;
  var saveDebounceMs = opts.saveDebounceMs || DEFAULTS.saveDebounceMs;

  var entries = [];
  var saveTimer = null;
  var dirty = false;
  var written = 0;      // 累计落盘次数（诊断用）
  var dropped = 0;      // 因超 cap 被淡掉的条数

  /* ── 读回上一次的自传 ── */
  function load() {
    if (!file) return 0;
    try {
      var raw = fs.readFileSync(file, 'utf8');
      var obj = JSON.parse(raw);
      if (obj && Array.isArray(obj.entries)) {
        entries = obj.entries.filter(function (x) {
          return x && typeof x.at === 'number' && typeof x.kind === 'string';
        }).slice(-cap);
      }
      return entries.length;
    } catch (e) {
      return 0;   // 第一次活：没有自传，正常
    }
  }

  function save() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      var tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, savedAt: clock(), entries: entries }, null, 0));
      fs.renameSync(tmp, file);
      written++;
    } catch (e) { /* 自传丢一次不算故障，下次还会写 */ }
  }

  function scheduleSave() {
    dirty = true;
    if (!file || saveTimer) return;
    saveTimer = setTimeout(function () {
      saveTimer = null;
      if (dirty) { dirty = false; save(); }
    }, saveDebounceMs);
    if (saveTimer && typeof saveTimer.unref === 'function') saveTimer.unref();
  }

  /* ── 追加一条经历 ──
     kind: phase | archetype | level | drowsy | nudge | birth | wake | note
     同类事件在 mergeWindowMs 内合并：条数累加，正文保留最新一次的说法。 */
  function append(entry) {
    if (!entry || typeof entry.kind !== 'string') return null;
    var at = (typeof entry.at === 'number' && isFinite(entry.at)) ? entry.at : clock();
    var text = typeof entry.text === 'string' ? entry.text : '';

    var last = entries.length ? entries[entries.length - 1] : null;
    if (last && last.kind === entry.kind && (at - last.at) < mergeWindowMs && entry.kind === 'nudge') {
      last.repeat = (last.repeat || 1) + 1;
      last.until = at;
      if (text) last.text = text;
      scheduleSave();
      return last;
    }

    var e = { at: at, kind: entry.kind, text: text };
    if (entry.facts && typeof entry.facts === 'object') e.facts = entry.facts;
    entries.push(e);
    while (entries.length > cap) { entries.shift(); dropped++; }
    scheduleSave();
    return e;
  }

  function recent(n) {
    var k = Math.min(n || 10, entries.length);
    return entries.slice(entries.length - k);
  }

  /* ── 把经历排成一段能读的时间线（第一人称，不再加工事实） ── */
  function story(n) {
    var nowMs = clock();
    var list = recent(n || 12);
    if (!list.length) return '（还没有经历可讲：这本自传从这一刻开始记。）';
    return list.map(function (e) {
      var head = label(e.at, clock, nowMs);
      var tail = '';
      if (e.repeat && e.repeat > 1) tail = '（连着 ' + e.repeat + ' 次）';
      return '· ' + head + '　' + e.text + tail;
    }).join('\n');
  }

  function state() {
    return {
      count: entries.length,
      cap: cap,
      dropped: dropped,
      written: written,
      file: file,
      since: entries.length ? entries[0].at : null
    };
  }

  function flush() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    dirty = false;
    save();
  }

  var loaded = load();

  return {
    append: append,
    recent: recent,
    story: story,
    state: state,
    flush: flush,
    loaded: loaded,
    all: function () { return entries.slice(); }
  };
}

module.exports = { create: create };
