/* ════════════════════════════════════════════════════════════════
   core/pulse.js · 核心装配体（呼吸之芯）
   ─────────────────────────────────────────────────────────────────
   把器官装成一颗心。它不认识浏览器，也不认识 Node。

   这是本文件最重要的一句话：
     ★ 内核（core/）里没有任何一行 window / document /
       requestAnimationFrame / localStorage / fs / process。

   那它怎么活？靠三个外部注入的东西：
     clock    时间来源        () => 毫秒数
     store    记忆载体        { get(k), set(k,v) } 或 null
     sensors  外部扰动来源    { read(nowMs) } 或 null

   三个全都是可选的。什么都不给，它照样跳。

   ─────────────────────────────────────────────────────────────────
   ★ 本轮的三处结构性改动（针对"三处不真实"）：

   ① 外部输入默认开路
      ports.input 默认 'open'（断开）。step() 里有端口才读 sensors；
      端口断开时走 quietWorld，外部世界一个字节都进不来。
      更重要的是：beat 的 mu 只由内源构成，world 根本不进节拍——
      就算有人硬塞 stir/near，也改不了心跳快慢。

   ② 周期不再是设定值
      beat.js 已从弛张振荡器（CHARGE/DISCHARGE 掐秒）改为 LIF 神经元。
      这里只把物理量喂进去：mu、noiseGain、thetaBias。
      拍长是它们加噪声一起涌现的结果。

   ③ 接了第一层外壳（core/shell.js）
      内核 ──drainE──▶ 外壳.absorbed → temp ↑ → noise ↑ → 拍长变异 ↑
      外壳 ──pot/iBias/noiseGain/thetaBias──▶ 内核.mu / 阈值
      两条方向都是真的，不是示意图。能量守恒可对账（见 energyLedger）。

   链路现状：

     外部世界 ──(端口闭合才通)──▶ world{stir,near,idle,now,visits}
                                          │
                                          ▼（只影响呼吸层，不进节拍）
     ┌────────────────────────────────────────────────────────┐
     │  shell   ──pot/iBias/noiseGain/thetaBias──▶  beat (LIF) │
     │  beat    ──drainE(能量)──────────────▶  shell.absorbed  │
     │  metabolism → cell   （燃料水位）                        │
     │  filters    → drift  （OU 随机游走，无周期）             │
     │  breath     → tone   （四层低通加权）                    │
     └────────────────────────────────────────────────────────┘
                        ├──→ probe.emit(sample)
                        └──→ sample
   ════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./constants.js'), require('./filters.js'),
      require('./beat.js'), require('./breath.js'), require('./shell.js'),
      require('./energy.js'),
      require('./metabolism.js'), require('./memory.js'), require('./probe.js'));
  } else {
    var P = root.PXLife = root.PXLife || {};
    P.pulse = factory(P.constants, P.filters, P.beat, P.breath, P.shell, P.energy,
      P.metabolism, P.memory, P.probe);
  }
})(typeof self !== 'undefined' ? self : this, function (C, F, BEAT, BREATH, SHELL, ENERGY, META, MEM, PROBE) {
  'use strict';

  function defaultClock() {
    return (typeof Date !== 'undefined') ? Date.now() : 0;
  }

  function create(opts) {
    opts = opts || {};

    var store = (opts.useStorage === false) ? null : (opts.store || null);
    var clock = typeof opts.clock === 'function' ? opts.clock : defaultClock;
    var sensors = opts.sensors || null;
    var shouldRestore = opts.restore !== false;

    /* 这颗心自己的随机流：同种子 → 同噪声 → 可复现（见 filters.createRng） */
    /* 种子：宿主传了就用宿主的（run.js 传 Date.now() 派生的真实随机种子）；
       没传就现取系统熵；只有显式传数字才能逐帧复现。
       ★ 原来这里写的是 (opts.seed === 'number')——那是拿字符串比类型，
         永远为假，于是每颗心都被钉在 constants 里那个写死的种子上。 */
    var seedUsed = (typeof opts.seed === 'number' && isFinite(opts.seed)) ? opts.seed
      : ((typeof C.RNG.SEED === 'number' && isFinite(C.RNG.SEED)) ? C.RNG.SEED : F.randomSeed());
    var seedFixed = (typeof opts.seed === 'number' && isFinite(opts.seed)) ||
      (typeof C.RNG.SEED === 'number' && isFinite(C.RNG.SEED));
    var rng = F.createRng(seedUsed);

    var beat = BEAT.create({ rng: rng });
    var breath = BREATH.create({ rng: rng });
    var probe = PROBE.create();
    var walk = F.createWalk({ rng: rng });           /* 内源随机游走（取代 sin） */
    /* 第一层外壳：腔壁。ambient 可指定环境温度（冷腔/热腔工况） */
    var shell = SHELL.create({ ambient: opts.ambient });
    /* 第三层：总能（C）。A 嵌在 B 里，B 又嵌在 C 里 ——
       C 不认识 A，也不认识 B 的任何一个参数，
       它只收到"B 回吐的状态"和"外面那一下刺激"，交回 supply 与 gain。
       真正的接线在 tick() 里：C→B 的供能进 shell.step，
       C→B→A 的增益乘在 shell.outs() 上。 */
    var energy = ENERGY.create({ rng: rng });

    /* ═══ 端口：外部世界接不接通 ═══
       input  'open' 断开（默认）| 'closed' 闭合
       output 'live' 内核耗散始终输出给外壳（不可断） */
    var ports = {
      input: (opts.inputPort === 'closed') ? 'closed' : C.PORTS.INPUT_DEFAULT,
      output: C.PORTS.OUTPUT_DEFAULT
    };

    /* ═══ 冷启动：先看有没有上一世留下的痕迹 ═══ */
    var visits = opts.visits || 0;
    var recovered = null;
    var offlineMs = 0;

    if (shouldRestore) {
      var got = MEM.load(store, clock());
      offlineMs = got.ageMs;
      if (got.state) recovered = MEM.revive(got.state, got.ageMs);
      visits = got.visits || visits;
    }

    /* ── 代谢器官 ── */
    var meta = META.create(recovered ? recovered.cell : C.CELL.INIT);

    if (recovered && offlineMs > 0) {
      meta.catchUp(offlineMs / 1000, clock() - offlineMs);
    }

    /* ── 四层的复活 ── */
    if (recovered) {
      if (typeof breath.revive === 'function') breath.revive(recovered);
    }

    /* ── 心搏与外壳的复活（旧存档缺字段时由 memory.revive 回填）── */
    if (recovered) {
      if (typeof beat.revive === 'function') beat.revive(recovered.beat || {});
      if (typeof shell.revive === 'function') shell.revive(recovered.shell || {});
      /* 能量层也要接着上一世：困意是十来个小时的慢账，重启不能把它清零 */
      if (typeof energy.revive === 'function') energy.revive(recovered.energy || {});
    }

    var age = recovered ? recovered.age : 0;
    var tone = 0.5;
    /* 四层的上一帧 RC 输出：mu 用的就是这四个数（见 tick ③′）。
       初值取呼吸层的初始状态，所以第一帧不会凭空跳一下。 */
    var _b0 = breath.state();
    /* 实验钩子：opts.layerForce = { tr: 1 } 时把该层的输出钉死成指定值，
       仅用于分层置高/置低的可测实验；不传则完全不影响正常路径。 */
    var layerForce = (opts.layerForce && typeof opts.layerForce === 'object') ? opts.layerForce : null;
    /* 第三层：外化表现。opts.mood 传入 core/mood.js 的实例。
       不传 = 内核照旧（自检与纯内核场景零影响）。
       传了 = 每帧读它两个数（muBias / noiseK）再喂回它一个 sample。 */
    var moodHook = (opts.mood && typeof opts.mood.step === 'function'
      && typeof opts.mood.bias === 'function') ? opts.mood : null;

    /* ── 心境偏置的复活：冷启动这条路也要接上（restore() 走的是同一件事）──
       旧存档没有 moodBias 字段 → recovered.moodBias 为 null，从 0 起，不算报错。 */
    if (moodHook && recovered && typeof recovered.moodBias === 'number'
      && typeof moodHook.reviveBias === 'function') {
      try { moodHook.reviveBias(recovered.moodBias); } catch (e) { /* 外化层故障不拖垮内核 */ }
    }
    var prevLayers = { tr: _b0.tr, nr: _b0.nr, md: _b0.md, tp: _b0.tp };
    var glow = C.OUT.GLOW_MIN + C.OUT.GLOW_RANGE * tone;
    var lastSample = null;
    var tickCount = 0;
    var startedAt = clock();
    var lastTickMs = clock();
    var warming = false;

    /* ═══ 寿命：等效生命秒积分 ═══ */
    var lifeDebt = (recovered && typeof recovered.debt === 'number' && isFinite(recovered.debt))
      ? recovered.debt
      : 0;
    var stableF = C.LIFE.STABLE_INIT;
    var drainMarks = [];
    /* 基准放电频率：由 LIF 物理量解析推出的预期拍长换算，
       不是任何"每拍多少秒"的硬编码常量。
       四层接入 mu 之后，基准 mu 也必须把四层的基准贡献算进去，
       否则"基准频率"会偏离真实工况（只影响寿命倍率的参照，不影响动力学）。 */
    var L0 = breath.state();
    var MU_LAYER_NOM = C.LIF.W_LAYER.tr * L0.tr + C.LIF.W_LAYER.nr * L0.nr
      + C.LIF.W_LAYER.md * L0.md + C.LIF.W_LAYER.tp * L0.tp;
    var MU_NOM = C.LIF.MU_BASE + C.LIF.W_POT * C.SHELL.POT_BASE
      + C.LIF.W_IBIAS * C.SHELL.IBIAS_K * (C.SHELL.POT_BASE - C.SHELL.POT_REF)
      + MU_LAYER_NOM;
    var P_NOM = beat.nominalPeriod(MU_NOM);
    var DRAIN_BASE = P_NOM > 0 ? (1 / P_NOM) : 0.06;
    var lifeInfo = {
      e: 1, usedPct: 0, years: 0,
      mod: 1, expectYears: C.LIFE.HALF_YEARS, stable: stableF
    };

    function lifeStep(dt, x) {
      var L = C.LIFE;

      if (x.drainEdge) drainMarks.push(age);
      while (drainMarks.length && (age - drainMarks[0]) > L.DRAIN_WIN) drainMarks.shift();
      var win = Math.min(L.DRAIN_WIN, Math.max(1, age));
      var drainRate = (drainMarks.length && age > 1) ? (drainMarks.length / win) : DRAIN_BASE;

      var inBand = (x.cap >= L.STABLE_LO && x.cap <= L.STABLE_HI) ? 1 : 0;
      stableF += (inBand - stableF) * (1 - Math.exp(-dt / L.STABLE_TAU));

      /* 四项分开记：老得快是哪一项推的，要说得出来，也便于外面复算核对 */
      var pCell = L.W_CELL * (1 - x.cell) / (1 - C.CELL.MIN);
      var pDrain = L.W_DRAIN * (drainRate / DRAIN_BASE - 1);
      var pTone = L.W_TONE * (1 - x.toneSlow);
      var pStable = L.W_STABLE * stableF;
      var modRaw = 1 + pCell + pDrain + pTone - pStable;
      var mod = F.clamp(modRaw, L.MOD_MIN, L.MOD_MAX);

      var add = dt * mod;
      if (add > 0) lifeDebt += add;

      var e = Math.max(1e-300,
        Math.exp(-Math.LN2 * (lifeDebt / L.SEC_PER_YEAR) / L.HALF_YEARS));
      lifeInfo = {
        e: e, usedPct: 1 - e,
        years: lifeDebt / L.SEC_PER_YEAR,
        mod: mod,
        expectYears: L.HALF_YEARS / mod,
        stable: stableF,
        /* mod 明细：mod = clamp(1 + cell + drain + tone − stable) */
        parts: { cell: pCell, drain: pDrain, tone: pTone, stable: pStable, raw: modRaw }
      };
      return lifeInfo;
    }

    /* ═══ 核心：推进一步 ═══ */
    function tick(dt, world) {
      dt = Math.min(C.OUT.DT_MAX, Math.max(0, dt));
      world = world || {};

      var now = (world.now instanceof Date) ? world.now : new Date(clock());
      var idle = !!world.idle;
      var vv = (typeof world.visits === 'number') ? world.visits : visits;

      age += dt;

      /* ⓪ 外圈（C）这一刻的供能与增益
            先取上一帧结算值：一帧 = 1/15s 的零阶保持，
            和四层呼吸回灌用的是同一个规矩，不额外造一个"即时"通道。 */
      var co = energy.outs();

      /* ① 代谢：燃料水位 */
      var cell = meta.step(dt, now);

      /* ② 内源漂移：OU 随机游走（无周期），只喂呼吸层 */
      var drift = walk.step(dt);

      /* ③ 外壳 → 内核（input 方向）
            取外壳上一帧结算的扰动量：iBias 推 mu、noiseGain 放大热噪声、
            thetaBias 抬阈值。mu 的内源基准就是 shell.pot，没有第二个人为源。 */
      var so = shell.outs();
      var sh = shell.state();

      /* ③″ C → B → A：外圈累了，B 灌进内核的扰动量整体被压住
            这里不改任何常数、不改 mu 的公式，只把 gain 乘上去。
            A 因此变慢、变闷——它是"被外圈拖累"，而不是"自己知道累"。
            ★ 这就是"C 影响 B、B 再微弱影响 A"那一段，方向只有一条。 */
      var cGain = (typeof co.gain === 'number' && isFinite(co.gain)) ? co.gain : 1;
      if (cGain !== 1) {
        so = {
          iBias: so.iBias * cGain,
          noiseGain: so.noiseGain * cGain,
          thetaBias: so.thetaBias * cGain
        };
      }

      /* ③′ 第二层内源 → mu：四层呼吸，各自独立加权，逐层相加
            mu = MU_BASE + W_POT·pot + W_IBIAS·iBias
                 + W_LAYER.tr·tr + W_LAYER.nr·nr + W_LAYER.md·md + W_LAYER.tp·tp

            四层取的是上一帧的 RC 输出（一帧 = 1/15s 的零阶保持，离散实现里
            这就是真实电路里的那一拍延迟），不是拿常数或正弦顶替：
              tr 每拍被发放余波踢一脚 → 这一拍的回灌会改变下一次放电的时刻，
              于是"呼吸"和"心动"是同一个闭环里的两根线，而不是两张图。
            ★ 这里只乘权重、只相加：没有拍长、没有相位、没有周期项。

            电位地板（cold floor）：腔壁电位低于基准电位 POT_BASE 时按基准计。
            物理上基准电源一直托着底，电位器不会真的摆到零；工程上它把"冷档
            从零起步"这个假工况去掉——冷腔不再需要几十秒才蹬到正常拍长，
            但热腔的高电位、温度、噪声差异一分不少地留着。 */
      var WL = C.LIF.W_LAYER;
      var muBase = C.LIF.MU_BASE;
      var potEff = Math.max(sh.pot, C.SHELL.POT_BASE);
      var muPot = C.LIF.W_POT * potEff;
      var muIBias = C.LIF.W_IBIAS * so.iBias;
      var Ltr = (layerForce && typeof layerForce.tr === 'number') ? layerForce.tr : prevLayers.tr;
      var Lnr = (layerForce && typeof layerForce.nr === 'number') ? layerForce.nr : prevLayers.nr;
      var Lmd = (layerForce && typeof layerForce.md === 'number') ? layerForce.md : prevLayers.md;
      var Ltp = (layerForce && typeof layerForce.tp === 'number') ? layerForce.tp : prevLayers.tp;
      var muTr = WL.tr * Ltr;
      var muNr = WL.nr * Lnr;
      var muMd = WL.md * Lmd;
      var muTp = WL.tp * Ltp;
      /* 外化层的反向 input：只取两个慢变量，不改拍长、不引入周期。
         moodBias 是"心境慢慢改变体质"的偏移量（±0.055 量级），
         noiseK 是负向长期驻留时对噪声需求的抬高倍数（≥1）。 */
      var mfb = moodHook ? moodHook.bias() : null;
      var muMood = (mfb && typeof mfb.muBias === 'number' && isFinite(mfb.muBias)) ? mfb.muBias : 0;
      var moodNoiseK = (mfb && typeof mfb.noiseK === 'number' && isFinite(mfb.noiseK) && mfb.noiseK > 0)
        ? mfb.noiseK : 1;
      var mu = muBase + muPot + muIBias + muTr + muNr + muMd + muTp + muMood;

      /* ④ 心搏：LIF 发放。注意 —— 这里没有 world，外部进不来 */
      var gate = beat.step(dt, {
        mu: mu, noiseGain: so.noiseGain * moodNoiseK, thetaBias: so.thetaBias, age: age
      });
      var b = beat.state();

      /* ⑤ 内核 → 外壳（output 方向）
            本次发放耗散的电容能量全部注入 absorbed，抬温、推电位、推潮汐。
            这一行就是"output 真的接通"的证据，也是能量守恒的对账点。 */
      if (ports.output === 'live') {
        /* supply 由 C 给：这一项就是"外面那层劲真的托着壳" */
        shell.step(dt, { energy: b.drainE, fired: b.fired, supply: co.supply });
      }
      sh = shell.state();

      /* ⑥ 呼吸：四层内源自发源 → 四层低通 → 加权基调
            ★ 传的是外壳的 noise / pot，不是世界输入：
              noise 决定四层多躁，pot 决定四层公共慢偏置。
              外部 INPUT 端口开路时 world.stir/near 恒为 0，
              四层不再碰它们，于是"开路 = 漏干"这条故障路径被彻底切断。
              visits 取内核自己的计数（不取 world.visits），
              这样 tp 也不会被端口那边的扰动带偏。 */
      var out = breath.step(dt, {
        idle: idle,
        now: now,
        visits: visits
      }, {
        drift: drift,
        gate: gate,
        cell: cell,
        cap: b.cap,
        noise: sh.noise,
        pot: sh.pot
      });

      tone = out.tone;
      glow = C.OUT.GLOW_MIN + C.OUT.GLOW_RANGE * tone;

      /* ⑥′ 四层这一帧的真实 RC 输出存下来，供下一帧的 mu 使用
            （闭环：本拍发放的余波已经进了 tr，下一拍就靠它把 mu 抬起来） */
      prevLayers.tr = out.layers.tr;
      prevLayers.nr = out.layers.nr;
      prevLayers.md = out.layers.md;
      prevLayers.tp = out.layers.tp;

      /* ⑥″ 外圈（C）收这一帧的账
            它的两个 input 都在这里：
              ① 外面那一下刺激（world.stim / stir）
              ② B 回吐出来的状态 —— B 的 output 就是 C 的 input，不多接一根线
            A 的耗散经 B 转述着进来（drainE / fired），同样不是第二条通道。
            ★ 放在本帧 shell.step 之后：C 读到的一定是刚刚真实发生过的 B。 */
      var stimAmp = 0;
      if (typeof world.stim === 'number' && isFinite(world.stim)) stimAmp = world.stim;
      else if (typeof world.stir === 'number' && isFinite(world.stir)) stimAmp = world.stir;
      energy.step(dt, {
        fromB: {
          pot: sh.pot, temp: sh.temp, noise: sh.noise, tidal: sh.tidal,
          mediumX: (sh.medium && typeof sh.medium.x === 'number') ? sh.medium.x : 0
        },
        fromA: { drainE: b.drainE, fired: b.fired, bpm: b.bpm },
        stim: stimAmp
      });

      /* ⑦ 寿命：放电边沿改由 LIF 的 fired 直接判定（不再看 phase 跃变） */
      var drainEdge = !!b.fired;
      var life = warming ? lifeInfo : lifeStep(dt, {
        cell: cell,
        cap: b.cap,
        toneSlow: out.layers.md,
        drainEdge: drainEdge
      });

      /* ═══ 观测点：这一刻的全部真相 ═══ */
      var sample = {
        t: age,
        n: ++tickCount,
        tone: tone,
        glow: glow,
        cell: cell,
        cap: b.cap,
        gate: b.gate,
        phase: b.phase,
        beats: b.beats,
        bpm: b.bpm,
        drift: drift,
        idle: idle,
        visits: vv,
        life: life,

        /* ── 第一层外壳（Vessel）：内核往外看的那一层 ── */
        shell: {
          pot: sh.pot,
          temp: sh.temp,
          noise: sh.noise,
          absorbed: sh.absorbed,
          tidal: sh.tidal,
          /* 间隙介质：膜以内、芯以外那一滩水 */
          medium: sh.medium || null
        },
        /* ── 第三层总能（C）：包住 A+B 的那一整块劲 ──
              e / density 是"还剩多少、有多密"，
              phase / duty 是"这一刻在干活还是在修"，
              supply / gain 是"它给了 B 什么"。 */
        energy: energy.state(),

        /* ── 心搏的物理状态（不再是"储能水位"，是膜电位）── */
        beat: {
          v: b.v,
          thresh: b.thresh,
          refractory: b.refractory,
          interval: b.interval,
          hrv: b.hrv,
          beats: b.beats
        },
        /* ── 端口：input 默认开路，output 常通 ── */
        ports: { input: ports.input, output: ports.output },

        layers: {
          tr: out.layers.tr, nr: out.layers.nr,
          md: out.layers.md, tp: out.layers.tp,
          cTr: out.layers.cTr, cNr: out.layers.cNr,
          cMd: out.layers.cMd, cTp: out.layers.cTp,
          cCap: out.layers.cCap
        },

        /* ── mu 分解：四层到底有没有进节拍，看这里就够了 ──
           每一项就是 mu 里那一条线，加起来即是 mu（容差仅浮点）。 */
        mu: {
          total: mu,
          base: muBase,
          pot: muPot,
          iBias: muIBias,
          tr: muTr,
          nr: muNr,
          md: muMd,
          tp: muTp,
          layers: muTr + muNr + muMd + muTp,
          mood: muMood
        },

        /* ── 随机源身份：这颗心这一次用的是什么种子 ── */
        seed: { value: seedUsed, fixed: seedFixed }
      };

      lastSample = sample;
      lastTickMs = clock();
      /* 外化层读这一帧的真实字段（放在 lastSample 之后：
         它读到的一定是本帧已经算完的数，不会拿到半帧）。 */
      if (moodHook) {
        try { moodHook.step(dt, sample); } catch (e) { /* 外化层故障不得拖垮内核 */ }
      }
      if (!warming) probe.emit(sample);
      return sample;
    }

    /* ═══ 没有感知输入时的世界 ═══ */
    function quietWorld(nowMs) {
      return {
        stir: 0,
        near: 0,
        idle: true,
        now: new Date(nowMs),
        visits: visits
      };
    }

    /* ═══ 自走一步 ═══
       ★ 端口在这里生效：input 开路（默认）时根本不读 sensors，
         连"读"这个动作都不发生——不是读了再丢掉。 */
    function step(dt) {
      var nowMs = clock();
      var w;
      if (ports.input === 'closed' && sensors && typeof sensors.read === 'function') {
        try { w = sensors.read(nowMs) || {}; }
        catch (e) { w = quietWorld(nowMs); }
      } else {
        w = quietWorld(nowMs);
      }
      if (typeof w.visits !== 'number') w.visits = visits;
      if (!(w.now instanceof Date)) w.now = new Date(nowMs);
      return tick((typeof dt === 'number' && dt > 0) ? dt : (1 / C.OUT.FPS), w);
    }

    /* ---- 快照：给 memory.save 用 ---- */
    function snapshot() {
      var bs = beat.state();
      var br = breath.state();
      var sh = shell.state();
      return {
        tr: br.tr, nr: br.nr, md: br.md, tp: br.tp,
        cell: meta.get(), cap: bs.cap, capUp: bs.capUp, age: age,
        debt: lifeDebt,
        /* ── 新增：外壳与心搏的物理状态（下辈子要接着算）── */
        shell: {
          absorbed: sh.absorbed,
          temp: sh.temp,
          pot: sh.pot,
          tidal: sh.tidal
        },
        beat: {
          v: bs.v,
          refr: bs.refractory,
          energy: bs.energy        /* 内核侧累计耗散，用来和 absorbed 对账 */
        },
        /* ── 第三层：心境偏置（下辈子要接着带的脾气）──
             只存偏置量本身，不存 forced：醒过来就继续自然积分。 */
        moodBias: (moodHook && typeof moodHook.bias === 'function')
          ? (function () {
              var mb = moodHook.bias();
              return (mb && typeof mb.moodBias === 'number' && isFinite(mb.moodBias)) ? mb.moodBias : null;
            })()
          : null,
        /* ── 外圈（C）：水位、相态、标尺、疲劳（下辈子接着算）──
             不存 supply / gain：醒来重新平滑到正确档位，
             免得上一世的余温直接灌进 B。 */
        energy: energy.snapshot()
      };
    }

    function state() { return lastSample; }

    /* ═══ 记忆 ═══ */
    function persist() {
      return MEM.save(store, snapshot(), visits, clock());
    }

    function restore() {
      var got = MEM.load(store, clock());
      if (!got.state) return null;
      var r = MEM.revive(got.state, got.ageMs);
      if (r && typeof breath.revive === 'function') breath.revive(r);
      if (r) {
        if (typeof beat.revive === 'function') beat.revive(r.beat || {});
        if (typeof shell.revive === 'function') shell.revive(r.shell || {});
        if (typeof energy.revive === 'function') energy.revive(r.energy || {});
        age = r.age;
        if (typeof r.debt === 'number' && isFinite(r.debt)) lifeDebt = r.debt;
        /* 带脾气回来：只给起点，不钉住，醒过来继续自然积分 */
        if (moodHook && typeof r.moodBias === 'number'
          && typeof moodHook.reviveBias === 'function') {
          try { moodHook.reviveBias(r.moodBias); } catch (e) { /* 外化层故障不拖垮内核 */ }
        }
      }
      return r;
    }

    function markVisit() {
      visits = MEM.tickVisit(store) || visits;
      return visits;
    }

    /* ═══ 出生预热 ═══
       新生的心不该一睁眼就是"最虚弱"的样子。
       长度不到一拍，所以出生时心跳计数仍是 0。
       已有上一世的心不做这件事。 */
    if (!recovered) {
      warming = true;
      var preAge = age, preTicks = tickCount, preNow = clock();
      for (var w = 0; w < C.MEM.WARM_STEPS; w++) {
        tick(1 / C.OUT.FPS, {
          stir: 0, near: 0, idle: true,
          now: new Date(preNow), visits: visits
        });
      }
      age = preAge;
      tickCount = preTicks;
      drainMarks.length = 0;
      warming = false;
      /* 娘胎里的心跳计数与间隔归零，但膜电位与能量账本原样留下 */
      var bs0 = beat.state();
      beat.revive({ v: bs0.v, refr: bs0.refractory, energy: bs0.energy });
    }

    function onSample(fn) { return probe.subscribe(fn); }

    return {
      tick: tick,
      step: step,
      state: state,
      snapshot: snapshot,
      persist: persist,
      restore: restore,
      markVisit: markVisit,
      probe: probe,
      onSample: onSample,

      /* ═══ 第三层：外化表现（没接上时为 null）═══ */
      mood: function () { return moodHook; },

      /* ═══ 端口控制（显式，默认开路）═══ */
      ports: function () { return { input: ports.input, output: ports.output }; },
      setPort: function (name, value) {
        if (name === 'input') {
          ports.input = (value === 'closed') ? 'closed' : 'open';
          return ports.input;
        }
        /* output 是硬线：内核耗散必须往外走，不允许断开 */
        return ports.output;
      },

      /* ═══ 能量账本：内核累计耗散 vs 外壳累计吸收 ═══ */
      energyLedger: function () {
        var r = shell.conservation(beat.state().energy);
        r.ports = { input: ports.input, output: ports.output };
        return r;
      },
      shellState: function () { return shell.state(); },
      shellOuts: function () { return shell.outs(); },

      /* ═══ 间隙介质（膜以内、芯以外那一滩水）═══
         外部扰动只走这里：推一下水面就走，不碰内核任何参数，
         也不告诉内核"刚才那一下叫一秒"。 */
      /* 外面那一下：先推 B 里的水（原来的行为不变），
         同时也让 C 知道"被碰了"——C 不看秒，只记住被碰过、然后慢慢忘。 */
      stirSurface: function (amp) {
        try { energy.perturb(amp); } catch (e) {}
        return shell.perturb(amp);
      },
      mediumState: function () { return shell.medium(); },
      beatState: function () { return beat.state(); },

      visits: function () { return visits; },
      age: function () { return age; },
      ticks: function () { return tickCount; },
      sinceLastTickMs: function () { return clock() - lastTickMs; },
      uptime: function () { return (clock() - startedAt) / 1000; }
    };
  }

  return { create: create };
});
