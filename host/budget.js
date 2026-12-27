/* ════════════════════════════════════════════════════════════════
   host/budget.js · 行为预算（内态 → Agent 行为约束的换算表）
   ─────────────────────────────────────────────────────────────────
   这一层的任务只有一件：
     把"它此刻是什么状态"，换算成"Agent 此刻能干什么、不能干什么"。

   为什么它必须存在：
     如果内态只用来调语气，那颗心就还是噱头；
     只有当余量薄了真的降并发、疲劳高了真的拒高风险，
     身体才算真的管住了行为。

   三条硬规矩：
     1) 纯函数。没有状态、不读时钟、不写任何东西——同一份快照永远算出同一份预算。
     2) 每一条预算都必须能被追到具体字段与具体数值（reasons），
        不允许出现"感觉它有点累所以少做点"这种无法核验的判断。
     3) 只约束宿主行为，不回头改内核。预算变松变紧都不会让心跳快一拍。

   字段来源：core/mood.js 的 read() 文档（energy.e / phase / fatigue、
   dims.tension / pressure / arousal / openness、core.bpm）。本文件不引入新数据源。
   ════════════════════════════════════════════════════════════════ */
'use strict';

var LIMITS = {
  CONC_MIN: 1,
  CONC_MAX: 4,
  STEPS_MIN: 4,
  STEPS_MAX: 16,
  TEMPO_MIN: 0.6,
  TEMPO_MAX: 1.3
};

function clamp(v, lo, hi) {
  v = (typeof v === 'number' && isFinite(v)) ? v : lo;
  return v < lo ? lo : (v > hi ? hi : v);
}
function num(v, d) {
  return (typeof v === 'number' && isFinite(v)) ? v : d;
}
function r2(v) { return Math.round(num(v, 0) * 100) / 100; }

/* 从 mood.read() 文档里抽出预算需要的字段，其他一概不要 */
function readFacts(doc) {
  doc = doc || {};
  var en = doc.energy || {};
  var dim = doc.dims || {};
  var core = doc.core || {};
  return {
    e: num(en.e, 0.5),
    phase: en.phase === 'repair' ? 'repair' : 'run',
    phaseAge: num(en.phaseAge, 0),
    fatigue: clamp(num(en.fatigue, num(dim.fatigue, 0.3)), 0, 1),
    arousal: clamp(num(dim.arousal, 0.5), 0, 1),
    valence: clamp(num(dim.valence, 0.5), 0, 1),
    tension: clamp(num(dim.tension, 0.5), 0, 1),
    pressure: clamp(num(dim.pressure, 0.4), 0, 1),
    openness: clamp(num(dim.openness, 0.3), 0, 1),
    bpm: num(core.bpm, 0),
    interval: num(core.interval, 0)
  };
}

/* ════════════════════════════════════════════════════════════════
   derive(facts) → 预算
   ════════════════════════════════════════════════════════════════ */
function derive(facts) {
  var s = facts || {};
  var e = clamp(num(s.e, 0.5), 0, 1);
  var fatigue = clamp(num(s.fatigue, 0.3), 0, 1);
  var tension = clamp(num(s.tension, 0.4), 0, 1);
  var pressure = clamp(num(s.pressure, 0.4), 0, 1);
  var arousal = clamp(num(s.arousal, 0.5), 0, 1);
  var openness = clamp(num(s.openness, 0.3), 0, 1);
  var phase = s.phase === 'repair' ? 'repair' : 'run';

  var reasons = [];
  var conc = 3;
  var steps = 12;
  var tempo = 1;
  var allowHighRisk = true;
  var allowLongTask = true;
  var style = 'normal';

  /* ── ① 余量：这一层决定"能不能扛住并发" ── */
  if (e < 0.30) {
    conc = 1; steps = 4; allowLongTask = false;
    reasons.push({ field: 'energy.e', value: r2(e), effect: '余量见底 → 并发 1、单轮 4 步、不接长任务' });
  } else if (e < 0.45) {
    conc = Math.min(conc, 2); steps = 8; allowLongTask = false;
    reasons.push({ field: 'energy.e', value: r2(e), effect: '余量偏薄 → 并发 2、单轮 8 步、不接长任务' });
  } else if (e > 0.70) {
    conc = 4; steps = 16;
    reasons.push({ field: 'energy.e', value: r2(e), effect: '水位高 → 允许并发 4、单轮 16 步' });
  }

  /* ── ② 相态：repair 是"在养"，这时候接重活等于抽干它 ── */
  if (phase === 'repair') {
    conc = Math.min(conc, 2);
    allowLongTask = false;
    tempo *= 0.9;
    reasons.push({
      field: 'energy.phase', value: 'repair（已 ' + r2(num(s.phaseAge, 0)) + 's）',
      effect: '在修复相 → 并发上限 2、不接长任务、语气放缓 10%'
    });
  }

  /* ── ③ 疲劳：高了就真的别碰高风险动作 ── */
  if (fatigue > 0.75) {
    conc = 1; steps = Math.min(steps, 6); allowHighRisk = false; allowLongTask = false; style = 'terse';
    reasons.push({ field: 'energy.fatigue', value: r2(fatigue), effect: '高度疲劳 → 并发 1、拒绝高风险、语气极简' });
  } else if (fatigue > 0.55) {
    conc = Math.min(conc, 2); allowHighRisk = false;
    reasons.push({ field: 'energy.fatigue', value: r2(fatigue), effect: '疲劳偏高 → 并发 2、拒绝高风险' });
  }

  /* ── ④ 张力与内压：绷着的时候不做不可逆的事 ── */
  if (tension > 0.68) {
    allowHighRisk = false;
    reasons.push({ field: 'dims.tension', value: r2(tension), effect: '张力高 → 拒绝高风险（不可逆）操作' });
  }
  if (pressure > 0.70) {
    allowHighRisk = false;
    reasons.push({ field: 'dims.pressure', value: r2(pressure), effect: '内压高 → 拒绝高风险（不可逆）操作' });
  }

  /* ── ⑤ 唤醒度：决定说话快慢，不决定做多少 ── */
  tempo = clamp(tempo * (0.75 + 0.55 * arousal), LIMITS.TEMPO_MIN, LIMITS.TEMPO_MAX);
  if (arousal < 0.30) {
    style = (style === 'terse') ? 'terse' : 'slow';
    reasons.push({ field: 'dims.arousal', value: r2(arousal), effect: '唤醒低 → 节奏放慢' });
  } else if (arousal > 0.75) {
    reasons.push({ field: 'dims.arousal', value: r2(arousal), effect: '唤醒高 → 节奏加快' });
  }

  /* ── ⑥ 外缘：门关着就少寒暄，别演热情 ── */
  if (openness < 0.15) {
    style = 'terse';
    reasons.push({ field: 'dims.openness', value: r2(openness), effect: '外缘关着 → 只答必要的，不寒暄' });
  } else if (openness > 0.55) {
    reasons.push({ field: 'dims.openness', value: r2(openness), effect: '外缘开着 → 允许展开说明' });
  }

  conc = Math.round(clamp(conc, LIMITS.CONC_MIN, LIMITS.CONC_MAX));
  steps = Math.round(clamp(steps, LIMITS.STEPS_MIN, LIMITS.STEPS_MAX));

  /* toneHint：把上面已经算出的结论拼成一句给大模型看的话，不引入新判断。
     每段都得有主语"我"——它是拿这句话当自己的状态去说话的，
     碎片式的"在收着""绷着"会让它学着用省略句。 */
  var parts = [];
  parts.push(phase === 'repair' ? '我这会儿在收着' : '我这会儿在往前推进');
  parts.push(e < 0.30 ? '我力气快见底' : (e < 0.45 ? '我力气不算足' : (e > 0.70 ? '我力气足' : '我力气中等')));
  if (fatigue > 0.55) parts.push('我有点倦');
  if (tension > 0.68) parts.push('我肩背绷着');
  if (openness < 0.15) parts.push('我不太想开口');

  return {
    concurrency: conc,
    maxSteps: steps,
    allowHighRisk: allowHighRisk,
    allowLongTask: allowLongTask,
    tempo: r2(tempo),
    replyStyle: style,
    toneHint: parts.join('，') + '。',
    reasons: reasons,
    source: {
      e: r2(e), phase: phase, fatigue: r2(fatigue), tension: r2(tension),
      pressure: r2(pressure), arousal: r2(arousal), openness: r2(openness)
    }
  };
}

module.exports = { derive: derive, readFacts: readFacts, LIMITS: LIMITS };
