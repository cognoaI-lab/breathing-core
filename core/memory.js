/* ════════════════════════════════════════════════════════════════
   core/memory.js · 记忆器官（纯逻辑）
   ─────────────────────────────────────────────────────────────────
   本文件不认识 localStorage，不认识 fs，不认识任何宿主的存储。

   它只做两件事：
     1. 把"我现在是什么样"编码成一段可写的字符串
     2. 把读回来的字符串解码成"我该从哪儿接着活"

   真正的存取动作由宿主持有的 store 完成，store 长这样：

     store.get(key) -> string | null
     store.set(key, value) -> void

   浏览器把 store 实现在 localStorage 上，常驻进程把它实现在磁盘文件上。
   换宿主时这个文件一个字都不用改——这才是内核。

   读回时的原则是"睡了一觉"：
     - 10 分钟内接着走 → 原样恢复（k=1）
     - 隔久了          → 全部 ×0.3，不是归零
                          （人是睡过一觉，不是被格式化）
     - 余量额外做离线追平（上限 72 小时），因为代谢一直活在那
   ════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./constants.js'));
  } else {
    var P = root.PXLife = root.PXLife || {};
    P.memory = factory(P.constants);
  }
})(typeof self !== 'undefined' ? self : this, function (C) {
  'use strict';

  var M = C.MEM;

  /* store 是否可用。null 是合法状态：这颗心只是"此生只有当下"。 */
  function usable(store) {
    return !!(store &&
      typeof store.get === 'function' &&
      typeof store.set === 'function');
  }

  /* ── 编码：快照 → 字符串 ── */
  function encode(snapshot, nowMs) {
    /* v4：快照里多了 shell（外壳 absorbed/temp/pot/tidal）
           与 beat（膜电位/不应期/累计耗散能量）。
           decode 不看版本号，v2 / v3 旧存档照样读。 */
    return JSON.stringify({ v: 4, s: snapshot, t: nowMs });
  }

  /* ── 解码：字符串 → 快照 ──
     返回 { state, ageMs }。解码失败不抛异常，返回空状态。
     一颗心不能因为存档坏了就死掉。 */
  function decode(raw, nowMs) {
    var out = { state: null, ageMs: 0 };
    if (!raw) return out;
    try {
      var o = JSON.parse(raw);
      if (o && o.s) {
        out.state = o.s;
        var t = typeof o.t === 'number' ? o.t : 0;
        out.ageMs = Math.max(0, nowMs - t);
      }
    } catch (e) { }
    return out;
  }

  /* ── 读回上次离开时的状态 ── */
  function load(store, nowMs) {
    var out = { state: null, ageMs: 0, visits: 0 };
    if (!usable(store)) return out;
    try {
      out.state = null;
      var dec = decode(store.get(M.KEY_STATE), nowMs);
      out.state = dec.state;
      out.ageMs = dec.ageMs;
      out.visits = parseInt(store.get(M.KEY_VISITS) || '0', 10) || 0;
    } catch (e) { }
    return out;
  }

  /* ── 写。宿主决定写的时机，内核只提供内容 ──
     红线：低频写。绝不每帧写。 */
  function save(store, snapshot, visits, nowMs) {
    if (!usable(store)) return false;
    try {
      store.set(M.KEY_STATE, encode(snapshot, nowMs));
      store.set(M.KEY_VISITS, String(visits || 0));
      return true;
    } catch (e) { return false; }
  }

  function peekVisits(store) {
    if (!usable(store)) return 0;
    try { return parseInt(store.get(M.KEY_VISITS) || '0', 10) || 0; }
    catch (e) { return 0; }
  }

  /* ── 记一次来访，返回累计值 ──
     什么时候算"一次"，由宿主判断：
       浏览器按会话算（同一标签页刷新不重复计）
       常驻进程按启动算（每次拉起就是一次） */
  function tickVisit(store) {
    if (!usable(store)) return 0;
    try {
      var v = peekVisits(store) + 1;
      store.set(M.KEY_VISITS, String(v));
      return v;
    } catch (e) { return 0; }
  }

  /* ── 把读回的状态套用到内核四层 + 心搏 + 外壳上 ──
     10 分钟内 k=1 原样接着走；超过就 ×0.3 当睡了一觉。

     ★ 旧存档兼容（v2 / v3 没有 shell / beat）：
       shell 缺失 → 能量账从 0 起：absorbed=0，内核侧 energy 也是 0，
                    两本账同时从零开，守恒照样成立，不会凭空多出一笔能量。
       beat  缺失 → 用旧存档的 cap（那时 cap 是"储能水位 0~1"）
                    乘上 THRESH 反推膜电位，物理上等价，不是拍脑袋填数。 */
  function revive(st, ageMs) {
    if (!st) return null;
    var L = C.LIF, S = C.SHELL;
    var k = (ageMs < 600000) ? 1 : 0.30;

    var capOld = (typeof st.cap === 'number' && isFinite(st.cap)) ? st.cap : 0.3;
    var capUp = st.capUp !== false;

    var bs = (st.beat && typeof st.beat === 'object') ? st.beat : {};
    var vOld = (typeof bs.v === 'number' && isFinite(bs.v))
      ? bs.v
      : capOld * L.THRESH;                        /* 旧 cap → 膜电位 */
    var refrOld = (typeof bs.refr === 'number' && isFinite(bs.refr) && bs.refr > 0)
      ? Math.min(bs.refr, L.REFRACT)
      : (capUp ? 0 : L.REFRACT * 0.5);            /* 旧 capUp=false 视为仍在不应期 */
    var enOld = (typeof bs.energy === 'number' && isFinite(bs.energy) && bs.energy >= 0)
      ? bs.energy : 0;

    var sh = (st.shell && typeof st.shell === 'object') ? st.shell : {};
    var absorbed = (typeof sh.absorbed === 'number' && isFinite(sh.absorbed) && sh.absorbed >= 0)
      ? sh.absorbed : enOld;

    return {
      tr: (typeof st.tr === 'number' ? st.tr : 0.30) * k,
      nr: (typeof st.nr === 'number' ? st.nr : 0.30) * k,
      md: (typeof st.md === 'number' ? st.md : 0.55) * k,
      tp: (typeof st.tp === 'number' ? st.tp : 0.42) * k,
      cell: typeof st.cell === 'number' ? st.cell : 1,

      /* ── 第三层的心境偏置（带脾气回来）──
         和四层张力同一个 k：10 分钟内原样接上，隔久了 ×0.3 淡掉。
         不给它单独的"冻结"待遇，因为情绪底色会随离线褪色，
         而寿命积分（age / debt）照走——关机既接不住脾气，也躲不掉衰老。 */
      moodBias: (typeof st.moodBias === 'number' && isFinite(st.moodBias))
        ? Math.max(-1, Math.min(1, st.moodBias * k))
        : null,

      cap: capOld,
      capUp: capUp,
      age: typeof st.age === 'number' ? Math.min(M.MAX_OFFLINE, st.age) : 0,

      /* ── 寿命积分底稿 debt（等效生命秒）── */
      debt: (typeof st.debt === 'number' && isFinite(st.debt) && st.debt >= 0)
        ? st.debt
        : (typeof st.age === 'number' && isFinite(st.age) && st.age > 0 ? st.age : 0),

      /* ── 心搏物理状态 ── */
      beat: {
        v: vOld,
        refr: refrOld,
        energy: enOld
      },

      /* ── 第一层外壳状态 ── */
      shell: {
        absorbed: absorbed,
        temp: (typeof sh.temp === 'number' && isFinite(sh.temp))
          ? Math.min(S.TEMP_MAX, Math.max(S.TEMP_MIN, sh.temp)) : S.TEMP_ENV,
        pot: (typeof sh.pot === 'number' && isFinite(sh.pot))
          ? Math.min(S.POT_MAX, Math.max(S.POT_MIN, sh.pot)) : S.POT_INIT,
        tidal: (typeof sh.tidal === 'number' && isFinite(sh.tidal))
          ? (sh.tidal - Math.floor(sh.tidal)) : 0
      },

      /* ── 外圈总能（C）：水位 / 相态 / 标尺 / 疲劳 ──
         旧存档没有 energy → 传 null，由 energy.revive 自己按初始值起，
         不用这里替它编一个"睡着时的水位"。 */
      energy: (st.energy && typeof st.energy === 'object') ? st.energy : null
    };
  }

  return {
    usable: usable,
    encode: encode,
    decode: decode,
    load: load,
    save: save,
    tickVisit: tickVisit,
    peekVisits: peekVisits,
    revive: revive
  };
});
