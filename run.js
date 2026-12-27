#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════
   run.js · 呼吸之芯常驻入口
   ─────────────────────────────────────────────────────────────────
   没有浏览器，没有页面，没有 HTML。

     node run.js

   它就在终端里一直跳，按真实时间走，关掉再拉起接着上一次的心境。

   参数：
     --fps 15          每秒推进次数
     --state <路径>    存档位置（默认 .state/pulse.json）
     --seconds N       跑 N 秒后自动收尾退出（验证用）
     --every 3         每隔几秒打一行
     --quiet           不打过程，只打启动与收尾
     --help
   ════════════════════════════════════════════════════════════════ */
'use strict';

var path = require('path');
var PULSE = require('./core/pulse.js');
var HOST = require('./host/node.js');
var C = require('./core/constants.js');

/* ── 参数 ── */
function arg(name, def) {
  var i = process.argv.indexOf('--' + name);
  if (i < 0) return def;
  var v = process.argv[i + 1];
  if (v === undefined || v.indexOf('--') === 0) return true;
  return v;
}
function has(name) {
  return process.argv.indexOf('--' + name) >= 0;
}

if (has('help')) {
  console.log([
    'PX-04_WORLD · 呼吸之芯（常驻）',
    '',
    '  node run.js              常驻运行',
    '  node run.js --seconds 20  跑 20 秒后收尾',
    '  node run.js --quiet       只打启动与收尾',
    '',
    '  参数：--fps 15  --state <路径>  --every 3  --seconds N',
    '  存档默认：.state/pulse.json'
  ].join('\n'));
  process.exit(0);
}

var FPS = parseInt(arg('fps', '15'), 10) || 15;
var EVERY = parseInt(arg('every', '3'), 10) || 3;
var SECONDS = parseInt(arg('seconds', '0'), 10) || 0;
var QUIET = has('quiet');

/* 观测窗口：不带 --serve 就完全不开端口，一颗心自己跳 */
/* 支持 --serve / --serve=7788 / --serve 7788 三种写法 */
var SERVE = 0;
(function () {
  for (var i = 0; i < process.argv.length; i++) {
    var a = process.argv[i];
    if (a === '--serve') {
      var nx = process.argv[i + 1];
      SERVE = (nx && nx.indexOf('--') !== 0) ? (parseInt(nx, 10) || 7788) : 7788;
    } else if (a.indexOf('--serve=') === 0) {
      SERVE = parseInt(a.slice(8), 10) || 7788;
    }
  }
})();

var statePath = arg('state', null);
if (typeof statePath !== 'string') {
  statePath = path.join(__dirname, '.state', 'pulse.json');
} else if (!path.isAbsolute(statePath)) {
  statePath = path.join(process.cwd(), statePath);
}

/* ── 存档 ── */
var store = HOST.createStore(statePath);

/* ── 随机种子 ──
   默认从真实时间派生：每次拉起进程，这颗心的噪声、噪声决定的拍长序列、
   以及它自己的"天时"都跟前一次不同——它不再是从同一个模子里刻出来的。
   想复现某一次，显式 `--seed 123456` 即可（也方便排障对账）。 */
var SEED_ARG = arg('seed', null);
var SEED = (SEED_ARG !== null && SEED_ARG !== '' && isFinite(parseInt(SEED_ARG, 10)))
  ? (parseInt(SEED_ARG, 10) >>> 0)
  : ((Date.now() ^ Math.floor((typeof process.hrtime === 'function')
      ? (process.hrtime()[1] / 1000) : 0)) >>> 0);

/* ── 第三层：外化表现。用同一个时钟建一颗"心境"，挂到内核上 ──
     它只读内核与腔壁的真实字段，再把自己的两个慢变量（muBias / noiseK）
     回灌给 pulse —— 外化层不发明数据，也不碰拍长。 */
var MOOD = require('./core/mood.js');
var mood = MOOD.create({ clock: function () { return Date.now(); } });

/* ── 内核：三个注入项全换，core 不动 ── */
var heart = PULSE.create({
  store: store,
  clock: function () { return Date.now(); },
  sensors: HOST.createDrift(),   // 进程没有光标，但仍要给内核一份自体游走
  seed: SEED,                    // 真实随机种子（宿主传入，内核不再写死）
  mood: mood                     // 第三层：外化表现（反向 input 的真入口）
});

/* ── 内感受接入层：站在宿主层，内核不知道它存在 ──
     autobio：它经历过什么。状态存档说"此刻什么样"，这一层说"我经历过什么"，
              落在 .state/autobio.json，重启后接着写，不是从零开始。
     intero ：两个方向。读 —— 内核数值翻成一句人话；写 —— 只允许一次扰动。
   删掉这两行，内核照跳，一拍不差；但大模型就没有身体可依了。 */
var AUTOBIO = require('./host/autobio.js');
var INTERO = require('./host/intero.js');
var autobio = AUTOBIO.create({
  file: path.join(path.dirname(statePath), 'autobio.json'),
  clock: function () { return Date.now(); }
});
var intero = INTERO.create({ heart: heart, autobio: autobio });

/* ── 近事采集器：只读磁盘上外部做过的事（日志/事务日志.md），
     让观测页能把「身体自己的翻面」和「我们对它做的事」摆在同一根时间线上。
     它不写任何东西，唯一写口还是 POST /nudge。 ── */
var DEEDS = require('./host/deeds.js');
var deeds = DEEDS.create({ root: __dirname });

/* 启动即算一次来访 */
var visits = heart.markVisit();
var snap0 = heart.snapshot();

/* ── 启动信息 ── */
var bar = function (v, n) {
  n = n || 10;
  var k = Math.round(Math.max(0, Math.min(1, v)) * n);
  return '█'.repeat(k) + '░'.repeat(n - k);
};

if (!QUIET) {
  console.log('');
  console.log('  PX-04_WORLD · 呼吸之芯（常驻）');
  console.log('  内核 core/pulse.js   宿主 host/node.js   驱动 ' + FPS + 'fps');
  console.log('  存档 ' + store.name);
  if (snap0.cell > C.CELL.INIT + 1e-9 || heart.age() > 0) {
    console.log('  上一次离开：' + Math.round(heart.age()) + 's 的心龄 → 已接上');
  } else {
    console.log('  第一次活：没有上一世，从新生开始');
  }
  console.log('  来访第 ' + visits + ' 次');
  console.log('  接入层 intero 已挂 · 自传已读回 ' + autobio.loaded + ' 条经历');
  console.log('  ' + '─'.repeat(64));
}

/* ── 驱动 ── */
var t0 = Date.now();
var lastPrint = 0;
var beatMarks = 0;
var lastBeats = -1;

/* ── 外部世界的那一秒 ──
   ★ 它不进内核。每秒只把间隙介质的水面推一下就走，
     内核完全不知道外面在按秒敲——它只从介质噪底里感到"水在动"。
   ★ 幅度归一到 1：外部只提供"节奏"，不提供"力气有多大"。
   ★ 时间上带 ±3ms 的自然抖动：现实里没有完美时钟，
     而完全等距的敲击最容易把水带成一只节拍器。
   ★ 水有自己的固有周期（≈3.72s），1Hz 打上去锁不住，
     只会时而合拍（抓住）、时而滑脱（逃开）。 */
var SEC_AMP = 1.0;
var SEC_JITTER_MS = 3;
function knockSecond() {
  try { heart.stirSurface(SEC_AMP); } catch (e) { /* 稳态不因一次扰动中断 */ }
  setTimeout(knockSecond, 1000 + (Math.random() * 2 - 1) * SEC_JITTER_MS);
}
setTimeout(knockSecond, 1000);

var driver = HOST.drive(heart, {
  fps: FPS,
  flushEveryMs: 30000,
  store: store,
  onSample: function (s, steps) {
    if (s.beats !== lastBeats) { lastBeats = s.beats; beatMarks++; }

    if (QUIET) return;
    var now = Date.now();
    if (now - lastPrint < EVERY * 1000) return;
    lastPrint = now;

    var phase = s.phase === 'charge' ? '充' : '放';
    console.log(
      '  [' + String(Math.round((now - t0) / 1000)).padStart(3) + 's] ' +
      '♥ ' + String(s.beats).padStart(2) + '跳 ' +
      s.bpm.toFixed(2).padStart(5) + '/min  ' +
      'tone ' + bar(s.tone) + ' ' + s.tone.toFixed(3) + '  ' +
      'cell ' + s.cell.toFixed(3) + '  ' +
      'cap ' + bar(s.cap, 8) + phase + '  ' +
      (s.idle ? '独处' : '被扰动')
    );
  },
  onFlush: function (steps) {
    if (!QUIET) console.log('  · 存档已落盘（' + steps + ' 拍后）');
  }
});

var byebye = HOST.bindExit(heart, store, {
  onExit: function (sig) {
    var s = heart.state() || {};
    var secs = (Date.now() - t0) / 1000;
    console.log('  ' + '─'.repeat(64));
    console.log('  收尾（' + sig + '）');
    console.log('  本世存活 ' + secs.toFixed(0) + 's · 推进 ' + heart.ticks() + ' 拍 · 心跳 ' +
      (s.beats || 0) + ' 次');
    console.log('  最后心境 tone ' + (s.tone || 0).toFixed(3) +
      ' · 余量 cell ' + (s.cell || 0).toFixed(3));
    var err = store.lastError && store.lastError();
    console.log('  已存：' + (err ? ('写入失败 ' + err.message) : store.path));
    console.log('');
  }
});

driver.start();

/* ── 观测窗口：把进程里的这颗心，单向递到网页上 ── */
var observer = null;
if (SERVE) {
  var SERVER = require('./host/server.js');
  observer = SERVER.create(heart, { port: SERVE, intero: intero, autobio: autobio, deeds: deeds });
  observer.start(function (err, url) {
    if (err) {
      console.log('  观测窗口没开成：' + err.message);
      return;
    }
    console.log('  观测窗口 ' + url);
    console.log('  （只读 · 从进程往外递，网页改不动它）');
    console.log('  ' + '─'.repeat(64));
  });
}

/* 验证用：跑满 N 秒自己收尾 */
if (SECONDS > 0) {
  setTimeout(function () { byebye.farewell('timer'); }, SECONDS * 1000);
}

/* 让进程保持活着，别因为没别的事就退出 */
process.stdin.resume();
