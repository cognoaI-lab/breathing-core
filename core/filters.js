/* ════════════════════════════════════════════════════════════════
   core/filters.js · 最小数学工具箱
   ─────────────────────────────────────────────────────────────────
   四样东西：指数低通、钳位、高斯噪声、内源随机游走。
   故意做得极少——内核要轻，能用一个 exp 解决的不引入第二个函数。

   ★ 原先的 drift(age) = 0.5+0.5·(0.62·sin(age/23)+0.38·sin(age/41+1.7))
     已删除。那两条正弦是"人为设定的周期"，是伪内源：它看起来像
     电路自己在漂，其实是拿秒表拨出来的两个周期叠加。
     现在换成 OU 随机游走——没有周期、没有相位、没有秒表。
   ════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./constants.js'));
  else {
    var P = root.PXLife = root.PXLife || {};
    P.filters = factory(P.constants);
  }
})(typeof self !== 'undefined' ? self : this, function (C) {
  'use strict';

  /* 精确指数低通：v → target，时间常数 tau。
     用 1-exp(-dt/tau) 而不是 1-dt/tau，保证 dt 抖动时手感不变。 */
  function lp(v, target, tau, dt) {
    return v + (target - v) * (1 - Math.exp(-dt / tau));
  }

  function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }

  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }

  /* ── 可播种的伪随机源（mulberry32）──
     为什么不用 Math.random：Math.random 是全局态。
     两颗独立的心会偷偷共享同一条噪声流，于是"同输入逐帧一致"永远测不过。
     现在每颗心 createRng(seed) 拿一条自己的流：可复现、互不污染。
     它仍然是噪声——只是可以被记录与回放的噪声。 */
  /* ── 真实随机种子：给"没有显式播种"的心一个不一样的今生 ──
     熵来自系统时间与高精度计数器（浏览器与 Node 都有的 performance，
     不是任何宿主专属 API）：
        · 同一进程先后两次调用 → 高精度计数不同 → 数不同
        · 两个进程分别拉起     → 墙钟毫秒不同 → 数不同
        · 显式传 seed 时内核完全不碰这个函数，逐帧复现能力一点没丢 */
  var _seedSeq = 0;
  function randomSeed() {
    var ms = Date.now() >>> 0;
    var hr = 0;
    try {
      if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        hr = (performance.now() * 1000) % 4294967296;
        hr = hr >>> 0;
      }
    } catch (e) { hr = 0; }
    _seedSeq = (_seedSeq + 1) >>> 0;
    var s = (ms ^ Math.imul(hr, 2654435761) ^ Math.imul(_seedSeq, 40503)) >>> 0;
    s ^= s >>> 16; s = Math.imul(s, 2246822507) >>> 0;
    s ^= s >>> 13; s = Math.imul(s, 3266489909) >>> 0;
    s ^= s >>> 16;
    return s >>> 0;
  }

  function createRng(seed) {
    /* 没给种子 → 现取一个真实熵种子（不再退回那个写死的常量） */
    var a = (typeof seed === 'number' && isFinite(seed)) ? (seed >>> 0) : randomSeed();
    var spare = null;

    function next() {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    /* 高斯白噪声（Box-Muller）：一次出两个，缓一个 */
    function gauss() {
      if (spare !== null) { var s = spare; spare = null; return s; }
      var u, v, r;
      do {
        u = next() * 2 - 1;
        v = next() * 2 - 1;
        r = u * u + v * v;
      } while (r === 0 || r >= 1);
      var k = Math.sqrt(-2 * Math.log(r) / r);
      spare = v * k;
      return u * k;
    }

    return { next: next, gauss: gauss };
  }

  /* 模块级默认源：仅供不关心复现的临时调用（内核一律自带 rng） */
  var defaultRng = createRng();

  /* ── 内源随机游走（OU 过程）──
     dX = (INIT − X)·dt/TAU + STEP·√dt·ξ
     均值回复到 INIT，方差有界；没有任何周期成分。
     返回值恒在 0~1，可直接当"晶振/热漂"用。 */
  function createWalk(opt) {
    var D = C.DRIFT;
    var init = (opt && typeof opt.init === 'number') ? opt.init : D.INIT;
    var tau = (opt && typeof opt.tau === 'number') ? opt.tau : D.TAU;
    var stepK = (opt && typeof opt.step === 'number') ? opt.step : D.STEP;
    var rng = (opt && opt.rng) ? opt.rng : defaultRng;
    var x = init;

    function step(dt) {
      if (!(dt > 0)) return x;
      x += (init - x) * (1 - Math.exp(-dt / tau)) + stepK * Math.sqrt(dt) * rng.gauss();
      x = clamp01(x);
      return x;
    }

    function value() { return x; }

    return {
      step: step, value: value,
      revive: function (v) { if (typeof v === 'number' && isFinite(v)) x = clamp01(v); }
    };
  }

  return {
    lp: lp, clamp01: clamp01, clamp: clamp,
    createRng: createRng,
    randomSeed: randomSeed,
    gauss: function () { return defaultRng.gauss(); },
    createWalk: createWalk
  };
});
