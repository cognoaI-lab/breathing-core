/* 测量台：不改内核，只在外围包一层，用来量接线前/后与分层置高置低 */
'use strict';
var ROOT = require('path').resolve(__dirname, '../..');
var C = require(ROOT + '/core/constants.js');
var F = require(ROOT + '/core/filters.js');
var SHELL = require(ROOT + '/core/shell.js');
var BREATH = require(ROOT + '/core/breath.js');
var PULSE = require(ROOT + '/core/pulse.js');

function makeOu(seed) {
  var rng = F.createRng(seed);
  var x = 0.5, tau = 23, step = 0.30;
  return function (dt) {
    x += (0.5 - x) * (1 - Math.exp(-dt / tau)) + step * Math.sqrt(dt) * rng.gauss();
    return x < 0 ? 0 : (x > 1 ? 1 : x);
  };
}

function stats(arr) {
  if (!arr.length) return { n: 0 };
  var s = 0, mn = 1e9, mx = -1e9, i;
  for (i = 0; i < arr.length; i++) { s += arr[i]; if (arr[i] < mn) mn = arr[i]; if (arr[i] > mx) mx = arr[i]; }
  var m = s / arr.length, v = 0;
  for (i = 0; i < arr.length; i++) v += (arr[i] - m) * (arr[i] - m);
  var sd = arr.length > 1 ? Math.sqrt(v / (arr.length - 1)) : 0;
  var sorted = arr.slice().sort(function (a, b) { return a - b; });
  return {
    n: arr.length, mean: +m.toFixed(3), sd: +sd.toFixed(3),
    cv: +(sd / m).toFixed(4), min: +mn.toFixed(3), max: +mx.toFixed(3),
    p10: +sorted[Math.floor(0.10 * (arr.length - 1))].toFixed(3),
    p50: +sorted[Math.floor(0.50 * (arr.length - 1))].toFixed(3),
    p90: +sorted[Math.floor(0.90 * (arr.length - 1))].toFixed(3)
  };
}

/* opts:
   seed, beats, ambient, coldPot, layerForce:{tr:nr:md:tp}, worldSeed, warmSkip */
function run(opts) {
  opts = opts || {};
  var beatsWanted = opts.beats || 200;

  /* 冷档：让腔壁起来时 pot 就在低位 */
  var shellWrap = null;
  if (typeof opts.coldPot === 'number') {
    shellWrap = SHELL.create;
    SHELL.create = function (o) {
      var s = shellWrap(o);
      s.revive({ pot: opts.coldPot, temp: (typeof opts.coldTemp === 'number' ? opts.coldTemp : 0), absorbed: 0, tidal: 0 });
      return s;
    };
  }
  /* 分层强制：把某层的输出钉在指定值 */
  var breathWrap = null;
  if (opts.layerForce) {
    breathWrap = BREATH.create;
    BREATH.create = function () {
      var b = breathWrap();
      var origStep = b.step;
      b.step = function (dt, world, mod) {
        var r = origStep(dt, world, mod);
        for (var k in opts.layerForce) {
          if (opts.layerForce.hasOwnProperty(k) && typeof r.layers[k] === 'number') {
            r.layers[k] = opts.layerForce[k];
            var cap = { tr: 'cTr', nr: 'cNr', md: 'cMd', tp: 'cTp' }[k];
            if (cap && typeof C.W[k] === 'number') r.layers[cap] = C.W[k] * opts.layerForce[k];
          }
        }
        return r;
      };
      return b;
    };
  }

  try {
    var heart = PULSE.create({
      restore: false,
      seed: (typeof opts.seed === 'number') ? opts.seed : 20261127,
      ambient: opts.ambient,
      clock: function () { return Date.parse('2026-11-27T14:30:00'); }
    });

    var worldSeed = (typeof opts.worldSeed === 'number') ? opts.worldSeed : 777;
    var ouS = makeOu(worldSeed), ouN = makeOu(worldSeed + 31);
    var dt = 1 / C.OUT.FPS;
    var intervals = [], muTrace = [], potTrace = [], tempTrace = [];
    var lastBeats = -1, milestones = {}, totalT = 0;
    var marks = [0, 15, 30, 60, 120];
    var mi = 0;

    while (intervals.length < beatsWanted && totalT < (opts.maxT || 20000)) {
      var s1 = ouS(dt), s2 = ouN(dt);
      var w = {
        stir: Math.max(0, Math.min(1, 0.30 + 0.55 * s1)),
        near: Math.max(0, Math.min(1, 0.22 + 0.50 * s2)),
        idle: false,
        now: new Date(Date.parse('2026-11-27T14:30:00') + totalT * 1000),
        visits: 12
      };
      var sample = heart.tick(dt, w);
      totalT += dt;
      if (sample.beats !== lastBeats) {
        lastBeats = sample.beats;
        if (sample.beat.interval > 0) intervals.push(sample.beat.interval);
      }
      if (sample.mu && typeof sample.mu.total === 'number') muTrace.push(sample.mu);
      potTrace.push(sample.shell.pot);
      tempTrace.push(sample.shell.temp);
      while (mi < marks.length && totalT >= marks[mi]) {
        milestones['t' + marks[mi]] = {
          t: marks[mi], interval: sample.beat.interval,
          pot: +sample.shell.pot.toFixed(3), temp: +sample.shell.temp.toFixed(3),
          bpm: +sample.bpm.toFixed(2), beats: sample.beats
        };
        mi++;
      }
    }

    var cons = null;
    /* 能量对账：外壳 absorbed vs 内核累计耗散（用 snapshot 拿 beat.energy） */
    var snap = heart.snapshot();
    cons = { kernelEnergy: +snap.beat.energy.toFixed(6), pot: +snap.shell.pot.toFixed(3), temp: +snap.shell.temp.toFixed(3) };

    var out = {
      beats: intervals.length,
      simT: +totalT.toFixed(1),
      interval: stats(intervals),
      cons: cons,
      milestones: milestones,
      tails: intervals.slice(-6),
      muMean: muTrace.length ? +(muTrace.reduce(function (a, b) { return a + b.total; }, 0) / muTrace.length).toFixed(4) : null,
      muParts: muTrace.length ? {
        base: muTrace[0].base, pot: +(muTrace.reduce(function (a, b) { return a + b.pot; }, 0) / muTrace.length).toFixed(4),
        iBias: +(muTrace.reduce(function (a, b) { return a + b.iBias; }, 0) / muTrace.length).toFixed(4),
        tr: +(muTrace.reduce(function (a, b) { return a + b.tr; }, 0) / muTrace.length).toFixed(4),
        nr: +(muTrace.reduce(function (a, b) { return a + b.nr; }, 0) / muTrace.length).toFixed(4),
        md: +(muTrace.reduce(function (a, b) { return a + b.md; }, 0) / muTrace.length).toFixed(4),
        tp: +(muTrace.reduce(function (a, b) { return a + b.tp; }, 0) / muTrace.length).toFixed(4)
      } : null
    };
    return out;
  } finally {
    if (shellWrap) SHELL.create = shellWrap;
    if (breathWrap) BREATH.create = breathWrap;
  }
}

module.exports = { run: run, stats: stats };

if (require.main === module) {
  var cfg = JSON.parse(process.argv[2] || '{}');
  console.log(JSON.stringify(run(cfg), null, 2));
}
