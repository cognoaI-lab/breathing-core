/* 验收用：headless Chrome 打开观测页，回读接入层面板（intero）真实 DOM 内容 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL_ = 'http://127.0.0.1:7788/heart.html';
const WAIT = 7000;
const PORT = 9600 + Math.floor(Math.random() * 300);
const UDD = fs.mkdtempSync(path.join(os.tmpdir(), 'pxio-'));

const child = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--mute-audio',
  '--window-size=1600,1000', '--force-device-scale-factor=1',
  '--user-data-dir=' + UDD, '--remote-debugging-port=' + PORT,
  '--no-first-run', '--no-default-browser-check', 'about:blank'
], { stdio: 'ignore' });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function main() {
  let list = null;
  for (let i = 0; i < 60; i++) {
    await sleep(200);
    try {
      const r = await fetch('http://127.0.0.1:' + PORT + '/json/list');
      list = await r.json();
      if (list && list.length) break;
    } catch (e) {}
  }
  if (!list) throw new Error('chrome not ready');
  const page = list.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  const pend = new Map();
  let id = 0;
  const send = (method, params) => new Promise(res => {
    const i = ++id;
    pend.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params: params || {} }));
  });
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  await new Promise(r => ws.addEventListener('open', r));

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: URL_ });
  await sleep(WAIT);

  const expr = `(function(){
    var q = function(s){ var e=document.querySelector(s); return e?e.textContent.trim():'MISSING'; };
    var o = window.__PX_OBS ? window.__PX_OBS.selfCheck() : null;
    return JSON.stringify({
      groupHead: (function(){var g=document.querySelectorAll('aside .group .g-hd');var out=[];for(var i=0;i<g.length;i++)out.push(g[i].textContent.replace(/\\s+/g,' ').trim());return out;})(),
      live: q('#ioLiveTxt'),
      sent: q('#ioSent').slice(0,60),
      wants: document.querySelectorAll('#ioWants .io-want').length,
      conc: q('#ioConc'), steps: q('#ioSteps'), risk: q('#ioRisk'), long: q('#ioLong'), style: q('#ioStyle'),
      evLines: document.querySelectorAll('#ioEv div').length,
      evFirst: q('#ioEv').slice(0,50),
      promptHead: q('#ioPrompt').slice(0,40),
      btns: document.querySelectorAll('.io-nudge button').length,
      intero: o ? o.intero : null
    });
  })()`;
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
  console.log('IOCHECK ' + (r.result && r.result.result ? r.result.result.value : JSON.stringify(r)));

  // 真按一下「轻碰 ＋」，看 200 回执有没有传到页面
  const click = `(function(){
    var b=document.querySelectorAll('.io-nudge button')[1];
    if(!b) return 'NO_BTN';
    b.click();
    return 'clicked';
  })()`;
  await send('Runtime.evaluate', { expression: click, returnByValue: true });
  await sleep(1200);
  const r2 = await send('Runtime.evaluate', {
    expression: `(function(){var e=document.querySelector('#ioMsg');return e?e.textContent.trim():'MISSING';})()`,
    returnByValue: true
  });
  console.log('NUDGE_MSG ' + (r2.result && r2.result.result ? r2.result.result.value : '?'));

  ws.close();
  child.kill('SIGKILL');
  process.exit(0);
}

main().catch(e => { console.error('FAIL', e && e.message); child.kill('SIGKILL'); process.exit(1); });
