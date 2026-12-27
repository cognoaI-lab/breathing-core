/* ════════════════════════════════════════════════════════════════
   core/probe.js · 探针总线（观测窗口的地基）
   ─────────────────────────────────────────────────────────────────
   ★ 这是主人要的那扇"窗口"的实现方式。

   设计契约（三条，缺一不可）：

   1) 零侵入
      内核只管 emit，不知道有没有人在听、有几个人在听。
      拔掉所有订阅者，内核行为一字不差。
      —— 观测不影响被观测者，这是能"看见真实"的唯一前提。

   2) 只读单向
      探针没有 write 接口。想干预？接口根本不存在。

   3) 有记忆
      环形缓冲保留最近 PROBE.RING 帧（600 帧 ≈ 40 秒）。
      观测面板既能实时订阅，也能事后回看波形，
      不会因为"我打开面板的那一秒"就丢掉前因。

   实现要点：固定长度的预分配数组，永不增长——
   常驻内存恒定，跑一整天也不会涨。
   ════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./constants.js'));
  } else {
    var P = root.PXLife = root.PXLife || {};
    P.probe = factory(P.constants);
  }
})(typeof self !== 'undefined' ? self : this, function (C) {
  'use strict';

  function create() {
    var RING = C.PROBE.RING;
    var ring = new Array(RING);
    for (var i = 0; i < RING; i++) ring[i] = null;

    var head = 0;        // 下一个写入位置
    var count = 0;       // 缓冲中现有帧数（上限 RING）
    var emitted = 0;     // 累计投递帧数（只增不减——缓冲会覆盖，历史不会失真）
    var subs = [];       // 订阅者
    var dropped = 0;     // 因订阅者抛错而被跳过的次数（诊断用）

    /* 内核每次 tick 调一次。sample 必须是一个扁平对象。 */
    function emit(sample) {
      ring[head] = sample;
      head = (head + 1) % RING;
      if (count < RING) count++;
      emitted++;

      /* 逐个通知。任何一个订阅者炸了，都不许影响内核和其他订阅者。 */
      for (var i = 0; i < subs.length; i++) {
        try { subs[i](sample); } catch (e) { dropped++; }
      }
      return sample;
    }

    /* 订阅，返回取消函数。 */
    function subscribe(fn) {
      if (typeof fn !== 'function') return function () { };
      subs.push(fn);
      return function unsubscribe() {
        var i = subs.indexOf(fn);
        if (i >= 0) subs.splice(i, 1);
      };
    }

    /* 取最近 n 帧，按时间正序（最旧 → 最新）。不足 n 帧就返回全部。 */
    function recent(n) {
      var want = Math.min(n || count, count);
      var out = new Array(want);
      for (var i = 0; i < want; i++) {
        out[i] = ring[(head - want + i + RING * 2) % RING];
      }
      return out;
    }

    /* 最新一帧。 */
    function latest() { return count ? ring[(head - 1 + RING) % RING] : null; }

    function clear() {
      for (var i = 0; i < RING; i++) ring[i] = null;
      head = 0; count = 0;
    }

    /* emitted  内核至今一共跳了多少拍（永不因覆盖而减少）
       buffered  缓冲里现在能回看多少帧
       capacity  缓冲上限 */
    function stats() {
      return {
        emitted: emitted,
        buffered: count,
        capacity: RING,
        subscribers: subs.length,
        dropped: dropped
      };
    }

    return {
      emit: emit,
      subscribe: subscribe,
      recent: recent,
      latest: latest,
      clear: clear,
      stats: stats
    };
  }

  return { create: create };
});
