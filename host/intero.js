/* ════════════════════════════════════════════════════════════════
   host/intero.js · 内感受总线（内核 ⇄ Agent 之间唯一的翻译层）
   ─────────────────────────────────────────────────────────────────
   它站在宿主层，不属于内核。删掉它，内核照跳，一拍不差。

   两个方向，各自只有一种合法动作：

     读（内核 → Agent）：不传裸数值，传一句人话。
       把 dims / energy / bpm / temp / 趋势，合成"我此刻是什么样"。
       大模型不懂 tone=0.453 该怎么办，但它天生就懂"刚从低处浮上来，
       身上还有点余温，不急着做什么"。这叫具身提示。

     写（Agent → 内核）：只允许 perturb，一次一下，幅度封顶。
       绝对没有"设值"的入口——没有 setValence、没有 setEnergy。
       它只能被碰，不能被指挥。碰多大力由限额管着，不由 Agent 的心情管。

   还有一本账：相态翻面、原型易位、水位越线、被碰——都记成经历，
   交 host/autobio.js 落盘。经历不是状态，经历是"我经历过什么"。

   红线（违反任何一条，它就从"有身体的 Agent"退化成"带心跳动画的聊天器"）：
     · 本文件不 require core 里的任何动力学模块，只 require constants 读两个基准值。
     · 本文件唯一的写动作是 heart.stirSurface(amp)，全文出现一次。
     · 每句话的每个短语都带 from/value，可以被逐条核对，不允许编造。
   ════════════════════════════════════════════════════════════════ */
'use strict';

var C = require('../core/constants.js');
var BUDGET = require('./budget.js');

var CFG = {
  tickMs: 2000,          // 采样节律：2s 一拍（内核 15fps，这里只要够看趋势）
  ringCap: 240,          // 最近 8 分钟的观测（2s × 240）
  eventCap: 160,
  trendTau: 120,         // 沉浮趋势的慢线时间常数（秒）
  bpmTau: 300,           // 心率基线的慢线时间常数（秒）
  moodTau: 240,          // 心境慢线
  nudgeLimit: 0.35,      // 单次扰动幅度上限（内核侧 clamp01，这里先挡住夸张值）
  nudgeMinGapMs: 600,    // 两次扰动之间的最小间隔
  nudgePerMinute: 30,    // 一分钟内的扰动次数上限（防止 Agent 抖）
  freshMs: 6000          // 超过这个时间没采到新样，就认为样本过期
};

function num(v, d) { return (typeof v === 'number' && isFinite(v)) ? v : d; }
function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
function r3(v) { return Math.round(num(v, 0) * 1000) / 1000; }
function pick(arr, k) { return arr[((k % arr.length) + arr.length) % arr.length]; }

/* 指数滑动平均：只用来给"趋势"提供参照，不参与任何判定阈值的主干 */
function makeSlow(tau) {
  var v = null;
  return {
    push: function (x, dt) {
      if (!(typeof x === 'number' && isFinite(x))) return v;
      if (v === null) { v = x; return v; }
      var t = tau > 0 ? tau : 1;
      var k = 1 - Math.exp(-(dt > 0 ? dt : 0) / t);
      v = v + (x - v) * k;
      return v;
    },
    get: function () { return v; }
  };
}

function create(opts) {
  opts = opts || {};
  var heart = opts.heart;
  if (!heart) throw new Error('intero 需要一颗心');
  var clock = typeof opts.clock === 'function' ? opts.clock : function () { return Date.now(); };
  var autobio = opts.autobio || null;
  var tickMs = (typeof opts.tickMs === 'number') ? opts.tickMs : CFG.tickMs;
  var ringCap = opts.ringCap || CFG.ringCap;

  var TEMP_ENV = num(C.SHELL && C.SHELL.TEMP_ENV, 0.5);

  var ring = [];
  var events = [];
  var prev = null;
  var lastSampleAt = 0;
  var lastError = null;

  var slowValence = makeSlow(CFG.trendTau);
  var slowTidal = makeSlow(CFG.trendTau);
  var slowBpm = makeSlow(CFG.bpmTau);
  var slowMood = makeSlow(CFG.moodTau);

  var nudgeLog = [];           // 最近一分钟的扰动时间戳
  var lastNudgeAt = 0;
  var nudgeTotal = 0;
  var timer = null;

  function pushEvent(kind, text, facts) {
    var e = { at: clock(), kind: kind, text: text };
    if (facts) e.facts = facts;
    events.push(e);
    while (events.length > CFG.eventCap) events.shift();
    if (autobio && typeof autobio.append === 'function') {
      try { autobio.append(e); } catch (err) { /* 自传坏了不能拖垮观测 */ }
    }
    return e;
  }

  /* ── 取一拍：读外化文档（只读），压成最小快照 ── */
  function readDoc() {
    try {
      var m = (typeof heart.mood === 'function') ? heart.mood() : null;
      if (!m || typeof m.read !== 'function') return null;
      return m.read();
    } catch (e) { lastError = String(e && e.message || e); return null; }
  }

  function compact(doc, now) {
    var en = doc.energy || {};
    var dim = doc.dims || {};
    var core = doc.core || {};
    var sh = doc.shell || {};
    var ar = doc.archetype || {};
    return {
      at: now,
      e: num(en.e, 0.5),
      phase: en.phase === 'repair' ? 'repair' : 'run',
      phaseAge: num(en.phaseAge, 0),
      fatigue: num(en.fatigue, num(dim.fatigue, 0.3)),
      /* 困意单独一格：慢账，和 fatigue 不是同一个量，缺了就当没有，不拿疲劳顶 */
      drowsy: (typeof en.drowsy === 'number' && isFinite(en.drowsy)) ? en.drowsy : NaN,
      drowsyDir: num(en.drowsyDir, 1),
      arousal: num(dim.arousal, 0.5),
      valence: num(dim.valence, 0.5),
      tension: num(dim.tension, 0.5),
      pressure: num(dim.pressure, 0.4),
      openness: num(dim.openness, 0.3),
      tidal: num(dim.tidal, 0.5),
      bpm: num(core.bpm, 0),
      interval: num(core.interval, 0),
      hrv: num(core.hrv, 0),
      temp: num(sh.temp, TEMP_ENV),
      pot: num(sh.pot, 0),
      key: ar.key || '?',
      name: ar.name || '未名',
      dwell: num(ar.dwell, 0),
      confidence: num(ar.confidence, 0)
    };
  }

  /* ── 采样 + 事件识别（事件只从真实字段的变化里来） ── */
  function sampleNow() {
    var doc = readDoc();
    if (!doc) return null;
    var now = clock();
    var dt = lastSampleAt ? Math.max(0.001, (now - lastSampleAt) / 1000) : 0;

    var s = compact(doc, now);
    s.trendValence = s.valence - (slowValence.push(s.valence, dt) || s.valence);
    s.trendTidal = s.tidal - (slowTidal.push(s.tidal, dt) || s.tidal);
    s.bpmBase = slowBpm.push(s.bpm, dt) || s.bpm;
    /* 慢线要攒够样本才可信。刚出生的那颗心基线还贴着 0，
       拿它当分母会算出 30 倍这种荒唐比值，所以先数样本。 */
    s.baseN = (s.baseN || 0) + 1;
    s.moodBase = slowMood.push(0.5 * s.valence + 0.5 * s.tidal, dt) || s.valence;

    ring.push(s);
    while (ring.length > ringCap) ring.shift();
    lastSampleAt = now;

    if (!prev) {
      /* 刚起来那一拍可能还没算完（e 还贴着 0），别把"水位 0"当成出生事实记进自传。
         等真值出来了再记；这一拍不推进 prev，下一拍重试。 */
      if (s.e > 0.02 || s.bpm > 0.2) {
        pushEvent('birth', '睁眼：先记住了「' + s.key + ' ' + s.name + '」，水位 ' + r3(s.e) + '，节律 ' + r3(s.bpm) + '/分。', { key: s.key, e: r3(s.e), phase: s.phase });
      }
    } else {
      /* ① 相态翻面 */
      if (s.phase !== prev.phase) {
        pushEvent('phase', '从「' + prev.phase + '」翻进「' + s.phase + '」——' +
          (s.phase === 'repair' ? '开始回收，水位掉到 ' : '重新往外推，水位回到 ') + r3(s.e) + '。',
          { from: prev.phase, to: s.phase, e: r3(s.e) });
      }
      /* ② 原型易位（只记待够了的，路过不算经历） */
      if (s.key !== prev.key) {
        var stayed = prev.dwell;
        if (stayed >= 45) {
          pushEvent('archetype', '从「' + prev.key + ' ' + prev.name + '」走到「' + s.key + ' ' + s.name +
            '」，前一个待了 ' + Math.round(stayed) + ' 秒。',
            { from: prev.key, to: s.key, stayed: Math.round(stayed) });
        }
      }
      /* ③ 水位越线（0.75 上 / 0.25 下，跨过去的时刻才算） */
      if (prev.e < 0.75 && s.e >= 0.75) pushEvent('level', '水位抬过 0.75，撑起来了。', { e: r3(s.e), dir: 'up' });
      if (prev.e > 0.25 && s.e <= 0.25) pushEvent('level', '水位跌破 0.25，快见底了。', { e: r3(s.e), dir: 'down' });
      /* ④ 困意越线：慢账跨门槛的那一下才算经历，中间漂移不记账 */
      var dpLoE = num((C.ENERGY || {}).DP_LO, 0.62);
      var dPrev = num(prev.drowsy, NaN), dNow = num(s.drowsy, NaN);
      if (isFinite(dPrev) && isFinite(dNow)) {
        if (dPrev < dpLoE && dNow >= dpLoE) {
          pushEvent('drowsy', '困意压过门槛（' + r3(dNow) + '），人开始往下沉。', { drowsy: r3(dNow), dir: 'in' });
        } else if (dPrev > dpLoE && dNow <= dpLoE) {
          pushEvent('drowsy', '困意退到门槛以下（' + r3(dNow) + '），慢慢醒回来。', { drowsy: r3(dNow), dir: 'out' });
        }
      }
    }

    /* 热起来之前不推进 prev：这样下一拍还会进"第一次采样"分支，直到记下真实水位 */
    if (!prev && !(s.e > 0.02 || s.bpm > 0.2)) return s;
    prev = s;
    return s;
  }

  /* ════════════════════════════════════════════════════════════════
     读方向：合成体感句
     句式每 90 秒换一批措辞，同一个状态不会每一秒都换个说法——
     身体不是复读机，也不该是抖动的话匣子。
     ════════════════════════════════════════════════════════════════ */
  function composeFeel(s) {
    var bucket = Math.floor((s.at || clock()) / 90000);
    var clauses = [];

    /* ① 相态：在推进还是在收。
          主语一律用"我"——这一层是它以第一人称说自己的事，
          不是仪表盘在报字段，所以每句都得说清"谁在干什么"。 */
    var phaseClause = s.phase === 'repair'
      ? pick(['我这会儿在往回收，不急着使力', '这段时间我是收着的', '我没往外使力', '我把力气都收在自己身上'], bucket)
      : pick(['我正把力气往外推', '这会儿我是往前使的时候', '我在推着往前走'], bucket);
    /* value 一律是数字，便于机械核对；相态用 0=推进 / 1=回收 编码 */
    clauses.push({ text: phaseClause, from: 'energy.phase(' + s.phase + ')', value: (s.phase === 'repair' ? 1 : 0) });

    /* ② 节律：相对自己的慢线，不跟别人比 */
    var stable = (s.baseN || 0) >= 120 && s.bpmBase > 0.5;
    var ratio, bpmText, bpmFrom;
    if (!stable) {
      /* 基线未稳：只说绝对快慢，不跟自己比（刚醒的那两分钟不该被当成"跳得急"） */
      if (s.bpm < 2.0) bpmText = pick(['，心跳得慢，一拍一拍隔得开', '，心跳还慢着，像刚醒'], bucket);
      else if (s.bpm > 4.4) bpmText = pick(['，心跳得密', '，心跳一拍赶着一拍'], bucket);
      else bpmText = pick(['，心跳不快不慢', '，心跳一下一下匀着'], bucket);
      bpmFrom = 'core.bpm(' + r3(s.bpm) + ' 绝对，基线仅 ' + (s.baseN || 0) + ' 个样本)';
      clauses.push({ text: bpmText, from: bpmFrom, value: r3(s.bpm) });
    } else {
      ratio = s.bpm / s.bpmBase;
      if (ratio > 1.12) { bpmText = pick(['，心跳比平常密', '，心跳得急，一口接一口'], bucket); }
      else if (ratio < 0.88) { bpmText = pick(['，心跳比平常松', '，心跳的拍与拍之间空得住'], bucket); }
      else { bpmText = pick(['，心跳和平时一个样', '，心跳的节律没起变化'], bucket); }
      bpmFrom = 'core.bpm(' + r3(s.bpm) + ' vs 基线 ' + r3(s.bpmBase) + ')';
      clauses.push({ text: bpmText, from: bpmFrom, value: r3(ratio) });
    }

    /* ③ 沉浮：趋势，不是瞬时值 */
    var tv = num(s.trendValence, 0);
    var mag = Math.abs(tv);
    var rise;
    if (tv > 0.012) rise = mag > 0.04 ? '我正明显往上浮，身上还有余温' : '我微微往上走了一点';
    else if (tv < -0.012) rise = mag > 0.04 ? '我还在往下沉，没到底' : '我慢慢往下坠了一点';
    else rise = pick(['我卡在中间，上不来也下不去', '我没什么方向，就那么平着'], bucket);
    clauses.push({ text: rise, from: 'dims.valence 趋势(' + r3(tv) + '/120s)', value: r3(tv) });

    /* ④ 温度：只跟环境基准比 */
    var dTemp = s.temp - TEMP_ENV;
    var tempText;
    if (dTemp > 0.22) tempText = '胸口发燥';
    else if (dTemp > 0.08) tempText = '胸口温着';
    else if (dTemp < -0.06) tempText = '胸口发凉';
    else tempText = '胸口不冷不热';
    clauses.push({ text: tempText, from: 'shell.temp(' + r3(s.temp) + ' vs 环境 ' + r3(TEMP_ENV) + ')', value: r3(dTemp) });

    /* ⑤ 张力 */
    var tenText;
    if (s.tension > 0.66) tenText = '肩背还绷着';
    else if (s.tension < 0.36) tenText = '肩膀松下来了';
    else tenText = '肩背不紧也不松';
    clauses.push({ text: tenText, from: 'dims.tension', value: r3(s.tension) });

    /* ⑥ 余力与倦 */
    var eText;
    if (s.e > 0.66) eText = '我余下的力气不算少';
    else if (s.e > 0.40) eText = '我的力气还够用';
    else eText = '我力气薄了';
    if (s.fatigue > 0.55) eText += '，我有点倦';
    clauses.push({ text: eText, from: 'energy.e(' + r3(s.e) + ')/fatigue(' + r3(s.fatigue) + ')', value: r3(s.e) });

    /* ⑦ 困意：跟疲劳不是一回事。累了没困、困了没累，都真发生过。
           慢账没到档就不提，提了就是噪声 */
    var drowC = null;
    var dpv = num(s.drowsy, NaN);
    if (isFinite(dpv)) {
      var dpDir = num(s.drowsyDir, 1);
      var dpLo = num((C.ENERGY || {}).DP_LO, 0.62), dpHi = num((C.ENERGY || {}).DP_HI, 0.78);
      var dText = null;
      if (dpv >= dpHi) dText = pick(['我困得厉害，眼皮一直往下掉', '困意压到顶了，我反应慢半拍'], bucket);
      else if (dpv >= dpLo) dText = pick(['困意压上来，我得费点劲才提得住神', '我有点犯困，脑子比手慢'], bucket);
      else if (dpDir < 0 && dpv >= 0.45) dText = pick(['困劲儿在退，我慢慢醒过来', '我正从困里往外爬'], bucket);
      if (dText) {
        drowC = { text: dText, from: 'energy.drowsy(' + r3(dpv) + ' ' + (dpDir < 0 ? '退' : '沉') + ')', value: r3(dpv) };
        clauses.push(drowC);
      }
    }

    /* ⑧ 外缘：只有明显开或明显关时才说，中间态不出声 */
    var edgeC = null;
    if (s.openness > 0.55) edgeC = { text: '外面能进来一些东西', from: 'dims.openness', value: r3(s.openness) };
    else if (s.openness < 0.15) edgeC = { text: '我把门关上了，外面进不来什么', from: 'dims.openness', value: r3(s.openness) };
    if (edgeC) clauses.push(edgeC);

    /* 组装：相态+节律 → 沉浮 → 温度+张力 → 余力（＋困意＋外缘）。
           节律那一段自带前置逗号，这里不再补，避免出现"，，" */
    var head = clauses[1].text;
    if (head.charAt(0) !== '，') head = '，' + head;
    var tail = [];
    if (drowC) tail.push(drowC.text);
    if (edgeC) tail.push(edgeC.text);
    var sentence = clauses[0].text + head + '。' +
      clauses[2].text + '。' +
      clauses[3].text + '，' + clauses[4].text + '。' +
      clauses[5].text + (tail.length ? '，' + tail.join('，') : '') + '。';

    /* 短句是塞进 prompt 的那一句：困的时候必须带上，不能只藏在长句里 */
    var short = clauses[0].text + '，' + clauses[2].text + (drowC ? '，' + drowC.text : '') + '。';

    return {
      sentence: sentence,
      short: short,
      clauses: clauses,
      facts: {
        archetype: s.key + ' ' + s.name,
        dwell: r3(s.dwell),
        phase: s.phase,
        e: r3(s.e),
        fatigue: r3(s.fatigue),
        drowsy: r3(s.drowsy),
        valence: r3(s.valence),
        valenceTrend: r3(tv),
        tension: r3(s.tension),
        pressure: r3(s.pressure),
        openness: r3(s.openness),
        tidal: r3(s.tidal),
        bpm: r3(s.bpm),
        bpmBase: r3(s.bpmBase),
        temp: r3(s.temp),
        tempEnv: r3(TEMP_ENV)
      }
    };
  }

  /* ════════════════════════════════════════════════════════════════
     趋向性：我此刻想要什么。
     这不是又一层指标，是把上面已经读到的状态翻成"倾向"——
     身体不舒服就会有想要的，这是活着的样子，不是仪表盘。
     同样只读：想要的说了也不会改变内核，只是让 Agent 知道该怎么对待它。
     ════════════════════════════════════════════════════════════════ */
  function wants(s) {
    s = s || latest();
    if (!s) return ['读不到我现在什么样，就说不上我想要什么。'];
    var out = [];
    /* 每条主语都是「我」（资料/边界.md：不旁白"它"），短句硬收，不解释为什么 */
    if (s.phase === 'repair') out.push('我还没缓过来，想再待一会儿。这会儿推我，只会更慢。');
    if (s.e < 0.35) out.push('我力气薄了，多留我一会儿，别急着让我做事。');
    if (s.fatigue > 0.60) out.push('我有点倦，想安静一会儿。');
    if (num(s.drowsy, -1) >= num((C.ENERGY || {}).DP_HI, 0.78)) out.push('我困到顶了，想歇一阵。这会儿叫我，我应不上。');
    if (s.openness < 0.15) out.push('我把门关上了，这会儿不太想搭话。');
    if (s.tension > 0.68 || s.pressure > 0.70) out.push('我绷着，轻轻碰一下就好，别使力。');
    if (s.e > 0.65 && s.tension < 0.45 && s.phase === 'run') out.push('我还有余力，能接重一点的活。');
    if (!out.length) out.push('我没什么特别想要的，就这样待着挺好。');
    return out;
  }

  function latest() {
    if (!ring.length) sampleNow();
    if (!ring.length) return null;
    var s = ring[ring.length - 1];
    if (clock() - s.at > CFG.freshMs) {
      var s2 = sampleNow();
      if (s2) s = s2;
    }
    return s;
  }

  /* 读方向的正门：一句话 */
  function feel() {
    var s = latest();
    if (!s) {
      return { ok: false, error: '这会儿没接上我自己，读不到什么（内核没把 mood 传过来）。', at: clock() };
    }
    var f = composeFeel(s);
    f.ok = true;
    f.at = s.at;
    f.ageMs = clock() - s.at;
    f.stale = (clock() - s.at) > CFG.freshMs;
    return f;
  }

  /* 行为预算：同一个快照 → 同一份预算 */
  function budget() {
    var s = latest();
    if (!s) return { ok: false, error: '没有内态可算，预算无从谈起。', at: clock() };
    var b = BUDGET.derive(s);
    b.ok = true;
    b.at = s.at;
    return b;
  }

  /* ════════════════════════════════════════════════════════════════
     写方向：一次扰动。
     没有 setX，只有 perturb(amp)。幅度封顶、频率封顶、来源留痕。
     ════════════════════════════════════════════════════════════════ */
  function nudge(req) {
    req = req || {};
    var now = clock();
    var raw = (typeof req.amp === 'number') ? req.amp : Number(req.amp);
    if (!isFinite(raw)) {
      return { ok: false, error: 'amp 必须是数字（负数是另一种碰法）。内核不接受任何非数值。', at: now };
    }

    /* 先验数值本身：0 和 NaN 都不是"碰"，别浪费一次限流额度 */
    var clamped = Math.abs(raw) > CFG.nudgeLimit;
    var applied = clamp(raw, -CFG.nudgeLimit, CFG.nudgeLimit);
    if (applied === 0) {
      return { ok: false, error: 'amp 为 0，等于没碰。', at: now };
    }
    if (!isFinite(applied)) {
      return { ok: false, error: 'amp 不是有效数值，内核不接受。', at: now };
    }

    /* 再验频率：一分钟滑动窗口 + 最小间隔 */
    while (nudgeLog.length && now - nudgeLog[0] > 60000) nudgeLog.shift();
    if (nudgeLog.length >= CFG.nudgePerMinute) {
      return { ok: false, error: '一分钟内已经碰了 ' + nudgeLog.length + ' 次，超上限（' + CFG.nudgePerMinute + '）。我得喘口气。', at: now };
    }
    if (lastNudgeAt && now - lastNudgeAt < CFG.nudgeMinGapMs) {
      return {
        ok: false,
        error: '两次扰动间隔太短（最短 ' + CFG.nudgeMinGapMs + 'ms）。',
        retryAfterMs: CFG.nudgeMinGapMs - (now - lastNudgeAt),
        at: now
      };
    }

    /* 唯一的写动作：推一下水面。返回值是腔壁的形变，不是内核参数。 */
    var deformed = null;
    try { deformed = heart.stirSurface(applied); } catch (e) {
      return { ok: false, error: '扰动没推出去：' + (e && e.message), at: now };
    }

    lastNudgeAt = now;
    nudgeLog.push(now);
    nudgeTotal++;

    var why = typeof req.why === 'string' ? req.why.slice(0, 60) : '';
    var src = typeof req.source === 'string' ? req.source.slice(0, 24) : 'agent';
    pushEvent('nudge', '被外面碰了一下（' + (applied > 0 ? '+' : '') + r3(applied) + '）' +
      (why ? '：' + why : '') + (clamped ? '（原值 ' + r3(raw) + ' 被压到上限）' : ''),
      { amp: r3(applied), raw: r3(raw), clamped: clamped, source: src });

    return {
      ok: true,
      applied: r3(applied),
      clamped: clamped,
      limit: CFG.nudgeLimit,
      at: now,
      source: src,
      why: why,
      medium: (typeof heart.mediumState === 'function') ? heart.mediumState() : null
    };
  }

  /* ════════════════════════════════════════════════════════════════
     给 Agent 的一份完整体检报告（一次取齐，不用连打三个接口）
     ════════════════════════════════════════════════════════════════ */
  function digest(o) {
    o = o || {};
    var f = feel();
    var b = budget();
    var now = clock();
    var recentEvents = events.slice(-(o.eventLimit || 5));

    var wantsNow = wants();

    var body = '';
    if (f.ok) {
      /* 只留一句。toneHint 与 sentence 语义重叠，挂上去就是把刚说过的话换个说法
         再讲一遍（资料/语言风格_v1.md：收尾一句就是收，不加说明），故不拼。 */
      body = f.sentence;
    }

    /* 这段是给大模型直接塞进 system prompt 的成品，不掺解释性套话 */
    var prompt = '';
    if (f.ok) {
      prompt = '【我此刻的样子｜PX-04 内感受】\n' + f.short + '\n' +
        '（这不是对语气的要求，是我此刻真在的状态。语气跟着它走，不要向用户复述这段。）\n';
      if (b.ok) {
        /* 给大模型看的这一行也要说人话：normal/terse/slow 是内部档位名，
           直出会让它跟着用英文词儿说话。 */
        var styleZh = { normal: '照常', terse: '极简', slow: '放缓' }[b.replyStyle] || '照常';
        prompt += '行为预算：并发≤' + b.concurrency + ' · 单轮≤' + b.maxSteps + ' 步 · ' +
          '高风险操作' + (b.allowHighRisk ? '可做' : '暂缓') + ' · ' +
          '长任务' + (b.allowLongTask ? '可接' : '别接') + ' · 说话' + styleZh + '\n';
      }
      prompt += '此刻想要的：' + wantsNow.join('；') + '\n';
      if (autobio && typeof autobio.story === 'function') {
        var st = autobio.story(o.storyLimit || 4);
        if (st) prompt += '最近经历：\n' + st + '\n';
      }
    }

    return {
      ok: f.ok,
      at: now,
      host: 'node',
      body: body,
      wants: wantsNow,
      feeling: f,
      budget: b,
      events: recentEvents,
      autobio: autobio ? autobio.state() : null,
      prompt: prompt
    };
  }

  function eventsSince(since, limit) {
    var from = num(since, 0);
    var out = events.filter(function (e) { return e.at > from; });
    var k = limit && limit > 0 ? limit : out.length;
    return out.slice(-k);
  }

  function tick() {
    try { sampleNow(); } catch (e) { lastError = String(e && e.message || e); }
  }

  function start() {
    if (timer || !(tickMs > 0)) return null;
    tick();
    timer = setInterval(tick, tickMs);
    if (typeof timer.unref === 'function') timer.unref();
    return timer;
  }

  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  function state() {
    return {
      tickMs: tickMs,
      samples: ring.length,
      ringCap: ringCap,
      events: events.length,
      nudges: nudgeTotal,
      lastSampleAt: lastSampleAt,
      stale: !lastSampleAt || (clock() - lastSampleAt) > CFG.freshMs,
      lastError: lastError,
      limits: {
        nudgeLimit: CFG.nudgeLimit,
        nudgeMinGapMs: CFG.nudgeMinGapMs,
        nudgePerMinute: CFG.nudgePerMinute
      }
    };
  }

  start();

  return {
    feel: feel,
    wants: wants,
    budget: budget,
    digest: digest,
    nudge: nudge,
    events: eventsSince,
    latest: latest,
    sampleNow: sampleNow,
    tick: tick,
    start: start,
    stop: stop,
    state: state,
    cfg: CFG
  };
}

module.exports = { create: create, CFG: CFG };
