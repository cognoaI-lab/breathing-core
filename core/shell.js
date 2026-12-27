/* ════════════════════════════════════════════════════════════════
   core/shell.js · 第一层外壳（腔壁 / Vessel）
   ─────────────────────────────────────────────────────────────────
   这不是装饰框，是包裹整个单元的"容纳层"。

   它和内核之间是双向的，两条方向都真接：

     内核 ──output──▶ 外壳
       每次发放的能量耗散 drainE 注入 absorbed（能量账，可对账）
       absorbed 抬升 temp；temp 以缓慢时间常数自然冷却
       tidal 相位由 absorbed 的累积驱动（不是正弦时钟）

     外壳 ──input──▶ 内核
       pot   由「耗散率 − 冷却」的净差慢积分得到
       noise 由 temp 与 pot 共同决定
       对内暴露三个扰动量：
         iBias     = pot 相对零点的偏移（推高/压低 mu）
         noiseGain = noise 的放大系数（决定拍长的散乱程度）
         thetaBias = temp 引起的阈值漂移（热了更难放电）

   ★ 闭环是真的，不是画出来的：
     内核快 → 耗散多 → temp 高 → noise 大 → 拍长变异变大（更情绪化）
     同一时刻 temp 高 → thetaBias 抬阈 → 放电变难（把速率拉回来）
     一正一负两股力，让系统落在"活着的平衡"里，而不是发散或死平。

   ★ 仍然没有周期：
     整个文件没有一个 sin、没有一个以秒为单位的节奏常量。
     tidal 的相位是能量的积分，pot 是耗散率的积分。

   宿主规范：自执行 UMD，不认识 window / document，
   唯一的推进入口是 step(dt)，其余都是只读访问器。
   ════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./constants.js'), require('./filters.js'));
  } else {
    var P = root.PXLife = root.PXLife || {};
    P.shell = factory(P.constants, P.filters);
  }
})(typeof self !== 'undefined' ? self : this, function (C, F) {
  'use strict';

  var S = C.SHELL;

  /* opts.ambient 可指定腔壁外的环境温度（默认 SHELL.TEMP_ENV）。
     两种工况（冷腔 / 热腔）测试就靠它，而不是改动力学常数。 */
  function create(opts) {
    opts = opts || {};
    var env = (typeof opts.ambient === 'number' && isFinite(opts.ambient))
      ? F.clamp(opts.ambient, S.TEMP_MIN, S.TEMP_MAX) : S.TEMP_ENV;

    var pot = S.POT_INIT;
    var temp = env;
    var absorbed = S.ABS_INIT;   // 累计吸收能量（单调不减，与内核账本对账）
    var energyWin = 0;           // 滑窗内的耗散能量（把脉冲抹成速率）
    var tidal = 0;               // 潮汐相位 0~1，由能量累积推进
    var noise = S.NOISE_BASE;
    var supply = 0;              // 上一帧 C 送进来的供能（只读回显，给面板看握手）
    var out = { iBias: 0, noiseGain: 1, thetaBias: 0 };

    /* ── 间隙介质：膜以内、芯以外那一滩水 ──
       wx 水面位移，wv 水面速度。它不属于内核，只被外部扰动推一下，
       之后按自己的固有周期起伏。内核从 outs() 里读到的噪声起伏，
       就是"这滩水在动"，而不是"外界在敲钟"。 */
    var wx = 0, wv = 0;

    function refreshOuts() {
      /* 水面位移经感光面进两处：
         · 噪底（主）：水一荡，介质就躁，芯的发放时刻被打偏
         · 基线（极弱）：水压对基线的那点托/压，慢到几乎只改"底气" */
      out.iBias = S.IBIAS_K * (pot - S.POT_REF) + S.MEDIUM.PRESS_K * wx;
      out.noiseGain = F.clamp(noise + S.MEDIUM.SURF_K * wx, S.NOISE_GAIN_MIN, S.NOISE_GAIN_MAX);
      out.thetaBias = F.clamp(S.THETA_K * Math.max(0, temp - env), 0, S.THETA_MAX);
    }
    refreshOuts();

    /* ── 外部扰动：只推水面，不碰内核 ──
       amp 是归一化幅度（外部把它归一到 0~1 再送进来），
       这里拿不到时间戳，也不知道"一秒"是什么，
       只知道"外面又碰了我一下，多大力气"。 */
    function perturb(amp) {
      var a = (typeof amp === 'number' && isFinite(amp)) ? amp : 0;
      if (!(a > 0)) return wx;
      wv += S.MEDIUM.IMPULSE * a;
      return wx;
    }

    /* ── 只读：那滩水现在什么样 ── */
    function medium() {
      return { x: wx, v: wv, surf: S.MEDIUM.SURF_K * wx, press: S.MEDIUM.PRESS_K * wx };
    }

    /* ── 推进一步 ──
       feed = { energy, fired }
         energy 内核这一步的耗散能量（发放时 > 0，其余为 0）
         fired  是否刚刚发放
       唯一的写入入口。 */
    function step(dt, feed) {
      if (!(dt > 0)) return;
      feed = feed || {};

      /* ⓪ C → B：外面那层总能送来的劲
            supply = 0 表示"没供上"（缺省按没供算，旧调用行为不变）。
            它只改壳自己的两个常数（冷却、自放电），不进内核任何参数。 */
      var sup = (typeof feed.supply === 'number' && isFinite(feed.supply))
        ? F.clamp(feed.supply, 0, 1) : 0;
      supply = sup;

      /* ① 内核 → 外壳：耗散注入 */
      var e = (typeof feed.energy === 'number' && isFinite(feed.energy) && feed.energy > 0)
        ? feed.energy : 0;
      if (e > 0) {
        absorbed += e;            // ★ 能量账：一分不少地记下
        temp += S.HEAT_GAIN * e;  // 余热抬温
        energyWin += e;           // 进滑窗
      }

      /* ② 能量滑窗自我流失：等效于"这段窗口里平均每秒耗散多少" */
      energyWin -= energyWin * (1 - Math.exp(-dt / S.TAU_RATE));
      var power = energyWin / S.TAU_RATE;   // 能量/秒

      /* ③ 温度自然冷却
            ★ 有 C 供着就冷得慢（SUPPLY_INSUL）：这是"保温"，
              不是给壳加温。断供的壳会自己凉下来，没有任何人在推它。 */
      temp += (env - temp) * (1 - Math.exp(-dt / S.TAU_TEMP))
        * (1 - S.SUPPLY_INSUL * sup);
      temp = F.clamp(temp, S.TEMP_MIN, S.TEMP_MAX);

      /* ④ 电位：由「耗散净差 − 偏离基准的自放电」积分出来
            pot' = ( drive − POT_LEAK·(pot − POT_BASE) ) / TAU_POT
            ★ POT_BASE 是环境基准：没有耗散时电位回到基准，而不是掉到 0。
              以前 pot 的平衡点是 drive/POT_LEAK，冷档（无耗散）时平衡点就是 0，
              而 0 电位会让 mu 低到放电阈值以下——心"饿"在那儿，只能靠噪声
              偶尔踢出一拍，自然就出现了分钟级的回暖期。
              现在冷档的下限是 POT_BASE，且收敛时常数 = TAU_POT/POT_LEAK，
              60 秒内就走完 95% 以上，冷启动不再卡慢拍。 */
      var drive = S.POT_W * (power / S.E_REF);
      /* ★ 供着的时候自放电被托住（SUPPLY_HOLD）：电位保得住，
         灌给内核的 iBias 就不会自己往下塌。断供则按原样漏。 */
      pot += (drive - S.POT_LEAK * (pot - S.POT_BASE) * (1 - S.SUPPLY_HOLD * sup))
        * dt / S.TAU_POT;
      pot = F.clamp(pot, S.POT_MIN, S.POT_MAX);

      /* ⑤ 潮汐：相位由能量累积推进，不是钟 */
      tidal += (power / S.E_REF) * dt / S.TIDAL_TAU;
      if (!isFinite(tidal)) tidal = 0;
      tidal -= Math.floor(tidal);

      /* ⑥ 间隙介质：外部那一下已由 perturb() 记进 wv，
            这里让它按自己的固有周期回弹、衰减。
            ★ 这一步不含任何外部时间信息——只有"水面自己在动"。
              所以就算外面一秒一下敲得很准时，水也不跟它走，
              只会时而合上拍（抓住）、时而落在后面（逃开）。 */
      var wn = Math.max(1, Math.ceil(dt / 0.02));
      var wdt = dt / wn;
      /* 水不是恒定的理想振子：它夹在膜与芯之间，跟着这具外壳一起冷热。
         热了水"绷"得更紧（回弹快）、也更"稀"（不容易止住），
         于是固有周期会随耗散慢慢漂——同一下敲击，隔一会儿就落不到同一个位置。 */
      var dT = temp - env;
      var wOm = S.MEDIUM.OMEGA2 * (1 + S.MEDIUM.TEMP_K * dT);
      if (!isFinite(wOm) || wOm < S.MEDIUM.OMEGA2 * 0.4) wOm = S.MEDIUM.OMEGA2 * 0.4;
      var wDp = S.MEDIUM.DAMP * (1 + S.MEDIUM.VISC_K * dT);
      if (!isFinite(wDp) || wDp < 0.02) wDp = 0.02;
      for (var wi = 0; wi < wn; wi++) {
        /* 硬弹簧项：水被推得越高，回弹越快（频率随幅度上移）。
           有了它，固有周期会跟着水面高低自己漂，
           于是"合拍"撑不了多久就会被自己顶开，"滑脱"也不会一直滑——
           抓与放都是它自己长出来的，没有任何一处写死节律。 */
        var wK = wOm * (1 + S.MEDIUM.HARD * wx * wx);
        var wacc = -wK * wx - wDp * wv;
        wv += wacc * wdt;
        wx += wv * wdt;
      }
      if (!isFinite(wx) || !isFinite(wv)) { wx = 0; wv = 0; }
      wx = F.clamp(wx, S.MEDIUM.X_MIN, S.MEDIUM.X_MAX);

      /* ⑦ 噪声幅：temp 与 pot 共同决定
            ★ 温度项取绝对温度，不取 (temp − env)。
              热噪声的强度随绝对温度走（Johnson–Nyquist），
              不是随"比环境高多少"走。若用差值，冷腔与热腔会算出
              几乎相同的噪声，热腔的"更躁"就消失了。 */
      noise = S.NOISE_BASE
        + S.NOISE_TEMP * temp
        + S.NOISE_POT * pot;
      if (!isFinite(noise) || noise < 0) noise = 0;

      refreshOuts();
    }

    /* ── 只读：给 sample 用的外壳状态 ── */
    function state() {
      return {
        pot: pot, temp: temp, noise: noise,
        absorbed: absorbed, tidal: tidal,
        supply: supply,
        medium: { x: wx, v: wv }
      };
    }

    /* ── 只读：外壳灌给内核的三个扰动量 ── */
    function outs() {
      return { iBias: out.iBias, noiseGain: out.noiseGain, thetaBias: out.thetaBias };
    }

    /* ── 对账：外壳 absorbed 累计 vs 内核累计耗散 ──
       两边都可能是"上一世 + 本世"的累计，所以比的是绝对值：
       若两边都从同一存档基点续上，绝对值也必须相等。
       允许 1e-9 相对误差（双精度累加顺序不同带来的尾差）。 */
    function conservation(kernelEnergy) {
      var k = (typeof kernelEnergy === 'number' && isFinite(kernelEnergy)) ? kernelEnergy : 0;
      var scale = Math.max(1, Math.abs(k), Math.abs(absorbed));
      var err = Math.abs(absorbed - k);
      return { shell: absorbed, kernel: k, absErr: err, relErr: err / scale, ok: (err / scale) <= 1e-9 };
    }

    /* 能量守恒断言：不进则抛。供测试与自检调用。 */
    function assertConservation(kernelEnergy, tol) {
      var r = conservation(kernelEnergy);
      var t = (typeof tol === 'number') ? tol : 1e-9;
      if (r.relErr > t) {
        throw new Error('能量不守恒：shell.absorbed=' + r.shell + ' kernel=' + r.kernel +
          ' relErr=' + r.relErr.toExponential(3));
      }
      return r;
    }

    /* 复活：只装物理状态，不装"本世"的统计 */
    function revive(rec) {
      if (!rec) return;
      if (typeof rec.absorbed === 'number' && isFinite(rec.absorbed) && rec.absorbed >= 0) absorbed = rec.absorbed;
      if (typeof rec.temp === 'number' && isFinite(rec.temp)) temp = F.clamp(rec.temp, S.TEMP_MIN, S.TEMP_MAX);
      if (typeof rec.pot === 'number' && isFinite(rec.pot)) pot = F.clamp(rec.pot, S.POT_MIN, S.POT_MAX);
      if (typeof rec.tidal === 'number' && isFinite(rec.tidal)) { tidal = rec.tidal - Math.floor(rec.tidal); }
      energyWin = 0;
      wx = 0; wv = 0;   // 水面不存档：重生时那滩水从平静开始
      noise = S.NOISE_BASE + S.NOISE_TEMP * temp + S.NOISE_POT * pot;
      if (!isFinite(noise) || noise < 0) noise = 0;
      refreshOuts();
    }

    return {
      step: step,
      state: state,
      outs: outs,
      perturb: perturb,
      medium: medium,
      conservation: conservation,
      assertConservation: assertConservation,
      revive: revive,
      ambient: function () { return env; }
    };
  }

  return { create: create };
});
