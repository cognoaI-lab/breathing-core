/* 排版验收：四视口几何断言 + 整页截图 + 双向 hover 实测
   输出 temp/verify4.json ，图 temp/shots/after_<vp>.png */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL_ = 'http://127.0.0.1:7788/heart.html';
const ROOT = require('path').resolve(__dirname, '../..');
const SHOTDIR = require('path').join(ROOT, 'temp', 'shots');
const PORT = 9300 + Math.floor(Math.random() * 400);
const UDD = fs.mkdtempSync(path.join(os.tmpdir(), 'pxv4-'));

const VPS = [
  { id: '1440x930', w: 1440, h: 930, mobile: false, dpr: 1 },
  { id: '1280x800', w: 1280, h: 800, mobile: false, dpr: 1 },
  { id: '1920x1080', w: 1920, h: 1080, mobile: false, dpr: 1 },
  { id: '390x844', w: 390, h: 844, mobile: true, dpr: 2 }
];

const child = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--mute-audio',
  '--window-size=1200,900', '--force-device-scale-factor=1',
  '--user-data-dir=' + UDD, '--remote-debugging-port=' + PORT,
  '--no-first-run', '--no-default-browser-check', 'about:blank'
], { stdio: 'ignore' });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const GEO_EXPR = `(function(){
  var out={};
  var as=document.querySelector('aside'), ar=as.getBoundingClientRect();
  out.aside={cssW:Math.round(ar.width),cssH:Math.round(ar.height),
    clientH:as.clientHeight,scrollH:as.scrollHeight,over:as.scrollHeight-as.clientHeight,
    sbW:as.offsetWidth-as.clientWidth,gutter:as.clientWidth,scrollTop:as.scrollTop};
  out.groups=[].slice.call(document.querySelectorAll('aside .group')).map(function(g){
    var r=g.getBoundingClientRect(), hd=g.querySelector('.g-hd');
    return {hd:(hd?hd.textContent:'?').trim(),top:Math.round(r.top-ar.top),h:Math.round(r.height),
      relBottom:Math.round(r.bottom-ar.top)};
  });
  var cv=document.getElementById('cv'), cr=cv.getBoundingClientRect();
  var sc=Math.min(cr.width/880, cr.height/620);
  out.canvas={cssW:Math.round(cr.width),cssH:Math.round(cr.height),bufW:cv.width,bufH:cv.height,
    dpr:window.devicePixelRatio,
    ratioX:+(cv.width/(cr.width||1)).toFixed(3), ratioY:+(cv.height/(cr.height||1)).toFixed(3),
    sc:+sc.toFixed(3), logicalDrawH:Math.round(620*sc), padY:Math.round((cr.height-620*sc)/2)};
  var tr=[];
  ['aside .r .k','aside .r .v','header em','header .bnum b','footer div','.g-hd span','.formula'].forEach(function(sel){
    [].slice.call(document.querySelectorAll(sel)).forEach(function(e){
      if(e.clientWidth>0 && e.scrollWidth>e.clientWidth+1)
        tr.push(sel+' "'+e.textContent.trim().slice(0,14)+'" sw='+e.scrollWidth+' cw='+e.clientWidth);
    });
  });
  out.trunc=tr;
  out.hOverflow={docSW:document.documentElement.scrollWidth,docCW:document.documentElement.clientWidth,
    bodySW:document.body.scrollWidth};
  var cov=[];
  [].slice.call(document.querySelectorAll('aside .r, aside .g-hd, .formula')).forEach(function(el){
    var r=el.getBoundingClientRect();
    if(r.height<4) return;
    [[r.left+r.width/2,r.top+r.height/2],[r.left+6,r.top+r.height/2],[r.right-6,r.top+r.height/2]].forEach(function(p){
      // 只检测落在 aside 可视矩形内的点：滚动到可视区外的行命中页脚属误报
      if(p[1]<ar.top+1||p[1]>ar.bottom-1||p[0]<ar.left||p[0]>ar.right) return;
      var st=document.elementsFromPoint(p[0],p[1]); var top=st[0];
      if(top && top!==el && !el.contains(top) && !top.contains(el)){
        var cs=getComputedStyle(top);
        cov.push({at:el.className+'|'+el.textContent.trim().slice(0,10),top:(top.className||top.tagName)+'',
          op:cs.opacity,z:cs.zIndex,pos:cs.position});
      }
    });
  });
  out.covered=cov;
  var rows=[].slice.call(document.querySelectorAll('aside .r'));
  out.rowCount=rows.length;
  out.bindKeys=rows.map(function(r){return r.getAttribute('data-k')}).filter(Boolean);
  var o=window.__PX_OBS;
  if(o&&o.selfCheck){var m=o.selfCheck(); out.bind=(m.bind||null); out.exprSelf=(m.expression||null);}
  return JSON.stringify(out);
})()`;

const SCAN_EXPR = `(function(){
  var cv=document.getElementById('cv'), r=cv.getBoundingClientRect();
  var sc=Math.min(r.width/880,r.height/620);
  var ox=(r.width-880*sc)/2, oy=(r.height-620*sc)/2;
  var map={};
  for(var ly=14; ly<606; ly+=16){
    for(var lx=14; lx<866; lx+=16){
      cv.dispatchEvent(new MouseEvent('mousemove',{clientX:r.left+ox+lx*sc,clientY:r.top+oy+ly*sc,bubbles:true}));
      var hl=document.querySelectorAll('aside .r.hi');
      for(var i=0;i<hl.length;i++){var k=hl[i].getAttribute('data-k'); if(!k) continue;
        if(!map[k]) map[k]={n:0,at:[]};
        map[k].n++; if(map[k].at.length<2) map[k].at.push(lx+','+ly);}
    }
  }
  cv.dispatchEvent(new MouseEvent('mouseleave',{bubbles:true}));
  var ks=Object.keys(map);
  return JSON.stringify({keys:ks.length,list:ks,at:map});
})()`;

const HASH_EXPR = `(function(){var cv=document.getElementById('cv'),c=cv.getContext('2d');
  var d=c.getImageData(0,0,cv.width,cv.height).data,s=0;
  for(var i=0;i<d.length;i+=137) s=(s*31+d[i])%2147483647; return s;})()`;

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
    if (r.result && r.result.exceptionDetails) return 'EXC:' + JSON.stringify(r.result.exceptionDetails).slice(0, 300);
    return r.result && r.result.result && r.result.result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  const report = {};

  for (const vp of VPS) {
    await send('Emulation.setDeviceMetricsOverride', {
      width: vp.w, height: vp.h, deviceScaleFactor: vp.dpr, mobile: vp.mobile
    });
    await send('Page.navigate', { url: URL_ });
    await sleep(6500);
    await evalJS("(function(){var a=document.querySelector('aside');if(a)a.scrollTop=0;return 1})()");
    await sleep(300);

    const geo = await evalJS(GEO_EXPR);
    const scan = await evalJS(SCAN_EXPR);

    /* 侧栏 → 画布：真实鼠标 hover */
    const rowRects = await evalJS(`(function(){
      var rows=[].slice.call(document.querySelectorAll('aside .r')).filter(function(r){
        var b=r.getBoundingClientRect(); return b.top>0 && b.bottom<innerHeight && b.height>2;});
      return JSON.stringify(rows.slice(0,6).map(function(r){
        var b=r.getBoundingClientRect();
        return {k:r.getAttribute('data-k'),x:Math.round(b.left+b.width/2),y:Math.round(b.top+b.height/2)};}));
    })()`);

    const hov = [];
    let rows = [];
    try { rows = JSON.parse(rowRects); } catch (e) { rows = []; }
    for (const rw of rows) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4, button: 'none' });
      await sleep(180);
      const h0 = await evalJS(HASH_EXPR);
      const bg0 = await evalJS(`(function(){var r=document.querySelector('.r[data-k="${rw.k}"]');return r?getComputedStyle(r).backgroundColor:'NA'})()`);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rw.x, y: rw.y, button: 'none' });
      await sleep(260);
      const h1 = await evalJS(HASH_EXPR);
      const bg1 = await evalJS(`(function(){var r=document.querySelector('.r[data-k="${rw.k}"]');return r?getComputedStyle(r).backgroundColor:'NA'})()`);
      const hi = await evalJS(`(function(){var r=document.querySelector('.r[data-k="${rw.k}"]');return r?r.classList.contains('hi'):null})()`);
      hov.push({ k: rw.k, canvasChanged: h0 !== h1, bgBefore: bg0, bgAfter: bg1, hi: hi });
    }

    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const out = path.join(SHOTDIR, 'after_' + vp.id + '.png');
    fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));

    report[vp.id] = { geo: geo, scan: scan, hover: hov, shot: out };
    console.log('=== ' + vp.id + ' shot=' + out + ' ' + fs.statSync(out).size + 'B');
    console.log('GEO ' + geo);
    console.log('SCAN ' + (typeof scan === 'string' ? scan.slice(0, 900) : scan));
    console.log('HOVER ' + JSON.stringify(hov));
  }

  fs.writeFileSync(require('path').join(ROOT, 'temp', 'verify4.json'), JSON.stringify(report, null, 1));
  ws.close(); child.kill('SIGKILL'); process.exit(0);
}

main().catch(e => { console.error('ERR', e.message); try { child.kill('SIGKILL'); } catch (_) {} process.exit(1); });
