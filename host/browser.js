/* ════════════════════════════════════════════════════════════════
   host/browser.js · 浏览器宿主
   ─────────────────────────────────────────────────────────────────
   这个文件负责一切"网页才有"的事：
     - 用 requestAnimationFrame 驱动内核
     - 把光标/点击翻译成 stir / near
     - 把 store 实现在 localStorage 上
     - 离开页面时落盘一次
     - 把 glow 写进 CSS 变量

   core/ 不认识这里的一切。把这段删掉，内核照样能在终端里跳。
   ════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  var P = root.PXLife = root.PXLife || {};

  /* ═══ 记忆载体：localStorage 版 ═══ */
  function createStore(prefix) {
    var p = prefix || '';
    var ok = false;
    try {
      localStorage.setItem('__probe__', '1');
      localStorage.removeItem('__probe__');
      ok = true;
    } catch (e) { ok = false; }

    if (!ok) return null;

    return {
      get: function (k) {
        try { return localStorage.getItem(p + k); } catch (e) { return null; }
      },
      set: function (k, v) {
        try { localStorage.setItem(p + k, v); } catch (e) { }
      },
      name: 'localStorage'
    };
  }

  /* ═══ 扰动源：指针与点击 ═══
     产出的是"这一窗"的强度，不是坐标。内核只关心被搅动得多厉害。 */
  function createSensors() {
    var lastX = null, lastY = null, moved = 0, lastInput = Date.now(), clicks = 0;
    var bound = false;

    function bind() {
      if (bound) return;
      bound = true;
      window.addEventListener('pointermove', function (e) {
        if (lastX !== null) {
          moved += Math.abs(e.clientX - lastX) + Math.abs(e.clientY - lastY);
        }
        lastX = e.clientX; lastY = e.clientY;
        lastInput = Date.now();
      }, { passive: true });

      window.addEventListener('pointerdown', function () {
        clicks += 1;
        lastInput = Date.now();
      }, { passive: true });
    }

    return {
      bind: bind,
      /* 每读完一次就清零：速度是"这一窗"的量 */
      read: function (nowMs, stepSec) {
        var idle = (nowMs - lastInput) > (P.constants ? P.constants.LULL.MS : 6000);
        var stir = Math.min(1, moved / (stepSec || 1 / 15) / 900);   // 900px/s ≈ 满档
        var near = Math.min(1, 0.12 + Math.min(0.55, clicks * 0.22) + (moved > 0 ? 0.10 : 0));
        moved = 0;
        return { stir: stir, near: near, idle: idle, now: new Date(nowMs) };
      },
      lastInputAt: function () { return lastInput; }
    };
  }

  /* ═══ 驱动：让内核按 rAF 的节奏走 ═══
     heart    内核实例
     opts     { fps, onSample, cssVar, exposeGlobal }
     返回     { stop, resume } */
  function drive(heart, opts) {
    opts = opts || {};
    var fps = opts.fps || 15;
    var rafId = 0, lastT = 0, acc = 0, running = false;
    var docEl = document.documentElement;

    function loop(t) {
      if (!running) return;
      rafId = window.requestAnimationFrame(loop);
      if (document.hidden) { lastT = t; return; }

      if (!lastT) lastT = t;
      var dt = Math.min(0.5, (t - lastT) / 1000);
      lastT = t;
      acc += dt;
      if (acc < 1 / fps) return;      // 封顶：恒定低负载
      var step = acc; acc = 0;

      var s = heart.step(step);

      /* 表现层取值走这里，绝不回写内核 */
      if (docEl) docEl.style.setProperty('--pulse-glow', s.glow.toFixed(3));
      if (opts.exposeGlobal !== false) {
        window.__PULSE = { tone: s.tone, glow: s.glow, idle: s.idle, cell: s.cell };
      }
      if (typeof opts.onSample === 'function') opts.onSample(s);
    }

    function start() {
      if (running) return false;

      /* 减少动效偏好 → 不启动。这是宿主的礼貌，不是内核的逻辑。 */
      var reduce = false;
      try {
        reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      } catch (e) { }
      if (reduce) return false;

      if (opts.sensors && opts.sensors.bind) opts.sensors.bind();

      running = true;
      lastT = 0; acc = 0;
      rafId = window.requestAnimationFrame(loop);
      return true;
    }

    function stop() {
      running = false;
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = 0;
    }

    return {
      start: start,
      stop: stop,
      isRunning: function () { return running; }
    };
  }

  /* ═══ 离开时落盘 ═══
     只在 pagehide / visibilitychange 写一次。
     localStorage 不是数据库，每帧写会掉帧、会被限流。 */
  function bindUnload(heart) {
    var done = false;
    function flush() {
      if (done) return;
      done = true;
      heart.persist();
    }
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') flush();
    });
  }

  P.hostBrowser = {
    createStore: createStore,
    createSensors: createSensors,
    drive: drive,
    bindUnload: bindUnload
  };
})(typeof window !== 'undefined' ? window : this);
