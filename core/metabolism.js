/* ════════════════════════════════════════════════════════════════
   core/metabolism.js · 代谢器官（余量 cell）
   ─────────────────────────────────────────────────────────────────
   一个 0.82~1 的数，代表"这颗心还有多少余力"。
   按常量缓慢衰减（≈0.016/小时），再按本地小时曲线加回来
   （06 起、13 满、20 尽）。整夜 10 小时大概减 0.16。

   它不是情绪，是燃料水位：直接乘在最终 tone 上，
   所以累了的时候整个人是暗的，不是变得暴躁。
   ════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./constants.js'), require('./curves.js'), require('./filters.js'));
  } else {
    var P = root.PXLife = root.PXLife || {};
    P.metabolism = factory(P.constants, P.curves, P.filters);
  }
})(typeof self !== 'undefined' ? self : this, function (C, CURVES, F) {
  'use strict';

  function create(initCell) {
    var cell = typeof initCell === 'number' ? F.clamp01(initCell) : C.CELL.INIT;
    cell = F.clamp(cell, C.CELL.MIN, C.CELL.MAX);

    /* 推进。now 是 Date，用它取本地小时决定回升速率。 */
    function step(dt, now) {
      var h = now.getHours() + now.getMinutes() / 60;
      var rate = C.CELL.RISE * CURVES.hourCurve(h) - C.CELL.DRAIN;
      cell = F.clamp(cell + dt * rate, C.CELL.MIN, C.CELL.MAX);
      return cell;
    }

    /* 离线追平：你不在的这段时间，余量也一直按小时曲线增减。
       步长 120 秒——足够平滑，且不会因为离开三天就卡住主线程。
       上限 72 小时（MAX_OFFLINE）。 */
    function catchUp(seconds, fromTs) {
      var gone = Math.min(C.MEM.MAX_OFFLINE, Math.max(0, seconds));
      var t0 = fromTs || Date.now();
      for (var e = 0; e < gone; e += 120) {
        var h = new Date(t0 + e * 1000);
        var hh = h.getHours() + h.getMinutes() / 60;
        var dd = Math.min(120, gone - e);
        cell = F.clamp(
          cell + dd * (C.CELL.RISE * CURVES.hourCurve(hh) - C.CELL.DRAIN),
          C.CELL.MIN, C.CELL.MAX);
      }
      return cell;
    }

    function get() { return cell; }
    function set(v) { cell = F.clamp(v, C.CELL.MIN, C.CELL.MAX); }

    return { step: step, catchUp: catchUp, get: get, set: set };
  }

  return { create: create };
});
