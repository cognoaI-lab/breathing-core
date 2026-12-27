#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   agent/feel.js —— 给「外面的 Agent」用的一个命令行入口
   ────────────────────────────────────────────────────────────────────────
   它做的事只有两件：读一句体感，或者轻轻碰一下。
   不读源码、不碰内核、不知道 PX-04 内部有多少器官。

     node agent/feel.js                      # 人类可读：体感 + 想要 + 预算
     node agent/feel.js --json               # 原样 JSON（给程序用）
     node agent/feel.js --prompt             # 只吐可直接塞进 system prompt 的那段
     node agent/feel.js --nudge 0.12 --why "用户说今天很累"
     node agent/feel.js --url http://127.0.0.1:7800   # 换端口

   退出码：0 正常 / 1 连不上或内核拒绝 / 2 参数错
   ════════════════════════════════════════════════════════════════════════ */
'use strict';

const http = require('http');
const https = require('https');

const DEFAULT_URL = process.env.PX04_URL || 'http://127.0.0.1:7788';

function arg(name, dflt) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return dflt;
  const v = process.argv[i + 1];
  return (v === undefined || v.startsWith('--')) ? true : v;
}

function request(base, method, path, body) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(path, base); } catch (e) { return reject(new Error('URL 不对：' + base)); }
    const lib = u.protocol === 'https:' ? https : http;
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = lib.request({
      host: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: method,
      timeout: 5000,
      headers: data
        ? { 'Content-Type': 'application/json', 'Content-Length': data.length }
        : {}
    }, res => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', c => { buf += c; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(buf); } catch (e) { /* 非 JSON 就交原文 */ }
        resolve({ code: res.statusCode, json: parsed, text: buf });
      });
    });
    req.on('timeout', () => req.destroy(new Error('超时（5s）——它可能没在跑')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function main() {
  const base = String(arg('url', DEFAULT_URL));
  const json = !!arg('json', false);
  const promptOnly = !!arg('prompt', false);
  const nudge = arg('nudge', null);
  const why = arg('why', '');

  /* ── 写：只有这一个口 ── */
  if (nudge !== null) {
    const amp = Number(nudge);
    if (!isFinite(amp)) {
      console.error('--nudge 需要一个数字（正数是往亮的方向碰，负数是往沉的方向碰）');
      process.exit(2);
    }
    const r = await request(base, 'POST', '/nudge', { amp: amp, why: String(why || '') });
    if (r.code === 429) {
      console.error('它这会儿不接受扰动：' + (r.json && r.json.error));
      process.exit(1);
    }
    if (r.code !== 200 || !r.json || r.json.ok !== true) {
      console.error('没碰动：' + ((r.json && r.json.error) || r.text));
      process.exit(1);
    }
    const o = r.json;
    console.log('碰了一下：实推 ' + (o.applied > 0 ? '+' : '') + o.applied +
      (o.clamped ? '（原始值 ' + amp + ' 超上限，已压到 ±0.35）' : ''));
    if (o.wants && o.wants.length) console.log('它现在想要的：' + o.wants.join('；'));
    return;
  }

  /* ── 读 ── */
  const r = await request(base, 'GET', promptOnly ? '/digest' : '/digest');
  if (r.code !== 200 || !r.json || r.json.ok !== true) {
    console.error('读不到内态（HTTP ' + r.code + '）：' + (r.text || '').slice(0, 200));
    console.error('确认常驻在跑：cd PX-04_WORLD && node run.js --serve');
    process.exit(1);
  }
  const d = r.json;

  if (json) { console.log(JSON.stringify(d, null, 2)); return; }
  if (promptOnly) { console.log(d.prompt); return; }

  console.log(d.prompt);
  console.log('');
  console.log('—— 机器可核的部分 ——');
  console.log('体感短语：' + (d.feeling.clauses || []).map(c => c.from + '=' + c.value).join('  '));
  if (d.budget && d.budget.ok) {
    console.log('预算：并发 ' + d.budget.concurrency + ' · 单轮步数 ' + d.budget.maxSteps +
      ' · 节奏 ' + d.budget.tempo + ' · 高风险 ' + d.budget.allowHighRisk +
      ' · 长任务 ' + d.budget.allowLongTask);
  }
}

main().catch(e => {
  console.error('连不上 PX-04：' + (e && e.message));
  console.error('先起常驻：在工程目录下执行 node run.js --serve');
  process.exit(1);
});
