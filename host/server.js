/* ══════════════════════════════════════════════════════════════
   本地观测通道
   ──────────────────────────────────────────────────────────────
   内核在进程里跑，网页要能看见它，就得有一条线。
   这条线只往一个方向：进程 → 网页。

   端点：
     GET /          页面本体（heart.html 及其依赖）
     GET /state     一次性的完整状态
     GET /stream    SSE 长连接，每一拍推一次
     GET /mood      第三层外化表现：当前心境维度 + 原型 + 反向 input 反馈量（严格 JSON）
     GET /health    存活探针

   2026-11-28 增补（内感受接入层，见 AGENT接入协议.md）：
     GET  /feel     一句体感话（内核状态 → 人话，大模型直接能用）
     GET  /budget   行为预算（并发 / 单轮步数 / 是否许高风险 / 语气），每条带字段依据
     GET  /digest   一次取齐：体感句 + 预算 + 最近事件 + 自传摘录 + 现成 system prompt 片段
     GET  /events   显著事件流（相态翻面、原型易位、水位越线、被碰）
     GET  /autobio  自传体记忆（它经历过什么，落盘在 .state/autobio.json）
     POST /nudge    唯一一个非 GET：一次扰动 {"amp": 0.1}。幅度封顶 ±0.35、600ms 节流、每分钟 30 次上限。

   2026-11-28 增补（接进来这条路，见 AGENT接入协议.md 第 14、15 节）：
     GET  /self     单口接入包：该说的 voice / 只许心里有的 hold / 近事 near / 指路 where / 红线 redlines
     GET  /check    一句话红线自检：?said=<准备说的那句>，返回命中哪条边界

   除了 /nudge 这一下"碰"，没有别的写入口：没有 PUT、没有 DELETE，
   没有 setValence / setEnergy —— 想改内核数值？这条路径不存在，不是没开放，是没写。
   扰动不是指挥：它只能推一下水面，然后内核按自己的物理慢慢忘掉。
   ══════════════════════════════════════════════════════════════ */
'use strict';

var http = require('http');
var fs = require('fs');
var path = require('path');
var SELFPACK = require('./selfpack.js');

var ROOT = path.join(__dirname, '..');

var MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function create(heart, opts) {
  opts = opts || {};
  var host = opts.host || '127.0.0.1';
  var port = opts.port || 7788;
  /* 接入层可选：没传就返回 503 并说明原因，绝不伪造一份"体感"出来 */
  var intero = opts.intero || null;
  var autobio = opts.autobio || null;
  var deeds = opts.deeds || null;
  var bootAt = Date.now();
  var clients = [];

  /* ── 一条消息里装的东西 ── */
  function payload() {
    return {
      ok: true,
      host: 'node',
      pid: process.pid,
      uptime: +((Date.now() - bootAt) / 1000).toFixed(1),
      at: Date.now(),
      snapshot: heart.snapshot(),
      sample: heart.probe.latest(),
      stats: heart.probe.stats(),
      /* 第三层外化：与 /mood 端点同一个 read()，不另起一份算法，
         于是面板看到的心境和定时任务读到的心境永远是同一份。 */
      mood: moodRead()
    };
  }

  /* 外化层没挂上就返回 null，不伪造一份心境 */
  function moodRead() {
    try {
      var m = (typeof heart.mood === 'function') ? heart.mood() : null;
      if (!m || typeof m.read !== 'function') return null;
      return m.read();
    } catch (e) {
      return null;
    }
  }

  function sendJSON(res, code, obj) {
    var body = JSON.stringify(obj);
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(body);
  }

  /* ── 静态文件：只允许发出 ROOT 之内的文件 ── */
  function serveFile(req, res, urlPath) {
    var rel = decodeURIComponent(urlPath === '/' ? '/heart.html' : urlPath);
    var abs = path.join(ROOT, path.normalize(rel));

    if (abs.indexOf(ROOT) !== 0) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('403 越界');
      return;
    }

    fs.readFile(abs, function (err, data) {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 ' + rel);
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-store'
      });
      res.end(data);
    });
  }

  var server = http.createServer(function (req, res) {
    var rawUrl = req.url || '/';
    var url = rawUrl.split('?')[0];

    /* ── 唯一一个写口：一次扰动 ──
       POST /nudge  {"amp": 0.1, "why": "用户说了句重话", "source": "agent"}
       它不能设值，只能碰一下；碰的力度上限、频率上限都在 intero 里管着。 */
    if (url === '/nudge') {
      if (req.method !== 'POST') {
        sendJSON(res, 405, { ok: false, error: '/nudge 只收 POST；想看现状用 GET /feel。' });
        return;
      }
      if (!intero) {
        sendJSON(res, 503, {
          ok: false,
          error: '接入层未挂载：本次没有传 intero 实例，扰动无门可入。'
        });
        return;
      }
      var raw = '';
      var tooBig = false;
      req.on('data', function (chunk) {
        raw += chunk;
        if (raw.length > 2048) { tooBig = true; try { req.destroy(); } catch (e) {} }
      });
      req.on('end', function () {
        if (tooBig) return;
        var input = {};
        try { input = raw ? JSON.parse(raw) : {}; } catch (e) { input = null; }
        if (!input || typeof input !== 'object' || Array.isArray(input)) {
          sendJSON(res, 400, { ok: false, error: '要这样的 JSON：{"amp": 0.1, "why": "可选"}' });
          return;
        }
        var out = intero.nudge(input);
        /* 碰完顺手报一句它现在想要什么，调用方不用再读一次 */
        if (out.ok) out.wants = intero.wants();
        var code = out.ok ? 200 : (out.retryAfterMs ? 429 : 400);
        if (out.retryAfterMs) res.setHeader('Retry-After', Math.ceil(out.retryAfterMs / 1000));
        sendJSON(res, code, out);
      });
      return;
    }

    /* 其余一律只读：任何非 GET 挡回，并明说为什么 */
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJSON(res, 405, {
        ok: false,
        error: '这里是只读通道。内核不接受外部写入 —— 没有这个入口。'
      });
      return;
    }

    if (url === '/health') {
      sendJSON(res, 200, { ok: true, host: 'node', pid: process.pid });
      return;
    }

    if (url === '/state') {
      var out = payload();
      /* ?frames=1 顺带把探针缓存的最近若干帧一起给出：
         一次性查看或截图时也能看到整条曲线，而不是只有一个点。 */
      if (rawUrl.indexOf('frames=1') >= 0) out.frames = heart.probe.recent(600);
      sendJSON(res, 200, out);
      return;
    }

    if (url === '/mood') {
      /* 第三层：外化表现。只读，给定时任务/外部自动化直接取。
         外化层没接上就明说没接上，不伪造一份心境出来。 */
      var m = (typeof heart.mood === 'function') ? heart.mood() : null;
      if (!m || typeof m.read !== 'function') {
        sendJSON(res, 503, {
          ok: false,
          error: '外化层未挂载：本次内核没有传 mood 实例，所以没有心境可读。'
        });
        return;
      }
      var mo = m.read();
      mo.ok = true;
      sendJSON(res, 200, mo);
      return;
    }

    if (url === '/feel' || url === '/budget' || url === '/digest' || url === '/events' || url === '/autobio') {
      if (!intero) {
        sendJSON(res, 503, {
          ok: false,
          error: '接入层未挂载：本次没有传 intero 实例，内感受读不出来。'
        });
        return;
      }
      if (url === '/feel') {
        sendJSON(res, 200, intero.feel());
        return;
      }
      if (url === '/budget') {
        sendJSON(res, 200, intero.budget());
        return;
      }
      if (url === '/digest') {
        sendJSON(res, 200, intero.digest({ storyLimit: 4, eventLimit: 5 }));
        return;
      }
      if (url === '/events') {
        var since = 0;
        var m = rawUrl.match(/[?&]since=(\d+)/);
        if (m) since = Number(m[1]);
        sendJSON(res, 200, { ok: true, at: Date.now(), events: intero.events(since, 60) });
        return;
      }
      sendJSON(res, 200, {
        ok: !!autobio,
        at: Date.now(),
        autobio: autobio ? { state: autobio.state(), story: autobio.story(20), entries: autobio.recent(20) } : null
      });
      return;
    }

    if (url === '/self') {
      /* 只读：接进来的单口包。voice 只给已外化的句子，裸读数与预算行不进 voice；
         where 只给真源路径，不搬正文（两处真源会打架）。 */
      sendJSON(res, 200, SELFPACK.pack({ root: ROOT, intero: intero, deeds: deeds }));
      return;
    }

    if (url === '/check') {
      /* 只读：一句话红线自检。?said=<准备说的那句>
         红线逐条抄自脑侧 资料/边界.md，本模块不扩写。 */
      var sm = rawUrl.match(/[?&]said=([^&]*)/);
      var said = sm ? decodeURIComponent(sm[1].replace(/\+/g, ' ')) : '';
      sendJSON(res, 200, SELFPACK.check(said));
      return;
    }

    if (url === '/deeds') {
      /* 只读：外部（脑/定时任务）真正做过的事，从磁盘日志读回来。
         它不改内核，也不代表内核自己的意志——页面上要和事件流分开看。 */
      if (!deeds) {
        sendJSON(res, 200, { ok: false, at: Date.now(), deeds: [], error: '未挂载 deeds 采集器' });
        return;
      }
      var dn = 30;
      var dm = rawUrl.match(/[?&]n=(\d+)/);
      if (dm) dn = Number(dm[1]);
      sendJSON(res, 200, deeds.read(dn));
      return;
    }

    if (url === '/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': '*'
      });
      res.write(': 接上了\n\n');
      res.write('data: ' + JSON.stringify(payload()) + '\n\n');

      clients.push(res);
      req.on('close', function () {
        var i = clients.indexOf(res);
        if (i >= 0) clients.splice(i, 1);
      });
      return;
    }

    serveFile(req, res, url);
  });

  /* ── 每一拍往所有窗口推一次 ── */
  function broadcast(sample) {
    if (!clients.length) return;
    var line = 'data: ' + JSON.stringify(payload()) + '\n\n';
    for (var i = clients.length - 1; i >= 0; i--) {
      try {
        clients[i].write(line);
      } catch (e) {
        clients.splice(i, 1);
      }
    }
  }

  var unsub = null;

  return {
    port: port,
    host: host,
    url: 'http://' + host + ':' + port,

    start: function (cb) {
      if (typeof heart.probe.subscribe === 'function') {
        unsub = heart.probe.subscribe(broadcast);
      }
      server.listen(port, host, function () {
        if (cb) cb(null, 'http://' + host + ':' + port);
      });
      return server;
    },

    stop: function () {
      if (typeof unsub === 'function') unsub();
      clients.forEach(function (c) { try { c.end(); } catch (e) {} });
      clients.length = 0;
      try { server.close(); } catch (e) {}
      /* 收摊前把自传落一次盘：记忆不能停在 1.5 秒的防抖窗口里 */
      if (autobio && typeof autobio.flush === 'function') { try { autobio.flush(); } catch (e) {} }
      if (intero && typeof intero.stop === 'function') { try { intero.stop(); } catch (e) {} }
    },

    clients: function () { return clients.length; },

    /* 诊断口：接入层有没有活着 */
    interoState: function () { return intero ? intero.state() : null; }
  };
}

module.exports = { create: create };
