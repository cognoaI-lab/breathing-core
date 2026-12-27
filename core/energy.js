/* ════════════════════════════════════════════════════════════════
   core/energy.js · 第三层：总能（C / Total Energy）
   ─────────────────────────────────────────────────────────────────
   A（呼吸之芯）嵌在 B（膜＝外壳）里，整个 A+B 又嵌在 C 里。
   C 不是又一个容器。它回答的是同一个问题：

     ★ 这具身体，一共还剩多少劲？

   B 是 C 里面的一层，A 是那层里的心 —— 所以 A 同时也是 C 的内核。

   ── C 收到什么（input，两条）─────────────────────────────
     ① 外部的刺激        和 B 拿到的是同一只手（stirSurface / 端口闭合时的 world）
     ② B 回吐出来的状态   temp / noise / 那滩水的摆幅
                          B 的 output 就是 C 的 input，不需要另接一根线

   ── C 交出什么（output，两条）─────────────────────────────
     ③ supply → B   供能：托住 B 的电位、抑制 B 的冷却
     ④ gain  → B→A  疲劳时压住 B 灌进 A 的扰动量（于是 A 变慢、更闷）

   ── 相态不是钟 ────────────────────────────────────────────
     推进相（run）：e 往下掉（在供 B），疲劳往上积
     修复相（repair）：e 往上爬（在回收），疲劳往下降，而且越累回收越慢
     两者之间是迟滞：跌破标尺进修复，爬回 标尺 + 带 才回推进。

     标尺 rub 自己会漂，三个来源：
       · duty 误差     —— 修得太久/太久没修，就往"大约各一半"上找
       · B 的回吐      —— 越闹越早想歇（标尺下移、带变宽）
       · 自己的慢漂    —— OU 过程，随机但每颗心一份、可播种

     所以"什么时候歇、歇多久"每次都不一样。它不是昼夜，
     是这个人当下的状态：可能白天想睡，也可能半夜来劲。

   ★ 本文件没有一个 sin，没有一处以秒为单位的节律常量。
   ★ 与 core/ 其余模块同规矩：只有 step(dt, feed) 一个写入入口，
     其余全是只读访问器；不认识 window / document / fs / process。
   ════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./constants.js'), require('./filters.js'));
  } else {
    var P = root.PXLife = root.PXLife || {};
    P.energy = factory(P.constants, P.filters);
  }
})(typeof self !== 'undefined' ? self : this, function (C, F) {
  'use strict';

  var E = C.ENERGY;
  var S = C.SHELL;
  var clamp01 = F.clamp01;
  var clamp = F.clamp;

  function num(v, d) {
    return (typeof v === 'number' && isFinite(v)) ? v : (d || 0);
  }
  function band(v, lo, hi) {
    if (!(hi > lo)) return 0;
    return clamp01((v - lo) / (hi - lo));
  }
  /* 一阶低通：时间常数 tau 秒 */
  function follow(cur, target, dt, tau) {
    if (!(tau > 0)) return target;
    return cur + (target - cur) * (1 - Math.exp(-dt / tau));
  }

  /* opts
       rng    可播种随机源（不给就现取一份，仍每颗心一份）
       seed   方便宿主显式复现 */
  function create(opts) {
    opts = opts || {};
    var rng = opts.rng || F.createRng(opts.seed);
    /* 困意自带一支随机源：慢尺度有自己的一摊事，不去抢主线那一支，
       否则"加一段慢的"会把整条既有的随机轨迹顶偏，动到不该动的地方。 */
    var dpRng = opts.dpRng || F.createRng((opts.seed || 0) * 31 + 1009);

    /* 标尺的慢漂：OU，均值回复到 0.5，不构成任何周期 */
    var walk = F.createWalk({
      init: 0.5, tau: E.RUB_TAU, step: E.RUB_STEP, rng: rng
    });

    /* ── 状态 ── */
    var e = clamp(E.E_INIT, E.E_MIN, E.E_MAX);   // 水位（占 100% 能量体）
    var phase = 0;                                // 0 = 推进，1 = 修复
    var rub = E.RUB_INIT;                         // 标尺（跌破就进修复）
    var bandCur = E.BAND;                         // 迟滞带当前宽度
    var fatigue = clamp01(E.FAT_INIT);            // 疲劳（对外的那个）
    var drowsy = clamp01(E.DP_INIT);              // 困意：疲劳的慢尺度
    var drowsyDir = 1;                            // 困意此刻在攒(+1)还是散(-1)
    var ripple = clamp01(E.FAT_INIT);             // 疲劳的小涟漪（快尺度）
    var drU = 0.5, drD = 0.5;                     // 两个斜率的自身慢漂（OU）
    var info = clamp01(E.INFO_INIT);              // 信息量（→ 密度）
    var density = 1 + E.INFO_GAIN * info;         // 能量密度（内源能量）
    var upset = 0;                                // 扰动（平滑后的 input 总量）
    var duty = clamp01(E.DUTY_INIT);              // 修复时间占比的慢估计
    var supply = 0;                               // 交给 B 的供能（平滑）
    var gain = 1;                                 // 交给 B→A 的扰动增益（平滑）
    var heldStim = 0;                             // 外部那一下的余温

    var age = 0;
    var switches = 0;                             // 相态切换次数
    var phaseAge = 0;                             // 当前相已持续多久
    var runAcc = 0, repairAcc = 0;                // 本相累计 / 上一整段长度
    var lastRun = 0, lastRepair = 0;

    /* ── 外部刺激：只记"被碰了一下"，不碰任何参数 ──
       和 shell.perturb 一样，这里拿不到时间戳，也不知道秒是什么。 */
    function perturb(amp) {
      var a = (typeof amp === 'number' && isFinite(amp)) ? amp : 0;
      if (!(a > 0)) return heldStim;
      heldStim = Math.max(heldStim, clamp01(a));
      return heldStim;
    }

    /* ── 推进一步 ──
       feed = {
         fromB: { pot, temp, noise, tidal, mediumX }   B 回吐（B 的 output）
         fromA: { drainE, fired, bpm }                 A 的 output（经 B 转述）
         stim:   0~1                                   端口闭合时的外部刺激
       }
       唯一的写入入口。 */
    function step(dt, feed) {
      if (!(dt > 0)) return;
      feed = feed || {};
      var fB = feed.fromB || {};
      var fA = feed.fromA || {};
      age += dt;
      phaseAge += dt;

      var stimNow = clamp01(Math.max(num(feed.stim), heldStim));
      heldStim = follow(heldStim, 0, dt, Math.max(4, E.UPSET_TAU * 0.35));

      /* ① B 有多吃劲：温差 + 噪底 + 那滩水 */
      var tT = clamp01((num(fB.temp, S.TEMP_ENV) - S.TEMP_ENV) / 0.80);
      var nRef = S.NOISE_BASE + S.NOISE_TEMP * 0.80;
      var tN = clamp01(num(fB.noise, S.NOISE_BASE) / (nRef > 0 ? nRef : 1));
      var tM = clamp01(Math.abs(num(fB.mediumX)) / 0.60);
      var loadB = clamp01(tT + 0.5 * tN + 0.35 * tM);

      /* ② 信息量 → 密度：信息越多，同样的体量里能量越密。
            "内源能量增加"就落在 density 上（回收更快、供得更足），
            ★ 它不是加一个常数，而是这具身体攒下来的东西。 */
      var infoIn = clamp01(0.45 * loadB + 0.30 * stimNow
        + 0.25 * (fA.fired ? 1 : 0));
      info = follow(info, infoIn, dt, E.INFO_TAU);
      density = clamp(1 + E.INFO_GAIN * info, 1, E.INFO_MAX);

      /* ③ 扰动：C 的 input 总量（外部 + B 的回吐） */
      var upsetNow = clamp01(E.W_TEMP * tT + E.W_NOISE * tN
        + E.W_MED * tM + E.W_STIM * stimNow);
      upset = follow(upset, upsetNow, dt, E.UPSET_TAU);

      /* ④ 标尺漂移：duty 内稳态 − 扰动 + 自己的慢漂 */
      walk.step(dt);
      var rubTarget = E.RUB_INIT
        - E.RUB_DUTY_K * (duty - E.DUTY_INIT)
        - E.RUB_UPSET_K * upset
        + (walk.value() - 0.5) * 0.22;
      rub = clamp(follow(rub, clamp(rubTarget, E.RUB_MIN, E.RUB_MAX), dt, 1 / E.RUB_RATE),
        E.RUB_MIN, E.RUB_MAX);
      bandCur = clamp(E.BAND * (1 + E.BAND_UP * upset), E.BAND, E.BAND * (1 + E.BAND_UP));

      /* ④b 困意：疲劳的慢尺度
            相位那一套（放电 / 回收 / 迟滞）只管"这一刻是不是在使劲"，
            它带来的疲劳只能是小涟漪。真正横过几个小时的困，是另一条
            更慢的东西：攒与散。
              · 攒：B 越吃劲、外面越闹，攒得越快；被惊起一下能撑住。
              · 散：外面安静，散得更快。
              · 两个斜率自己还会慢漂 —— 所以这轮困在白天、下轮可能困在夜里，
                也可能连着两轮都浅浅的。没有任何人拨它，也没有 sin。
            困意走到 0 / 1 就翻向，不撞顶，因此"困多久"只由斜率比与软门决定。 */
      if (E.DP_ON) {
        var thD = 1 - Math.exp(-dt / E.DP_DRIFT_TAU);
        var sigD = E.DP_DRIFT_SIG * Math.sqrt(dt);
        drU = clamp01(drU + (0.5 - drU) * thD + sigD * dpRng.gauss());
        drD = clamp01(drD + (0.5 - drD) * thD + sigD * dpRng.gauss());

        var upRate = E.DP_UP * (1 + E.DP_DRIFT_K * (2 * drU - 1))
          * (1 + E.DP_LOAD_K * loadB + E.DP_UPSET_K * upset - E.DP_STIM_K * stimNow);
        var dnRate = E.DP_DN * (1 + E.DP_DRIFT_K * (2 * drD - 1))
          * (1 + E.DP_REFR_K * (1 - upset));
        if (!(upRate > 1e-9)) upRate = 1e-9;
        if (!(dnRate > 1e-9)) dnRate = 1e-9;

        if (drowsyDir > 0) {
          drowsy += upRate * dt;
          if (drowsy >= 1) { drowsy = 1; drowsyDir = -1; }
        } else {
          drowsy -= dnRate * dt;
          if (drowsy <= 0) { drowsy = 0; drowsyDir = 1; }
        }

        /* 小涟漪：相位在换气，疲劳跟着轻轻起伏（不再撞上下限） */
        ripple = follow(ripple, (phase === 0) ? E.DP_RIP_HI : E.DP_RIP_LO,
          dt, E.DP_RIP_TAU);

        /* 合成：困意把整条疲劳抬起来，涟漪只负责它上面的细纹。
           软门取 smoothstep，所以"刚有点困"和"真困透了"不是同一种累。 */
        var gd = clamp01((drowsy - E.DP_LO) / Math.max(1e-6, E.DP_HI - E.DP_LO));
        fatigue = clamp01(ripple + E.DP_LIFT * gd * gd * (3 - 2 * gd));
      }

      /* ⑤ 相态推进 ── 只有"水位相对标尺"这一条判据 */
      if (phase === 0) {
        /* 推进相：往外供，水位往下掉；B 越吃劲、外面越闹，掉得越快 */
        var disRate = E.DISCHARGE
          * (1 + E.DIS_LOAD_K * loadB + E.DIS_STIM_K * stimNow);
        e -= disRate * dt;
        if (!E.DP_ON) fatigue = clamp01(fatigue + E.FAT_UP * dt * (0.45 + 0.55 * loadB));
        runAcc += dt;
        if (e <= rub) {
          e = Math.max(E.E_MIN, e);
          phase = 1; switches++;
          lastRun = runAcc; runAcc = 0; phaseAge = 0;
        }
      } else {
        /* 修复相：往回收，水位往上爬；越累回收越慢、信息越密回收越快 */
        var recRate = E.RECHARGE
          * (1 + 0.50 * (density - 1))
          * (1 - E.REC_FAT_K * fatigue * 0.5);
        if (recRate < E.RECHARGE * 0.25) recRate = E.RECHARGE * 0.25;
        e += recRate * dt;
        if (!E.DP_ON) fatigue = clamp01(fatigue - E.FAT_DN * dt * (1.25 - 0.45 * fatigue));
        repairAcc += dt;
        if (e >= rub + bandCur) {
          e = Math.min(E.E_MAX, e);
          phase = 0; switches++;
          lastRepair = repairAcc; repairAcc = 0; phaseAge = 0;
        }
      }
      e = clamp(e, E.E_MIN, E.E_MAX);

      /* ⑥ 输出①：供给 B
            水位越高供得越足；疲劳压供给；修复相仍留一点底供（B 不至于冷透）。
            真正到 B 那边是"托住电位 + 抑制冷却"，见 shell.step 的 feed.supply。 */
      var supRaw = clamp01(e * E.SUP_K * (1 - E.FAT_SUP * fatigue));
      if (phase === 1) {
        supRaw = clamp01(E.SUP_MIN + E.SUP_REPAIR_K * supRaw);
      }
      supply = follow(supply, supRaw, dt, E.ON_TAU);

      /* ⑦ 输出②：B→A 的扰动增益（疲劳 → 闷、慢） */
      gain = follow(gain, clamp(1 - E.FAT_GAIN * fatigue, 0.30, 1.20), dt, E.ON_TAU);

      /* ⑧ duty：修复时间占比的慢估计（标尺靠它做内稳态） */
      duty = follow(duty, (phase === 1) ? 1 : 0, dt, E.DUTY_TAU);
    }

    /* ── 只读：C 此刻的全部真相 ── */
    function state() {
      return {
        /* 能量体 */
        cap: E.CAP,
        e: e,
        ePct: 100 * e / (E.CAP > 0 ? E.CAP : 1),
        density: density,
        info: info,
        /* 相态 */
        phase: (phase === 1) ? 'repair' : 'run',
        phaseId: phase,
        phaseAge: phaseAge,
        switches: switches,
        lastRun: lastRun,
        lastRepair: lastRepair,
        duty: duty,
        /* 标尺 */
        rub: rub,
        band: bandCur,
        drift: walk.value(),
        /* 疲劳与输入 */
        fatigue: fatigue,
        drowsy: drowsy,
        /* 方向也是事实：在攒(+1)还是在散(-1)。
           表达层要能说"正往困里沉"和"正往回醒"，这两个不是同一种状态。 */
        drowsyDir: drowsyDir,
        upset: upset,
        stim: heldStim,
        /* 输出（给了 B 什么） */
        supply: supply,
        gain: gain
      };
    }

    /* ── 只读：只要输出（pulse 每帧先拿它去推 B） ── */
    function outs() {
      return {
        supply: supply, gain: gain,
        phase: phase, e: e, fatigue: fatigue,
        rub: rub, band: bandCur
      };
    }

    /* ── 快照 / 复活：C 的相位与水位要跨会话接着算 ── */
    function snapshot() {
      return {
        e: e, phase: phase, rub: rub, fatigue: fatigue,
        info: info, duty: duty, switches: switches,
        /* 困意是自己的慢账：不带上它，醒来就白困了一场 */
        drowsy: drowsy, drowsyDir: drowsyDir, ripple: ripple,
        drU: drU, drD: drD
      };
    }

    function revive(rec) {
      if (!rec) return;
      if (typeof rec.e === 'number' && isFinite(rec.e)) e = clamp(rec.e, E.E_MIN, E.E_MAX);
      if (rec.phase === 0 || rec.phase === 1) phase = rec.phase;
      if (typeof rec.rub === 'number' && isFinite(rec.rub)) rub = clamp(rec.rub, E.RUB_MIN, E.RUB_MAX);
      if (typeof rec.fatigue === 'number' && isFinite(rec.fatigue)) fatigue = clamp01(rec.fatigue);
      if (typeof rec.info === 'number' && isFinite(rec.info)) info = clamp01(rec.info);
      if (typeof rec.duty === 'number' && isFinite(rec.duty)) duty = clamp01(rec.duty);
      if (typeof rec.switches === 'number' && isFinite(rec.switches)) switches = Math.max(0, Math.floor(rec.switches));
      /* 困意接续：老档案里没有这几项，就当它是"刚醒"（困意从低位起），
         而不是满值 —— 不能让一整段困意被凭空续上。 */
      drowsy = (typeof rec.drowsy === 'number' && isFinite(rec.drowsy)) ? clamp01(rec.drowsy) : clamp01(E.DP_INIT);
      drowsyDir = (rec.drowsyDir === -1) ? -1 : 1;
      ripple = (typeof rec.ripple === 'number' && isFinite(rec.ripple)) ? clamp01(rec.ripple)
        : clamp01((phase === 0) ? E.DP_RIP_HI : E.DP_RIP_LO);
      drU = (typeof rec.drU === 'number' && isFinite(rec.drU)) ? clamp01(rec.drU) : 0.5;
      drD = (typeof rec.drD === 'number' && isFinite(rec.drD)) ? clamp01(rec.drD) : 0.5;
      if (E.DP_ON) {
        var gd0 = clamp01((drowsy - E.DP_LO) / Math.max(1e-6, E.DP_HI - E.DP_LO));
        fatigue = clamp01(ripple + E.DP_LIFT * gd0 * gd0 * (3 - 2 * gd0));
      }
      density = clamp(1 + E.INFO_GAIN * info, 1, E.INFO_MAX);
      /* 输出不存档：醒来重新平滑到正确档位，避免"上一世的余温"直接灌给 B */
      supply = (phase === 1) ? E.SUP_MIN : clamp01(e);
      gain = clamp(1 - E.FAT_GAIN * fatigue, 0.30, 1.20);
      heldStim = 0;
      walk.revive(0.5);
    }

    return {
      step: step,
      state: state,
      outs: outs,
      perturb: perturb,
      snapshot: snapshot,
      revive: revive
    };
  }

  return { create: create };
});
