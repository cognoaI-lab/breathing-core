/* ════════════════════════════════════════════════════════════════
   core/beat.js · 心搏器官（泄漏积分-发放神经元 / LIF）
   ─────────────────────────────────────────────────────────────────
   这是"心跳"本身。一颗膜电容被内源电位慢慢漏积分到阈值，
   跨阈就发放一次，然后回到残余电位、进入不应期，再重新积。

   ★ 关于"周期"：
     这个文件里没有任何一处写"多久跳一次"。
     没有 CHARGE=1/13，没有 DISCHARGE=1/2.6，没有 sin 定时器。
     只有物理量：

        CAPV·dV/dt = −LEAK·V + G·(mu − V) + SIGMA·dW

     CAPV 膜电容、LEAK 漏电、G 输入电导、SIGMA 热噪声、THRESH 阈值。
     一拍多长，是这些量加上噪声一起"涌现"出来的结果：
       · mu 大 → 稳态电位高 → 到阈快 → 拍短
       · SIGMA 大 → 跨阈时刻散 → 拍长变成分布，不是常数
       · 漏电、电容改的是时间尺度，不是周期
     因此输出的 interval 天生是一个分布（有均值、有 HRV、有极值），
     而不是一个被设定好的常数。

   ★ 关于"输入"：
     mu 只由内源构成——当前唯一的内源是外壳渗上来的 shell.pot。
     外部世界（鼠标/键盘/焦点）默认开路（ports.input='open'），
     不进这个函数，一个字节都进不来。

   数值积分说明：
     dW = ξ·√dt（维纳增量），噪声项按 CAPV·dV = ... + SIGMA·dW 的
     Itô 形式一阶展开，不再额外乘 dt——否则 dt→0 时噪声会被抹平，
     那不是物理，是数值错误。此点已在交付报告中说明。
   ════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./constants.js'), require('./filters.js'));
  } else {
    var P = root.PXLife = root.PXLife || {};
    P.beat = factory(P.constants, P.filters);
  }
})(typeof self !== 'undefined' ? self : this, function (C, F) {
  'use strict';

  var L = C.LIF;

  /* opts.rng：这颗心自己的随机源（由 pulse 注入，见 filters.createRng）。
     缺省时退回模块默认源——但内核路径上一律会传。 */
  function create(opts) {
    opts = opts || {};
    /* 没拿到 rng 就现建一条：createRng(undefined) 会从系统熵取真实种子，
       不再退回任何写死的常量（stub 场景下也不会有两颗心共用一条流）。 */
    var rng = opts.rng || F.createRng();
    var v = L.V_INIT;          // 膜电位
    var refr = 0;              // 剩余不应期（秒）
    var gate = 0;              // 发放余波（供呼吸层吃，指数衰减）
    var beats = 0;             // 累计发放次数
    var energy = 0;            // 累计耗散能量（内核侧账本，与外壳对账）
    var lastBeatAt = 0;        // 上一次发放时的 age（秒）
    var lastInterval = 0;      // 最近一次实测拍长
    var intervals = [];        // 最近 WIN 次拍长（算 HRV）
    var iIdx = 0;
    var lastAge = 0;
    var lastFired = false;     // 本步是否发放
    var lastDrainE = 0;        // 本步耗散能量
    var muNow = L.MU_BASE;

    /* ── 物理量推出的"预期拍长"：不是常量，是参数的函数 ──
       τ = CAPV/(LEAK+G)；稳态 V∞ = G·mu/(LEAK+G)；
       从残余电位涨到阈值的时间 = τ·ln((V∞−r)/(V∞−THRESH))。
       只在首拍前用来给观测一个初值，不参与动力学。 */
    function nominalPeriod(mu) {
      var tau = L.CAPV / (L.LEAK + L.G);
      var vInf = L.G * mu / (L.LEAK + L.G);
      if (!(vInf > L.THRESH)) return 0;
      var r = (L.RESIDUAL_LO + L.RESIDUAL_HI) / 2;
      var t = tau * Math.log((vInf - r) / (vInf - L.THRESH)) + L.REFRACT;
      return (t > 0 && isFinite(t)) ? t : 0;
    }

    /* ── 推进一步 ──
       sig = { mu, noiseGain, thetaBias, age }
         mu        内源净驱动（只来自外壳，外部进不来）
         noiseGain 外壳给的热噪声放大系数
         thetaBias 外壳给的温度阈值漂移
       返回发放余波 gate（呼吸层用它当"燃料"） */
    function step(dt, sig) {
      sig = sig || {};
      lastFired = false;
      lastDrainE = 0;

      var mu = (typeof sig.mu === 'number' && isFinite(sig.mu)) ? sig.mu : L.MU_BASE;
      var gain = (typeof sig.noiseGain === 'number' && isFinite(sig.noiseGain))
        ? Math.max(0.05, sig.noiseGain) : 1;
      var thetaBias = (typeof sig.thetaBias === 'number' && isFinite(sig.thetaBias)) ? sig.thetaBias : 0;
      if (typeof sig.age === 'number') lastAge = sig.age;
      muNow = mu;

      /* 不应期倒数：期间膜电位按兵不动，既不涨也不跌 */
      if (refr > 0) {
        refr -= dt;
        if (refr < 0) refr = 0;
      }

      if (refr <= 0 && dt > 0) {
        var thresh = L.THRESH + F.clamp(thetaBias, -L.THRESH * 0.5, C.SHELL.THETA_MAX);
        var dW = rng.gauss() * Math.sqrt(dt);
        var dV = (-L.LEAK * v + L.G * (mu - v)) * dt / L.CAPV
               + L.SIGMA * gain * dW / L.CAPV;
        v += dV;

        /* ★ 发放：跨阈 → 计数 → 重置残余 → 进不应期 */
        if (v >= thresh) {
          var res = L.RESIDUAL_LO + rng.next() * (L.RESIDUAL_HI - L.RESIDUAL_LO);
          lastFired = true;
          beats++;
          /* 一次发放耗掉的电容能量：E = ½·C·(V² − 残余²)。
             内核把这笔能量交给外壳，外壳把它记进 absorbed。
             "能量守恒"因此不是口号，是同一笔数在两本账上。 */
          lastDrainE = 0.5 * L.CAPV * Math.max(0, v * v - res * res);
          energy += lastDrainE;

          if (beats > 1) {
            var iv = lastAge - lastBeatAt;
            if (iv > 0 && isFinite(iv)) {
              lastInterval = iv;
              intervals[iIdx] = iv;
              iIdx = (iIdx + 1) % L.WIN;
            }
          }
          lastBeatAt = lastAge;
          v = res;
          refr = L.REFRACT;
          gate = 1;                       // ★ 一拍：比较器放行
        }
      }

      /* 发放余波自己衰减，不跳变——它要平滑地灌进快层 */
      gate = F.lp(gate, 0, L.GATE_TAU, dt);
      return gate;
    }

    /* ── HRV：最近窗口内拍长的标准差（秒）──
       它是"周期是分布而非常数"的直接度量。 */
    function hrv() {
      var sum = 0, n = 0, i;
      for (i = 0; i < intervals.length; i++) {
        if (intervals[i] > 0) { sum += intervals[i]; n++; }
      }
      if (n < 2) return 0;
      var mean = sum / n, acc = 0;
      for (i = 0; i < intervals.length; i++) {
        if (intervals[i] > 0) { var d = intervals[i] - mean; acc += d * d; }
      }
      return Math.sqrt(acc / (n - 1));
    }

    /* 瞬时心率（次/分钟）：实测优先，首拍前用物理量推算 */
    function bpm() {
      var sum = 0, n = 0, i;
      for (i = 0; i < intervals.length; i++) {
        if (intervals[i] > 0) { sum += intervals[i]; n++; }
      }
      if (n) return 60 / (sum / n);
      var p = nominalPeriod(muNow);
      return p > 0 ? 60 / p : 0;
    }

    function bpmSource() {
      for (var i = 0; i < intervals.length; i++) if (intervals[i] > 0) return 'measured';
      return 'projected';
    }

    function state() {
      var thresh = L.THRESH;
      return {
        /* 面板沿用的三件（语义已改为 LIF）：cap = 膜电位/阈值 的储能水位；
           phase = 正在积（charge）/ 刚发放完（discharge，即不应期） */
        cap: F.clamp01(v / thresh),
        capUp: !(refr > 0),
        phase: (refr > 0) ? 'discharge' : 'charge',
        gate: gate,
        beats: beats,
        bpm: bpm(),
        bpmSource: bpmSource(),
        sinceBeat: lastBeatAt > 0 ? Math.max(0, lastAge - lastBeatAt) : lastAge,
        /* ── LIF 原生状态（sample.beat 用）── */
        v: v,
        thresh: thresh,
        refractory: refr,
        interval: lastInterval,
        hrv: hrv(),
        fired: lastFired,
        drainE: lastDrainE,
        energy: energy
      };
    }

    /* 复活：只装"物理状态"（膜电位、不应期、能量账本），
       不装 beats / 间隔——那些是"本世"发生过的事，不该继承。 */
    function revive(rec) {
      var o = (rec && typeof rec === 'object') ? rec : { v: rec };
      if (typeof o.v === 'number' && isFinite(o.v)) {
        v = F.clamp(o.v, 0, L.THRESH * 1.2);
      } else {
        v = L.V_INIT;
      }
      refr = (typeof o.refr === 'number' && isFinite(o.refr) && o.refr > 0)
        ? Math.min(o.refr, L.REFRACT) : 0;
      energy = (typeof o.energy === 'number' && isFinite(o.energy) && o.energy >= 0) ? o.energy : 0;
      gate = 0;
      beats = 0;
      lastBeatAt = 0;
      lastInterval = 0;
      for (var i = 0; i < intervals.length; i++) intervals[i] = 0;
      iIdx = 0;
    }

    return {
      step: step, state: state, bpm: bpm, bpmSource: bpmSource,
      hrv: hrv, nominalPeriod: nominalPeriod, revive: revive
    };
  }

  return { create: create };
});
