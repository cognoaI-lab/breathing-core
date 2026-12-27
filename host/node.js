/* ════════════════════════════════════════════════════════════════
   host/node.js · 常驻宿主（本地进程）
   ─────────────────────────────────────────────────────────────────
   同一颗心，换一个宿主。

     core/pulse.js  一行没动
     只把三个注入项换掉：
       clock   → 真实系统时间（本来就一样）
       store   → 磁盘文件
       sensors → 无（进程里没有光标可感知）

   于是它在没有浏览器、没有页面的情况下，照样按 15fps 跳，
   照样有记忆，关掉终端再拉起，它接着上一次的心境往下走。

   这就是"本地轻量化生命系统"和"一个网页"的区别所在：
   网页是它的一个窗口，不是它的身体。
   ════════════════════════════════════════════════════════════════ */
'use strict';

var fs = require('fs');
var path = require('path');
var F = require('../core/filters.js');   // 只借一个 randomSeed，不碰动力学

/* ═══ 记忆载体：磁盘文件版 ═══
   写盘要克制。store.set 只动内存，flush 才真正落盘。
   原子写：先写 .tmp 再 rename，断电不会留下半个 JSON。 */
function createStore(filePath) {
  var file = filePath;
  var data = {};
  var dirty = false;
  var lastErr = null;

  function ensureDir() {
    var dir = path.dirname(file);
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (e) { }
  }

  /* 启动时把磁盘上的存档读进内存 */
  function warm() {
    try {
      var raw = fs.readFileSync(file, 'utf8');
      var o = JSON.parse(raw);
      if (o && typeof o === 'object') data = o;
    } catch (e) {
      /* 文件不存在是正常状态：第一次活，本来就没有上一世 */
    }
  }

  function get(k) {
    var v = data[k];
    return (typeof v === 'string') ? v : null;
  }

  function set(k, v) {
    data[k] = String(v);
    dirty = true;
  }

  function flush() {
    if (!dirty) return false;
    try {
      ensureDir();
      var tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
      fs.renameSync(tmp, file);
      dirty = false;
      lastErr = null;
      return true;
    } catch (e) {
      lastErr = e;
      return false;
    }
  }

  warm();

  return {
    get: get,
    set: set,
    flush: flush,
    isDirty: function () { return dirty; },
    lastError: function () { return lastErr; },
    path: file,
    name: 'file:' + file
  };
}

/* ═══ 驱动：用 setTimeout 链，dt 取真实时间 ═══
   不用 setInterval 的原因：回调延迟会累积，15fps 会慢慢跑偏。
   每次按真实流逝的秒数喂内核，节拍才不会被宿主的调度抖动污染。 */
function drive(heart, opts) {
  opts = opts || {};
  var fps = opts.fps || 15;
  var frameMs = 1000 / fps;
  var timer = null;
  var running = false;
  var lastMs = 0;
  var lastFlushMs = 0;
  var flushEveryMs = opts.flushEveryMs || 30000;
  var steps = 0;

  function tickOnce() {
    var now = Date.now();
    var dt = (now - lastMs) / 1000;
    lastMs = now;

    /* 机器休眠过夜再醒来：dt 会巨大。内核自己有夹紧，这里再兜一层 */
    if (dt <= 0) dt = frameMs / 1000;

    var s = heart.step(dt);
    steps++;

    if (typeof opts.onSample === 'function') opts.onSample(s, steps);

    /* 低频落盘：不是每帧 */
    if (now - lastFlushMs >= flushEveryMs) {
      lastFlushMs = now;
      heart.persist();
      if (opts.store && opts.store.flush) opts.store.flush();
      if (typeof opts.onFlush === 'function') opts.onFlush(steps);
    }

    if (running) timer = setTimeout(tickOnce, frameMs);
  }

  function start() {
    if (running) return false;
    running = true;
    lastMs = Date.now();
    lastFlushMs = lastMs;
    timer = setTimeout(tickOnce, frameMs);
    return true;
  }

  function stop() {
    running = false;
    if (timer) clearTimeout(timer);
    timer = null;
  }

  return {
    start: start,
    stop: stop,
    steps: function () { return steps; },
    isRunning: function () { return running; }
  };
}

/* ═══ 退出钩子：被 Ctrl-C 或 kill 掉时，把最后一口气存下来 ═══
   这才是"关掉再打开还在"的真正实现。 */
function bindExit(heart, store, opts) {
  opts = opts || {};
  var done = false;

  function farewell(sig) {
    if (done) return;
    done = true;
    try { heart.persist(); } catch (e) { }
    try { if (store && store.flush) store.flush(); } catch (e) { }
    if (typeof opts.onExit === 'function') opts.onExit(sig);
    if (opts.exitProcess !== false) process.exit(0);
  }

  process.on('SIGINT', function () { farewell('SIGINT'); });
  process.on('SIGTERM', function () { farewell('SIGTERM'); });
  process.on('SIGHUP', function () { farewell('SIGHUP'); });
  process.on('uncaughtException', function (e) {
    /* 宿主崩了，心也要把最后一拍存下来 */
    try {
      if (opts.onError) opts.onError(e);
    } catch (e2) { }
    farewell('uncaughtException');
  });

  return { farewell: farewell };
}

/* ═══ 自体游走：进程里的"内源扰动" ═══
   浏览器里有光标，stir / near 天然有信号；
   进程没有手指，若什么都不给，world 恒为 {stir:0, near:0}——
   快层只剩心搏踢脚一根尖刺，近触层会一直趴在 0。

   这里不伪造传感器，只补三组互不整除的慢波：
   它们是"没有外界时，自体仍在游走"的那部分。
   喂给内核的仍是它原本就要的 stir / near，内核一字未改。 */
function createDrift(opt) {
  opt = opt || {};
  var t0 = opt.epochMs || Date.now();
  /* 初始相位：没显式给就用系统熵现取（每颗心"醒来时的天时"不同），
     否则每次启动都从同一个相位出发，整段行为序列会一模一样。
     显式传 seed 时依旧可复现。 */
  var seed = (typeof opt.seed === 'number' && isFinite(opt.seed))
    ? opt.seed
    : (F.randomSeed() / 4294967296) * 60;
  function c01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

  return {
    name: 'drift',
    read: function (nowMs) {
      var t = (nowMs - t0) / 1000 + seed;
      var stir = 0.32 + 0.16 * Math.sin(t / 6.3) + 0.08 * Math.sin(t / 2.9 + 0.8)
        + 0.04 * Math.sin(t / 1.35 + 2.1);
      var near = 0.26 + 0.10 * Math.sin(t / 11.3 + 0.7) + 0.06 * Math.sin(t / 4.1 + 2.2);
      return {
        stir: c01(stir),
        near: c01(near),
        idle: true,               // 无人在场，仍按空闲收敛——但不是死的
        now: new Date(nowMs)
      };
    }
  };
}

module.exports = {
  createStore: createStore,
  createDrift: createDrift,
  drive: drive,
  bindExit: bindExit
};
