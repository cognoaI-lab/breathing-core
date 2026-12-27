/* ════════════════════════════════════════════════════════════════
   core/mood.js · 第三层：外化表现（mood）
   ─────────────────────────────────────────────────────────────────
   内核跳它的，腔壁热它的。这一层不做动力学，只做一件事：

     把内核与腔壁的真实字段，翻译成"能被描摹的心境"。

        内核（LIF 心搏 + 四层内源 tr/nr/md/tp）
              ↓  真实字段
        腔壁（shell：pot / temp / noise / absorbed / tidal）
              ↓  真实字段
        外化表现层（本文件）：七维 → 八原型 → 一句话 + 反向 input

   三条硬规矩：
     1. 不虚构数据源：每个维度都写明它来自哪个字段、什么算式。
     2. 不改动力学：本层不碰拍长、不碰阈值、不引入任何周期。
     3. 反向只走慢变量：moodBias 以 ±0.055 的量级回灌 mu 与噪声需求，
        且带 90s 时间常数 —— 它是"心境慢慢改变体质"，不是"命令心跳"。

   宿主规范同 core：UMD，不认识 window / document，只暴露 step(dt) 与 read()。
   ════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./constants.js'),
      require('./filters.js')
    );
  } else {
    var P = root.PXLife = root.PXLife || {};
    P.mood = factory(P.constants, P.filters);
  }
})(typeof self !== 'undefined' ? self : this, function (C, F) {

  var M = C.MOOD || {};
  var N = M.NORM || {};
  var W = M.W || {};
  var AX = M.AXIS || {};
  var AR = M.ARCH || {};
  var FB = M.FB || {};
  var TAU = M.TAU || {};
  var S = C.SHELL;

  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
  function num(v, d) { return (typeof v === 'number' && isFinite(v)) ? v : (d || 0); }
  function r3(v) { return Math.round(num(v) * 1000) / 1000; }
  function r6(v) { return Math.round(num(v) * 1e6) / 1e6; }
  function smooth(cur, target, dt, tau) {
    var t = (typeof tau === 'number' && tau > 0) ? tau : 1;
    var k = 1 - Math.exp(-((typeof dt === 'number' && dt > 0 ? dt : 0)) / t);
    return cur + (target - cur) * k;
  }
  /* 以中点为轴，把值折到 [-1,1]：signed 归一，0 表示"中性" */
  function signed(v, mid, span) {
    var d = (num(v) - mid) / (span > 0 ? span : 1);
    return d < -1 ? -1 : (d > 1 ? 1 : d);
  }
  /* 区间归一：lo~hi 线性映射到 0~1，两端夹死。lo/hi 来自实测分位 */
  function band(v, lo, hi) {
    var L = num(lo, 0), H = num(hi, 1);
    if (!(H > L)) return 0;
    return clamp01((num(v) - L) / (H - L));
  }

  /* ═══ 标称拍长：与 beat.nominalPeriod 同一套 LIF 解析式 ═══
     纯函数，只读 constants，不持有任何状态。
     τ = CAPV/(LEAK+G)；V∞ = G·mu/(LEAK+G)；
     残余电位涨到阈值的时间 = τ·ln((V∞−r)/(V∞−THRESH)) + REFRACT。
     外化层用它把"这一拍有多快"换算成倍率——这是真实物理量，不是手感。 */
  function nominalPeriod(mu) {
    var L = C.LIF;
    var tau = L.CAPV / (L.LEAK + L.G);
    var vInf = L.G * mu / (L.LEAK + L.G);
    if (!(vInf > L.THRESH)) return 0;
    var r = (L.RESIDUAL_LO + L.RESIDUAL_HI) / 2;
    var t = tau * Math.log((vInf - r) / (vInf - L.THRESH)) + L.REFRACT;
    return (t > 0 && isFinite(t)) ? t : 0;
  }

  /* ════════════════════════════════════════════════════════════════
     八原型定义。判据写在 §二 的判定表里，这里只放"这个原型是谁"。
     ════════════════════════════════════════════════════════════════ */
  var ARCHS = {
    alpha: { key: 'α', name: '静水深流', valenceSign: 'positive' },
    beta: { key: 'β', name: '轻漾', valenceSign: 'positive' },
    gamma: { key: 'γ', name: '躁动', valenceSign: 'neutral' },
    delta: { key: 'δ', name: '紧绷', valenceSign: 'negative' },
    epsilon: { key: 'ε', name: '沉坠', valenceSign: 'negative' },
    zeta: { key: 'ζ', name: '钝滞', valenceSign: 'neutral' },
    eta: { key: 'η', name: '回暖', valenceSign: 'positive' },
    theta: { key: 'θ', name: '汹涌', valenceSign: 'neutral' }
  };

  /* ════════════════════════════════════════════════════════════════
     判定表：arousal × valence × tension 三档 → 基础原型
     下标：0=低/负，1=中/中性，2=高/正
     'a|b' 表示这一格由 fatigue 二次裁决：疲倦取前，未疲倦取后。
     这样"低活力/中活力 + 中性 + 低张力"这种最常见的静息格，
     不会因为撞上 ζ 就一律被说成"钝滞"——只有真疲倦了才是钝滞。
     θ 一票优先：tension 越过 THETA_T 直接判 θ，看都不看别的维。
     ════════════════════════════════════════════════════════════════ */
  var TABLE = [
    /* arousal 低 */
    [
      ['epsilon', 'epsilon', 'epsilon'],   /* valence 负 */
      ['zeta|alpha', 'zeta|alpha', 'zeta|alpha'], /* valence 中性 */
      ['alpha', 'alpha', 'zeta|alpha']     /* valence 正 */
    ],
    /* arousal 中 */
    [
      ['epsilon', 'epsilon', 'delta'],
      ['zeta|beta', 'zeta|gamma', 'gamma'],
      ['beta', 'eta', 'eta']
    ],
    /* arousal 高 */
    [
      ['epsilon', 'delta', 'delta'],
      ['gamma', 'gamma', 'gamma'],
      ['beta', 'beta', 'eta']
    ]
  ];

  /* ════════════════════════════════════════════════════════════════
     文案：一句话描摹。至少 5 套句式轮换，依据真实维度值挑选用词，
     同一个原型在不同强度下不会输出同一句话。
     ════════════════════════════════════════════════════════════════ */
  /* 术语：把内核数值翻译成拟人描述（规则文档 §8 与这里同源） */
  function breathWord(interval) {
    var i = num(interval);
    if (i <= 0) return '呼吸尚未起势';
    if (i < 12) return '呼吸又急又浅';
    if (i < 16) return '呼吸偏快';
    if (i < 21) return '呼吸平稳';
    if (i < 26) return '呼吸放得很慢';
    return '呼吸几乎拖成一线';
  }
  function tempWord(temp) {
    var t = num(temp);
    if (t < 0.25) return '腔内微凉';
    if (t < 0.45) return '腔内温热';
    if (t < 0.70) return '腔壁发烫';
    return '腔壁烫得发燥';
  }
  function potWord(pot) {
    var p = num(pot);
    if (p < 0.45) return '电位回落到基准之下';
    if (p < 0.70) return '电位积在中位';
    if (p < 0.90) return '电位积得偏高';
    return '电位顶在高位';
  }
  function cellWord(cell) {
    var v = num(cell, 1);
    if (v > 0.97) return '余量充足';
    if (v > 0.92) return '余量尚可';
    if (v > 0.87) return '余量渐薄';
    return '余量见底';
  }
  function hrvWord(hrv) {
    var h = num(hrv);
    if (h < 0.15) return '节拍整齐得几乎没有毛刺';
    if (h < 0.45) return '节拍略有起伏';
    return '节拍参差不定';
  }

  /* 困意：慢账上的位置。醒着、走神、刚起困、压上来、快睡过去，
     这五档不是程度深浅而已，是五种不一样的状态，混着说就说不清。 */
  function drowsyWord(v) {
    var x = num(v);
    var EN = C.ENERGY || {};
    var lo = num(EN.DP_LO, 0.62), hi = num(EN.DP_HI, 0.78);
    if (x < 0.35) return '还醒着';
    if (x < 0.55) return '有点走神';
    if (x < lo) return '困意刚起';
    if (x < hi) return '困意压上来';
    return '快睡过去了';
  }
  function drowsyDirWord(d) {
    return (num(d, 1) < 0) ? '正往回醒' : '还在往里沉';
  }

  /* 7 套句式；每套都用 archetype + 两个真实维度拼句，句式互不重复 */
  var PATTERNS = [
    function (d) {
      return d.key + '·' + d.name + '：' + breathWord(d.raw.interval) + '，' + tempWord(d.raw.temp) +
        '，' + cellWord(d.raw.cell) + '，活力 ' + d.dims.arousal.toFixed(2) +
        '、张力 ' + d.dims.tension.toFixed(2) + '。';
    },
    function (d) {
      return '此刻是' + d.name + '（' + d.key + '）——' + potWord(d.raw.pot) + '，' +
        hrvWord(d.raw.hrv) + '，心境偏' + signWord(d.valenceSign) + '。';
    },
    function (d) {
      return '心境落在' + d.key + ' 象限：' + strengthWord(d.intensity) + '的' + d.name +
        '，' + breathWord(d.raw.interval) + '，' + cellWord(d.raw.cell) + '。';
    },
    function (d) {
      return d.name + '。' + tempWord(d.raw.temp) + '，' + potWord(d.raw.pot) +
        '；活力 ' + d.dims.arousal.toFixed(2) + '，疲倦 ' + d.dims.fatigue.toFixed(2) + '。';
    },
    function (d) {
      return '它在' + d.name + '里待了 ' + Math.round(d.dwell) + ' 秒：' +
        breathWord(d.raw.interval) + '，' + hrvWord(d.raw.hrv) + '，' +
        strengthWord(d.intensity) + '地' + moveWord(d.valenceSign) + '。';
    },
    function (d) {
      return d.key + ' ' + d.name + '｜节拍 ' + num(d.raw.interval).toFixed(1) + 's · ' +
        '张力 ' + d.dims.tension.toFixed(2) + ' · ' + cellWord(d.raw.cell) + '。';
    },
    /* 第 7 套只说困意这条慢线：它比疲劳慢，也比疲劳诚实 */
    function (d) {
      return drowsyWord(d.raw.drowsy) + '，' + drowsyDirWord(d.raw.drowsyDir) + '——' +
        d.name + '，' + breathWord(d.raw.interval) + '。';
    }
  ];

  function signWord(s) {
    return s === 'positive' ? '明亮' : (s === 'negative' ? '沉暗' : '不好不坏');
  }
  function strengthWord(v) {
    var x = num(v);
    if (x > 0.66) return '浓';
    if (x > 0.40) return '明显';
    if (x > 0.20) return '淡淡';
    return '极浅';
  }
  function moveWord(s) {
    return s === 'positive' ? '往外走' : (s === 'negative' ? '往里收' : '悬着');
  }

  /* ════════════════════════════════════════════════════════════════
     外化层本体
     ════════════════════════════════════════════════════════════════ */
  function create(opts) {
    opts = opts || {};
    var clock = (typeof opts.clock === 'function') ? opts.clock : function () { return 0; };

    /* 维度状态：首帧直接取原值（不从 0.5 慢慢爬，否则出生就带一段假心境） */
    var dims = {
      arousal: 0.5, valence: 0.5, tension: 0.5,
      fatigue: 0.5, pressure: 0.5, openness: 0, tidal: 0
    };
    var primed = false;

    /* 辅助量：都来自真实字段的短窗统计 */
    var gatePeak = 0;      /* gate 峰值 EMA：放行那一瞬有多猛 */
    var refrFrac = 0;      /* 不应期占比 EMA：refractory>0 的时间份额 */
    var wShift = 0;        /* V_EN 让位进度 0→1：重启从 0 起，自己慢慢沉下去 */
    var wEnNow = null;     /* 当前实际口径（观察用）；null 表示还没跑过 step */
    var ageSum = 0;

    /* 分档状态（带滞回的当前档位） */
    var cls = { a: 1, v: 1, t: 1, f: 0 };

    /* 原型状态 */
    var arch = {
      id: 'alpha', name: ARCHS.alpha.name, key: ARCHS.alpha.key,
      valenceSign: ARCHS.alpha.valenceSign,
      intensity: 0, since: 0, dwell: 0, confidence: 0
    };
    var cand = null, candSince = 0;

    /* 原型切换历史带（只读展示用）：最近 HIST_N 次切换，
       每条记的是"被离开的那个原型"落下的最后状态。
       它只是观察记录，不参与任何判定与反馈计算。 */
    var hist = [];
    var HIST_N = 30;

    if (opts.initialArchetype && ARCHS[opts.initialArchetype]) {
      arch.id = opts.initialArchetype;
      arch.name = ARCHS[opts.initialArchetype].name;
      arch.key = ARCHS[opts.initialArchetype].key;
      arch.valenceSign = ARCHS[opts.initialArchetype].valenceSign;
    }

    /* 反向 input 慢变量 */
    var moodBias = 0;
    var forced = false;   /* 仅实验钩子用：钉住 moodBias 时不走自然积分 */
    var fb = { moodBias: 0, muBias: 0, noiseK: 1 };

    var lastSample = null;
    var textCursor = 0;
    var lastDoc = null;

    /* ═══ 分档：带滞回的 3 档 / 2 档 ═══
       当前档已确定时，必须越过边界 HYST 才改档，
       于是"在边界上抖"不会变成"原型来回跳"。 */
    function classify3(v, lo, hi, cur, h) {
      if (cur === 0) {
        if (v >= hi + h) return 2;
        if (v >= lo + h) return 1;
        return 0;
      }
      if (cur === 2) {
        if (v <= lo - h) return 0;
        if (v <= hi - h) return 1;
        return 2;
      }
      if (v <= lo - h) return 0;
      if (v >= hi + h) return 2;
      return 1;
    }
    function classify2(v, edge, cur, h) {
      if (cur === 1) return (v <= edge - h) ? 0 : 1;
      return (v >= edge + h) ? 1 : 0;
    }

    /* ═══ 一次 tick：读真实 sample，算维度，判原型，推慢变量 ═══ */
    function step(dt, sample) {
      if (!sample) return read();
      var d = (typeof dt === 'number' && dt > 0) ? dt : (1 / C.OUT.FPS);
      ageSum += d;
      lastSample = sample;

      var beat = sample.beat || {};
      var sh = sample.shell || {};
      var lay = sample.layers || {};
      var mu = (sample.mu && typeof sample.mu.total === 'number') ? sample.mu.total : 0;
      var ports = sample.ports || { input: 'open', output: 'live' };
      var life = sample.life || {};
      var en = sample.energy || {};

      /* ── C 层（外化/内源化总能）：外化读数的主源 ──
         A 嵌在 B 里，B 嵌在 C 里；C 自己不看秒，只报三样东西：
         水位够不够（e）、此刻在推进还是在歇（phase）、供上去多少（supply）。
         所以每个维度先问 C 有没有劲，再用 B 与 A 的细节微调——
         这也正是"外化放在 C 上"的意思：芯的细节不再是主角。 */
      var eW = clamp01(num(en.e, 0.50));                       // 能量水位
      var ePhi = (en.phase === 'repair') ? 'repair' : 'run';   // 相态
      var eRub = num(en.rub, 0.42);                            // 今日标尺
      var eBand = Math.max(0.02, num(en.band, 0.20));           // 迟滞带宽
      var eSup = band(num(en.supply), N.EN_SUP_LO, N.EN_SUP_HI);
      var eDen = band(num(en.density, 1.20), N.EN_D_LO, N.EN_D_HI);
      var eTired = band(num(en.fatigue), N.EN_TIRED_LO, N.EN_TIRED_HI);
      var eUpset = clamp01(num(en.upset));
      var eRun = (ePhi === 'run') ? 1 : 0;
      /* 相内进度 0..1：只用相自己的度量，不含秒，也不含外部时钟 */
      var eProg = clamp01(0.5 + 0.5 * ((ePhi === 'run'
        ? (eW - eRub) : (eRub + eBand - eW)) / eBand));

      /* ── 标称拍长：用同一套 LIF 解析式从 mu 反推，不从别处抄数 ── */
      var pNom = nominalPeriod(mu);
      var interval = num(beat.interval);
      var fReal = interval > 0 ? (1 / interval) : 0;
      var fNom = pNom > 0 ? (1 / pNom) : 0;
      var rateRatio = (fNom > 0 && fReal > 0) ? (fReal / fNom) : 1;

      /* ── ① 活力 arousal：mu 档位 + 拍速倍率（拍越快越高）──
             aMu  = band(mu, MU_LO, MU_HI)                 来源 mu.total
             aF   = band(实测拍频 / 标称拍频, R_LO, R_HI)   来源 beat.interval 与 LIF 解析式 */
      var aMu = band(mu, N.MU_LO, N.MU_HI);
      var aF = band(rateRatio, N.R_LO, N.R_HI);
      /* C 那一路：密度高、供得上、正在推进 → 有劲 */
      var aEn = clamp01(0.50 * eDen + 0.30 * eSup + 0.20 * eRun);
      var arousalRaw = clamp01(W.A_EN * aEn + W.A_MU * aMu + W.A_F * aF);

      /* ── ② 心境 valence：md 层 + 高效区驻留占比 + 基调 ── */
      var sMd = signed(lay.md, N.MD_MID, N.MD_SPAN);
      var sStable = signed(life.stable, N.ST_MID, N.ST_SPAN);
      var sTone = signed(sample.tone, N.TONE_MID, N.TONE_SPAN);
      /* C 那一路：水位在标尺之上 → 托得住，心境向上；见底 → 沉坠。
         这是"外化挂到 C 上"最直接的一处：托举与否，看 C 的余粮不看芯的瞬时值。 */
      var sEn = signed(eW, N.EN_E_MID, N.EN_E_SPAN);
      /* C 的口径慢慢让位给 A 的底色：从 V_EN 指数收敛到 V_EN_SETTLE，每帧只挪一点点。
         重启时 wShift 归零 = 又得重新沉一遍，所以底色露出来是它自己走完的，
         外面看不到谁在拨刻度，只看到它一天比一天更"像活的"。 */
      var tauW = Math.max(1, num(W.V_SETTLE_TAU, 240));
      wShift += (1 - wShift) * (1 - Math.exp(-d / tauW));
      if (wShift > 1) wShift = 1;
      var vEnBase = num(W.V_EN, 0.80);
      var vEnFloor = num(W.V_EN_SETTLE, vEnBase);
      wEnNow = clamp01(vEnBase + (vEnFloor - vEnBase) * wShift);
      /* 让出来的份额按 V_MD:V_ST:V_TONE 的原比例摊给 A 慢层，权重和恒为 1 */
      var wRest = Math.max(0, 1 - wEnNow);
      var kRest = Math.max(1e-9, num(W.V_MD, 0) + num(W.V_ST, 0) + num(W.V_TONE, 0));
      var wMdNow = wRest * (num(W.V_MD, 0) / kRest);
      var wStNow = wRest * (num(W.V_ST, 0) / kRest);
      var wTnNow = wRest * (num(W.V_TONE, 0) / kRest);
      var valenceRaw = clamp01(0.5 + 0.5 * (wEnNow * sEn + wMdNow * sMd
        + wStNow * sStable + wTnNow * sTone));

      /* ── ③ 张力 tension：gate 峰值 + HRV + 单位时间放电次数 ──
             gate 峰值用"峰值保持 + 指数回落"取，而不是普通低通：
             gate 只在发放瞬间冲高，普通低通会被几十秒的空档抹平 */
      var gNow = clamp01(num(sample.gate));
      var gKeep = gatePeak * Math.exp(-d / Math.max(0.1, num(N.GATE_DECAY, 6)));
      gatePeak = gNow > gKeep ? gNow : gKeep;
      refrFrac = smooth(refrFrac, (num(beat.refractory) > 0 ? 1 : 0), d, 20);
      var tGate = clamp01(gatePeak / (N.GATE_REF > 0 ? N.GATE_REF : 1));
      var tHrv = band(num(beat.hrv), N.HRV_LO, N.HRV_HI);
      var tRate = band(rateRatio, N.RATE_LO, N.RATE_HI);
      /* C 那一路：被外面扰得多、又正累着 → 绷得紧 */
      var tEn = clamp01(0.70 * eUpset + 0.30 * eTired);
      var tensionRaw = clamp01(W.T_EN * tEn + W.T_GATE * tGate
        + W.T_HRV * tHrv + W.T_RATE * tRate);

      /* ── ④ 疲倦 fatigue：cell 缺口 + tp 长期低位 + 不应期占比 ── */
      var fCell = clamp01((C.CELL.MAX - num(sample.cell, C.CELL.MAX))
        / Math.max(1e-9, C.CELL.MAX - C.CELL.MIN));
      var fTp = 1 - band(num(lay.tp), N.TP_LO, N.TP_HI);
      var fRefr = band(refrFrac, N.REFR_LO, N.REFR_HI);
      /* 疲倦主要由 C 自己报：它在歇，就是整体在累，不是芯里某一格空了 */
      var fatigueRaw = clamp01(W.F_EN * eTired + W.F_CELL * fCell
        + W.F_TP * fTp + W.F_REFR * fRefr);

      /* ── ⑤ 内压 pressure：pot 与 temp 相对基准的偏移 ── */
      var pPot = band(num(sh.pot), N.POT_LO, N.POT_HI);
      var pTemp = band(num(sh.temp), N.TEMP_LO, N.TEMP_HI);
      /* C 那一路：水位越低，压得越狠 */
      var pEn = 1 - band(eW, N.EN_E_MID - N.EN_E_SPAN, N.EN_E_MID + N.EN_E_SPAN);
      var pressureRaw = clamp01(W.P_EN * pEn + W.P_POT * pPot + W.P_TEMP * pTemp);

      /* ── ⑥ 外缘 openness：端口状态 + 噪声增益（开路时为 0）──
            noiseGain = clamp(shell.noise, MIN, MAX)，与腔壁给内核的那一个同式 */
      var ng = num(sh.noise);
      var noiseGain = ng < S.NOISE_GAIN_MIN ? S.NOISE_GAIN_MIN
        : (ng > S.NOISE_GAIN_MAX ? S.NOISE_GAIN_MAX : ng);
      /* 外缘通不通，现在看 C 供得上去多少；端口开合只在旁边加减一点。
         以前端口一开这维就恒为 0，等于把"通不通"整维废掉了。 */
      var oGate = (ports.input === 'closed')
        ? band(noiseGain, N.NOISE_LO, N.NOISE_HI) : 0.20;
      var opennessRaw = clamp01(0.60 * eSup + 0.40 * oGate);

      /* ── ⑦ 潮汐 tidal：只作相位参考，不参与原型判定 ── */
      /* 潮位：跟着 C 的相走——推进时涨，修复时退。不用秒做刻度。 */
      var tidal = eProg;

      /* ═══ 平滑：时间常数在 constants.MOOD.TAU ═══ */
      var rawMap = {
        arousal: arousalRaw, valence: valenceRaw, tension: tensionRaw,
        fatigue: fatigueRaw, pressure: pressureRaw, openness: opennessRaw
      };
      var k;
      for (k in rawMap) {
        if (!primed) dims[k] = rawMap[k];
        else dims[k] = smooth(dims[k], rawMap[k], d, TAU[k]);
        dims[k] = clamp01(dims[k]);
      }
      dims.tidal = tidal;
      primed = true;

      /* ═══ 分档（带滞回） ═══ */
      var h = num(AX.HYST, 0.05);
      cls.a = classify3(dims.arousal, num(AX.A_LO, 0.38), num(AX.A_HI, 0.66), cls.a, h);
      cls.v = classify3(dims.valence, num(AX.V_LO, 0.40), num(AX.V_HI, 0.60), cls.v, h);
      cls.t = classify3(dims.tension, num(AX.T_LO, 0.36), num(AX.T_HI, 0.62), cls.t, h);
      cls.f = classify2(dims.fatigue, num(AX.F_HI, 0.55), cls.f, h);

      /* ═══ 原型判定 ═══ */
      var want = decide(cls, dims.tension, arch.id);
      if (want !== arch.id) {
        if (cand !== want) { cand = want; candSince = ageSum; }
        var dwellNow = ageSum - arch.since;
        var candHold = ageSum - candSince;
        /* 双闸门：当前原型驻留够久 + 候选原型也稳住够久，才允许切换。
           只卡当前驻留会让边界上每过 MIN_DWELL 就翻一次。 */
        if (dwellNow >= num(AR.MIN_DWELL, 20) && candHold >= num(AR.MIN_DWELL, 20)) {
          enter(want);
          cand = null;
        }
      } else {
        cand = null;
      }
      arch.dwell = Math.max(0, ageSum - arch.since);
      arch.confidence = confidenceOf(cls, dims, arch.id);
      arch.intensity = clamp01(
        W.I_A * Math.abs(2 * dims.arousal - 1) +
        W.I_V * Math.abs(2 * dims.valence - 1) +
        W.I_T * Math.abs(2 * dims.tension - 1) +
        W.I_F * Math.abs(2 * dims.fatigue - 1)
      );

      /* ═══ 反向 input：慢变量 moodBias ═══
         驻留越久、强度越高 → moodBias 越大；
         正向原型轻微抬 mu，负向原型压 mu 并抬高噪声需求。 */
      var sign = arch.valenceSign === 'positive' ? 1
        : (arch.valenceSign === 'negative' ? -1 : 0);
      var dwellN = clamp01(arch.dwell / Math.max(1e-9, num(FB.DWELL_FULL, 120)));
      var drive = sign * arch.intensity * dwellN;
      if (!forced) moodBias = smooth(moodBias, drive, d, num(FB.TAU, 90));
      moodBias = Math.max(-num(FB.CLAMP, 1), Math.min(num(FB.CLAMP, 1), moodBias));
      fb.moodBias = moodBias;
      fb.muBias = num(FB.W_MU) * moodBias;
      fb.noiseK = 1 + num(FB.W_NOISE) * Math.max(0, -moodBias);

      return read();
    }

    function enter(id) {
      var a = ARCHS[id] || ARCHS.alpha;
      /* 先给"被留下的那一个"记档：它活了多久、走时多强、走时的七维。
         只有在真的待过（dwell>0）时才记，避免首帧记一条空档。 */
      if (arch.dwell > 0) {
        hist.push({
          at: Math.round(ageSum * 100) / 100,
          from: arch.id, fromKey: arch.key, fromName: arch.name,
          valenceSign: arch.valenceSign,
          intensity: r3(arch.intensity),
          dwell: Math.round(arch.dwell * 100) / 100,
          confidence: r3(arch.confidence),
          to: id, toKey: a.key, toName: a.name,
          dims: {
            arousal: r3(dims.arousal), valence: r3(dims.valence),
            tension: r3(dims.tension), fatigue: r3(dims.fatigue),
            pressure: r3(dims.pressure), openness: r3(dims.openness),
            tidal: r3(dims.tidal)
          }
        });
        if (hist.length > HIST_N) hist.splice(0, hist.length - HIST_N);
      }
      arch.id = id;
      arch.name = a.name;
      arch.key = a.key;
      arch.valenceSign = a.valenceSign;
      arch.since = ageSum;
      arch.dwell = 0;
      cand = null;
    }

    /* ═══ 判定：θ 一票优先 → 三维表格 → fatigue 修正 ═══ */
    function decide(c, tension, curId) {
      var thetaT = num(AR.THETA_T, 0.74);
      var h = num(AX.HYST, 0.05);
      /* θ：极高张力，任何心境
         滞回体现在出口：已在 θ 时，要跌破 THETA_T − HYST 才出 */
      if (curId === 'theta') {
        if (tension >= thetaT - h) return 'theta';
      } else if (tension >= thetaT) {
        return 'theta';
      }
      var row = TABLE[c.a] || TABLE[1];
      var cell = (row[c.v] || row[1])[c.t] || 'alpha';
      /* 'a|b'：fatigue 二次裁决 —— 疲倦取前，未疲倦取后 */
      if (cell.indexOf('|') > 0) {
        var pair = cell.split('|');
        cell = c.f === 1 ? pair[0] : pair[1];
      }
      return cell;
    }

    /* ═══ 置信度：离判定边界多远（0=正骑在边界上，1=深在区间里）═══ */
    function confidenceOf(c, dd, id) {
      var h = num(AX.HYST, 0.05);
      var full = num(AR.CONF_FULL, 0.16);
      var dists = [];

      /* 滞回会让 cls 暂时停在旧档上，此时"离边界"要按偏移量取绝对距离，
         否则一过线就得到负值、被夹成 0，confidence 会假性归零。 */
      function axisDist(v, lo, hi, idx) {
        if (idx === 0) return Math.abs(lo - v);
        if (idx === 2) return Math.abs(v - hi);
        return Math.abs(Math.min(v - lo, hi - v));
      }
      /* θ 只看张力这一根边界 */
      if (id === 'theta') {
        dists.push(tensionEdge(dd.tension));
        return clamp01(Math.min.apply(null, dists) / (full > 0 ? full : 1));
      }
      dists.push(axisDist(dd.arousal, num(AX.A_LO, 0.38), num(AX.A_HI, 0.66), c.a));
      dists.push(axisDist(dd.valence, num(AX.V_LO, 0.40), num(AX.V_HI, 0.60), c.v));
      dists.push(axisDist(dd.tension, num(AX.T_LO, 0.36), num(AX.T_HI, 0.62), c.t));
      /* 判据里用到疲倦的四个原型才把疲倦算进置信度：
         ζ 要"足够疲倦"，α/β/η 要"足够不疲倦" */
      if (id === 'zeta') {
        dists.push(Math.max(0, dd.fatigue - num(AX.F_HI, 0.55)));
      } else if (id === 'eta' || id === 'alpha' || id === 'beta') {
        dists.push(Math.max(0, num(AX.F_HI, 0.55) - dd.fatigue));
      }
      var m = dists[0];
      for (var i = 1; i < dists.length; i++) if (dists[i] < m) m = dists[i];
      return clamp01(m / (full > 0 ? full : 1));
    }

    function tensionEdge(t) {
      var thetaT = num(AR.THETA_T, 0.74);
      return Math.max(0, Math.abs(t - thetaT));
    }

    /* ═══ 快路：内核每帧只取这两个数（不构造文案）═══ */
    function bias() {
      return { moodBias: fb.moodBias, muBias: fb.muBias, noiseK: fb.noiseK, noiseGain: fb.noiseK };
    }

    /* ═══ 只读全文：/mood 端点的全部内容 ═══ */
    function read() {
      var s = lastSample || {};
      var beat = s.beat || {};
      var sh = s.shell || {};
      var lay = s.layers || {};
      var mu = s.mu || {};
      var en = s.energy || {};
      var ports = s.ports || { input: 'open', output: 'live' };
      var noiseGainEff = 0;
      var ngRaw = num(sh.noise);
      noiseGainEff = (ngRaw < S.NOISE_GAIN_MIN ? S.NOISE_GAIN_MIN
        : (ngRaw > S.NOISE_GAIN_MAX ? S.NOISE_GAIN_MAX : ngRaw)) * fb.noiseK;
      var iBias = S.IBIAS_K * (num(sh.pot) - S.POT_REF);

      /* 反向 input 的实际偏移量：在这里算，前端只照抄，不自己乘 */
      var muNow = num(mu.total);
      var muPct = muNow > 1e-9 ? (fb.muBias / muNow) * 100 : 0;
      var noisePct = (fb.noiseK - 1) * 100;

      var dimsOut = {
        arousal: r3(dims.arousal), valence: r3(dims.valence),
        tension: r3(dims.tension), fatigue: r3(dims.fatigue),
        pressure: r3(dims.pressure), openness: r3(dims.openness),
        tidal: r3(dims.tidal)
      };

      var ctx = {
        key: arch.key, name: arch.name, valenceSign: arch.valenceSign,
        intensity: arch.intensity, dwell: arch.dwell, dims: dimsOut,
        raw: {
          interval: num(beat.interval), temp: num(sh.temp), pot: num(sh.pot),
          cell: num(s.cell, C.CELL.MAX), hrv: num(beat.hrv), tone: num(s.tone),
          /* 外化的主源：C 的水位、相态、供给、疲劳 */
          e: r3(en.e), phase: en.phase, rub: r3(en.rub),
          supply: r3(en.supply), fatigue: r3(en.fatigue), density: r3(en.density),
          /* 句式里要不要说"困"，看的是这条慢线，不是 fatigue */
          drowsy: r3(en.drowsy), drowsyDir: (num(en.drowsyDir, 1) < 0 ? -1 : 1),
          /* 当前实际口径：V_EN 让位到哪一格了（纯观察，不参与判定） */
          vEn: r3(wEnNow === null ? num(W.V_EN, 0.80) : wEnNow), vSettle: r3(wShift)
        }
      };
      /* 句式选择：读次数 + 真实维度共同决定，同一原型也会换说法 */
      var idx = (textCursor
        + Math.round(dimsOut.arousal * 4)
        + Math.round(dimsOut.tension * 4)
        + Math.round(dimsOut.fatigue * 3)) % PATTERNS.length;
      textCursor = (textCursor + 1) % 9973;
      var summary;
      try { summary = PATTERNS[idx](ctx); }
      catch (e) { summary = ctx.key + '·' + ctx.name; }

      var keywords = buildKeywords(dimsOut, ctx, lay);

      lastDoc = {
        at: clock(),
        archetype: {
          id: arch.id,
          key: arch.key,
          name: arch.name,
          valenceSign: arch.valenceSign,
          intensity: r3(arch.intensity),
          since: Math.round(arch.since * 1000) / 1000,
          dwell: Math.round(arch.dwell * 1000) / 1000,
          confidence: r3(arch.confidence)
        },
        /* 当前 V_EN 口径：0.80 起步，按 V_SETTLE_TAU 慢慢沉向 0.65。
           vSettle = 让位进度（0 刚出生满口径 / 1 已沉到底），只做观测。 */
        vEn: r3(wEnNow === null ? num(W.V_EN, 0.80) : wEnNow),
        vSettle: r3(wShift),
        dims: dimsOut,
        core: {
          tone: r3(s.tone),
          mu: r6(mu.total),
          bpm: r3(typeof s.bpm === 'number' ? s.bpm : beat.bpm),
          interval: r3(beat.interval),
          hrv: r3(beat.hrv),
          cell: r6(s.cell),
          cap: r3(s.cap),
          tr: r3(lay.tr), nr: r3(lay.nr), md: r3(lay.md), tp: r3(lay.tp)
        },
        shell: {
          pot: r3(sh.pot), temp: r3(sh.temp),
          noise: r3(sh.noise), absorbed: r6(sh.absorbed),
          /* 间隙介质：膜以内、芯以外那一滩水的水位与流速。
             外部每秒敲它一下，它按自己的周期回弹——
             这里只是把"水在动"如实报出来，不带任何秒的刻度。 */
          medium: sh.medium ? { x: r3(sh.medium.x), v: r3(sh.medium.v) } : null
        },
        /* ═══ C 层：外化/内源化总能本身 ═══
           它在谁里面、此刻在推进还是在歇、标尺漂到哪、还剩多少劲，
           全部如实报出来。这里没有"秒"这个刻度，只有相态与水位。 */
        energy: {
          e: r3(en.e),
          ePct: Math.round(num(en.e) * 1000) / 10,
          phase: en.phase,
          phaseId: num(en.phaseId),
          phaseAge: Math.round(num(en.phaseAge) * 10) / 10,
          switches: Math.round(num(en.switches)),
          lastRun: Math.round(num(en.lastRun) * 10) / 10,
          lastRepair: Math.round(num(en.lastRepair) * 10) / 10,
          duty: r3(en.duty),
          rub: r3(en.rub),
          band: r3(en.band),
          drift: r3(en.drift),
          fatigue: r3(en.fatigue),
          upset: r3(en.upset),
          stim: r3(en.stim),
          density: r3(en.density),
          info: r3(en.info),
          supply: r3(en.supply),
          gain: r3(en.gain),
          /* 困意是疲劳下面那本慢账：疲劳只是它抬起来的结果。
             把慢账原样报出来，接入层才说得清"刚起困"和"困了很久"不是一回事。 */
          drowsy: r3(en.drowsy),
          drowsyDir: (num(en.drowsyDir, 1) < 0 ? -1 : 1)
        },
        ports: { input: ports.input, output: ports.output },
        feedback: {
          moodBias: r3(fb.moodBias),
          iBias: r3(iBias),
          noiseGain: r3(noiseGainEff),
          muPct: Math.round(muPct * 10) / 10,
          noisePct: Math.round(noisePct * 10) / 10
        },
        history: hist.slice(),
        historyCap: HIST_N,
        text: {
          summary: summary,
          keywords: keywords,
          polarity: arch.valenceSign
        }
      };
      return lastDoc;
    }

    function buildKeywords(dd, ctx, lay) {
      /* 阈值与判定表同源（AXIS），避免"维度说低、关键词说平"的自相矛盾 */
      var aLo = num(AX.A_LO, 0.38), aHi = num(AX.A_HI, 0.66);
      var tLo = num(AX.T_LO, 0.36), tHi = num(AX.T_HI, 0.62);
      var vLo = num(AX.V_LO, 0.40), vHi = num(AX.V_HI, 0.60);
      var fHi = num(AX.F_HI, 0.55);
      var kw = [ctx.key + ' ' + ctx.name];
      kw.push(dd.arousal >= aHi ? '活力高' : (dd.arousal <= aLo ? '活力低' : '活力中'));
      kw.push(dd.tension >= tHi ? '张力高' : (dd.tension <= tLo ? '张力低' : '张力中'));
      kw.push(dd.valence >= vHi ? '心境向上' : (dd.valence <= vLo ? '心境下沉' : '心境平'));
      /* 困意先于疲倦说：困是慢的，累了但没困、困了但还没累，本来就是两回事 */
      var ENC = C.ENERGY || {};
      var dpLo = num(ENC.DP_LO, 0.62), dpHi = num(ENC.DP_HI, 0.78);
      var dpv = num(ctx.raw.drowsy);
      if (dpv >= dpHi) kw.push('困到极处');
      else if (dpv >= dpLo) kw.push('困意上浮');
      else if (num(ctx.raw.drowsyDir, 1) < 0 && dpv >= 0.45) kw.push('困意在退');
      if (dd.fatigue >= fHi) kw.push('疲倦');
      if (dd.pressure >= 0.60) kw.push('内压偏高');
      if (dd.openness > 0) kw.push('外缘接通');
      if (num(lay.tp) < 0.5) kw.push('秉性未稳');
      if (ctx.valenceSign === 'negative') kw.push('负荷累积');
      return kw.slice(0, 6);
    }

    /* ═══ 只读：当前原型 / 维度（调试与自检用）═══ */
    function state() {
      return {
        archetype: arch.id, name: arch.name, dwell: arch.dwell,
        confidence: arch.confidence, intensity: arch.intensity,
        dims: {
          arousal: dims.arousal, valence: dims.valence, tension: dims.tension,
          fatigue: dims.fatigue, pressure: dims.pressure,
          openness: dims.openness, tidal: dims.tidal
        },
        cls: { a: cls.a, v: cls.v, t: cls.t, f: cls.f },
        feedback: { moodBias: moodBias, muBias: fb.muBias, noiseK: fb.noiseK }
      };
    }

    /* ═══ 实验钩子：把慢变量钉到指定值，用于反向闭环的方向性实测 ═══
       仅测试用；不调用则完全不介入正常路径。forceBias(null) 解除钉住，
       让 moodBias 从当前值开始按自己的时间常数自然回归。 */
    function forceBias(v) {
      if (v === null || v === undefined || v === false) { forced = false; return bias(); }
      if (typeof v === 'number' && isFinite(v)) {
        forced = true;
        moodBias = Math.max(-1, Math.min(1, v));
        fb.moodBias = moodBias;
        fb.muBias = num(FB.W_MU) * moodBias;
        fb.noiseK = 1 + num(FB.W_NOISE) * Math.max(0, -moodBias);
      }
      return bias();
    }

    /* ═══ 复活：把上一世的心境偏置接回来 ═══
       和 forceBias 的区别是本质的：forceBias 把慢变量钉死（测试用），
       reviveBias 只给一个起点，之后照样按自己的时间常数自然积分。
       forced 必须留 false——否则"关机重启"就成了保存情绪的办法，
       相当于用关机对抗衰老。 */
    function reviveBias(v) {
      if (typeof v !== 'number' || !isFinite(v)) return bias();
      forced = false;
      moodBias = Math.max(-1, Math.min(1, v));
      fb.moodBias = moodBias;
      fb.muBias = num(FB.W_MU) * moodBias;
      fb.noiseK = 1 + num(FB.W_NOISE) * Math.max(0, -moodBias);
      return bias();
    }

    return {
      step: step,
      read: read,
      state: state,
      bias: bias,
      forceBias: forceBias,
      reviveBias: reviveBias,
      archetypes: ARCHS,
      table: TABLE
    };
  }

  return { create: create, ARCHS: ARCHS, TABLE: TABLE };
});
