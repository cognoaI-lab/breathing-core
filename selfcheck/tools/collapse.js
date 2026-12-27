/* 折叠能力验收：在 1440×930 下逐个点击组标题，验证
   1) 折叠后组高塌缩、aside 总高下降、行 DOM 不丢失
   2) 折叠 state/beat/shell/mixer 后，外化组能进入可视区（无需滚动即可看到）
   输出 temp/collapse.json + shots/after_1440x930_collapsed.png */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL_ = 'http://127.0.0.1:7788/heart.html';
const ROOT = require('path').resolve(__dirname, '../..');
const SHOTDIR = require('path').join(ROOT, 'temp', 'shots');
const PORT = 9700 + Math.floor(Math.random() * 200);
const UDD = fs.mkdtempSync(path.join(os.tmpdir(), 'pxcol-'));

const child = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--mute-audio',
  '--window-size=1440,930', '--force-device-scale-factor=1',
  '--user-data-dir=' + UDD, '--remote-debugging-port=' + PORT,
  '--no-first-run', '--no-default-browser-check', 'about:blank'
], { stdio: 'ignore' });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const STATE = `(function(){
  var as=document.querySelector('aside');
  var gs=[].slice.call(document.querySelectorAll('aside .group'));
  return JSON.stringify({
    scrollH:as.scrollHeight, clientH:as.clientHeight,
    rows:document.querySelectorAll('aside .r').length,
    groups:gs.map(function(g){var r=g.getBoundingClientRect();
      return {hd:(g.querySelector('.g-hd')||{}).textContent.trim(),
        collapsed:g.classList.contains('collapsed'), h:Math.round(r.height),
        relBottom:Math.round(r.bottom-as.getBoundingClientRect().top)};})
  });
})()`;

async function main() {
  let list = null;
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch('http://127.0.0.1:' + PORT + '/json/list'); list = await r.json(); if (list.length) break; } catch (e) {}
    await sleep(200);
  }
  if (!list) throw new Error('chrome not ready');
  const target = list.find(t => t.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let id = 0; const pend = new Map();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  await new Promise(r => ws.addEventListener('open', r));
  const send = (method, params) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params: params || {} })); });
  const evalJS = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    return r.result && r.result.result && r.result.result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 930, deviceScaleFactor: 1, mobile: false });
  await evalJS("(function(){try{localStorage.removeItem('px04.aside.collapsed')}catch(e){};return 1})()");
  await send('Page.navigate', { url: URL_ });
  await sleep(6500);

  const out = { before: JSON.parse(await evalJS(STATE)) };

  /* 折叠前 4 组（state / beat / shell / mixer），保留 life 与 expression 展开 */
  await evalJS(`(function(){
    var gs=[].slice.call(document.querySelectorAll('aside .group'));
    for(var i=0;i<4 && i<gs.length;i++){ gs[i].querySelector('.g-hd').click(); }
    return 1;
  })()`);
  await sleep(500);
  out.collapsed4 = JSON.parse(await evalJS(STATE));

  const exprVisible = out.collapsed4.groups.find(g => /expression/.test(g.hd));
  out.exprInView = !!(exprVisible && exprVisible.relBottom <= out.collapsed4.clientH);

  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const sp = path.join(SHOTDIR, 'after_1440x930_collapsed.png');
  fs.writeFileSync(sp, Buffer.from(shot.result.data, 'base64'));

  /* 还原，确认可逆 */
  await evalJS(`(function(){
    var gs=[].slice.call(document.querySelectorAll('aside .group'));
    for(var i=0;i<4 && i<gs.length;i++){ gs[i].querySelector('.g-hd').click(); }
    try{localStorage.removeItem('px04.aside.collapsed')}catch(e){}
    return 1;
  })()`);
  await sleep(400);
  out.restored = JSON.parse(await evalJS(STATE));
  out.shot = sp;

  fs.writeFileSync(require('path').join(ROOT, 'temp', 'collapse.json'), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
  ws.close(); child.kill('SIGKILL'); process.exit(0);
}
main().catch(e => { console.error('ERR', e.message); try { child.kill('SIGKILL'); } catch (_) {} process.exit(1); });
