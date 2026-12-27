/* ════════════════════════════════════════════════════════════════
   observe/panel.js · 观测面板（渲染层）· 电路语义版
   ────────────────────────────────────────────────────────────────
   这一层只做一件事：把内核 sample 摆成一张**看得懂的电路图**。

   它只认识两样东西：canvas、probe。没有 write。

   ─── 这张图怎么读 ───────────────────────────────────────────────
   顶部 VCC 正极轨、底部 GND 负极轨，所有元件挂在两轨之间；
   节点画实心圆点（junction），导线一律直角；斜线只出现在
   两个地方：可变电阻的斜箭头、指针/摆轮的圆弧（都是符号本身）。

   左 → 右就是信号流：
     四层 RC 低通链（tr/nr/md/tp）→ 加权电阻 W.* → Σ 运放求和
     → 代谢可变电阻 ×cell → tone 节点 → LC 摆轮谐振
     → 比较器 → ÷N 分频 → OUTPUT
   下排是心搏储能：μ 源 → 膜电位电容 C + 漏电 R_LEAK → 阈值比较器
     → 发放（gate）冲量打摆轮，同时进 ÷N。

   右下角是一台示波器：CH1 = Σ 输出、CH2 = LC 节点、CH3 = shell.pot，
   红探头夹在节点上、黑探头夹在 GND 轨上，线是画出来的、不是悬空的。

   整块电路被第一层外壳（VESSEL）包住：腔壁用 temp 着色、pot 决定
   内部渐变偏移、noise 决定腔壁抖动（noise=0 抖动严格为 0）、
   tidal 是一圈绕腔壁推进的相位标记；两条跨壁管线
   IN（外壳→内核：iBias / noiseGain）与 OUT（内核→外壳：drainE / absorbed）。

   ─── 三条硬规矩 ─────────────────────────────────────────────────
   1. 值 → 形，只在 derived() 算一次；draw* 只许照着 vis 用。
   2. 画布上的每个数字都能追到 sample 的某个字段，标签里的字段名
      和右侧侧栏行**一模一样**。
   3. 没有内核字段支撑的东西，一律不画、不动。

   ─── 尺寸 ───────────────────────────────────────────────────────
   全部坐标写在 880×620 的逻辑画布上，整块等比缩放投到实际像素。
   ════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(typeof global !== 'undefined' ? global : root);
  } else {
    root.PXObserve = factory(root);
  }
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  var TAU = Math.PI * 2;
  var RAD = Math.PI / 180;
  var MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  var clamp = function (v, a, b) { return v < a ? a : (v > b ? b : v); };
  var lerp = function (a, b, t) { return a + (b - a) * t; };
  var num = function (v, dft) {
    return (typeof v === 'number' && isFinite(v)) ? v : (dft || 0);
  };

  /* 逻辑画布 */
  var LW = 880, LH = 620;

  /* ── core/ 常量镜像 ──
     只做三件事：单位换算、形状标定、缺省值兜底。
     画面上的**数值**一律来自 sample，不从这里取。 */
  var K = {
    /* 四层低通的时间常数（constants.js TAU） */
    TAU: { tr: 0.7, nr: 3.5, md: 16, tp: 55 },
    /* 四层加权（constants.js W） */
    W: { tr: 0.20, nr: 0.26, md: 0.38, tp: 0.16 },
    CAP_MOD: 0.10,
    CELL_MIN: 0.82,

    /* LIF（constants.js LIF） */
    MU_BASE: 1.55,
    W_POT: 0.90,
    W_IBIAS: 0.35,
    THRESH: 1.00,

    /* 摆轮：受迫振动（阻尼谐振子）
       ω0 = 3.93 rad/s → 自然周期 ≈ 1.60s
       ζ  = 0.12 → 无冲量时包络半衰 ≈ 1.5s，肉眼可见"自己停下来" */
    W0: 3.93,
    K_SPRING: 15.44,
    K_DAMP: 0.94,
    K_DRIVE: 1.90,

    /* 外壳（constants.js SHELL） */
    TEMP_ENV: 0.20,
    POT_REF: 0.50,
    IBIAS_K: 1.00,
    NOISE_GAIN_MIN: 0.35,
    NOISE_GAIN_MAX: 2.40,

    P_SPEED: 0.10,
    HALF_YEARS: 60
  };

  var COL = {
    cy: '#EE9A82', sky: '#7FC3BA', vio: '#B79EA8', am: '#E6C283',
    ink: '#E8ECF3', ink2: '#AEB6C6', dim: '#838B9C', faint: '#565E70',
    wire: 'rgba(255,255,255,0.20)', wireHot: '#EE9A82',
    hot: '#EE9A82', neg: '#7FC3BA'
  };

  var MAXC = {
    tr: K.W.tr, nr: K.W.nr, md: K.W.md, tp: K.W.tp,
    cap: K.CAP_MOD * 0.5
  };

  /* ══════════ 版面：电路骨架 ══════════
     一条 VCC 轨在上、一条 GND 轨在下，元件挂在中间。
     所有坐标为逻辑像素。 */
  var GEO = {
    ves: { x0: 22, y0: 16, x1: 628, y1: 600, t: 16, r: 18 },

    rail: { vcc: 96, gnd: 556, vx0: 62, vx1: 470, gx0: 62, gx1: 512 },

    /* 四层呼吸：四条竖着的 RC 链 */
    chx: [112, 176, 240, 304],
    chn: [188, 232, 276, 320],
    chg: 400,                 /* 链地母线 */

    /* 加权电阻（横置）body x 区间 */
    wres: { x0: 322, x1: 352 },

    /* Σ 运放 */
    sum: { x0: 360, y0: 176, x1: 420, apex: 254 },

    /* 代谢可变电阻 */
    cell: { x0: 436, x1: 466, y: 254 },

    /* tone 节点 */
    tone: { x: 480, y: 254 },

    /* LC 摆轮 */
    lc: { x: 506, lTop: 196, lBot: 244, node: 262, cTop: 282, cBot: 294, gnd: 556 },
    wheel: { x: 556, y: 262, r: 26 },

    /* 心搏储能（LIF 膜电位） */
    lif: {
      capX: 320, leakX: 360, node: 472, plate: 486, plate2: 498,
      src: { x: 320, y: 440, r: 8 },
      comp: { x0: 392, x1: 440, y0: 452, y1: 492, apex: 472 }
    },

    /* ÷N 分频计数器 */
    cnt: { x0: 460, y0: 430, x1: 538, y1: 490 },

    /* 示波器 */
    scope: { x0: 646, y0: 344, x1: 868, y1: 592 },

    /* 外化 EXPRESSION 板（第三层）：右侧上方空白处，与示波器上下相邻 */
    expr: { x0: 644, y0: 16, x1: 868, y1: 326 },

    /* 反向 input 回流线：外化板 → 内核 pulse（LIF 膜电位）
       走 y=310 与 y=384 两条空走廊，最后扎进膜电位节点。
       y=384 以下是留给读数标签的空白带（402/420 两行），不与 LIF 元件相撞；
       横穿段绕开 x=556 的 LC 地线，所有文字只落在 x 334-500 左半区。 */
    fbLine: {
      exit: { x: 644, y: 310 },
      corner1: { x: 606, y: 310 },
      corner2: { x: 606, y: 384 },
      corner3: { x: 334, y: 384 },
      goal: { x: 326, y: 436 }
    },

    /* 端口 */
    pin: { x: 30, y: 300 },
    pout: { x: 618, y: 200 },

    /* 跨壁管线 */
    pipeIn: { x: 150, yOut: 4, yIn: 66 },
    pipeOut: { x: 524, yIn: 490, yOut: 612 },

    /* shell.pot 采样点（贴在腔壁上） */
    potPad: { x: 620, y: 320 }
  };

  var INNER = {
    x0: GEO.ves.x0 + GEO.ves.t, y0: GEO.ves.y0 + GEO.ves.t,
    x1: GEO.ves.x1 - GEO.ves.t, y1: GEO.ves.y1 - GEO.ves.t
  };

  /* ══════════ 侧栏结构 ══════════
     每一行 = 一个字段。画布上的三段式标签用同一个字段名。 */
  var GROUPS = [
    {
      id: 'state', host: 'stateEl', title: 'state', rows: [
        { k: 'cap', label: 'cap', hint: '心搏储能电容电压（LIF 膜电位标度）← sample.cap；画布上就是 C 的两块极板，板距 = 6 + 18·cap' },
        { k: 'tone', label: 'tone', hint: 'Σ 运放输出 tone = clamp01(raw · cell)；画布上是 ×cell 之后的 tone 节点，也是示波器 CH1 的来源' },
        { k: 'bpm', label: 'bpm', hint: '每分钟拍数 = 60 / interval；由 LIF 涌现，不是定时器' },
        { k: 'phase', label: 'phase', hint: 'charge = 膜电位正在积（无不应期）；discharge = 刚发放完，处在不应期（此期间不响应）' },
        { k: 'glow', label: 'glow', hint: '发光量 = GLOW_MIN + RANGE·tone（pulse.js）→ 腔壁内侧亮度' },
        { k: 'drift', label: 'drift', hint: '漂移 drift（pulse.js driftStep）→ 加权电阻的温度噪底' },
        { k: 'idle', label: 'idle', hint: '是否处于安静世界（pulse.js quietWorld）→ 输入侧静默' },
        { k: 'age', label: 'age', hint: '这个内核活了多久（秒）→ 侧栏右下角与 footer' }
      ]
    },
    {
      id: 'beat', host: 'beatEl', title: 'beat · LIF', rows: [
        { k: 'v', label: 'v', hint: '膜电位 V ← beat.v：dV = (−LEAK·V + G·(mu−V) + sigma·dW)·dt / CAPV；画布上就是 C 的上极板对 GND 的电压' },
        { k: 'thresh', label: 'thresh', hint: '发放阈值 ← beat.thresh（= THRESH + thetaBias 带来的漂移）；比较器的参考电压就是它' },
        { k: 'refractory', label: 'refractory', hint: '不应期剩余秒数 ← beat.refractory：刚发放完这段时间里比较器被锁住' },
        { k: 'interval', label: 'interval', hint: '上一拍拍长 ← beat.interval；这一版没有拍长常量，它是涌现出来的' },
        { k: 'hrv', label: 'hrv', hint: '拍长标准差 ← beat.hrv：LIF 的拍长天生是分布，不是周期' },
        { k: 'beats', label: 'beats', hint: '累计发放次数 ← beat.beats；÷N 计数器上的数字就是它' }
      ]
    },
    {
      id: 'shell', host: 'shellEl', title: 'shell · vessel', rows: [
        { k: 'pot', label: 'pot', hint: '外壳电位 ← shell.pot：腔壁内部渐变的偏移方向由它决定（0.5 为中性）' },
        { k: 'temp', label: 'temp', hint: '外壳温度 ← shell.temp：腔壁的色调由它决定（0 冷青 → 1 热琥珀）' },
        { k: 'noise', label: 'noise', hint: '外壳噪声 ← shell.noise：腔壁上微小抖动的幅度由它决定；noise=0 时抖动严格为 0' },
        { k: 'absorbed', label: 'absorbed', hint: '累计吸收能量 ← shell.absorbed：内核 drainE 通过 OUT 管线流进外壳后堆在这里' },
        { k: 'tidal', label: 'tidal', hint: '潮汐相位 ← shell.tidal ∈ [0,1)：腔壁上那一圈缓慢推进的标记就是它' }
      ]
    },
    {
      id: 'mixer', host: 'mixerEl', title: 'mixer', rows: [
        { k: 'tr', label: 'tr', hint: '快呼吸层 tr ← layers.tr，时间常数 TAU.tr = 0.7s；画布上是第一条 RC 链的 C' },
        { k: 'nr', label: 'nr', hint: '近感层 nr ← layers.nr，时间常数 TAU.nr = 3.5s' },
        { k: 'md', label: 'md', hint: '心情层 md ← layers.md，时间常数 TAU.md = 16s' },
        { k: 'tp', label: 'tp', hint: '性情层 tp ← layers.tp，时间常数 TAU.tp = 55s' },
        { k: 'cTr', label: 'cTr', hint: '加权贡献 0.20·tr ← layers.cTr；画布上是那条链后面的加权电阻 W.tr' },
        { k: 'cNr', label: 'cNr', hint: '加权贡献 0.26·nr ← layers.cNr → W.nr' },
        { k: 'cMd', label: 'cMd', hint: '加权贡献 0.38·md ← layers.cMd → W.md' },
        { k: 'cTp', label: 'cTp', hint: '加权贡献 0.16·tp ← layers.cTp → W.tp' },
        { k: 'cell', label: 'cell', hint: '代谢倍率 ← sample.cell ∈ [CELL_MIN,1]；画布上是 ×cell 那只可变电阻，电阻长度随它伸长' },
        { k: 'gate', label: 'gate', hint: '发放余波 gate ← sample.gate（发放后指数衰减）：它给摆轮一次冲量，也给 ÷N 计数；电感匝数随它变' }
      ]
    },
    {
      id: 'life', host: 'lifeEl', title: 'life', rows: [
        { k: 'e', label: 'E', hint: '总电量 usedPct = 1 − E，E = exp(−ln2·debt/SEC_PER_YEAR/HALF_YEARS)（pulse.js lifeStep ← constants.js LIFE）→ 寿命条长度 = E（剩余），行内数字 = 已消耗 %。永远不为 100%' },
        { k: 'years', label: 'years', hint: '已活年数 ← life.years' },
        { k: 'mod', label: 'mod', hint: '当前代谢倍率 ← life.mod' },
        { k: 'expectYears', label: 'expect', hint: '预计续行 expectYears = HALF_YEARS/mod（pulse.js）→ 按当前倍率，耗掉一半电量要多少年' }
      ]
    },
    {
      /* 第三层外化的可读面：七维、原型、反向 input。
         全部读 core/mood.js read() 的同一份快照，前端不做任何换算。 */
      id: 'expression', host: 'exprEl', title: 'expression', rows: [
        { k: 'mIn', label: 'intens', hint: '外化强度 ← mood.archetype.intensity（平滑后的 0–1）；画布上是那张板右上角强度环的弧长' },
        { k: 'mDw', label: 'dwell', hint: '本原型已驻留秒数 ← mood.archetype.dwell = age − since；画布上是原型名旁那个计时' },
        { k: 'mCf', label: 'conf', hint: '判定置信度 ← mood.archetype.confidence；画布上在驻留时长下方' },
        { k: 'mar', label: 'arousal', hint: '唤醒 arousal ← mu + 拍速比 / hrv（core/mood.js）；画布上是七维第一根条' },
        { k: 'mva', label: 'valence', hint: '效价 valence ← 心情层 md + 稳定性 stable + tone' },
        { k: 'mte', label: 'tension', hint: '张力 tension ← 发放余波 gate + hrv + 拍速比；θ 汹涌 靠它一票优先' },
        { k: 'mfa', label: 'fatigue', hint: '疲倦 fatigue ← 代谢 cell + 性情层 tp + 不应期占比' },
        { k: 'mpr', label: 'pressure', hint: '压力 pressure ← 外壳 pot + temp' },
        { k: 'mop', label: 'openness', hint: '开放 openness ← 输入端口状态 + 外壳 noise；端口开路时落在 0 附近' },
        { k: 'mti', label: 'tidal', hint: '潮汐 tidal ← shell.tidal' },
        { k: 'mBias', label: 'moodB', hint: '外化偏置 moodBias = Σ 原型/维度权重（core/mood.js bias()）；画布上回流线的粗细与亮度就是它的绝对值' },
        { k: 'mMu', label: 'Δmu', hint: '实际 mu 偏移% ← feedback.muPct = moodBias·W_MU / mu；W_MU = 0.055（constants.js MOOD.FB）' },
        { k: 'mNg', label: 'Δnoise', hint: '实际 noiseGain 偏移% ← feedback.noisePct = W_NOISE·(−moodBias) ；W_NOISE = 0.28' }
      ]
    }
  ];

  /* 七维：面板条形与侧栏行共用同一份定义，键名必须一一对上 */
  var DIMROWS = [
    { k: 'mar', key: 'arousal', src: '← mu + 拍速比' },
    { k: 'mva', key: 'valence', src: '← md + stable' },
    { k: 'mte', key: 'tension', src: '← gate + hrv' },
    { k: 'mfa', key: 'fatigue', src: '← cell + tp' },
    { k: 'mpr', key: 'pressure', src: '← pot + temp' },
    { k: 'mop', key: 'openness', src: '← input + noise' },
    { k: 'mti', key: 'tidal', src: '← shell.tidal' }
  ];

  /* sparkline 的时间窗：60 秒真实时间（用面板自己的 tNow 打时间戳） */
  var SPARK_WIN = 60;

  /* 侧栏键 → mood.dims 字段名（条形与 spark 都按这张表取值） */
  var DIMKEY = {};
  for (var _di = 0; _di < DIMROWS.length; _di++) DIMKEY[DIMROWS[_di].k] = DIMROWS[_di].key;

  /* ══════════ 弧长管线 ══════════
     每条管线先变成一条折线 pts，再预计算累计弧长 cum。
     画与粒子用同一份 pts —— 所以粒子不可能抄近路。 */
  function buildPath(pts) {
    var cum = [0], i, dx, dy, L = 0;
    for (i = 1; i < pts.length; i++) {
      dx = pts[i].x - pts[i - 1].x;
      dy = pts[i].y - pts[i - 1].y;
      L += Math.sqrt(dx * dx + dy * dy);
      cum.push(L);
    }
    return { pts: pts, cum: cum, len: L };
  }

  function posAt(p, u) {
    var d = clamp(u, 0, 1) * p.len, i;
    for (i = 1; i < p.cum.length; i++) {
      if (p.cum[i] >= d) {
        var seg = p.cum[i] - p.cum[i - 1] || 1;
        var t = (d - p.cum[i - 1]) / seg;
        return {
          x: lerp(p.pts[i - 1].x, p.pts[i].x, t),
          y: lerp(p.pts[i - 1].y, p.pts[i].y, t),
          a: Math.atan2(p.pts[i].y - p.pts[i - 1].y, p.pts[i].x - p.pts[i - 1].x)
        };
      }
    }
    var lp = p.pts[p.pts.length - 1], pp = p.pts[p.pts.length - 2] || lp;
    return { x: lp.x, y: lp.y, a: Math.atan2(lp.y - pp.y, lp.x - pp.x) };
  }

  function distToPath(p, x, y) {
    var best = 1e9, i;
    for (i = 1; i < p.pts.length; i++) {
      var ax = p.pts[i - 1].x, ay = p.pts[i - 1].y;
      var bx = p.pts[i].x, by = p.pts[i].y;
      var vx = bx - ax, vy = by - ay;
      var wx = x - ax, wy = y - ay;
      var l2 = vx * vx + vy * vy || 1;
      var t = clamp((wx * vx + wy * vy) / l2, 0, 1);
      var px = ax + vx * t, py = ay + vy * t;
      var d = Math.hypot(x - px, y - py);
      if (d < best) best = d;
    }
    return best;
  }

  /* 圆角矩形的周长采样点（腔壁、tidal 用） */
  function roundRectPts(x0, y0, x1, y1, r, step) {
    var pts = [], i, n, t;
    var segs = [
      [x0 + r, y0, x1 - r, y0],
      [x1, y0 + r, x1, y1 - r],
      [x1 - r, y1, x0 + r, y1],
      [x0, y1 - r, x0, y0 + r]
    ];
    for (i = 0; i < 4; i++) {
      var s = segs[i];
      var L = Math.hypot(s[2] - s[0], s[3] - s[1]);
      n = Math.max(2, Math.round(L / step));
      for (t = 0; t < n; t++) {
        pts.push({
          x: lerp(s[0], s[2], t / n),
          y: lerp(s[1], s[3], t / n)
        });
      }
    }
    /* 四个角 */
    var corners = [
      [x1 - r, y0 + r, -90, 0], [x1 - r, y1 - r, 0, 90],
      [x0 + r, y1 - r, 90, 180], [x0 + r, y0 + r, 180, 270]
    ];
    /* 角点均匀插在段之间会略粗糙，但腔壁抖动/相位标记不需要更高精度 */
    void corners;
    return pts;
  }

  function create(opt) {
    opt = opt || {};
    var canvas = opt.canvas;
    if (!canvas) throw new Error('PXObserve.create 需要 canvas');
    var ctx = canvas.getContext('2d');
    var probe = opt.probe || null;

    var stateEl = opt.stateEl || null;
    var beatEl = opt.beatEl || null;
    var shellEl = opt.shellEl || null;
    var mixerEl = opt.mixerEl || null;
    var lifeEl = opt.lifeEl || null;
    var exprEl = opt.exprEl || null;
    var interoEl = opt.interoEl || null;
    var formulaEl = opt.formulaEl || null;

    var W = 0, H = 0, dpr = 1, sc = 1, ox = 0, oy = 0;
    var running = false, rafId = 0, lastTs = 0;
    var cur = null, prev = null;
    var tNow = 0;

    /* 交互 */
    var hl = null, GA = 1, HITS = [];

    /* 摆轮（面板自己的受迫振动积分器：只吃 gate 当冲量） */
    var bal = { ang: 0, vel: 0, imp: 0, lastBeats: -1 };

    /* 示波器环形缓冲（真实历史，时间戳来自 sample.t） */
    var SCOPE_N = 420;
    var ring = [];
    var lastCh = { ch1: 0, ch2: 0, ch3: 0 };

    /* 粒子：每条管线一组 */
    var PATHS = {};
    var PARTS = [];

    /* 侧栏 */
    var rowsByKey = {};
    var nodesAll = [];
    var spark = {};
    var sparkT = {};
    var lastDomAt = 0;

    /* 第三层外化的最新快照（只存，不算） */
    var moodCur = null;
    /* 原型历史带上的悬停提示 */
    var hoverInfo = null;

    /* 上一帧的腔壁抖动幅度（自检要看） */
    var wallJitter = 0;

    /* 探头夹持点（自检要看） */
    var CLIPS = [];

    /* ══════════ 尺寸 ══════════ */
    var boxW = 0, boxH = 0;   /* 上一次标定时的 CSS 盒尺寸，用于漂移守护 */
    function resize() {
      var box = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : null;
      W = Math.max(320, Math.round((box && box.width) || canvas.width || LW));
      H = Math.max(240, Math.round((box && box.height) || canvas.height || LH));
      boxW = (box && box.width) || W;
      boxH = (box && box.height) || H;
      dpr = Math.min(2, (root && root.devicePixelRatio) || 1);
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      sc = Math.min(W / LW, H / LH);
      ox = (W - LW * sc) / 2;
      oy = (H - LH * sc) / 2;
    }

    function toLogical(ev) {
      var box = canvas.getBoundingClientRect();
      var x = (ev.clientX - box.left - ox) / sc;
      var y = (ev.clientY - box.top - oy) / sc;
      return { x: x, y: y };
    }

    /* ══════════ 收帧 ══════════ */
    function onSample(s) {
      if (!s) return;
      /* 外化快照与内核 sample 同一条推送：host 在 payload 里带了 mood */
      if (s.mood) feedMood(s.mood);
      /* 发放边沿：只在这一帧注入一次冲量给摆轮 */
      var bt = s.beat || {};
      var b = num(bt.beats, num(s.beats));
      if (bal.lastBeats >= 0 && b > bal.lastBeats) {
        bal.imp = clamp(num(s.gate, 1), 0, 1) + 0.35;
      }
      bal.lastBeats = b;
      prev = cur;
      cur = s;
    }

    /* 外化快照：跟 sample 走同一条 SSE 推送进来，不另起请求。
       这里只存不换算 —— 原型、七维、偏置全部是 core/mood.js 算好的。 */
    function feedMood(m) {
      if (!m) return;
      moodCur = m;
    }

    /* ══════════ derived()：值→形的唯一出处 ══════════ */
    function derive(s) {
      if (!s) return null;
      var L = s.layers || {};
      var cTr = num(L.cTr), cNr = num(L.cNr), cMd = num(L.cMd), cTp = num(L.cTp), cCap = num(L.cCap);
      /* 与 core/breath.js 同式：raw = Σ W·layer + CAP_MOD·(cap − 0.5) */
      var raw = cTr + cNr + cMd + cTp + cCap;
      var cell = clamp(num(s.cell, 1), 0, 1);
      var tone = num(s.tone, clamp(raw * cell, 0, 1));
      var cap = clamp(num(s.cap), 0, 1);
      var gate = clamp(num(s.gate), 0, 1);
      var lf = s.life || null;
      var sh = s.shell || {};
      var bt = s.beat || {};
      var pt = s.ports || {};

      var pot = clamp(num(sh.pot, K.POT_REF), 0, 1);
      var temp = clamp(num(sh.temp, K.TEMP_ENV), 0, 1);
      var noise = clamp(num(sh.noise, 0), 0, 1);
      var absorbed = num(sh.absorbed, 0);
      var tidal = num(sh.tidal, 0) % 1;
      if (tidal < 0) tidal += 1;

      /* 外壳 → 内核（core/shell.js 的同式） */
      var iBias = K.IBIAS_K * (pot - K.POT_REF);
      var noiseGain = clamp(noise, K.NOISE_GAIN_MIN, K.NOISE_GAIN_MAX);

      var lc = clamp(bal.ang / (Math.PI * 0.5), -1, 1);

      return {
        raw: raw, tone: tone, cell: cell, cap: cap, gate: gate,
        phase: s.phase === 'discharge' ? 'discharge' : 'charge',
        beats: num(bt.beats, num(s.beats)),
        bpm: num(s.bpm), interval: num(bt.interval),
        hrv: num(bt.hrv), v: num(bt.v), thresh: num(bt.thresh, K.THRESH),
        refractory: num(bt.refractory),
        glow: num(s.glow), drift: num(s.drift), idle: !!s.idle,
        visits: num(s.visits), age: num(s.age, num(s.t)),

        pot: pot, temp: temp, noise: noise, absorbed: absorbed, tidal: tidal,
        iBias: iBias, noiseGain: noiseGain,
        drainE: Math.max(0, num(s.drainE, cell * 0.02)),

        portIn: (pt.input === 'closed') ? 'closed' : 'open',
        portOut: (pt.output === 'live') ? 'live' : String(pt.output || 'live'),

        lc: lc,
        lcAmp: Math.abs(lc),

        layers: { tr: num(L.tr), nr: num(L.nr), md: num(L.md), tp: num(L.tp) },
        cTr: cTr, cNr: cNr, cMd: cMd, cTp: cTp, cCap: cCap,

        /* 值 → 形 */
        vis: {
          /* 电容板间距 = 6 + 18·cap（储能越高板越开） */
          capGap: 6 + 18 * cap,
          /* 电感匝数 = 3 + 6·gate（余波越大匝数越多） */
          indTurns: 3 + Math.round(6 * gate),
          /* 可变电阻长度 = 20 + 18·cell（代谢越好电阻越长） */
          cellLen: 20 + 18 * clamp((cell - K.CELL_MIN) / (1 - K.CELL_MIN), 0, 1),
          /* 链电容板宽 ∝ 当前该层的电荷 */
          chPlate: {
            tr: 10 + 14 * clamp(Math.abs(cTr) / MAXC.tr, 0, 1),
            nr: 10 + 14 * clamp(Math.abs(cNr) / MAXC.nr, 0, 1),
            md: 10 + 14 * clamp(Math.abs(cMd) / MAXC.md, 0, 1),
            tp: 10 + 14 * clamp(Math.abs(cTp) / MAXC.tp, 0, 1)
          },
          vLevel: clamp(num(bt.v) / Math.max(0.2, num(bt.thresh, K.THRESH)), 0, 1.2),
          e: lf ? clamp(num(lf.e, 1), 0, 1) : 0
        },

        life: lf ? {
          e: clamp(num(lf.e, 1), 0, 1), usedPct: num(lf.usedPct), years: num(lf.years),
          mod: num(lf.mod, 1), expectYears: num(lf.expectYears, K.HALF_YEARS),
          stable: num(lf.stable)
        } : null
      };
    }

    /* ══════════ 原语 ══════════ */
    function A(v) { ctx.globalAlpha = clamp(v, 0, 1) * GA; }
    function pick(keys) {
      return (hl == null) || !keys || keys.indexOf(hl) >= 0;
    }
    function gstart(keys) {
      var on = pick(keys);
      GA = on ? 1 : 0.16;
      return hl != null && on;
    }
    function gend() { GA = 1; ctx.globalAlpha = 1; }

    function txt(s, x, y, size, col, align, weight) {
      ctx.font = (weight || 400) + ' ' + size + 'px ' + MONO;
      ctx.fillStyle = col;
      ctx.textAlign = align || 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(s, x, y);
    }

    function line(x1, y1, x2, y2, col, w, dash) {
      ctx.beginPath();
      ctx.setLineDash(dash || []);
      ctx.strokeStyle = col || COL.wire;
      ctx.lineWidth = w || 1;
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    function poly(pts, col, w, close) {
      if (!pts || pts.length < 2) return;
      ctx.beginPath();
      ctx.strokeStyle = col || COL.wire;
      ctx.lineWidth = w || 1;
      ctx.moveTo(pts[0].x, pts[0].y);
      for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      if (close) ctx.closePath();
      ctx.stroke();
    }

    function dot(x, y, r, col) {
      ctx.beginPath();
      ctx.fillStyle = col || COL.wire;
      ctx.arc(x, y, r || 2.2, 0, TAU);
      ctx.fill();
    }

    /* 垂直电阻 */
    function resV(x, y0, y1, col, bodyLen) {
      var mid = (y0 + y1) / 2;
      var b = Math.min(bodyLen || 24, (y1 - y0) * 0.7), h = b / 2;
      line(x, y0, x, mid - h, col);
      line(x, mid + h, x, y1, col);
      ctx.beginPath();
      ctx.strokeStyle = col || COL.wire;
      ctx.lineWidth = 1;
      ctx.rect(x - 4, mid - h, 8, b);
      ctx.stroke();
    }

    /* 水平电阻 */
    function resH(y, x0, x1, col, bodyLen) {
      var mid = (x0 + x1) / 2;
      var b = Math.min(bodyLen || 26, (x1 - x0) * 0.8), h = b / 2;
      line(x0, y, mid - h, y, col);
      line(mid + h, y, x1, y, col);
      ctx.beginPath();
      ctx.strokeStyle = col || COL.wire;
      ctx.lineWidth = 1;
      ctx.rect(mid - h, y - 4, b, 8);
      ctx.stroke();
    }

    /* 可变电阻（带斜箭头的电阻）：代谢夹板 */
    function resVarH(y, x0, x1, col, bodyLen) {
      resH(y, x0, x1, col, bodyLen);
      var mid = (x0 + x1) / 2;
      var aw = (bodyLen || 26) * 0.62;
      line(mid - aw / 2, y + 9, mid + aw / 2, y - 9, col, 1);
      /* 箭头 */
      ctx.beginPath();
      ctx.fillStyle = col || COL.wire;
      ctx.moveTo(mid + aw / 2, y - 9);
      ctx.lineTo(mid + aw / 2 - 6, y - 7.5);
      ctx.lineTo(mid + aw / 2 - 1.5, y - 2.5);
      ctx.closePath();
      ctx.fill();
    }

    /* 垂直电容：两块平行板，gap = 板间距 */
    function capV(x, yTop, yBot, gap, plateW, col) {
      var mid = (yTop + yBot) / 2;
      var p1 = mid - gap / 2, p2 = mid + gap / 2;
      line(x, yTop, x, p1, col);
      line(x, p2, x, yBot, col);
      line(x - plateW / 2, p1, x + plateW / 2, p1, col, 1.6);
      line(x - plateW / 2, p2, x + plateW / 2, p2, col, 1.6);
      return { p1: p1, p2: p2 };
    }

    /* 垂直电感（线圈） */
    function indV(x, y0, y1, turns, col) {
      line(x, y0, x, y1, col, 1);
      var n = Math.max(2, turns | 0);
      var step = (y1 - y0) / n;
      var r = Math.min(4.4, step * 0.55);
      ctx.beginPath();
      ctx.strokeStyle = col || COL.wire;
      ctx.lineWidth = 1;
      for (var i = 0; i < n; i++) {
        var cy = y0 + step * (i + 0.5);
        ctx.arc(x, cy, r, -Math.PI / 2, Math.PI / 2);
      }
      ctx.stroke();
    }

    /* 三角：运放 / 比较器 */
    function tri(x0, y0, x1, y1, col) {
      ctx.beginPath();
      ctx.strokeStyle = col || COL.wire;
      ctx.lineWidth = 1.2;
      ctx.moveTo(x0, y0);
      ctx.lineTo(x0, y1);
      ctx.lineTo(x1, (y0 + y1) / 2);
      ctx.closePath();
      ctx.stroke();
    }

    /* 接地符号（三横） */
    function gnd(x, y, col) {
      line(x - 6, y, x + 6, y, col, 1.2);
      line(x - 4, y + 3.5, x + 4, y + 3.5, col, 1.2);
      line(x - 1.8, y + 7, x + 1.8, y + 7, col, 1.2);
    }

    /* 电流方向箭头 */
    function arrow(x, y, dirX, col, size) {
      var s = size || 4;
      ctx.beginPath();
      ctx.fillStyle = col || COL.wire;
      ctx.moveTo(x + dirX * s, y);
      ctx.lineTo(x - dirX * s * 0.4, y - s * 0.62);
      ctx.lineTo(x - dirX * s * 0.4, y + s * 0.62);
      ctx.closePath();
      ctx.fill();
    }

    function arrowDown(x, y, col, size) {
      var s = size || 5;
      ctx.beginPath();
      ctx.fillStyle = col || COL.wire;
      ctx.moveTo(x, y + s);
      ctx.lineTo(x - s * 0.62, y - s * 0.4);
      ctx.lineTo(x + s * 0.62, y - s * 0.4);
      ctx.closePath();
      ctx.fill();
    }

    /* 网络标签（跨远距离的同一根网） */
    function netTag(x, y, text, col, align) {
      ctx.font = '600 6.6px ' + MONO;
      var w = ctx.measureText(text).width + 7;
      var ax = align === 'right' ? x - w : x;
      ctx.beginPath();
      ctx.strokeStyle = col || COL.faint;
      ctx.lineWidth = 0.8;
      ctx.rect(ax, y - 7, w, 10);
      ctx.stroke();
      txt(text, ax + 3.5, y + 1, 6.6, col || COL.dim, 'left', 600);
      return ax;
    }

    /* 三段式标签：元件类型 / 字段名 / 实时值 */
    function lbl3(x, y, type, field, val, col, align) {
      var al = align || 'left';
      txt(type, x, y, 6.8, COL.faint, al, 600);
      ctx.font = '500 7.6px ' + MONO;
      var fw = ctx.measureText(field).width;
      var vw = ctx.measureText('  ' + val).width;
      var total = fw + vw;
      var sx = al === 'right' ? x - total : (al === 'center' ? x - total / 2 : x);
      ctx.textAlign = 'left';
      ctx.font = '500 7.6px ' + MONO;
      ctx.fillStyle = COL.ink2;
      ctx.fillText(field, sx, y + 9.5);
      ctx.fillStyle = col || COL.cy;
      ctx.fillText('  ' + val, sx + fw, y + 9.5);
      return total;
    }

    /* 紧凑单行标签：类型 + 字段名 + 实时值排同一行，用于空间紧张处，避免压住相邻元件文字 */
    function lbl1(x, y, type, field, val, col, align) {
      ctx.font = '600 6.6px ' + MONO;
      var tw = ctx.measureText(type).width;
      ctx.font = '500 7.2px ' + MONO;
      var fw = ctx.measureText('  ' + field).width;
      var vw = ctx.measureText('  ' + val).width;
      var total = tw + fw + vw, al = align || 'left';
      var sx = al === 'right' ? x - total : (al === 'center' ? x - total / 2 : x);
      txt(type, sx, y, 6.6, COL.faint, 'left', 600);
      ctx.textAlign = 'left';
      ctx.font = '500 7.2px ' + MONO;
      ctx.fillStyle = COL.ink2;
      ctx.fillText('  ' + field, sx + tw, y);
      ctx.fillStyle = col || COL.cy;
      ctx.fillText('  ' + val, sx + tw + fw, y);
      return total;
    }

    function hit(k, x, y, w, h, info) {
      HITS.push({ k: k, x: x, y: y, w: w, h: h, info: info || null });
    }
    function hitC(k, cx, cy, r, info) {
      HITS.push({ k: k, cx: cx, cy: cy, r: r, info: info || null });
    }

    /* ══════════ 1. 腔壁（第一层外壳） ══════════ */
    function drawVessel(d) {
      var g = GEO.ves;

      /* 温度 → 色调 */
      var hue = lerp(200, 30, clamp(d.temp, 0, 1));
      var sat = lerp(26, 62, clamp(d.temp, 0, 1));
      var lit = lerp(12, 30, clamp(d.temp, 0, 1));

      /* 噪声明暗抖动：noise=0 时 amp 严格为 0 */
      var amp = d.noise > 0 ? d.noise * 2.6 : 0;
      wallJitter = amp;

      var inner = roundRectPts(INNER.x0, INNER.y0, INNER.x1, INNER.y1, 12, 12);
      var cx = (INNER.x0 + INNER.x1) / 2, cy = (INNER.y0 + INNER.y1) / 2;

      /* 外沿（不带抖动）+ 内沿（带抖动）→ 环形填充 */
      ctx.beginPath();
      /* 外 */
      var ox0 = g.x0, oy0 = g.y0, ox1 = g.x1, oy1 = g.y1, rr = g.r;
      ctx.moveTo(ox0 + rr, oy0);
      ctx.lineTo(ox1 - rr, oy0);
      ctx.quadraticCurveTo(ox1, oy0, ox1, oy0 + rr);
      ctx.lineTo(ox1, oy1 - rr);
      ctx.quadraticCurveTo(ox1, oy1, ox1 - rr, oy1);
      ctx.lineTo(ox0 + rr, oy1);
      ctx.quadraticCurveTo(ox0, oy1, ox0, oy1 - rr);
      ctx.lineTo(ox0, oy0 + rr);
      ctx.quadraticCurveTo(ox0, oy0, ox0 + rr, oy0);
      ctx.closePath();
      /* 内（逆序，evenodd 挖洞） */
      for (var i = inner.length - 1; i >= 0; i--) {
        var p = inner[i];
        var jx = 0, jy = 0;
        if (amp > 0) {
          var ph = i * 0.7 + tNow * 1.6;
          jx = Math.sin(ph) * amp;
          jy = Math.cos(ph * 1.13) * amp;
        }
        if (i === inner.length - 1) ctx.moveTo(p.x + jx, p.y + jy);
        else ctx.lineTo(p.x + jx, p.y + jy);
      }
      ctx.closePath();

      var grd = ctx.createLinearGradient(g.x0, g.y0, g.x0, g.y1);
      grd.addColorStop(0, 'hsla(' + hue + ',' + sat + '%,' + (lit * 1.35) + '%,0.95)');
      grd.addColorStop(0.55, 'hsla(' + hue + ',' + sat + '%,' + lit + '%,0.95)');
      grd.addColorStop(1, 'hsla(' + hue + ',' + sat + '%,' + (lit * 0.7) + '%,0.95)');
      ctx.fillStyle = grd;
      ctx.fill('evenodd');

      /* 厚度感：外沿亮、内沿暗 */
      ctx.globalAlpha = 0.55 * GA;
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'hsla(' + hue + ',' + Math.min(90, sat + 20) + '%,' + (lit * 2.2) + '%,0.9)';
      ctx.strokeRect(g.x0 + 0.5, g.y0 + 0.5, (g.x1 - g.x0) - 1, (g.y1 - g.y0) - 1);
      ctx.globalAlpha = 1 * GA;

      /* 内沿投影：让壁看起来是"有厚度的容器"，不是发光边框 */
      ctx.save();
      ctx.beginPath();
      ctx.rect(INNER.x0, INNER.y0, INNER.x1 - INNER.x0, INNER.y1 - INNER.y0);
      ctx.clip();
      var sh = ctx.createLinearGradient(INNER.x0, INNER.y0, INNER.x0, INNER.y0 + 26);
      sh.addColorStop(0, 'rgba(0,0,0,0.45)');
      sh.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = sh;
      ctx.fillRect(INNER.x0, INNER.y0, INNER.x1 - INNER.x0, 26);
      var sh2 = ctx.createLinearGradient(INNER.x0, 0, INNER.x0 + 22, 0);
      sh2.addColorStop(0, 'rgba(0,0,0,0.38)');
      sh2.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = sh2;
      ctx.fillRect(INNER.x0, INNER.y0, 22, INNER.y1 - INNER.y0);
      ctx.restore();

      /* 腔壁内噪点纹理：长度 ∝ noise（noise=0 → 无） */
      if (d.noise > 0) {
        ctx.globalAlpha = 0.5 * GA;
        ctx.strokeStyle = 'hsla(' + hue + ',70%,80%,0.55)';
        ctx.lineWidth = 0.7;
        for (var k = 0; k < 46; k++) {
          var side = k % 4;
          var f = ((k * 37) % 100) / 100;
          var len = d.noise * (1.2 + 2.4 * f);
          var px, py, dx2 = 0, dy2 = 0;
          if (side === 0) { px = lerp(g.x0 + 20, g.x1 - 20, f); py = g.y0 + 3; dy2 = len; }
          else if (side === 1) { px = g.x1 - 3; py = lerp(g.y0 + 20, g.y1 - 20, f); dx2 = -len; }
          else if (side === 2) { px = lerp(g.x0 + 20, g.x1 - 20, f); py = g.y1 - 3; dy2 = -len; }
          else { px = g.x0 + 3; py = lerp(g.y0 + 20, g.y1 - 20, f); dx2 = len; }
          line(px, py, px + dx2, py + dy2, 'hsla(' + hue + ',72%,84%,0.5)', 0.7);
        }
        ctx.globalAlpha = 1 * GA;
      }

      /* pot → 内部渐变的偏移方向 */
      var off = clamp((d.pot - K.POT_REF) * 2, -1, 1);
      var gx = cx + off * 190, gy = cy + off * 60;
      var rg = ctx.createRadialGradient(gx, gy, 10, gx, gy, 420);
      var warm = d.pot > K.POT_REF;
      rg.addColorStop(0, warm ? 'rgba(238,154,130,0.10)' : 'rgba(183,158,168,0.10)');
      rg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = rg;
      ctx.fillRect(INNER.x0, INNER.y0, INNER.x1 - INNER.x0, INNER.y1 - INNER.y0);

      /* tidal：绕腔壁缓慢推进的相位标记 */
      var tout = roundRectPts(g.x0, g.y0, g.x1, g.y1, g.r, 14);
      var n = tout.length;
      var idx = Math.floor(((d.tidal % 1) + 1) % 1 * n);
      for (var q = 0; q < 5; q++) {
        var ii = (idx - q * 2 + n * 2) % n;
        var pp = tout[ii];
        var a2 = (1 - q / 5) * 0.9;
        ctx.globalAlpha = a2 * GA;
        ctx.fillStyle = COL.am;
        ctx.fillRect(pp.x - 2.2, pp.y - 2.2, 4.4, 4.4);
      }
      ctx.globalAlpha = 1 * GA;
      txt('tidal ' + d.tidal.toFixed(2), tout[idx].x + (tout[idx].x < cx ? 8 : -8),
        tout[idx].y + (tout[idx].y < cy ? -8 : 12), 6.6, COL.am,
        tout[idx].x < cx ? 'left' : 'right', 600);

      /* 腔壁铭牌 */
      ctx.globalAlpha = 0.95 * GA;
      txt('VESSEL · 第一层外壳', INNER.x0 + 8, INNER.y0 + 13, 7.4, COL.ink2, 'left', 700);
      txt('temp ' + d.temp.toFixed(2) + '  pot ' + d.pot.toFixed(2) +
        '  noise ' + d.noise.toFixed(2) + '  tidal ' + d.tidal.toFixed(2),
        INNER.x1 - 10, INNER.y0 + 13, 7.4, 'hsla(' + hue + ',70%,72%,0.95)', 'right', 500);
      hitC('temp', INNER.x1 - 90, INNER.y0 + 9, 26);
      ctx.globalAlpha = 1 * GA;
    }

    /* ══════════ 2. 轨道：VCC / GND ══════════ */
    function drawRails(d) {
      var r = GEO.rail;
      var on = gstart(['pot', 'temp', 'noise', 'absorbed', 'tidal', 'cap', 'tone', 'cell']);

      line(r.vx0, r.vcc, r.vx1, r.vcc, COL.wire, 1.6);
      line(r.gx0, r.gnd, r.gx1, r.gnd, COL.wire, 1.6);

      /* 正负极符号 */
      txt('＋', r.vx0 - 12, r.vcc + 5, 11, COL.hot, 'center', 700);
      txt('−', r.gx0 - 12, r.gnd + 4, 12, COL.vio, 'center', 700);
      txt('VCC', r.vx0 + 4, r.vcc - 7, 7.4, COL.hot, 'left', 700);
      txt('GND', r.gx0 + 4, r.gnd + 16, 7.4, COL.vio, 'left', 700);
      txt('正极轨', r.vx0 + 28, r.vcc - 7, 6.6, COL.dim, 'left', 500);
      txt('负极轨', r.gx0 + 28, r.gnd + 16, 6.6, COL.dim, 'left', 500);
      gnd(r.gx1 - 6, r.gnd, COL.vio);

      if (on) { ctx.globalAlpha = 0.9 * GA; }
      gend();
    }

    /* ══════════ 3. 四层 RC 低通链 ══════════ */
    function drawChains(d) {
      var r = GEO.rail, keys = ['tr', 'nr', 'md', 'tp'];
      var vals = d.cTr !== undefined ? [d.cTr, d.cNr, d.cMd, d.cTp] : [0, 0, 0, 0];

      /* 链地母线 */
      if (gstart(keys)) {
        line(GEO.chx[0], GEO.chg, GEO.chx[3], GEO.chg, COL.wire, 1.2);
        line(GEO.chx[3], GEO.chg, GEO.chx[3], r.gnd, COL.wire, 1.2);
        dot(GEO.chx[3], r.gnd, 2.4, COL.wire);
        txt('链地母线', GEO.chx[0] + 2, GEO.chg + 10, 6.4, COL.dim, 'left', 500);
      }
      gend();

      for (var i = 0; i < 4; i++) {
        var k = keys[i], x = GEO.chx[i], ny = GEO.chn[i];
        var cval = vals[i], layerVal = d.layers ? d.layers[k] : 0;
        var on = gstart([k]);

        /* VCC → R → 节点 */
        line(x, r.vcc, x, 120, on ? COL.wireHot : COL.wire, on ? 1.6 : 1);
        resV(x, 120, 152, on ? COL.wireHot : COL.wire, 24);
        line(x, 152, x, ny, on ? COL.wireHot : COL.wire, on ? 1.6 : 1);

        /* 节点 */
        dot(x, ny, 2.6, on ? COL.wireHot : COL.wire);
        txt('N' + (i + 1), x - 4, ny - 6, 6.2, COL.dim, 'right', 600);

        /* 节点 → C → 链地母线 */
        var gap = 16 - 8 * clamp(Math.abs(cval) / (MAXC[k] || 1), 0, 1);
        capV(x, ny + 14, GEO.chg, gap, d.vis.chPlate[k], on ? COL.wireHot : COL.wire);

        /* 电流方向箭头（随真实流量翻转） */
        var dir = cval >= 0 ? 1 : -1;
        arrow(x + dir * 9, ny, dir, cval >= 0 ? COL.cy : COL.neg, 3.4);

        /* 三段式标签 */
        if (on) ctx.globalAlpha = 1 * GA;
        lbl3(x - 11, 118, 'R 低通', 'TAU.' + k, K.TAU[k].toFixed(k === 'tp' ? 0 : 1) + 's',
          COL.ink2, 'right');
        lbl3(x + 11, ny + 46, 'C 低通', k, layerVal.toFixed(3), COL.cy, 'left');
        if (on) ctx.globalAlpha = 1 * GA;

        hit(k, x - 12, 108, 24, GEO.chg - 108);
        gend();
      }
    }

    /* ══════════ 4. 加权电阻 + Σ 运放 ══════════ */
    function drawSum(d) {
      var g = GEO.sum, keys = ['cTr', 'cNr', 'cMd', 'cTp', 'tone'];
      var wr = GEO.wres;
      var cvals = [d.cTr, d.cNr, d.cMd, d.cTp];
      var wnames = ['W.tr', 'W.nr', 'W.md', 'W.tp'];

      var on = gstart(keys);

      for (var i = 0; i < 4; i++) {
        var ny = GEO.chn[i];
        /* 节点 → 加权电阻 → 运放反相输入 */
        line(GEO.chx[i], ny, wr.x0, ny, on ? COL.wireHot : COL.wire, on ? 1.5 : 1);
        resH(ny, wr.x0, wr.x1, on ? COL.wireHot : COL.wire, 24);
        line(wr.x1, ny, g.x0, ny, on ? COL.wireHot : COL.wire, on ? 1.5 : 1);
        txt(wnames[i] + ' ' + K.W[['tr', 'nr', 'md', 'tp'][i]].toFixed(2),
          (wr.x0 + wr.x1) / 2, ny - 6, 6.2, COL.dim, 'center', 500);
        dot(GEO.chx[i], ny, 2.2, on ? COL.wireHot : COL.wire);
      }

      tri(g.x0, g.y0, g.x1, g.y1, on ? COL.ink2 : COL.wire);
      txt('Σ', g.x0 + 14, g.apex + 6, 15, on ? COL.cy : COL.dim, 'center', 700);
      txt('运放求和器', g.x0 + 4, g.y0 - 14, 7, on ? COL.ink2 : COL.dim, 'left', 700);
      lbl3(g.x0 + 4, g.y0 - 4, 'raw = Σ W·layer + 0.10·(cap−0.5)', '', '', COL.dim, 'left');

      /* 输出 */
      line(g.x1, g.apex, GEO.cell.x0, g.apex, on ? COL.wireHot : COL.wire, on ? 1.6 : 1);
      dot(g.x1 + 8, g.apex, 2.4, on ? COL.wireHot : COL.wire);
      txt('N5', g.x1 + 10, g.apex - 6, 6.2, COL.dim, 'left', 600);
      hitC('tone', g.x1 + 8, g.apex, 12);
      gend();
    }

    /* ══════════ 5. 代谢夹板（可变电阻） ══════════ */
    function drawCell(d) {
      var c = GEO.cell, on = gstart(['cell', 'tone']);
      var len = d.vis.cellLen;
      var x0 = c.x0, x1 = c.x1;
      resVarH(c.y, x0, x1, on ? COL.wireHot : COL.wire, len);
      txt('×cell', (x0 + x1) / 2, c.y - 10, 7, on ? COL.ink : COL.dim, 'center', 700);
      lbl3((x0 + x1) / 2, c.y + 14, '可变电阻', 'cell', d.cell.toFixed(3), COL.am, 'center');
      line(x1, c.y, GEO.tone.x, c.y, on ? COL.wireHot : COL.wire, on ? 1.6 : 1);
      hit('cell', x0 - 4, c.y - 16, (x1 - x0) + 8, 34);
      gend();
    }

    /* ══════════ 6. tone 节点 / LC 摆轮 ══════════ */
    function drawLC(d) {
      var L = GEO.lc, W2 = GEO.wheel;
      var on = gstart(['gate', 'tone', 'phase', 'cap']);

      /* tone 节点 */
      dot(GEO.tone.x, GEO.tone.y, 2.6, on ? COL.wireHot : COL.wire);
      txt('N2', GEO.tone.x + 5, GEO.tone.y - 6, 6.2, COL.dim, 'left', 600);
      lbl3(GEO.tone.x - 6, GEO.tone.y + 54, 'tone 节点', 'tone', d.tone.toFixed(3), COL.cy, 'right');

      /* tone → L 顶 */
      line(GEO.tone.x, GEO.tone.y, GEO.tone.x, L.lTop, on ? COL.wireHot : COL.wire, on ? 1.6 : 1);
      line(GEO.tone.x, L.lTop, L.x, L.lTop, on ? COL.wireHot : COL.wire, on ? 1.6 : 1);

      /* L：匝数 = 3 + 6·gate */
      indV(L.x, L.lTop, L.lBot, d.vis.indTurns, on ? COL.wireHot : COL.wire);
      dot(L.x, L.node, 2.6, on ? COL.wireHot : COL.wire);
      txt('N3', L.x - 4, L.node - 6, 6.2, COL.dim, 'right', 600);

      /* C → GND */
      capV(L.x, L.node + 8, L.gnd, 12, 16, on ? COL.wireHot : COL.wire);
      dot(L.x, L.gnd, 2.4, COL.wire);

      /* 摆轮（被 LC 驱动的物理轮） */
      line(L.x, L.node, W2.x - W2.r, L.node, on ? COL.wireHot : COL.wire, 1.2);
      ctx.globalAlpha = GA;
      ctx.beginPath();
      ctx.strokeStyle = on ? COL.ink2 : COL.wire;
      ctx.lineWidth = 1.2;
      ctx.arc(W2.x, W2.y, W2.r, 0, TAU);
      ctx.stroke();
      /* 轮辐：跟着 bal.ang 转 */
      ctx.save();
      ctx.translate(W2.x, W2.y);
      ctx.rotate(bal.ang);
      for (var i = 0; i < 3; i++) {
        var a = i * Math.PI / 3;
        line(-Math.cos(a) * (W2.r - 3), -Math.sin(a) * (W2.r - 3),
          Math.cos(a) * (W2.r - 3), Math.sin(a) * (W2.r - 3), COL.dim, 1);
      }
      dot(0, 0, 2.2, COL.dim);
      ctx.restore();
      ctx.globalAlpha = 1 * GA;

      lbl3(L.x - 14, L.lTop - 4, 'L 电感', 'gate', d.gate.toFixed(3), COL.vio, 'right');
      lbl3(W2.x, W2.y + W2.r + 12, 'C 谐振', 'lc', d.lc.toFixed(3), COL.cy, 'center');

      /* 发放冲量：比较器输出 → 打摆轮 */
      if (d.gate > 0.02) {
        ctx.globalAlpha = clamp(d.gate, 0.25, 1) * GA;
        arrowDown(W2.x, W2.y - W2.r - 2, COL.am, 5);
        ctx.globalAlpha = 1 * GA;
      }
      hitC('gate', W2.x, W2.y, W2.r + 6);
      hitC('phase', L.x, (L.lTop + L.lBot) / 2, 10);
      gend();
    }

    /* ══════════ 7. 心搏储能：μ 源 + C + R_LEAK + 比较器 ══════════ */
    function drawLIF(d) {
      var F = GEO.lif, on = gstart(['cap', 'v', 'thresh', 'refractory']);
      var w = on ? COL.wireHot : COL.wire;

      /* μ 源（电流源符号：圆 + 箭头） */
      ctx.beginPath();
      ctx.strokeStyle = w;
      ctx.lineWidth = 1.1;
      ctx.arc(F.src.x, F.src.y, F.src.r, 0, TAU);
      ctx.stroke();
      line(F.src.x, F.src.y + 4, F.src.x, F.src.y - 4, w, 1.2);
      arrowDown(F.src.x, F.src.y - 4, w, 3.4);
      line(F.src.x, F.src.y + F.src.r, F.src.x, F.node, w, 1.2);
      netTag(F.src.x + 12, F.src.y + 2, 'VCC', COL.dim);
      txt('μ 源', F.src.x - 12, F.src.y + 3, 6.6, COL.dim, 'right', 600);
      lbl3(F.src.x - 12, F.src.y - 16, 'mu = 1.55 + 0.90·pot + 0.35·iBias', '', '', COL.dim, 'right');

      /* 膜电位节点 */
      dot(F.capX, F.node, 2.8, w);
      txt('N4', F.capX - 5, F.node - 6, 6.2, COL.dim, 'right', 600);
      line(F.capX, F.node, F.comp.x0, F.node, w, 1.4);

      /* 膜电位电容：板间距 = 6 + 18·cap */
      capV(F.capX, F.node + 2, GEO.rail.gnd, d.vis.capGap, 20, w);
      dot(F.capX, GEO.rail.gnd, 2.4, w);

      /* 漏电电阻 */
      line(F.capX, F.node, F.leakX, F.node, w, 1.2);
      dot(F.leakX, F.node, 2.4, w);
      resV(F.leakX, F.node + 2, GEO.rail.gnd, w, 22);
      dot(F.leakX, GEO.rail.gnd, 2.4, w);

      /* 比较器 */
      tri(F.comp.x0, F.comp.y0, F.comp.x1, F.comp.y1, w);
      dot(F.comp.x0, F.node, 2.2, w);
      txt('＋', F.comp.x0 + 5, F.node - 4, 7, COL.dim, 'center', 700);
      txt('−', F.comp.x0 + 5, F.comp.y1 - 2, 7, COL.dim, 'center', 700);
      txt('cmp', (F.comp.x0 + F.comp.x1) / 2 - 8, (F.comp.y0 + F.comp.y1) / 2 + 2, 8, on ? COL.ink : COL.dim, 'center', 700);
      line(F.comp.x1, F.comp.apex, F.comp.x1 + 16, F.comp.apex, w, 1.4);
      dot(F.comp.x1, F.comp.apex, 2.4, w);
      txt('N6 发放', F.comp.x1 + 12, F.comp.apex + 16, 6.4, COL.dim, 'left', 600);

      /* 阈值参考 */
      netTag(F.comp.x0 - 6, F.comp.y1 + 54, 'thresh V_ref', COL.dim, 'left');
      line(F.comp.x0 + 2, F.comp.y1 + 6, F.comp.x0 + 2, F.comp.y1 + 2, COL.dim, 0.8);

      lbl1(F.capX + 26, F.node + 30, 'C 心搏储能', 'cap', d.cap.toFixed(3), COL.cy, 'left');
      lbl1(F.capX + 26, F.node + 44, 'V_m 膜电位', 'v', d.v.toFixed(3), COL.vio, 'left');
      lbl1(F.capX + 26, F.node + 58, 'R_LEAK 漏电', 'thresh', d.thresh.toFixed(2), COL.am, 'left');

      hitC('cap', F.capX, F.node + 30, 18);
      hitC('v', F.capX, F.node, 12);
      hitC('thresh', (F.comp.x0 + F.comp.x1) / 2, F.comp.apex, 16);
      gend();
    }

    /* ══════════ 8. ÷N 分频计数器 ══════════ */
    function drawCnt(d) {
      var C2 = GEO.cnt, on = gstart(['beats', 'interval', 'hrv']);
      var w = on ? COL.ink2 : COL.wire;

      ctx.beginPath();
      ctx.strokeStyle = w;
      ctx.lineWidth = 1.1;
      ctx.rect(C2.x0, C2.y0, C2.x1 - C2.x0, C2.y1 - C2.y0);
      ctx.stroke();

      txt('÷N', C2.x0 + 8, C2.y0 + 18, 13, on ? COL.cy : COL.dim, 'left', 700);
      txt('分频计数器', C2.x0 + 8, C2.y0 + 30, 6.6, COL.dim, 'left', 500);

      /* 输出方波：N 分频后的波形 */
      var w0 = C2.x0 + 8, w1 = C2.x1 - 8, wy = C2.y1 - 12;
      var ph = ((d.beats % 8) / 8);
      ctx.beginPath();
      ctx.strokeStyle = on ? COL.cy : COL.dim;
      ctx.lineWidth = 1;
      ctx.moveTo(w0, wy + 4);
      for (var i = 0; i < 8; i++) {
        var x = lerp(w0, w1, i / 8), x2 = lerp(w0, w1, (i + 1) / 8);
        var up = (i % 2 === 0);
        ctx.lineTo(x, up ? wy - 3 : wy + 4);
        ctx.lineTo(x2, up ? wy - 3 : wy + 4);
      }
      ctx.stroke();
      ctx.globalAlpha = 0.9 * GA;
      dot(lerp(w0, w1, ph), ((Math.floor(ph * 8) % 2) === 0) ? wy - 3 : wy + 4, 1.8, COL.cy);
      ctx.globalAlpha = 1 * GA;

      lbl3(C2.x0, C2.y1 + 12, 'beats 累计发放', 'beats', String(d.beats), COL.cy, 'left');

      /* 输入：比较器输出 */
      line(GEO.lif.comp.x1, GEO.lif.comp.apex, GEO.lif.comp.x1, GEO.lif.comp.apex, COL.wire, 1);
      line(GEO.lif.comp.x1, GEO.lif.comp.apex, C2.x0, C2.y0 + 30, w, 1.2);

      /* 输出：→ 右墙 OUTPUT 端口 + OUT 管线 */
      line(C2.x1, C2.y0 + 30, GEO.pipeOut.x, C2.y0 + 30, w, 1.2);
      dot(C2.x1, C2.y0 + 30, 2.2, w);

      hit('beats', C2.x0, C2.y0, C2.x1 - C2.x0, C2.y1 - C2.y0);
      gend();
    }

    /* ══════════ 9. 端口：INPUT 开路 / OUTPUT LIVE ══════════ */
    function drawPorts(d) {
      var on = gstart(['pot', 'absorbed']);
      var w = on ? COL.ink2 : COL.wire;

      /* ── INPUT（左墙，默认开路）── */
      var px = GEO.pin.x, py = GEO.pin.y;
      var open = d.portIn !== 'closed';
      /* 插座 */
      ctx.beginPath();
      ctx.strokeStyle = w;
      ctx.lineWidth = 1.2;
      ctx.moveTo(px - 22, py - 7);
      ctx.lineTo(px - 10, py - 7);
      ctx.lineTo(px - 10, py + 7);
      ctx.lineTo(px - 22, py + 7);
      ctx.stroke();
      /* 插头（open 时中间留断口） */
      ctx.beginPath();
      ctx.strokeStyle = open ? COL.neg : w;
      ctx.lineWidth = 1.2;
      if (open) {
        ctx.moveTo(px - 4, py - 5);
        ctx.lineTo(px + 2, py - 5);
        ctx.moveTo(px - 4, py + 5);
        ctx.lineTo(px + 2, py + 5);
      } else {
        ctx.moveTo(px - 10, py - 5);
        ctx.lineTo(px + 2, py - 5);
        ctx.moveTo(px - 10, py + 5);
        ctx.lineTo(px + 2, py + 5);
      }
      ctx.stroke();
      /* 断口标记 */
      if (open) {
        line(px - 6, py - 11, px - 6, py + 11, COL.neg, 0.9, [2, 2]);
        txt('OPEN', px - 6, py - 14, 7.6, COL.neg, 'center', 700);
      }
      /* 接入腔壁 */
      line(px + 2, py, INNER.x0 + 2, py, w, 1.2);
      txt('INPUT', px - 28, py - 24, 8, COL.ink2, 'left', 700);
      txt(open ? '默认开路 · 无外部输入' : '已闭合 · 外部输入接通',
        px - 28, py + 30, 6.8, open ? COL.neg : COL.cy, 'left', 500);
      netTag(px - 30, py + 44, 'ports.input = ' + d.portIn, COL.dim, 'left');
      hitC('pot', px - 12, py, 16);

      /* ── OUTPUT（右墙，常通）── */
      var qx = GEO.pout.x, qy = GEO.pout.y;
      line(qx - 26, qy, qx - 10, qy, w, 1.4);
      ctx.beginPath();
      ctx.strokeStyle = w;
      ctx.rect(qx - 10, qy - 8, 12, 16);
      ctx.stroke();
      ctx.beginPath();
      ctx.strokeStyle = COL.cy;
      ctx.rect(qx + 2, qy - 5, 12, 10);
      ctx.stroke();
      txt('OUTPUT', qx - 26, qy - 16, 8, COL.ink2, 'left', 700);
      txt('实时', qx + 18, qy + 3, 7.6, COL.cy, 'left', 700);
      netTag(qx - 30, qy + 22, 'ports.output = ' + d.portOut, COL.dim, 'left');
      hit('absorbed', qx - 30, qy - 20, 60, 34);
      gend();
    }

    /* ══════════ 10. 跨壁管线：IN / OUT ══════════ */
    function drawPipes(d) {
      var IN = GEO.pipeIn, OUT = GEO.pipeOut;

      /* IN：外壳 → 内核（箭头朝内） */
      var on = gstart(['pot', 'temp', 'noise']);
      var wIn = on ? COL.vio : COL.wire;
      line(IN.x, IN.yOut, IN.x, IN.yIn, wIn, 1.6);
      arrowDown(IN.x, IN.yIn - 4, COL.vio, 5);
      /* 端子块 */
      ctx.beginPath();
      ctx.strokeStyle = COL.vio;
      ctx.lineWidth = 1;
      ctx.rect(IN.x - 6, IN.yIn, 12, 9);
      ctx.stroke();
      txt('IN', IN.x + 10, IN.yIn + 16, 8.4, COL.vio, 'left', 700);
      txt('iBias ' + (d.iBias >= 0 ? '+' : '') + d.iBias.toFixed(3) +
        ' · noiseGain ' + d.noiseGain.toFixed(2),
        IN.x + 10, IN.yIn + 27, 6.8, COL.ink2, 'left', 500);
      txt('外壳 → 内核', IN.x + 10, IN.yIn + 37, 6.6, COL.dim, 'left', 500);
      txt('IN', IN.x + 6, IN.yOut + 12, 6.4, COL.dim, 'left', 600);

      /* OUT：内核 → 外壳（箭头朝外） */
      var on2 = gstart(['absorbed']);
      var wOut = on2 ? COL.am : COL.wire;
      line(OUT.x, OUT.yIn, OUT.x, OUT.yOut, wOut, 1.6);
      arrowDown(OUT.x, OUT.yOut - 6, COL.am, 5);
      txt('OUT', OUT.x + 8, OUT.yIn + 24, 8.4, COL.am, 'left', 700);
      txt('drainE ' + d.drainE.toFixed(3), OUT.x + 8, OUT.yIn + 35, 6.8, COL.ink2, 'left', 500);
      txt('absorbed ' + d.absorbed.toFixed(2), OUT.x + 8, OUT.yIn + 45, 6.8, COL.ink2, 'left', 500);
      txt('内核 → 外壳', OUT.x + 8, OUT.yIn + 55, 6.6, COL.dim, 'left', 500);

      hit('noise', IN.x - 8, IN.yIn - 6, 60, 46);
      hit('absorbed', OUT.x - 6, OUT.yIn, 70, 60);
      gend();
    }

    /* ══════════ 11. 示波器 ══════════ */
    function scopePush(d) {
      var t = num(cur && cur.t, tNow);
      var last = ring.length ? ring[ring.length - 1] : null;
      if (last && Math.abs(last.t - t) < 1e-4) {
        last.ch1 = d.raw; last.ch2 = d.lc; last.ch3 = d.pot;
      } else {
        ring.push({ t: t, ch1: d.raw, ch2: d.lc, ch3: d.pot });
        if (ring.length > SCOPE_N) ring.shift();
      }
      lastCh = { ch1: d.raw, ch2: d.lc, ch3: d.pot };
    }

    function autoDiv(v) {
      var steps = [0.25, 0.5, 1, 2, 4], i;
      for (i = 0; i < steps.length; i++) if (v <= steps[i]) return steps[i];
      return 8;
    }

    function drawScope(d) {
      var S = GEO.scope, x0 = S.x0, y0 = S.y0, x1 = S.x1, y1 = S.y1;
      var w = x1 - x0, h = y1 - y0;

      /* 机壳 */
      ctx.beginPath();
      ctx.fillStyle = 'rgba(35,40,56,0.94)';
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 1.2;
      ctx.rect(x0, y0, w, h);
      ctx.fill();
      ctx.stroke();

      /* 标题条 */
      txt('SCOPE', x0 + 8, y0 + 14, 8.6, COL.ink, 'left', 700);
      txt('2s/div', x0 + 52, y0 + 14, 7.4, COL.am, 'left', 600);
      txt('10×8div', x1 - 8, y0 + 14, 6.8, COL.dim, 'right', 500);
      line(x0, y0 + 20, x1, y0 + 20, 'rgba(255,255,255,0.08)', 1);

      /* 三条基线（每条一屏格子） */
      var lanes = [
        { k: 'ch1', name: 'CH1 Σ输出', col: COL.cy, field: 'raw' },
        { k: 'ch2', name: 'CH2 LC节点', col: COL.vio, field: 'lc' },
        { k: 'ch3', name: 'CH3 shell.pot', col: COL.am, field: 'shell.pot' }
      ];
      var gy0 = y0 + 24, gh = (h - 30) / 3;

      var WIN = 20;  /* 20s 窗口，10 格 */
      var lastT = ring.length ? ring[ring.length - 1].t : 0;
      var t0 = lastT - WIN;

      for (var li = 0; li < 3; li++) {
        var lane = lanes[li], ly = gy0 + gh * li, midY = ly + gh / 2;
        /* 网格 */
        ctx.globalAlpha = 0.28 * GA;
        for (var c = 1; c < 10; c++) {
          var gx = x0 + 6 + (w - 12) * c / 10;
          line(gx, ly + 2, gx, ly + gh - 2, COL.faint, 0.7);
        }
        for (var r0 = 1; r0 < 4; r0++) {
          var yy = ly + gh * r0 / 4;
          line(x0 + 6, yy, x1 - 6, yy, COL.faint, 0.7);
        }
        ctx.globalAlpha = 1 * GA;
        line(x0 + 6, midY, x1 - 6, midY, 'rgba(131,139,156,0.5)', 0.8);

        /* 自动量程 */
        var mx = 0.05;
        for (var i2 = 0; i2 < ring.length; i2++) {
          var vv = Math.abs(ring[i2][lane.k]);
          if (vv > mx) mx = vv;
        }
        var div = autoDiv(mx / 2);
        var scale = (gh / 2 - 3) / (div * 2);

        /* 波形 */
        ctx.beginPath();
        ctx.strokeStyle = lane.col;
        ctx.lineWidth = 1.1;
        var started = false;
        for (var i3 = 0; i3 < ring.length; i3++) {
          var pt = ring[i3];
          if (pt.t < t0) continue;
          var px = x0 + 6 + clamp((pt.t - t0) / WIN, 0, 1) * (w - 12);
          var py = midY - clamp(pt[lane.k] * scale, -gh / 2 + 2, gh / 2 - 2);
          if (!started) { ctx.moveTo(px, py); started = true; }
          else ctx.lineTo(px, py);
        }
        ctx.stroke();

        /* 通道说明 + 当前读数 + 量程 */
        txt(lane.name, x0 + 8, ly + 11, 7, lane.col, 'left', 700);
        var val = ring.length ? ring[ring.length - 1][lane.k] : 0;
        txt((val >= 0 ? '+' : '') + val.toFixed(3), x1 - 8, ly + 11, 7.2, lane.col, 'right', 600);
        txt(div + 'V/div', x0 + 8, ly + gh - 4, 6.2, COL.dim, 'left', 500);
        txt('← ' + lane.field, x1 - 8, ly + gh - 4, 6.2, COL.dim, 'right', 500);
        if (li < 2) line(x0 + 2, ly + gh, x1 - 2, ly + gh, 'rgba(131,139,156,0.28)', 0.8);
      }

      /* 时基刻度 */
      txt('−' + WIN + 's', x0 + 8, y1 - 4, 6.2, COL.dim, 'left', 500);
      txt('now', x1 - 8, y1 - 4, 6.2, COL.dim, 'right', 500);
    }

    /* ══════════ 12. 探头（带物理接线） ══════════ */
    function drawProbes(d) {
      var S = GEO.scope;
      CLIPS = [];

      var nodes = {
        ch1: { x: GEO.sum.x1 + 8, y: GEO.sum.apex, col: COL.cy },
        ch2: { x: GEO.lc.x, y: GEO.lc.node, col: COL.vio },
        ch3: { x: GEO.potPad.x, y: GEO.potPad.y, col: COL.am }
      };
      var cable = {
        ch1: [{ x: S.x0, y: 372 }, { x: 428, y: 372 }, { x: 428, y: 254 }],
        ch2: [{ x: S.x0, y: 394 }, { x: 486, y: 394 }, { x: 486, y: 262 }, { x: 506, y: 262 }],
        ch3: [{ x: S.x0, y: 416 }, { x: 636, y: 416 }, { x: 636, y: 320 }, { x: GEO.potPad.x, y: GEO.potPad.y }]
      };
      var names = ['ch1', 'ch2', 'ch3'];

      for (var i = 0; i < names.length; i++) {
        var nm = names[i], nd = nodes[nm], pts = cable[nm];
        ctx.globalAlpha = 0.55 * GA;
        poly(pts, nd.col, 1.1);
        ctx.globalAlpha = 1 * GA;

        /* 红夹：夹在节点上（尖端坐标 = 节点坐标） */
        var tip = pts[pts.length - 1];
        var dist = Math.hypot(tip.x - nd.x, tip.y - nd.y);
        ctx.beginPath();
        ctx.strokeStyle = COL.neg;
        ctx.lineWidth = 1.4;
        ctx.moveTo(tip.x - 5, tip.y - 4);
        ctx.lineTo(tip.x, tip.y);
        ctx.lineTo(tip.x - 5, tip.y + 4);
        ctx.stroke();
        dot(nd.x, nd.y, 2, COL.neg);

        CLIPS.push({
          ch: 'CH' + (i + 1), node: { x: nd.x, y: nd.y }, tip: { x: tip.x, y: tip.y }, dist: dist
        });

        /* 黑夹：夹到 GND 轨 */
        var gx = [452, 468, 484][i];
        var gy = S.y0 + 156 + i * 10;
        ctx.globalAlpha = 0.5 * GA;
        poly([{ x: S.x0, y: gy }, { x: gx, y: gy }, { x: gx, y: GEO.rail.gnd }], 'rgba(54,59,73,0.9)', 1.2);
        ctx.globalAlpha = 1 * GA;
        ctx.beginPath();
        ctx.strokeStyle = '#333845';
        ctx.lineWidth = 1.6;
        ctx.moveTo(gx - 4, GEO.rail.gnd - 5);
        ctx.lineTo(gx, GEO.rail.gnd);
        ctx.lineTo(gx + 4, GEO.rail.gnd - 5);
        ctx.stroke();
        dot(gx, GEO.rail.gnd, 1.8, '#333845');
      }

      /* 屏幕上的三根引出线 */
      for (var j = 0; j < 3; j++) {
        var px = S.x0;
        var py = [372, 394, 416][j];
        dot(px, py, 2, [COL.cy, COL.vio, COL.am][j]);
      }
    }

    /* ══════════ 13. 粒子 ══════════ */
    function buildPaths() {
      PATHS.in = buildPath([{ x: GEO.pipeIn.x, y: GEO.pipeIn.yOut }, { x: GEO.pipeIn.x, y: GEO.pipeIn.yIn }]);
      PATHS.out = buildPath([{ x: GEO.pipeOut.x, y: GEO.pipeOut.yIn }, { x: GEO.pipeOut.x, y: GEO.pipeOut.yOut }]);
      for (var i = 0; i < 4; i++) {
        PATHS['ch' + i] = buildPath([
          { x: GEO.chx[i], y: GEO.rail.vcc },
          { x: GEO.chx[i], y: GEO.chg }
        ]);
      }
      PARTS = [];
      var keys = ['in', 'out', 'ch0', 'ch1', 'ch2', 'ch3'];
      for (var k = 0; k < keys.length; k++) {
        for (var j = 0; j < 3; j++) {
          PARTS.push({ id: keys[k], u: (j / 3 + k * 0.11) % 1 });
        }
      }
    }

    function stepParts(dt, d) {
      if (!d) return;
      var flow = {
        'in': 0.10 + Math.abs(d.iBias) * 0.8 + d.noiseGain * 0.05,
        'out': 0.08 + Math.abs(d.drainE) * 2.2,
        'ch0': 0.10 + Math.abs(d.cTr) * 2.0,
        'ch1': 0.10 + Math.abs(d.cNr) * 2.0,
        'ch2': 0.10 + Math.abs(d.cMd) * 2.0,
        'ch3': 0.10 + Math.abs(d.cTp) * 2.0
      };
      for (var i = 0; i < PARTS.length; i++) {
        var p = PARTS[i];
        p.u += (flow[p.id] || 0.1) * dt * 0.9;
        if (p.u > 1) p.u -= 1;
      }
    }

    function drawParts(d) {
      for (var i = 0; i < PARTS.length; i++) {
        var p = PARTS[i], path = PATHS[p.id];
        if (!path) continue;
        var at = posAt(path, p.u);
        var col = p.id === 'in' ? COL.vio : (p.id === 'out' ? COL.am : COL.cy);
        ctx.globalAlpha = 0.85 * GA;
        dot(at.x, at.y, 1.5, col);
        ctx.globalAlpha = 1 * GA;
      }
    }

    /* ══════════ 12. 外化 EXPRESSION（第三层） ══════════
       这一块只映照 core/mood.js read() 交出来的那份快照：
       原型、七维、原型历史带。一个数字都不在这里重算。 */
    function rrPath(x0, y0, x1, y1, r) {
      ctx.beginPath();
      ctx.moveTo(x0 + r, y0);
      ctx.lineTo(x1 - r, y0);
      ctx.quadraticCurveTo(x1, y0, x1, y0 + r);
      ctx.lineTo(x1, y1 - r);
      ctx.quadraticCurveTo(x1, y1, x1 - r, y1);
      ctx.lineTo(x0 + r, y1);
      ctx.quadraticCurveTo(x0, y1, x0, y1 - r);
      ctx.lineTo(x0, y0 + r);
      ctx.quadraticCurveTo(x0, y0, x0 + r, y0);
      ctx.closePath();
    }

    function sgn(v) { return v > 0 ? '+' : (v < 0 ? '−' : '±'); }
    function signed(v, d) { return sgn(v) + Math.abs(num(v)).toFixed(d == null ? 3 : d); }
    function pctStr(v) { return sgn(v) + Math.abs(num(v)).toFixed(1) + '%'; }

    /* 极性 → 颜色：正向暖、中性灰、负向冷 */
    function polarCol(s) {
      return s === 'positive' ? COL.hot : (s === 'negative' ? COL.vio : COL.ink2);
    }

    /* 七维分四族：暖核心（唤醒/压强）、琥珀（张力/潮汐）、青瓷（耗散/开放）、灰玫瑰（效价） */
    var DIMC = {
      mar: '#EE9A82', mpr: '#EE9A82',
      mte: '#E6C283', mti: '#E6C283',
      mfa: '#7FC3BA', mop: '#7FC3BA',
      mva: '#B79EA8'
    };

    /* 60 秒真时间窗的 sparkline：横轴是 tNow，不是采样序号 */
    function tinySpark(k, x0, x1, y0, y1, col, vmin, vmax) {
      var a = spark[k], tt = sparkT[k];
      if (!a || !tt || a.length < 2) return;
      var t0 = tNow - SPARK_WIN;
      var i0 = 0;
      while (i0 < tt.length - 1 && tt[i0] < t0) i0++;
      if (a.length - i0 < 2) return;
      var w = x1 - x0, h = y1 - y0;
      ctx.beginPath();
      ctx.strokeStyle = col;
      ctx.lineWidth = 0.9;
      var started = false;
      for (var i = i0; i < a.length; i++) {
        var u = clamp((tt[i] - t0) / SPARK_WIN, 0, 1);
        var v = clamp((num(a[i]) - vmin) / (vmax - vmin), 0, 1);
        var px = x0 + u * w, py = y1 - v * h;
        if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }

    function drawExpression(d) {
      var E = GEO.expr;
      var m = moodCur;

      /* 板体 */
      ctx.globalAlpha = 1;
      rrPath(E.x0, E.y0, E.x1, E.y1, 8);
      ctx.fillStyle = 'rgba(35,40,56,0.94)';
      ctx.fill();
      ctx.strokeStyle = COL.faint;
      ctx.lineWidth = 1;
      ctx.stroke();
      /* 板体四角的接线柱刻痕：跟机芯板同一个语言 */
      var cc = [E.x0 + 5, E.y0 + 5, E.x1 - 5, E.y1 - 5];
      ctx.globalAlpha = 0.8;
      line(E.x0 + 5, E.y0 + 5, E.x0 + 13, E.y0 + 5, COL.dim, 1);
      line(E.x0 + 5, E.y0 + 5, E.x0 + 5, E.y0 + 13, COL.dim, 1);
      line(E.x1 - 5, E.y0 + 5, E.x1 - 13, E.y0 + 5, COL.dim, 1);
      ctx.globalAlpha = 1;

      txt('C · 外化表现', E.x0 + 8, E.y0 + 15, 7.4, COL.ink2, 'left', 600);
      /* 外化挂在 C 上：标题右侧直接报 C 此刻在推进还是在歇、还剩多少劲 */
      var enT = (m && m.energy) ? m.energy : null;
      /* 困意那一格：慢账没送到就不写这一格，不拿疲劳顶上去冒名 */
      var dpv = (enT && typeof enT.drowsy === 'number' && isFinite(enT.drowsy)) ? enT.drowsy : null;
      var dpTxt = (dpv === null) ? ''
        : (' · 困 ' + Math.round(clamp(dpv, 0, 1) * 100) + '%' + (enT.drowsyDir < 0 ? '↓' : '↑'));
      txt(enT
        ? ('C ' + (enT.phase === 'repair' ? '修复' : '推进') + ' · 水位 ' + Math.round(num(enT.e) * 100) + '% · 疲劳 ' + Math.round(num(enT.fatigue) * 100) + '%' + dpTxt)
        : '3rd layer · 只读', E.x1 - 8, E.y0 + 15, 6.2, enT ? polarCol(enT.phase === 'repair' ? 'negative' : 'positive') : COL.faint, 'right', 500);
      line(E.x0 + 8, E.y0 + 21, E.x1 - 8, E.y0 + 21, COL.faint, 0.8);

      if (!m) {
        txt('外化层数据未到（读 /mood）', E.x0 + 10, E.y0 + 42, 7.2, COL.neg, 'left', 600);
        txt('提交后等下一帧推送', E.x0 + 10, E.y0 + 55, 5.8, COL.dim, 'left', 400);
        return;
      }

      var ar = m.archetype || {}, fb = m.feedback || {}, dm = m.dims || {};
      var pc = polarCol(ar.valenceSign);
      var it = clamp(num(ar.intensity), 0, 1);

      /* ── 原型：符号 + 名字 + 极性 + 驻留 + 置信 ── */
      gstart(['mIn', 'mDw', 'mCf']);
      A(1);
      txt(String(ar.key || '?'), E.x0 + 10, E.y0 + 74, 30, pc, 'left', 700);
      txt(String(ar.name || '—'), E.x0 + 44, E.y0 + 44, 12, COL.ink, 'left', 600);
      var pol = ar.valenceSign === 'positive' ? '正向 · 暖'
        : (ar.valenceSign === 'negative' ? '负向 · 冷' : '中性 · 灰');
      txt(pol, E.x0 + 44, E.y0 + 55, 6.2, pc, 'left', 600);
      txt('dwell ' + num(ar.dwell).toFixed(1) + 's', E.x0 + 44, E.y0 + 69, 6.8, COL.ink2, 'left', 500);
      txt('conf  ' + num(ar.confidence).toFixed(2), E.x0 + 44, E.y0 + 81, 6.8, COL.ink2, 'left', 500);

      /* 强度环：弧长 = intensity */
      var rcx = E.x1 - 32, rcy = E.y0 + 54, rr = 16;
      ctx.beginPath();
      ctx.strokeStyle = COL.faint;
      ctx.lineWidth = 2.4;
      ctx.arc(rcx, rcy, rr, 0, TAU);
      ctx.stroke();
      ctx.beginPath();
      ctx.strokeStyle = pc;
      ctx.lineWidth = 2.8;
      ctx.arc(rcx, rcy, rr, -Math.PI / 2, -Math.PI / 2 + TAU * it);
      ctx.stroke();
      txt(it.toFixed(2), rcx, rcy + 2.6, 7.6, COL.ink, 'center', 600);
      txt('intens', rcx, rcy + 29, 5.6, COL.faint, 'center', 500);

      hit('mDw', E.x0 + 42, E.y0 + 58, 118, 12);
      hit('mCf', E.x0 + 42, E.y0 + 70, 118, 12);
      hitC('mIn', rcx, rcy, 20);
      gend();

      /* ── 七维：条 + 来源标注 + 60s sparkline ── */
      txt('七维 · 来源字段 → 值', E.x0 + 8, E.y0 + 100, 6.2, COL.faint, 'left', 600);
      txt('60s', E.x1 - 8, E.y0 + 100, 5.8, COL.faint, 'right', 500);

      var x0d = E.x0 + 8, xBar0 = E.x0 + 37, xBar1 = E.x0 + 93, xSrc = E.x0 + 97,
        xSp0 = E.x0 + 149, xSp1 = E.x0 + 194, xVal = E.x1 - 8;
      for (var i = 0; i < DIMROWS.length; i++) {
        var R = DIMROWS[i], k = R.k;
        var v = clamp(num(dm[R.key]), 0, 1);
        var col = DIMC[k] || COL.ink2;
        var ry = E.y0 + 106 + i * 17;
        gstart([k]);
        A(1);
        txt(R.key, x0d, ry + 6.4, 6.4, COL.ink2, 'left', 500);
        txt(R.src, xSrc, ry + 6.2, 5.0, COL.faint, 'left', 400);
        txt(v.toFixed(2), xVal, ry + 6.4, 6.0, col, 'right', 600);
        /* 槽 + 条 */
        ctx.globalAlpha = 0.5 * GA;
        line(xBar0, ry + 9, xBar1, ry + 9, COL.faint, 1);
        ctx.globalAlpha = 1 * GA;
        line(xBar0, ry + 9, xBar0 + (xBar1 - xBar0) * v, ry + 9, col, 2.4);
        /* 60 秒怎么变 */
        tinySpark(k, xSp0, xSp1, ry + 5, ry + 13, col, 0, 1);
        hit(k, E.x0 + 4, ry - 1, E.x1 - E.x0 - 8, 16);
        gend();
      }

      /* ── 原型历史带：最近 30 次切换，宽 = intensity ── */
      var hy = E.y0 + 232;
      gstart(['mHst']);
      A(1);
      txt('原型历史带 · 最近 ' + (m.historyCap || 30) + ' 次切换', E.x0 + 8, hy, 6.2, COL.faint, 'left', 600);
      var hist = (m.history && m.history.length) ? m.history : [];
      var bandY0 = hy + 4, bandY1 = hy + 18;
      line(E.x0 + 8, bandY1, E.x1 - 8, bandY1, COL.faint, 0.8);
      if (!hist.length) {
        txt('尚无切换（本实例还没换过原型）', E.x0 + 10, bandY0 + 9, 5.8, COL.dim, 'left', 400);
      } else {
        var bw = 0, wsum = 0, j;
        for (j = 0; j < hist.length; j++) wsum += 0.3 + clamp(num(hist[j].intensity), 0, 1);
        var span = (E.x1 - 8) - (E.x0 + 8);
        for (j = 0; j < hist.length; j++) {
          var h1 = hist[j];
          var it2 = clamp(num(h1.intensity), 0, 1);
          var wj = span * (0.3 + it2) / Math.max(1e-6, wsum);
          var hc = polarCol(h1.valenceSign);
          ctx.globalAlpha = (0.30 + 0.60 * it2) * GA;
          ctx.fillStyle = hc;
          ctx.fillRect(E.x0 + 8 + bw, bandY0, Math.max(1.2, wj - 0.6), bandY1 - bandY0);
          if (hl === 'mHst' && hoverInfo && hoverInfo.i === j) {
            ctx.globalAlpha = 1 * GA;
            ctx.strokeStyle = COL.ink;
            ctx.lineWidth = 1;
            ctx.strokeRect(E.x0 + 8 + bw, bandY0, Math.max(1.2, wj - 0.6), bandY1 - bandY0);
          }
          hit('mHst', E.x0 + 8 + bw, bandY0 - 2, Math.max(1.2, wj), (bandY1 - bandY0) + 4, {
            i: j,
            dwell: num(h1.dwell).toFixed(1),
            from: (h1.fromKey || '?') + ' ' + (h1.fromName || ''),
            to: (h1.toKey || '?') + ' ' + (h1.toName || ''),
            dims: h1.dims || {}
          });
          bw += wj;
        }
      }
      ctx.globalAlpha = 1 * GA;

      /* 悬停提示：切换时的驻留时长 + 当时的七维 */
      if (hl === 'mHst' && hoverInfo) {
        var o = hoverInfo, dd = o.dims || {};
        var l1 = o.dwell + 's  ' + o.from + ' → ' + o.to;
        var l2 = 'A ' + num(dd.arousal).toFixed(2) + '  V ' + num(dd.valence).toFixed(2) +
          '  T ' + num(dd.tension).toFixed(2) + '  F ' + num(dd.fatigue).toFixed(2) +
          '  P ' + num(dd.pressure).toFixed(2) + '  O ' + num(dd.openness).toFixed(2) +
          '  Td ' + num(dd.tidal).toFixed(2);
        ctx.font = '500 6.2px ' + MONO;
        var tw = Math.max(ctx.measureText(l1).width, ctx.measureText(l2).width) + 10;
        var tx = clamp(E.x0 + 8, E.x0 + 4, E.x1 - 8 - tw);
        rrPath(tx, bandY0 - 30, tx + tw, bandY0 - 4, 3);
        ctx.globalAlpha = 0.96;
        ctx.fillStyle = '#12141A';
        ctx.fill();
        ctx.strokeStyle = COL.dim;
        ctx.lineWidth = 0.8;
        ctx.stroke();
        ctx.globalAlpha = 1;
        txt(l1, tx + 5, bandY0 - 20, 6.2, COL.ink, 'left', 600);
        txt(l2, tx + 5, bandY0 - 9, 5.8, COL.ink2, 'left', 400);
      }
      gend();

      /* ── 反向 input 的读数（线的画法见 drawFeedback） ── */
      gstart(['mBias', 'mMu', 'mNg']);
      A(1);
      var bias = num(fb.moodBias);
      txt('moodBias ' + signed(bias, 3), E.x0 + 8, E.y0 + 266, 8, COL.am, 'left', 600);
      txt('Δμ ' + pctStr(fb.muPct) + '   Δnoise ' + pctStr(fb.noisePct),
        E.x0 + 8, E.y0 + 279, 7, COL.ink, 'left', 500);
      txt('μ += 0.055·moodBias  ·  noiseGain ×(1+0.28·|−moodBias|)',
        E.x0 + 8, E.y0 + 291, 5.4, COL.faint, 'left', 400);
      hit('mBias', E.x0 + 6, E.y0 + 256, E.x1 - E.x0 - 12, 14);
      hit('mMu', E.x0 + 6, E.y0 + 268, 96, 14);
      hit('mNg', E.x0 + 104, E.y0 + 268, 116, 14);
      gend();
    }

    /* ══════════ 13. 反向 input 回流线（外化 → 内核 pulse） ══════════
       与正向信号流（实线、从左到右）刻意相反：虚线 + 反向箭头。
       线宽与亮度随 |moodBias| 涨落 —— 偏置越大，回灌越重。 */
    /* ══════════ 12½. C 层外壳：把 B（连同里面的 A）包起来的那层总能 ══════════
       它不是一个元件，所以不占元件位——只沿着膜的外缘画四条细带：
       亮起来的那一段 = 此刻还剩多少劲；带的颜色 = 它在推进还是在歇。
       左边那个小横杠是标尺：水位跌到它以下就换相，而这根杠自己会漂，
       不看钟点、不问白天黑夜。 */
    function drawEnergyShell(d) {
      var m = moodCur;
      var en = (m && m.energy) ? m.energy : null;
      if (!en) return;
      var V = GEO.ves, pad = 6;
      var x0 = V.x0 - pad, y0 = V.y0 - pad, x1 = V.x1 + pad, y1 = V.y1 + pad;
      var e = clamp(num(en.e), 0, 1);
      var repair = en.phase === 'repair';
      var col = repair ? COL.vio : COL.hot;

      /* 壳的底：四条很淡的线。这一层一直在，只是不一定有劲 */
      ctx.globalAlpha = 0.28 * GA;
      ctx.strokeStyle = COL.faint;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0, y0); ctx.lineTo(x1, y0);
      ctx.lineTo(x1, y1); ctx.lineTo(x0, y1);
      ctx.closePath();
      ctx.stroke();

      /* 有劲的那一段：从左上角顺时针点亮，点多少按水位算 */
      var per = 2 * ((x1 - x0) + (y1 - y0));
      var lit = per * e;
      var edges = [
        [x0, y0, x1, y0],
        [x1, y0, x1, y1],
        [x1, y1, x0, y1],
        [x0, y1, x0, y0]
      ];
      var acc = 0, i;
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.globalAlpha = (repair ? 0.55 : 0.85) * GA;
      ctx.strokeStyle = col;
      for (i = 0; i < edges.length && acc < lit; i++) {
        var sg = edges[i];
        var len = Math.abs(sg[2] - sg[0]) + Math.abs(sg[3] - sg[1]);
        var use = Math.min(len, lit - acc);
        if (use <= 0) continue;
        var tx = sg[0] + (sg[2] - sg[0]) * (use / len);
        var ty = sg[1] + (sg[3] - sg[1]) * (use / len);
        ctx.beginPath(); ctx.moveTo(sg[0], sg[1]); ctx.lineTo(tx, ty); ctx.stroke();
        acc += use;
      }
      ctx.lineCap = 'butt';

      /* 标尺：水位掉到这条杠以下就换相 */
      var ry = y1 - (y1 - y0) * clamp(num(en.rub), 0, 1);
      line(x0 - 5, ry, x0 - 1, ry, COL.ink2, 1.6);

      /* 歇着的时候左下角一颗弱豆：越亮说明这一歇越接近走完 */
      if (repair) {
        var k = clamp(num(en.phaseAge) / Math.max(1, num(en.lastRepair, 1)), 0, 1);
        ctx.globalAlpha = (0.18 + 0.55 * k) * GA;
        ctx.fillStyle = COL.vio;
        ctx.beginPath();
        ctx.arc(x0 + 4, y1 - 5, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1 * GA;
    }

    function drawFeedback(d) {
      var F = GEO.fbLine;
      var m = moodCur, fb = m && m.feedback ? m.feedback : null;
      var bias = fb ? num(fb.moodBias) : 0;
      var mag = clamp(Math.abs(bias), 0, 1);
      var known = !!fb;
      var col = !known ? COL.dim : (bias >= 0 ? COL.am : COL.vio);
      var lw = 1 + 2.2 * mag;
      var dash = [4, 3];

      gstart(['mBias', 'mMu', 'mNg']);
      A(known ? (0.34 + 0.62 * mag) : 0.30);

      /* 三段直角走廊：出板 → 沿壁下行 → 横穿腔体 → 扎进膜电位 */
      line(F.exit.x, F.exit.y, F.corner1.x, F.corner1.y, col, lw, dash);
      line(F.corner1.x, F.corner1.y, F.corner2.x, F.corner2.y, col, lw, dash);
      line(F.corner2.x, F.corner2.y, F.corner3.x, F.corner3.y, col, lw, dash);
      line(F.corner3.x, F.corner3.y, F.goal.x, F.goal.y, col, lw, dash);

      /* 反向箭头：全部朝向内核（左 / 下）
         每个箭头都落在所属线段区间内，不许越出走廊 */
      var s2 = 3.2 + 1.8 * mag;
      arrow(626, F.corner1.y, -1, col, s2);                    /* 出板段 644→606：朝左 */
      arrowDown(F.corner1.x, F.corner1.y + 42, col, s2);       /* 竖段 310→384：朝下 */
      arrow(540, F.corner2.y, -1, col, s2);                    /* 横穿段 606→334：朝左 */
      arrow(440, F.corner2.y, -1, col, s2);
      arrow(F.goal.x + 4, F.goal.y - 12, -1, col, s2 + 1.2);   /* 终点扎进膜电位 */
      A(1);

      /* 线上读数：全部落在走廊下方 / 上方的空白带，只占 x 334-500，
         不跨 LC 地线（x=556），也不压 LIF 的 μ 源与比较器标签 */
      ctx.globalAlpha = 1 * GA;
      var vl = known ? ('moodBias ' + signed(bias, 3)) : 'moodBias —';
      txt('INPUT · 外化回流', F.corner3.x, 358, 6.2, col, 'left', 600);
      netTag(F.corner3.x, 404, vl, col, 'left');
      txt('μ += 0.055·moodBias · noise ×(1+0.28·|−moodBias|)',
        F.corner3.x, 420, 5.4, COL.faint, 'left', 400);

      hit('mBias', 598, 306, 20, 82);
      hit('mMu', 332, 398, 96, 12);
      hit('mNg', 332, 414, 160, 12);
      gend();
    }


    function drawAll(d) {
      HITS = [];
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      /* 底 */
      ctx.fillStyle = '#0B0D12';
      ctx.fillRect(0, 0, W, H);

      ctx.save();
      ctx.translate(ox, oy);
      ctx.scale(sc, sc);

      /* 画布内底色：横向有富余时一并铺到可视右缘 */
      var visR = (W - ox) / sc;
      ctx.fillStyle = '#232838';
      ctx.fillRect(0, 0, Math.max(LW, visR), LH);

      /* 右锚：横向富余全部让给右侧两块板（外化 / 示波）——
         两块板右缘贴住画布右缘（离侧栏 12 逻辑像素），
         同时把板左缘与腔壁（膜）右缘之间的走廊拉开，
         不再压住膜边那几条读数。 */
      var roff = clamp(visR - 12 - 868, 0, 120);
      GEO.expr.x0 = 644 + roff;
      GEO.expr.x1 = 868 + roff;
      GEO.scope.x0 = 646 + roff;
      GEO.scope.x1 = 868 + roff;
      GEO.fbLine.exit.x = GEO.expr.x0;

      drawEnergyShell(d);   /* 最外面这一层，画在最底下，不抢膜与芯的线 */
      drawVessel(d);
      drawRails(d);
      drawChains(d);
      drawSum(d);
      drawCell(d);
      drawLC(d);
      drawLIF(d);
      drawCnt(d);
      drawPorts(d);
      drawPipes(d);
      drawParts(d);
      drawScope(d);
      drawExpression(d);
      drawFeedback(d);
      drawProbes(d);

      /* 图例：这张图怎么读 */
      ctx.globalAlpha = 0.9 * GA;
      txt('元件挂在两轨之间 · 圆点是接头 · 线是导线 · 两只夹子是探头',
        INNER.x0 + 176, INNER.y1 - 8, 6.8, COL.faint, 'left', 500);
      ctx.globalAlpha = 1 * GA;

      ctx.restore();
    }

    /* ══════════ 侧栏 ══════════ */
    function makeRow(k, label, hint, host) {
      var row = document.createElement('div');
      row.className = 'r';
      row.setAttribute('data-k', k);
      row.innerHTML =
        '<span class="k">' + label + '</span>' +
        '<span class="bar"><i></i></span>' +
        '<canvas class="spark" width="52" height="24"></canvas>' +
        '<span class="v">—</span>';
      row.__v = row.querySelector('.v');
      row.__bar = row.querySelector('.bar > i');
      row.__spark = row.querySelector('.spark');
      row.__sctx = row.__spark.getContext('2d');
      if (hint) row.title = hint;

      row.addEventListener('mouseenter', function () { setHl(k, row); });
      row.addEventListener('mouseleave', function () { setHl(null); });

      (host || document.body).appendChild(row);
      rowsByKey[k] = row;
      nodesAll.push({ k: k, n: row });
      spark[k] = [];
      return row;
    }

    function buildDom() {
      nodesAll = [];
      rowsByKey = {};
      var hosts = {
        state: stateEl, beat: beatEl, shell: shellEl, mixer: mixerEl, life: lifeEl,
        expression: exprEl
      };
      for (var i = 0; i < GROUPS.length; i++) {
        var g = GROUPS[i];
        var host = hosts[g.id];
        if (!host) continue;
        host.innerHTML = '';
        for (var j = 0; j < g.rows.length; j++) {
          var r = g.rows[j];
          makeRow(r.k, r.label, r.hint, host);
        }
      }
    }

    /* ══════════ 接入层（intero）══════════
       这一格是"Agent 从这颗心读到的那一面"：GET /digest 一次取齐体感句、行为预算、
       最近事件、自传条数，以及可直接塞进 system prompt 的成品段落。
       唯一的写动作是按钮上的 POST /nudge —— 只碰一下，不能设值。
       读数全部来自服务端算好的结果，前端不换算、不改写。 */
    var ioEls = null, ioTimer = 0, ioBusy = false, ioPolls = 0, ioOk = false, ioNudgeNote = '';
    /* 近事时间线用：外部做过的事（/deeds）+ 上一份 digest 快照，两者谁先到都能重画 */
    var ioDeeds = [], ioDeedsAt = 0, ioLastDigest = null;

    function ioPad(n) { return (n < 10 ? '0' : '') + n; }
    function ioClock(at) {
      var t = num(at, 0);
      if (!t) return '--:--:--';
      var d = new Date(t);
      return ioPad(d.getHours()) + ':' + ioPad(d.getMinutes()) + ':' + ioPad(d.getSeconds());
    }
    function ioAge(ms) {
      var s = Math.max(0, Math.round(num(ms, 0) / 1000));
      return s < 60 ? s + 's' : Math.round(s / 60) + 'm';
    }

    /* 面板上说给人看的时间：12 秒前 / 3 分钟前，不带 s、m 这种尾巴 */
    function ioAgeZh(ms) {
      var s = Math.max(0, Math.round(num(ms, 0) / 1000));
      if (s < 60) return s + ' 秒前';
      var m = Math.round(s / 60);
      return m < 60 ? m + ' 分钟前' : Math.round(m / 60) + ' 小时前';
    }

    function buildIntero() {
      if (!interoEl || ioEls) return;
      interoEl.innerHTML =
        '<div class="io-wrap">' +
          '<div class="io-live" id="ioLive"><i></i><span id="ioLiveTxt">在连…</span></div>' +
          /* 第一眼要读到的不是数字，是它此刻的样子 */
          '<div class="io-sent" id="ioSent">—</div>' +
          '<div id="ioWants"></div>' +
          /* 第二眼：最近发生了什么（身体的翻面 + 我们对它做的事，同一根时间线） */
          '<div class="io-lbl">近事 · 它和我们都干了什么</div>' +
          '<div class="io-feed" id="ioFeed">—</div>' +
          /* 第三眼：这些数值缩成一句，不再占满屏 */
          '<div class="io-line" id="ioLine">—</div>' +
          '<div class="io-nudge">' +
            '<button data-amp="-0.08">轻碰 −</button>' +
            '<button data-amp="0.08">轻碰 ＋</button>' +
            '<button data-amp="0.22">重一点 ＋</button>' +
          '</div>' +
          '<div class="io-msg" id="ioMsg">它只能被碰一下，不能被设值</div>' +
          '<details class="io-more"><summary>给 Agent 的那段 prompt</summary>' +
            '<pre class="io-prompt" id="ioPrompt">—</pre>' +
            '<button class="io-copy" id="ioCopy">复制这段</button>' +
          '</details>' +
        '</div>';

      ioEls = {
        live: interoEl.querySelector('#ioLive'),
        liveTxt: interoEl.querySelector('#ioLiveTxt'),
        sent: interoEl.querySelector('#ioSent'),
        wants: interoEl.querySelector('#ioWants'),
        feed: interoEl.querySelector('#ioFeed'),
        line: interoEl.querySelector('#ioLine'),
        msg: interoEl.querySelector('#ioMsg'),
        prompt: interoEl.querySelector('#ioPrompt'),
        copy: interoEl.querySelector('#ioCopy')
      };

      var btns = interoEl.querySelectorAll('.io-nudge button');
      for (var i = 0; i < btns.length; i++) {
        btns[i].addEventListener('click', function () {
          nudge(parseFloat(this.getAttribute('data-amp')));
        });
      }
      ioEls.copy.addEventListener('click', function () {
        var txt = ioEls.prompt.textContent || '';
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(txt).then(function () {
            ioEls.copy.textContent = '已复制';
            setTimeout(function () { ioEls.copy.textContent = '复制这段'; }, 1400);
          }, function () { ioEls.copy.textContent = '失败，手动选'; });
        } else {
          ioEls.copy.textContent = '手动选中复制';
        }
      });
      pullDeeds();
    }

    /* 「刚刚／12 分钟前」比 03:05:45 更像活着 */
    function ioAgo(ms) {
      if (!ms) return '';
      var s = Math.max(0, Math.round((Date.now() - ms) / 1000));
      if (s < 45) return '刚刚';
      if (s < 3600) return Math.round(s / 60) + ' 分钟前';
      if (s < 86400) return Math.round(s / 3600) + ' 小时前';
      return Math.round(s / 86400) + ' 天前';
    }

    /* 外部做过的事：/deeds 只读磁盘日志，拉不到就不显示，不占位不说话 */
    function pullDeeds() {
      fetch('/deeds?n=12', { cache: 'no-store' })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          ioDeeds = (d && d.deeds) ? d.deeds : [];
          ioDeedsAt = (d && d.at) || Date.now();
          if (ioLastDigest) renderIntero(ioLastDigest);
        })
        .catch(function () { ioDeeds = []; });
    }

    function setIoMsg(text, kind) {
      if (!ioEls) return;
      ioEls.msg.textContent = text;
      ioEls.msg.className = 'io-msg' + (kind ? ' ' + kind : '');
    }

    function renderIntero(d) {
      if (!ioEls || !d) return;
      ioLastDigest = d;
      var f = d.feeling || {};
      var b = d.budget || {};
      ioOk = !!f.ok;

      ioEls.live.className = 'io-live' + (f.ok ? ' on' : '');
      ioEls.liveTxt.textContent = f.ok
        ? ('它还在跑 · 上次说话 ' + ioAgeZh(d.hostAgeMs != null ? d.hostAgeMs : 0) + (f.stale ? '（有点旧了）' : ''))
        : ('没接上 · ' + (f.error || '内核那边没声了'));

      ioEls.sent.textContent = d.body || '—';

      /* wants：有就一行小字，没有就不占地方 */
      var wants = (d.wants && d.wants.length) ? d.wants : [];
      var wh = '';
      for (var i = 0; i < wants.length; i++) wh += '<div class="io-want">' + wants[i] + '</div>';
      ioEls.wants.innerHTML = wh;

      /* 合并时间线：身体自己的翻面（k='body'）+ 我们做过的事（k='act'） */
      var rows = [];
      var evs = d.events || [];
      for (var j = 0; j < evs.length; j++) {
        rows.push({ at: evs[j].at, text: evs[j].text || '', k: 'body' });
      }
      for (var m = 0; m < ioDeeds.length; m++) {
        rows.push({ at: ioDeeds[m].at, text: ioDeeds[m].text || '', k: 'act' });
      }
      rows.sort(function (a, z) { return (z.at || 0) - (a.at || 0); });
      var fh = '';
      for (var n = 0; n < rows.length && n < 6; n++) {
        fh += '<div class="io-row ' + rows[n].k + '">' +
          '<s>' + ioAgo(rows[n].at) + '</s>' +
          '<span>' + rows[n].text + '</span>' +
          '</div>';
      }
      ioEls.feed.innerHTML = fh || '<div class="io-row none"><s>—</s><span>还没什么动静：它一直在正常跳。</span></div>';

      /* 预算压成一句，可做/别接用颜色区分 */
      if (b.ok) {
        ioEls.line.innerHTML =
          '并发≤' + num(b.concurrency) +
          ' · 单轮≤' + num(b.maxSteps) + ' 步 · ' +
          '<b class="' + (b.allowHighRisk ? 'yes' : 'no') + '">' + (b.allowHighRisk ? '可做高风险' : '高风险暂缓') + '</b> · ' +
          '<b class="' + (b.allowLongTask ? 'yes' : 'no') + '">' + (b.allowLongTask ? '可接长任务' : '别接长任务') + '</b>' +
          ' · 说话' + ({ normal: '照常', terse: '极简', slow: '放缓' }[b.replyStyle] || '照常');
      } else {
        ioEls.line.textContent = '预算读不到 —— 它那边没声了';
      }

      ioEls.prompt.textContent = d.prompt || '（接入层未挂上，没有 prompt 段可给）';
    }

    function pullIntero() {
      if (!interoEl) return;
      var t = Date.now();
      fetch('/digest', { cache: 'no-store' })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          ioPolls++;
          if (d && d.at) d.hostAgeMs = t - d.at;
          renderIntero(d);
        })
        .catch(function (e) {
          ioOk = false;
          if (ioEls) {
            ioEls.live.className = 'io-live';
            ioEls.liveTxt.textContent = '没接上 · 读不到它此刻的样子';
            setIoMsg('连不上宿主：' + (e && e.message ? e.message : 'fetch failed'), 'warn');
          }
        });
      pullDeeds();
    }

    function nudge(amp) {
      if (!interoEl || !isFinite(amp) || ioBusy) return;
      ioBusy = true;
      setIoMsg('正在碰它…', '');
      fetch('/nudge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amp: amp, source: 'panel', why: '页面上手动碰一下' })
      })
        .then(function (r) { return r.json(); })
        .then(function (o) {
          ioBusy = false;
          if (o && o.ok) {
            ioNudgeNote = '已碰 ' + (o.applied > 0 ? '+' : '') + o.applied;
            setIoMsg(ioNudgeNote + '（上限 ±' + o.limit + '）', 'good');
            pullIntero();
          } else {
            var code = (o && o.retryAfterMs) ? '它不想被碰：' : '没碰成：';
            ioNudgeNote = '被拒';
            setIoMsg(code + ((o && o.error) || '未知原因'), 'warn');
          }
        })
        .catch(function () {
          ioBusy = false;
          setIoMsg('请求没发出去：宿主可能已经停了', 'warn');
        });
    }

    function startIntero() {
      if (!interoEl) return;
      buildIntero();
      pullIntero();
      if (ioTimer) clearInterval(ioTimer);
      ioTimer = setInterval(pullIntero, 2500);
    }

    function stopIntero() {
      if (ioTimer) { clearInterval(ioTimer); ioTimer = 0; }
    }

    function setHl(k) {
      hl = k;
      /* 画布 → 侧栏：遍历平铺的 nodesAll，不按组名遍历 */
      for (var i = 0; i < nodesAll.length; i++) {
        nodesAll[i].n.classList.toggle('hi', hl != null && nodesAll[i].k === hl);
      }
    }

    function pushSpark(k, v) {
      var a = spark[k];
      if (!a) { a = spark[k] = []; }
      var t = sparkT[k];
      if (!t) { t = sparkT[k] = []; }
      a.push(v);
      t.push(tNow);
      if (a.length > 900) { a.shift(); t.shift(); }
    }

    function drawSpark(row, k, col) {
      var c = row.__spark, g = row.__sctx;
      var w = c.width, h = c.height;
      g.clearRect(0, 0, w, h);
      var a = spark[k] || [], tt = sparkT[k] || [];
      if (a.length < 2) return;
      /* 只画最近 60 秒 */
      var t0 = tNow - SPARK_WIN, i0 = 0;
      while (i0 < tt.length - 1 && tt[i0] < t0) i0++;
      var n = a.length - i0;
      if (n < 2) return;
      var mn = 1e9, mx = -1e9, i;
      for (i = i0; i < a.length; i++) { if (a[i] < mn) mn = a[i]; if (a[i] > mx) mx = a[i]; }
      if (mx - mn < 1e-6) { mx += 0.5; mn -= 0.5; }
      g.beginPath();
      g.strokeStyle = col || COL.cy;
      g.lineWidth = 1;
      for (i = i0; i < a.length; i++) {
        var u = clamp((tt[i] - t0) / SPARK_WIN, 0, 1);
        var x = u * (w - 2) + 1;
        var y = h - 2 - ((a[i] - mn) / (mx - mn)) * (h - 4);
        if (i === i0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.stroke();
    }

    function fmtAge(sec) {
      if (sec < 60) return Math.round(sec) + 's';
      var m = Math.floor(sec / 60), h = Math.floor(m / 60);
      if (h < 1) return m + 'm';
      return h + 'h' + (m % 60) + 'm';
    }

    function renderDom(d) {
      if (!d) return;
      var vals = {
        /* state */
        cap: [d.cap.toFixed(3), '#EE9A82'],
        tone: [d.tone.toFixed(3), '#EE9A82'],
        bpm: [d.bpm.toFixed(1), '#E8ECF3'],
        phase: [d.phase === 'discharge' ? 'discharge' : 'charge', d.phase === 'discharge' ? '#E6C283' : '#EE9A82'],
        glow: [d.glow.toFixed(2), '#E8ECF3'],
        drift: [d.drift.toFixed(2), '#E8ECF3'],
        idle: [d.idle ? 'yes' : 'no', d.idle ? '#E6C283' : '#AEB6C6'],
        age: [fmtAge(d.age), '#AEB6C6'],

        /* beat */
        v: [d.v.toFixed(3), '#B79EA8'],
        thresh: [d.thresh.toFixed(2), '#E6C283'],
        refractory: [d.refractory.toFixed(2) + 's', '#AEB6C6'],
        interval: [d.interval > 0 ? d.interval.toFixed(2) + 's' : '—', '#E8ECF3'],
        hrv: [d.hrv > 0 ? d.hrv.toFixed(2) + 's' : '—', '#E8ECF3'],
        beats: [String(d.beats), '#E8ECF3'],

        /* shell */
        pot: [d.pot.toFixed(2), '#E8ECF3'],
        temp: [d.temp.toFixed(2), '#E8ECF3'],
        noise: [d.noise.toFixed(2), '#AEB6C6'],
        absorbed: [d.absorbed.toFixed(2), '#E6C283'],
        tidal: [d.tidal.toFixed(2), '#E6C283'],

        /* mixer */
        tr: [d.layers.tr.toFixed(3), '#E8ECF3'],
        nr: [d.layers.nr.toFixed(3), '#7FC3BA'],
        md: [d.layers.md.toFixed(3), '#B79EA8'],
        tp: [d.layers.tp.toFixed(3), '#E6C283'],
        cTr: [d.cTr.toFixed(3), '#E8ECF3'],
        cNr: [d.cNr.toFixed(3), '#7FC3BA'],
        cMd: [d.cMd.toFixed(3), '#B79EA8'],
        cTp: [d.cTp.toFixed(3), '#E6C283'],
        cell: [d.cell.toFixed(3), '#E6C283'],
        gate: [d.gate.toFixed(3), '#EE9A82'],

        /* life */
        e: [d.life ? (d.life.e * 100).toFixed(1) + '%' : '—', '#EE9A82'],
        years: [d.life ? d.life.years.toFixed(2) + 'y' : '—', '#AEB6C6'],
        mod: [d.life ? d.life.mod.toFixed(3) : '—', '#E8ECF3'],
        expectYears: [d.life ? d.life.expectYears.toFixed(1) + 'y' : '—', '#AEB6C6']
      };

      var sparks = {
        cap: d.cap, tone: d.tone, bpm: d.bpm, v: d.v, pot: d.pot, temp: d.temp,
        noise: d.noise, absorbed: d.absorbed, tidal: d.tidal, tr: d.layers.tr,
        nr: d.layers.nr, md: d.layers.md, tp: d.layers.tp, gate: d.gate,
        cTr: d.cTr, cNr: d.cNr, cMd: d.cMd, cTp: d.cTp, cell: d.cell
      };

      /* 第三层外化：整块从 moodCur 里照抄，侧栏行与画布同源 */
      if (moodCur) {
        var ar0 = moodCur.archetype || {}, fb0 = moodCur.feedback || {}, dm0 = moodCur.dims || {};
        var pc0 = polarCol(ar0.valenceSign);
        vals.mIn = [num(ar0.intensity).toFixed(2), pc0];
        vals.mDw = [num(ar0.dwell).toFixed(1) + 's', '#AEB6C6'];
        vals.mCf = [num(ar0.confidence).toFixed(2), '#E8ECF3'];
        for (var di = 0; di < DIMROWS.length; di++) {
          var dk = DIMROWS[di];
          vals[dk.k] = [num(dm0[dk.key]).toFixed(3), DIMC[dk.k] || '#E8ECF3'];
          sparks[dk.k] = num(dm0[dk.key]);
        }
        vals.mBias = [signed(fb0.moodBias, 3), '#E6C283'];
        vals.mMu = [pctStr(fb0.muPct), '#E8ECF3'];
        vals.mNg = [pctStr(fb0.noisePct), '#B79EA8'];
        sparks.mBias = num(fb0.moodBias);
      }

      for (var k in vals) {
        var row = rowsByKey[k];
        if (!row) continue;
        var v = vals[k];
        row.__v.textContent = v[0];
        row.__v.style.color = v[1];
      }
      for (var s in sparks) pushSpark(s, num(sparks[s]));

      for (var g in rowsByKey) {
        var rr = rowsByKey[g];
        if (!rr || !rr.__spark) continue;
        var col = (vals[g] || ['', '#E8ECF3'])[1];
        /* 条形：能归一化就归一化 */
        var frac = 0;
        if (g === 'cap' || g === 'tone' || g === 'cell' || g === 'gate') frac = num(sparks[g]);
        else if (g === 'pot' || g === 'temp' || g === 'noise' || g === 'tidal') frac = num(sparks[g]);
        else if (g === 'v') frac = clamp(d.v / Math.max(0.2, d.thresh), 0, 1);
        else if (g === 'e') frac = d.life ? d.life.e : 0;
        else if (g === 'tr' || g === 'nr' || g === 'md' || g === 'tp') frac = num(d.layers[g]);
        else if (g === 'cTr' || g === 'cNr' || g === 'cMd' || g === 'cTp') frac = Math.abs(num(d[g])) * 2;
        else if (g === 'mIn') frac = moodCur ? clamp(num((moodCur.archetype || {}).intensity), 0, 1) : 0;
        else if (g === 'mCf') frac = moodCur ? clamp(num((moodCur.archetype || {}).confidence), 0, 1) : 0;
        else if (g === 'mDw') frac = moodCur ? clamp(num((moodCur.archetype || {}).dwell) / 60, 0, 1) : 0;
        else if (moodCur && DIMKEY[g]) frac = clamp(num((moodCur.dims || {})[DIMKEY[g]]), 0, 1);
        else if (g === 'mBias') frac = moodCur ? clamp(Math.abs(num((moodCur.feedback || {}).moodBias)), 0, 1) : 0;
        rr.__bar.style.width = (clamp(frac, 0, 1) * 100).toFixed(1) + '%';
        rr.__bar.style.background = col;
        drawSpark(rr, g, col);
      }

      if (formulaEl) {
        formulaEl.innerHTML =
          '<div>raw = ' + d.cTr.toFixed(3) + ' + ' + d.cNr.toFixed(3) + ' + ' +
          d.cMd.toFixed(3) + ' + ' + d.cTp.toFixed(3) + ' + (' + d.cCap.toFixed(3) + ')</div>' +
          '<div>tone = clamp01(raw · cell) = ' + d.tone.toFixed(3) + '</div>' +
          '<div>V: ' + d.v.toFixed(3) + ' / thresh ' + d.thresh.toFixed(2) +
          ' · 发放即涌现，无固定周期</div>';
      }
    }

    /* ══════════ 帧 ══════════ */
    function frame(dt) {
      dt = clamp(dt || 0.016, 0, 0.06);
      tNow += dt;

      /* 摆轮：受迫振动，gate 是冲量 */
      var acc = -K.K_SPRING * bal.ang - K.K_DAMP * bal.vel;
      bal.vel += (acc + bal.imp * K.K_DRIVE) * dt;
      bal.ang += bal.vel * dt;
      bal.imp = 0;

      var d = derive(cur);
      if (!d) {
        drawAll(null) ;
        return;
      }
      stepParts(dt, d);
      scopePush(d);
      drawAll(d);

      if (tNow - lastDomAt > 0.22) {
        lastDomAt = tNow;
        renderDom(d);
      }
    }

    function loop(ts) {
      if (!running) return;
      /* 尺寸漂移守护：侧栏重排、窄屏切换、字体回流都会让 .viz 变高变矮，
         缓冲区若不跟着重算，画布就会被非等比拉伸（文字行距压扁、元件互叠） */
      if (canvas.getBoundingClientRect) {
        var bx = canvas.getBoundingClientRect();
        if (Math.abs(bx.width - boxW) > 0.5 || Math.abs(bx.height - boxH) > 0.5) resize();
      }
      if (!lastTs) lastTs = ts;
      var dt = (ts - lastTs) / 1000;
      lastTs = ts;
      frame(dt);
      rafId = root.requestAnimationFrame(loop);
    }

    /* drawAll 在无 sample 时也要能画骨架 */
    var _drawAll = drawAll;
    drawAll = function (d) {
      if (!d) {
        /* 空载：用 0 值骨架，不至于白屏 */
        d = derive({
          layers: {}, shell: {}, beat: {}, ports: {},
          cap: 0, tone: 0, cell: 1, gate: 0, beats: 0, bpm: 0, phase: 'charge'
        });
      }
      _drawAll(d);
    };

    /* ══════════ 交互 ══════════ */
    function hitAt(x, y) {
      for (var i = HITS.length - 1; i >= 0; i--) {
        var h = HITS[i];
        if (h.r != null) {
          if (Math.hypot(x - h.cx, y - h.cy) <= h.r) return h;
        } else if (x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h) {
          return h;
        }
      }
      return null;
    }

    function hitTest(x, y) {
      var h = hitAt(x, y);
      return h ? h.k : null;
    }

    function onMove(ev) {
      var p = toLogical(ev);
      var h = hitAt(p.x, p.y);
      hoverInfo = (h && h.info) ? h.info : null;
      setHl(h ? h.k : null);
    }
    function onLeave() { hoverInfo = null; setHl(null); }

    /* ══════════ 对外 ══════════ */
    function start() {
      if (running) return;
      running = true;
      lastTs = 0;
      resize();
      buildDom();
      startIntero();
      if (probe) {
        if (probe.latest) cur = probe.latest();
        unsub = probe.subscribe(onSample);
      }
      drawAll(derive(cur));
      rafId = root.requestAnimationFrame(loop);
    }

    var unsub = null;
    function stop() {
      running = false;
      stopIntero();
      if (rafId) root.cancelAnimationFrame(rafId);
      rafId = 0;
      if (unsub) { unsub(); unsub = null; }
    }

    if (canvas.addEventListener) {
      canvas.addEventListener('mousemove', onMove);
      canvas.addEventListener('mouseleave', onLeave);
    }
    if (root.addEventListener) root.addEventListener('resize', function () {
      resize();
    });

    buildPaths();

    return {
      start: start,
      stop: stop,
      resize: resize,
      peek: function () { return derive(cur); },
      derived: function (s) { return derive(s || cur); },
      feed: function (s) { onSample(s); return derive(cur); },
      feedMood: function (m) { feedMood(m); return moodCur; },
      mood: function () { return moodCur; },
      advance: function (dt) { frame(dt || 0.016); return derive(cur); },
      selfCheck: function () {
        var d = derive(cur) || {};
        return {
          wallJitter: wallJitter,
          clips: CLIPS,
          scope: lastCh,
          scopeSamples: ring.length,
          ports: { input: d.portIn, output: d.portOut },
          nodes: {
            sumOut: { x: GEO.sum.x1 + 8, y: GEO.sum.apex },
            lcNode: { x: GEO.lc.x, y: GEO.lc.node },
            potPad: { x: GEO.potPad.x, y: GEO.potPad.y },
            membrane: { x: GEO.lif.capX, y: GEO.lif.node }
          },
          drawn: { raw: d.raw, tone: d.tone, pot: d.pot, temp: d.temp, noise: d.noise },
          intero: {
            mounted: !!interoEl,
            polls: ioPolls,
            ok: ioOk,
            lastNudge: ioNudgeNote
          },
          expression: {
            hasMood: !!moodCur,
            archetype: moodCur && moodCur.archetype ? {
              key: moodCur.archetype.key,
              name: moodCur.archetype.name,
              intensity: moodCur.archetype.intensity,
              dwell: moodCur.archetype.dwell,
              confidence: moodCur.archetype.confidence,
              valenceSign: moodCur.archetype.valenceSign
            } : null,
            dims: moodCur ? moodCur.dims : null,
            feedback: moodCur ? moodCur.feedback : null,
            historyLen: moodCur && moodCur.history ? moodCur.history.length : 0,
            board: { x0: GEO.expr.x0, y0: GEO.expr.y0, x1: GEO.expr.x1, y1: GEO.expr.y1 },
            fbExit: GEO.fbLine.exit,
            fbGoal: GEO.fbLine.goal,
            sparkPoints: { mar: (spark.mar || []).length }
          }
        };
      }
    };
  }

  return { create: create };
});
