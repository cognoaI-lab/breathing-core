/* 验收测量台（终版）：四张表一次跑完
   表1 接线前后 210 拍 interval 统计（同 shell 常数，四层关+mu 补偿 vs 四层开）× 无输入 / 世界输入
   表2 分层强制置高/置低（layerForce 直接钉死单层输出）
   表3 真实冷启动 0/15/30/60/90/120s + 「睡了一觉」低电位恢复
   表4 能量守恒 + mu 分解证据 */
'use strict';
var ROOT = require('path').resolve(__dirname, '../..');
var C = require(ROOT + '/core/constants.js');
var SHELL = require(ROOT + '/core/shell.js');
var PULSE = require(ROOT + '/core/pulse.js');

var inst = null, origCreate = SHELL.create;
SHELL.create = function (o) { var s = origCreate(o); inst = s; return s; };

function makeWorld(i) {
  var t = i / C.OUT.FPS;
  var cycle = Math.floor(t / 4) % 3;
  return {
    stir: cycle === 0 ? 0.45 : (cycle === 1 ? 0.08 : 0.22),
    near: cycle === 1 ? 0.55 : 0.18,
    idle: (i % 90) > 75,
    now: new Date('2026-11-27T14:30:00'), visits: 12
  };
}

function stats(a) {
  var n = a.length; if (!n) return null;
  var s = 0, i; for (i = 0; i < n; i++) s += a[i];
  var m = s / n, q = 0; for (i = 0; i < n; i++) q += (a[i] - m) * (a[i] - m);
  var sd = n > 1 ? Math.sqrt(q / (n - 1)) : 0;
  var so = a.slice().sort(function (x, y) { return x - y; });
  function pct(p) { var k = (n - 1) * p, lo = Math.floor(k), hi = Math.ceil(k); return so[lo] + (so[hi] - so[lo]) * (k - lo); }
  return {
    n: n, mean: +m.toFixed(2), sd: +sd.toFixed(2), cv: +(sd / m).toFixed(3), bpm: +(60 / m).toFixed(2),
    min: +so[0].toFixed(2), max: +so[n - 1].toFixed(2), p10: +pct(0.1).toFixed(2), p50: +pct(0.5).toFixed(2), p90: +pct(0.9).toFixed(2)
  };
}

function beats(seed, n, opts) {
  opts = opts || {};
  var o = { useStorage: false, seed: seed };
  if (opts.layerForce) o.layerForce = opts.layerForce;
  var h = PULSE.create(o);
  var world = opts.world === false ? null : makeWorld;
  var DT = 1 / 15, t = 0, prevB = -1, iv = [], guard = 0, z = 0;
  while (iv.length < n && guard < 4e6) {
    var s = h.tick(DT, world ? world(z++) : undefined); t += DT; guard++;
    if (s.beat.beats !== prevB) { if (prevB >= 0 && s.beat.interval) iv.push(s.beat.interval); prevB = s.beat.beats; }
  }
  return { iv: iv, last: h.state() };
}

var SEEDS = [11, 777, 20261127];
var MU_ON = C.LIF.MU_BASE;
var WL = JSON.parse(JSON.stringify(C.LIF.W_LAYER));

/* 四层对 mu 的平均静态贡献：用它把「未接」工况的 MU_BASE 补齐，保证两者静息驱动一致，
   这样接线前后比的就纯粹是"四层有没有参与调制"，而不是基准高低 */
var probeW = beats(SEEDS[0], 210).last.mu.layers;
var probeI = beats(SEEDS[0], 210, { world: false }).last.mu.layers;
var MU_OFF_W = +(MU_ON + probeW).toFixed(3);
var MU_OFF_I = +(MU_ON + probeI).toFixed(3);
var MU_OFF = MU_OFF_W;

function setMode(mode, world) {
  if (mode === 'off') {
    C.LIF.MU_BASE = (world === false) ? MU_OFF_I : MU_OFF_W;
    C.LIF.W_LAYER = { tr: 0, nr: 0, md: 0, tp: 0 };
  } else { C.LIF.MU_BASE = MU_ON; C.LIF.W_LAYER = WL; }
}

console.log('四层对 mu 的平均静态贡献：世界输入 ' + probeW.toFixed(4) + ' / 无输入 ' + probeI.toFixed(4) + '；'
  + '故「未接」工况分别取 MU_BASE=' + MU_OFF_W + '（世界输入）与 ' + MU_OFF_I + '（无输入），补偿后静息驱动一致');
console.log('');
console.log('【表1】210 拍 interval 统计');
console.log('  驱动 | 接线 | seed | mean | sd | cv | bpm | min | p10 | p50 | p90 | max');
var t1 = [];
[['无外部输入', false], ['世界输入', true]].forEach(function (drv) {
  ['off', 'on'].forEach(function (mode) {
    setMode(mode, drv[1]);
    SEEDS.forEach(function (sd) {
      var r = stats(beats(sd, 210, { world: drv[1] }).iv);
      t1.push({ drv: drv[0], mode: mode, seed: sd, s: r });
      console.log('  ' + drv[0] + ' | ' + (mode === 'off' ? '未接' : '已接') + ' | ' + sd + ' | ' + r.mean + ' | ' + r.sd + ' | ' + r.cv + ' | ' + r.bpm + ' | ' + r.min + ' | ' + r.p10 + ' | ' + r.p50 + ' | ' + r.p90 + ' | ' + r.max);
    });
  });
});
function agg(drv, mode) {
  var rs = t1.filter(function (x) { return x.drv === drv && x.mode === mode; }).map(function (x) { return x.s; });
  function m(k) { return +(rs.reduce(function (a, b) { return a + b[k]; }, 0) / rs.length).toFixed(2); }
  return { mean: m('mean'), sd: m('sd'), cv: m('cv'), bpm: m('bpm') };
}
console.log('  -- 汇总 --');
[['无外部输入', false], ['世界输入', true]].forEach(function (drv) {
  var o = agg(drv[0], 'off'), n = agg(drv[0], 'on');
  console.log('  ' + drv[0] + ': 未接 mean=' + o.mean + ' sd=' + o.sd + ' cv=' + o.cv +
    ' | 已接 mean=' + n.mean + ' sd=' + n.sd + ' cv=' + n.cv +
    ' | Δmean=' + (n.mean - o.mean).toFixed(2) + 's (' + (((n.mean - o.mean) / o.mean) * 100).toFixed(1) + '%)' +
    ' Δsd=' + (n.sd - o.sd).toFixed(2) + 's');
});

/* ── 表2 分层置高/置低 ── */
setMode('on');
console.log('');
console.log('【表2】分层强制置高/置低（layerForce 钉死单层输出，210 拍 ×3 种子均值，世界输入）');
var base = SEEDS.map(function (sd) { return stats(beats(sd, 210).iv); });
function avg(rs, k) { return +(rs.reduce(function (a, b) { return a + b[k]; }, 0) / rs.length).toFixed(2); }
var B = { mean: avg(base, 'mean'), sd: avg(base, 'sd'), cv: avg(base, 'cv'), bpm: avg(base, 'bpm') };
console.log('  基线 | mean=' + B.mean + ' sd=' + B.sd + ' cv=' + B.cv + ' bpm=' + B.bpm);
var t2 = [{ mode: '基线', v: null }];
['tr', 'nr', 'md', 'tp'].forEach(function (L) {
  [1, 0].forEach(function (v) {
    var f = {}; f[L] = v;
    var rs = SEEDS.map(function (sd) { return stats(beats(sd, 210, { layerForce: f }).iv); });
    var r = { mode: L, v: v, mean: avg(rs, 'mean'), sd: avg(rs, 'sd'), cv: avg(rs, 'cv'), bpm: avg(rs, 'bpm') };
    t2.push(r);
    console.log('  ' + L + '→' + v + ' | mean=' + r.mean + ' sd=' + r.sd + ' cv=' + r.cv + ' bpm=' + r.bpm +
      ' | Δmean=' + (r.mean - B.mean > 0 ? '+' : '') + (r.mean - B.mean).toFixed(2) + 's (' + (((r.mean - B.mean) / B.mean) * 100).toFixed(1) + '%)');
  });
});

/* ── 表3 冷启动 ── */
console.log('');
console.log('【表3】真实冷启动（新实例，含内核自带 60s 空跑）与「睡了一觉」低电位恢复');
function coldCurve(seed, reviveTo, world) {
  inst = null;
  var h = PULSE.create({ useStorage: false, seed: seed });
  if (reviveTo) inst.revive(reviveTo);
  var s0 = h.state();
  var DT = 1 / 15, t = 0, prevB = -1, iv = [], marks = [], nextM = 0, mks = [0, 15, 30, 60, 90, 120], last = s0;
  var zi = 0;
  while (t < 125) {
    var s = world ? h.tick(DT, makeWorld(zi++)) : h.tick(DT); t += DT; last = s;
    if (s.beat.beats !== prevB) { if (prevB >= 0 && s.beat.interval) iv.push({ at: +t.toFixed(1), iv: s.beat.interval }); prevB = s.beat.beats; }
    while (nextM < mks.length && t >= mks[nextM]) {
      var f = null; iv.forEach(function (x) { if (x.at <= t + 1e-9) f = x.iv; });
      marks.push({ t: mks[nextM], iv: f == null ? null : +f.toFixed(2), pot: +last.shell.pot.toFixed(3), temp: +last.shell.temp.toFixed(3), mu: +last.mu.total.toFixed(3), beats: last.beat.beats });
      nextM++;
    }
  }
  return { init: { pot: +s0.shell.pot.toFixed(3), temp: +s0.shell.temp.toFixed(3), mu: +s0.mu.total.toFixed(3) }, marks: marks, st: stats(iv.map(function (x) { return x.iv; })) };
}
var cc = coldCurve(SEEDS[2], null, true);
console.log('  【有世界输入】create 后即刻: pot=' + cc.init.pot + ' temp=' + cc.init.temp + ' mu=' + cc.init.mu);
console.log('  t | interval(s) | pot | temp | mu | 累计拍');
cc.marks.forEach(function (m) { console.log('  ' + m.t + 's | ' + m.iv + ' | ' + m.pot + ' | ' + m.temp + ' | ' + m.mu + ' | ' + m.beats); });
console.log('  0~125s 汇总: ' + JSON.stringify(cc.st));
var ci = coldCurve(11, null, false);
console.log('  【纯静息】create 后即刻: pot=' + ci.init.pot + ' temp=' + ci.init.temp + ' mu=' + ci.init.mu);
ci.marks.forEach(function (m) { console.log('  ' + m.t + 's | ' + m.iv + ' | ' + m.pot + ' | ' + m.temp + ' | ' + m.mu + ' | ' + m.beats); });
console.log('  纯静息 0~125s 汇总: ' + JSON.stringify(ci.st));
var c2 = coldCurve(11, null, true);
console.log('  seed 11: 首个 interval 时刻=' + (function () { var f = null; c2.marks.forEach(function (m) { if (f == null && m.iv != null) f = m.t; }); return f; })() + 's, ' + JSON.stringify(c2.st));
var rv = coldCurve(777, { pot: 0.15, temp: 0.22, absorbed: 0, tidal: 0 }, true);
console.log('  睡一觉恢复（pot 从 0.15 起）: t=0s pot=' + rv.marks[0].pot + ' mu=' + rv.marks[0].mu +
  ' | 首个 interval 时刻=' + (function () { var f = null; rv.marks.forEach(function (m) { if (f == null && m.iv != null) f = m.t; }); return f; })() + 's | 0~125s ' + JSON.stringify(rv.st));

/* ── 表4 能量与 mu 分解 ── */
console.log('');
console.log('【表4】能量守恒与 mu 分解（世界输入 210 拍）');
var h4 = PULSE.create({ useStorage: false, seed: SEEDS[0] });
var i4 = 0, pb4 = -1, n4 = 0;
while (n4 < 210 && i4 < 3e5) { var s4 = h4.tick(1 / 15, makeWorld(i4++)); if (s4.beat.beats !== pb4) { n4++; pb4 = s4.beat.beats; } }
var st = h4.state();
var led = h4.energyLedger();
console.log('  shell 吸收=' + led.shell.toFixed(6) + ' kernel 耗散=' + led.kernel.toFixed(6) + ' absErr=' + led.absErr.toExponential(2) + ' relErr=' + led.relErr.toExponential(2) + ' ok=' + led.ok);
console.log('  mu 分解 total=' + st.mu.total.toFixed(4) + ' = base ' + st.mu.base + ' + pot ' + st.mu.pot.toFixed(4) +
  ' + iBias ' + st.mu.iBias.toFixed(4) + ' + tr ' + st.mu.tr.toFixed(4) + ' + nr ' + st.mu.nr.toFixed(4) + ' + md ' + st.mu.md.toFixed(4) + ' + tp ' + st.mu.tp.toFixed(4) + '（四层合计 ' + st.mu.layers.toFixed(4) + '）');
console.log('  seed 字段=' + JSON.stringify(st.seed));

/* 四层贡献的时变性：逐帧记录 mu.layers 与 mu.pot，证明不是常数 */
(function () {
  var h = PULSE.create({ useStorage: false, seed: SEEDS[0] });
  var a = [], b = [], i, DT = 1 / 15, pb = -1, lastIv = null;
  for (i = 0; i < 3600; i++) { var s = h.tick(DT, makeWorld(i)); a.push(s.mu.layers); b.push(s.mu.pot); }
  function sd(x) { var m = x.reduce(function (p, c) { return p + c; }, 0) / x.length; return Math.sqrt(x.reduce(function (p, c) { return p + (c - m) * (c - m); }, 0) / (x.length - 1)); }
  function mean(x) { return x.reduce(function (p, c) { return p + c; }, 0) / x.length; }
  console.log('  mu.layers 逐帧: mean=' + mean(a).toFixed(4) + ' sd=' + sd(a).toFixed(4) + ' min=' + Math.min.apply(null, a).toFixed(3) + ' max=' + Math.max.apply(null, a).toFixed(3) + '（非常数）');
  console.log('  mu.pot    逐帧: mean=' + mean(b).toFixed(4) + ' sd=' + sd(b).toFixed(4));
})();

/* ── 表1b：四层清零且不补偿（等价"接线前"的 mu 构成），说明四层承载了多少驱动 ── */
setMode('on');
console.log('');
console.log('【表1b】四层权重清零且不补偿 MU_BASE（等价于四层未参与 mu 的情形），60 拍');
C.LIF.W_LAYER = { tr: 0, nr: 0, md: 0, tp: 0 };
C.LIF.MU_BASE = MU_ON;
SEEDS.forEach(function (sd) {
  var r = stats(beats(sd, 60).iv);
  console.log('  seed ' + sd + ': mean=' + r.mean + 's sd=' + r.sd + ' cv=' + r.cv + ' bpm=' + r.bpm + ' (' + r.n + ' 拍)');
});
C.LIF.W_LAYER = WL;

/* ── 表2b：窗口内四层均值 vs interval 的相关 ── */
console.log('');
console.log('【表2b】搏动窗口内 mu.layers 均值 与 该次 interval 的相关（世界输入，210 拍 ×3 种子合并）');
(function () {
  var xs = [], ys = [], xm = [], ym = [];
  SEEDS.forEach(function (sd) {
    var h = PULSE.create({ useStorage: false, seed: sd });
    var i = 0, pb = -1, got = 0, acc = 0, cnt = 0, accMd = 0;
    while (got < 210 && i < 4e5) {
      var s = h.tick(1 / 15, makeWorld(i++));
      acc += s.mu.layers; accMd += s.mu.md; cnt++;
      if (s.beat.beats !== pb) {
        if (pb >= 0 && s.beat.interval && cnt > 1) { xs.push(acc / cnt); xm.push(accMd / cnt); ys.push(s.beat.interval); got++; }
        pb = s.beat.beats; acc = 0; accMd = 0; cnt = 0;
      }
    }
  });
  function corr(x, y) {
    var n = x.length, mx = 0, my = 0, i2;
    for (i2 = 0; i2 < n; i2++) { mx += x[i2]; my += y[i2]; }
    mx /= n; my /= n;
    var sxy = 0, sxx = 0, syy = 0;
    for (i2 = 0; i2 < n; i2++) { var dx = x[i2] - mx, dy = y[i2] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
    return sxy / Math.sqrt(sxx * syy);
  }
  console.log('  n=' + xs.length + '  r(mu.layers均值 → interval) = ' + corr(xs, ys).toFixed(3));
  console.log('  n=' + xs.length + '  r(md均值 → interval)      = ' + corr(xm, ys).toFixed(3));
})();
