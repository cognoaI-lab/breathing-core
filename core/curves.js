/* ════════════════════════════════════════════════════════════════
   core/curves.js · 世界的形状
   ─────────────────────────────────────────────────────────────────
   三个纯函数，只回答"此刻世界应该是什么样"：
     moodTarget   本地小时 → 心境目标（分段线性，无跳档）
     temperTarget 来访次数 → 秉性目标（有界，最多 +0.24）
     hourCurve    本地小时 → 代谢回升曲线（06 起、13 满、20 尽）

   注意：这里读的是 new Date().getHours()，不是光照传感器。
   站点里没有昼夜，只有"主人的本地时间"。无权限、无传感器。
   ════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PXLife = root.PXLife || {}).curves = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* 本地小时 → 心境
     00–07 → 0.34（沉）
     07–09 爬升 → 0.68
     07–19 → 0.68（亮）
     19–21 回落 → 0.50
     23–24 继续沉 → 0.34 */
  function moodTarget(date) {
    var h = date.getHours() + date.getMinutes() / 60;
    function seg(a, b, va, vb) { return va + (vb - va) * (h - a) / (b - a); }
    if (h < 7) return 0.34;
    if (h < 19) return (h < 9) ? seg(7, 9, 0.34, 0.68) : 0.68;
    if (h < 23) return (h < 21) ? seg(19, 21, 0.68, 0.50) : 0.50;
    return seg(23, 24, 0.50, 0.34);
  }

  /* 来访次数 → 秉性："老朋友熟悉一点"，但有天花板 */
  function temperTarget(visits) {
    return 0.40 + Math.min(0.24, visits * 0.06);
  }

  /* 本地小时 → 代谢回升速率系数 [0,1]
     06 点起、13 点满、20 点尽；其余时间为 0（只衰减不回升） */
  function hourCurve(h) {
    if (h < 6 || h >= 20) return 0;
    if (h < 13) return (h - 6) / 7;
    return (20 - h) / 7;
  }

  return { moodTarget: moodTarget, temperTarget: temperTarget, hourCurve: hourCurve };
});
