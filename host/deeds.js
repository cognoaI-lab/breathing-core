/* host/deeds.js —— 「近事」只读采集器
 *
 * 干什么：把外部（脑/定时任务/我自己）真正做过的事，从磁盘上的日志里读回来，
 *         只为让观测页能把「身体自己发生的事」和「我们对它做的事」摆在同一根时间线上。
 *
 * 三条规矩：
 *   1. 只读。本模块不写任何文件，也不碰内核——唯一写口仍然只有 POST /nudge。
 *   2. 不编造。文件不存在就是空数组，解析不出来的行直接跳过，不补默认值。
 *   3. 有上限。只回最近 limit 条，老的自然沉下去。
 *
 * 认的格式（一行一条，日期时间可带可不带秒）：
 *   - [2026-11-28 14:05] 写了一段话
 *   2026-11-28 14:05 写了一段话
 *   没有时间戳的行按文件修改时间兜底，不排序猜测。
 */

var fs = require('fs');
var path = require('path');

var DEFAULTS = {
  file: '日志/事务日志.md',
  limit: 30
};

function parseClock(s) {
  /* 'YYYY-MM-DD HH:MM[:SS]' → 本地时间毫秒；认不出来就 null */
  var m = String(s).match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return new Date(
    Number(m[1]), Number(m[2]) - 1, Number(m[3]),
    Number(m[4]), Number(m[5]), m[6] ? Number(m[6]) : 0
  ).getTime();
}

function create(opts) {
  opts = opts || {};
  var file = opts.file || DEFAULTS.file;
  var root = opts.root || process.cwd();
  var limit = opts.limit || DEFAULTS.limit;

  function abs() {
    return path.isAbsolute(file) ? file : path.join(root, file);
  }

  function statMtime() {
    try { return fs.statSync(abs()).mtimeMs; } catch (e) { return 0; }
  }

  function read(n) {
    var want = Math.max(1, Math.min(n || limit, 200));
    var p = abs();
    var raw;
    try {
      raw = fs.readFileSync(p, 'utf8');
    } catch (e) {
      return { ok: true, file: file, exists: false, at: Date.now(), deeds: [] };
    }
    var mtime = statMtime();
    var lines = raw.split(/\r?\n/);
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      /* 只认列表条目，且必须带时间戳：说明性的前言、分隔线一律不当成"做过的事" */
      if (!/^[-*+]\s+/.test(line)) continue;
      var body = line.replace(/^[-*+]\s+/, '').trim();
      var at = parseClock(body);
      if (!at) continue;
      var text = body.replace(/^\[[^\]]*\]\s*/, '').replace(/^[-–—·:：\s]+/, '').trim();
      if (!text) continue;
      out.push({ at: at, text: text, dated: true });
    }
    out.sort(function (a, b) { return b.at - a.at; });
    return {
      ok: true,
      file: file,
      exists: true,
      at: Date.now(),
      total: out.length,
      deeds: out.slice(0, want)
    };
  }

  return {
    file: file,
    read: read,
    exists: function () { return statMtime() > 0; }
  };
}

module.exports = { create: create, DEFAULTS: DEFAULTS };
