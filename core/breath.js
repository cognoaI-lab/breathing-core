/* ════════════════════════════════════════════════════════════════
   core/breath.js · 呼吸器官（四层内源自发源 → RC 低通 → 加权基调）
   ─────────────────────────────────────────────────────────────────
   四层时间常数，四个尺度上的"此刻"：
     tr  τ0.7s   指针在飘          —— 瞬态
     nr  τ3.5s   点击/近触          —— 十秒级
     md  τ16s    本地小时心境        —— 分钟级底色
     tp  τ55s    来访史秉性          —— 跨天

   加权：心境最重（0.38），因为它是氛围底色，日夜可感。

   ★ 四层的输入是哪来的（这是第二层真正"内源化"的地方）：
     以前四层吃的是 world.stir / world.near，那是外部输入通路。
     外部 INPUT 端口默认开路时，world 恒为 0 —— 输入恒 0 的低通必然
     一路漏到 0（实测 tr=1.67e-5、nr=9.4e-323 下溢成非规格化数，
     等于这两层已经死了，只剩 md/tp 靠长尾余温吊着）。
     那不是内源，那是一根被拔掉的线。

     现在四层各自吃一条**独立的 OU 随机游走**（不是同一条噪声复制四份）：
         x' = −x/τ_w + amp·√dt·ξ          ξ = 内核 rng 的高斯白噪声
         τ_w = WALK_TAU_K · TAU.layer     （快层快漂，慢层慢漂）
         amp = FLUCT·√(2/τ_w)             （归一化，让四层幅度可比、只差快慢）
     游走幅度由外壳渗上来的两个真实物理量驱动：
         noise  越大 → 四层越躁（noiseF 放大）
         pot    越偏 → 四层公共偏置越偏（potBias，慢共模漂移）
     然后各层再过自己的 RC 低通 TAU。全程没有 sin、没有常数顶替、
     没有秒表：它自己会动，不需要谁来拨。

   ★ 数值地板：四层输出恒 ≥ BREATH_SRC.FLOOR（0.02），
     远大于 1e-12，下溢这个故障模式被结构性地消除。

   单向契约：外部扰动进得来（经外壳），内核状态出不去——被观测不改变自己。
   ════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./constants.js'), require('./filters.js'), require('./curves.js'));
  } else {
    var P = root.PXLife = root.PXLife || {};
    P.breath = factory(P.constants, P.filters, P.curves);
  }
})(typeof self !== 'undefined' ? self : this, function (C, F, CURVES) {
  'use strict';

  var B = C.BREATH_SRC;

  function create(opts) {
    opts = opts || {};
    /* 自己的随机流：由 pulse 注入（与心搏共用一条可播种流，内核路径一律会传）。
       缺省时现建一条，从系统熵取真实种子，绝不退回写死的常量。 */
    var rng = opts.rng || F.createRng();

    /* 四层各一条 OU 游走（互不共享状态，只共享同一台噪声发生器的输出序列） */
    function mkWalk(t, k) {
      return { x: 0, tau: t, amp: B.FLUCT * (B.AMP && B.AMP[k] || 1) * Math.sqrt(2 / t) };
    }
    /* 层越慢越稳：涨落幅度按 AMP 逐层递减（瞬态最躁、秉性最沉）。
       时间常数仍是 TAU.tr/nr/md/tp，慢层的涨落周期也随 tau 拉长。 */
    var wk = {
      tr: mkWalk(B.WALK_TAU_K * C.TAU.tr, 'tr'),
      nr: mkWalk(B.WALK_TAU_K * C.TAU.nr, 'nr'),
      md: mkWalk(B.WALK_TAU_K * C.TAU.md, 'md'),
      tp: mkWalk(B.WALK_TAU_K * C.TAU.tp, 'tp')
    };

    /* 初值就是各自的静息基，冷启动第一帧不会从 0 爬 */
    var tr = F.clamp01(B.BASE.tr), nr = F.clamp01(B.BASE.nr);
    var md = 0.55, tp = 0.42;

    /* 推进一步 OU：零均值回复，无周期 */
    function drive(w, dt) {
      if (!(dt > 0)) return w.x;
      w.x += (-w.x) * (1 - Math.exp(-dt / w.tau)) + w.amp * Math.sqrt(dt) * rng.gauss();
      if (!isFinite(w.x)) w.x = 0;
      return w.x;
    }

    /* 数值地板：下溢这个故障模式在这里被关掉 */
    function floorV(v) {
      if (!isFinite(v)) return B.FLOOR;
      return v < B.FLOOR ? B.FLOOR : (v > 1 ? 1 : v);
    }

    /* 推进一步。
       world = { now, visits, idle }      —— md/tp 的慢锚点与世界事件无关的时相
       mod   = { drift, gate, cell, cap, noise, pot }
               noise / pot 来自 core/shell.js：这是四层内源的真实驱动量 */
    function step(dt, world, mod) {
      world = world || {};
      mod = mod || {};

      var noise = (typeof mod.noise === 'number' && isFinite(mod.noise))
        ? mod.noise : C.SHELL.NOISE_BASE;
      var pot = (typeof mod.pot === 'number' && isFinite(mod.pot))
        ? mod.pot : C.SHELL.POT_BASE;

      /* 外壳 → 四层：noise 定"多躁"，pot 定公共慢偏置 */
      var noiseF = F.clamp(noise / B.NOISE_REF, 0.25, 3);
      var potBias = B.POT_K * (pot - C.SHELL.POT_BASE);

      var drift = (typeof mod.drift === 'number' && isFinite(mod.drift)) ? mod.drift : 0.5;
      var gate = (typeof mod.gate === 'number' && isFinite(mod.gate)) ? mod.gate : 0;

      /* 四层各自的游走（各自独立的时间尺度） */
      var xTr = drive(wk.tr, dt);
      var xNr = drive(wk.nr, dt);
      var xMd = drive(wk.md, dt);
      var xTp = drive(wk.tp, dt);

      /* 各层的目标值 = 静息基/慢锚点 + 电位偏置 + noise 驱动的随机游走 */
      var tTr = B.BASE.tr + potBias + noiseF * xTr + C.BEAT.GATE_KICK * gate;
      var tNr = B.BASE.nr + potBias + noiseF * xNr;
      /* md 只吃本地时刻（时钟，不是端口）与内源 drift。
         ★ 以前这里还乘 world.idle——idle 是端口那边送进来的标志，
           端口一闭合它就翻面，md 立刻被改，mu 跟着变。
           那是一条真实的隔离漏洞：外部输入顺着 idle 摸进了内核。现在不乘了。 */
      var tMd = CURVES.moodTarget(world.now) * (0.94 + 0.12 * drift) + potBias + noiseF * xMd;
      var tTp = CURVES.temperTarget(world.visits) + potBias + noiseF * xTp;

      /* 四层 RC 低通：时间常数各按 TAU.tr/nr/md/tp（快层快、慢层慢） */
      tr = floorV(F.lp(tr, F.clamp01(tTr), C.TAU.tr, dt));
      nr = floorV(F.lp(nr, F.clamp01(tNr), C.TAU.nr, dt));
      md = floorV(F.lp(md, F.clamp01(tMd), C.TAU.md, dt));
      tp = floorV(F.lp(tp, F.clamp01(tTp), C.TAU.tp, dt));

      var cell = (typeof mod.cell === 'number' && isFinite(mod.cell)) ? mod.cell : 1;
      var cap = (typeof mod.cap === 'number' && isFinite(mod.cap)) ? mod.cap : 0.5;

      /* 电容电压直接调制输出幅度：它就是"刚才留下来的" */
      var raw = C.W.tr * tr + C.W.nr * nr + C.W.md * md + C.W.tp * tp
        + C.CAP_MOD * (cap - 0.5);

      var tone = F.clamp01(raw * cell);

      return {
        tone: tone,
        layers: {
          tr: tr, nr: nr, md: md, tp: tp,
          /* 各层对 raw 的实际贡献（已加权），观测面板用它画占比条 */
          cTr: C.W.tr * tr,
          cNr: C.W.nr * nr,
          cMd: C.W.md * md,
          cTp: C.W.tp * tp,
          cCap: C.CAP_MOD * (cap - 0.5)
        }
      };
    }

    function state() { return { tr: tr, nr: nr, md: md, tp: tp }; }

    /* 复活：把上一世留下的四层读数装回去。
       没有这一步，记忆里存的四层就是死数据——存了也白存。
       地板在复活这一步也生效：旧存档里那些下溢成 1e-323 的读数不会再把
       "死了的层"带进今生。 */
    function revive(st) {
      if (!st) return;
      if (typeof st.tr === 'number') tr = floorV(st.tr);
      if (typeof st.nr === 'number') nr = floorV(st.nr);
      if (typeof st.md === 'number') md = floorV(st.md);
      if (typeof st.tp === 'number') tp = floorV(st.tp);
    }

    return { step: step, state: state, revive: revive };
  }

  return { create: create };
});
