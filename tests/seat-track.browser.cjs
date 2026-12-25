const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = process.argv.includes('--webkit') ? 'webkit' : 'chromium';
const { [engine]: browserType } = require('playwright');
const site = process.argv.includes('--live') ? 'https://koichem.github.io/SekiGae/' : 'https://track.test/';
const artifacts=process.env.TRACK_ARTIFACTS || '/tmp/sekigae-track-browser-results';
fs.mkdirSync(artifacts,{recursive:true});
const local=site.startsWith('https://track.test');
const root=path.resolve(__dirname,'..');

(async()=>{
 const b=await browserType.launch(engine==='chromium'?{channel:'chrome'}:{headless:true});
 const results=[];
 try{
  for(const [width,height] of [[1440,900],[900,1440],[428,926],[390,844],[320,568]]){
    const p=await b.newPage({viewport:{width,height},locale:'ja-JP',hasTouch:width<690,isMobile:width<690});
    const errors=[],net=[];p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
    p.on('request',r=>{if(!r.url().startsWith(site))net.push(r.url())});
    await p.route('**/*',async route=>{
      const url=route.request().url();
      if(!url.startsWith(site))return route.abort();
      if(!local)return route.continue();
      const relative=new URL(url).pathname.slice(1)||'index.html';
      if(!/^[\w.-]+\.(html|js|css|json)$/.test(relative))return route.abort();
      const file=path.join(root,relative);
      if(!fs.existsSync(file))return route.abort();
      return route.fulfill({path:file});
    });
    await p.goto(site+'index.html?sample=1');
    await p.getByRole('button',{name:'サンプルを使い始める'}).click();
    // Seed only synthetic class data, not the real roster. Actual dialog is always opened through seat UI.
    await p.evaluate(()=>{
      setGridDimensions(10,10);
      currentStudents=[
        {id:'2F07',name:'架空07',flags:'@(2,3,4)NG(3A12)'},
        {id:'2F12',name:'架空12',flags:''},
        {id:'2F21',name:'架空21 <img id="not-an-element">',flags:'NG(2F07)'},
        {id:'3A12',name:'架空未配置',flags:''}
      ].map(s=>({...s,kana:'',gender:'',attr1:'',attr2:''}));
      const field=document.getElementById('overall-rules');
      field.value='@2f07(1,2,3)\n@2F(b,c,d,e)\nNG(2F07,2F12)\nNG(2F07,X*)';
      inactiveSeats=new Set([21,90,99]);
      seatAssignment=Array(100).fill(null);
      seatAssignment[12]=currentStudents[0];seatAssignment[35]=currentStudents[1];seatAssignment[3]=currentStudents[2];
      previewAssignment=null; committedNumberOrder=false;
      const hist=(cols,rows,index)=>{const assignment=Array(cols*rows).fill(null);assignment[index]=currentStudents[0];return {cols,rows,assignment,inactiveSeats:[]};};
      histories=[{cols:10,rows:10,assignment:[...seatAssignment],inactiveSeats:[...inactiveSeats]},hist(4,4,1),hist(10,10,21),hist(10,10,12),hist(10,10,12),hist(10,10,35),hist(10,10,3)];
      initGrid();renderAssignments();updateCounters();
    });
    const snapshot=()=>p.evaluate(()=>JSON.stringify([seatAssignment,previewAssignment,currentStudents,[...inactiveSeats],histories,
      document.getElementById('overall-rules').value,Array.from({length:appStorage.length},(_,i)=>[appStorage.key(i),appStorage.getItem(appStorage.key(i))])]));
    const before=await snapshot(), seat=p.locator('#seat-grid .seat[data-index="12"]');
    const modal=p.locator('#seat-track-modal'), close=p.locator('#btn-seat-track-close');
    const open=async()=>{if(width<690){
      await seat.scrollIntoViewIfNeeded();
      await seat.evaluate(e=>{const bounds=e.getBoundingClientRect(),data={identifier:21,target:e,clientX:bounds.x+bounds.width/2,clientY:bounds.y+bounds.height/2};
       let ev;try{const touch=new Touch(data);ev=new TouchEvent('touchstart',{touches:[touch],targetTouches:[touch],changedTouches:[touch],bubbles:true,cancelable:true});}
       catch{ev=new Event('touchstart',{bubbles:true,cancelable:true});Object.defineProperties(ev,{touches:{value:[data]},targetTouches:{value:[data]},changedTouches:{value:[data]}});}
       e.dispatchEvent(ev);});
      await p.waitForTimeout(600);
      await seat.evaluate(e=>{const bounds=e.getBoundingClientRect(),data={identifier:21,target:e,clientX:bounds.x+bounds.width/2,clientY:bounds.y+bounds.height/2};
       let ev;try{const touch=new Touch(data);ev=new TouchEvent('touchend',{touches:[],targetTouches:[],changedTouches:[touch],bubbles:true,cancelable:true});}
       catch{ev=new Event('touchend',{bubbles:true,cancelable:true});Object.defineProperties(ev,{touches:{value:[]},targetTouches:{value:[]},changedTouches:{value:[data]}});}
       e.dispatchEvent(ev);});
    }else await seat.click({button:'right'});
      await modal.waitFor({state:'visible'});
    };
    await open();
    assert.ok(await close.evaluate(e=>e.getBoundingClientRect().width>=44 && e.getBoundingClientRect().height>=44),'close touch target');
    assert.ok(await modal.locator('.seat-track-rule-details summary').evaluateAll(es=>es.every(e=>e.getBoundingClientRect().height>=44)),'rule disclosure touch target');
    assert.equal(await modal.locator('#seat-track-grid .track-cell').count(),100);
    assert.equal(await modal.locator('.track-cell-specified').count(),11);
    assert.equal(await modal.locator('.track-cell-personal').count(),29);
    assert.equal(await modal.locator('.track-cell-specified.track-cell-personal').count(),7);
    assert.ok((await modal.locator('.seat-track-personal').innerText()).includes('共通範囲'));
    assert.ok((await modal.locator('.seat-track-personal').innerText()).includes('7席'));
    const target=modal.locator('.track-cell[data-index="12"]'), inactive=modal.locator('.track-cell[data-index="21"]'),peer=modal.locator('.track-cell[data-index="3"]');
    assert.match(await target.getAttribute('class'),/track-cell-hit-multi/);
    assert.equal(await target.locator('.track-cell-history').innerText(),'2');
    assert.equal(await target.locator('.track-cell-current-badge').innerText(),'今');
    assert.match(await inactive.getAttribute('class'),/track-cell-inactive/);
    assert.equal(await inactive.locator('.track-cell-history').innerText(),'1');
    assert.equal(await inactive.evaluate(e=>e.classList.contains('track-cell-specified')),false);
    assert.equal(await inactive.evaluate(e=>getComputedStyle(e).borderTopStyle),'dashed');
    assert.deepEqual(await target.evaluate(e=>[getComputedStyle(e).backgroundColor,getComputedStyle(e,'::before').backgroundColor,getComputedStyle(e,'::after').backgroundColor]),['rgb(196, 181, 253)','rgb(32, 100, 56)','rgb(138, 45, 98)']);
    assert.equal(await modal.locator('.track-cell[data-index="30"]').evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(252, 233, 240)');
    assert.equal(await modal.locator('.track-cell[data-index="11"]').evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(255, 255, 255)');
    assert.equal(await modal.locator('.track-cell[data-index="1"]').evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(232, 244, 235)');
    const measureBands=()=>modal.evaluate(e=>{
      const issues=[];const hit=(a,b)=>a&&b&&a.left<b.right-.2&&a.right>b.left+.2&&a.top<b.bottom-.2&&a.bottom>b.top+.2;
      const textRect=node=>{if(!node)return null;const r=document.createRange();r.selectNodeContents(node);return r.getBoundingClientRect();};
      for(const cell of e.querySelectorAll('.track-cell')){
        const c=cell.getBoundingClientRect(), style=getComputedStyle(cell), d=textRect(cell.querySelector('.track-cell-history')), badge=textRect(cell.querySelector('.track-cell-peer-badge,.track-cell-current-badge'));
        for(const [mark,pseudo] of [['track-cell-specified','::before'],['track-cell-personal','::after']]){
          if(!cell.classList.contains(mark))continue;
          const cs=getComputedStyle(cell,pseudo), width=parseFloat(cs.width), borderL=parseFloat(style.borderLeftWidth), borderR=parseFloat(style.borderRightWidth), borderT=parseFloat(style.borderTopWidth), borderB=parseFloat(style.borderBottomWidth);
          const left=pseudo==='::before'?c.left+borderL+parseFloat(cs.left):c.right-borderR-parseFloat(cs.right)-width;
          const band={left,right:left+width,top:c.top+borderT+parseFloat(cs.top),bottom:c.bottom-borderB-parseFloat(cs.bottom)};
          if(hit(band,d)||hit(band,badge))issues.push({index:cell.dataset.index,mark,band,d:d?.toJSON(),badge:badge?.toJSON()});
        }
      }
      return issues;
    });
    assert.deepEqual(await measureBands(),[],'no stripe/text intersections');
    assert.equal(await modal.locator('.track-cell[data-index="35"] .track-cell-peer-badge').innerText(),'◆A');
    assert.equal(await peer.locator('.track-cell-peer-badge').innerText(),'◆B');
    assert.ok((await modal.locator('#seat-track-constraints').innerText()).includes('隣接中'));
    assert.ok((await modal.locator('#seat-track-constraints').innerText()).includes('未配置'));
    assert.ok((await modal.locator('#seat-track-constraints').innerText()).includes('不明'));
    assert.equal(await p.locator('#not-an-element').count(),0);
    assert.match(await modal.locator('.seat-track-note').innerText(),/同じ縦横数の履歴のみ/);
    assert.deepEqual(await modal.locator('#seat-track-pairs .track-pair-label').allTextContents(),['今回','1回前','2回前','3回前','4回前','5回前']);
    assert.doesNotMatch(await modal.innerText(),/別配置|4×4/);
    assert.equal(await modal.locator('.seat-track-person').innerText().then(x=>x.includes('現在の配置')),true);
    // The chart, full modal contents and numbers must fit at every width.
    const geo=await modal.evaluate(e=>{
      const content=e.querySelector('.seat-track-modal-content'), grid=e.querySelector('.seat-track-grid'), r=grid.getBoundingClientRect(), m=content.getBoundingClientRect();
      const bad=[...grid.querySelectorAll('.track-cell')].filter(cell=>{
        const c=cell.getBoundingClientRect(), digit=cell.querySelector('.track-cell-history'), badge=cell.querySelector('.track-cell-peer-badge,.track-cell-current-badge');
        const db=digit?.getBoundingClientRect(), bb=badge?.getBoundingClientRect();
        return (db && (db.x<c.x-1||db.right>c.right+1||db.bottom>c.bottom+1))||
          (bb && (bb.x<c.x-1||bb.right>c.right+1||bb.bottom>c.bottom+1))||
          (db&&bb&&db.top<bb.bottom-.5&&db.right>bb.left&&db.left<bb.right);
      }).map(e=>e.dataset.index);
      return {xOverflow:content.scrollWidth-content.clientWidth,gridW:r.width,modalW:m.width,bad,
        maxGridRight:r.right,modalRight:m.right};
    });
    assert.ok(geo.xOverflow<=1, JSON.stringify(geo));assert.ok(geo.bad.length===0,JSON.stringify(geo));assert.ok(geo.maxGridRight<=geo.modalRight+1);
    await p.screenshot({path:path.join(artifacts,`${engine}-${width}-track.png`)});
    if(width>=690){await p.keyboard.press('Escape');}else await close.click();
    await modal.waitFor({state:'hidden'});
    assert.equal(await snapshot(),before);
    // Native dialog close events complete on a subsequent frame, including on touch browsers.
    await p.waitForFunction(()=>document.activeElement?.dataset?.index==='12' && document.activeElement.closest('#seat-grid'));
    assert.equal(await seat.evaluate(e=>document.activeElement===e),true);
    // Teacher and pupil are orientation choices only; index labels reflect the same physical seat.
    await p.locator('#btn-main-view-toggle').click();
    await open();
    const axis=await modal.locator('.track-axis-col').allTextContents();
    assert.deepEqual(axis,['j','i','h','g','f','e','d','c','b','a']);
    assert.equal(await modal.locator('.track-cell[data-index="12"] .track-cell-current-badge').innerText(),'今');
    assert.equal(await modal.locator('.track-cell-specified.track-cell-personal').count(),7);
    assert.deepEqual(await modal.locator('#seat-track-pairs .track-pair-label').allTextContents(),['今回','1回前','2回前','3回前','4回前','5回前']);
    assert.equal(await target.locator('.track-cell-history').innerText(),'2');
    assert.equal(await inactive.locator('.track-cell-history').innerText(),'1');
    assert.deepEqual(await measureBands(),[],'no stripe/text intersections after view switch');
    await close.click();assert.equal(await snapshot(),before);
    // Number order: same reference overlay, no "violation" warning for the deliberate rule bypass.
    await p.evaluate(()=>{previewAssignment=[...seatAssignment];sortPreview=previewAssignment;pendingHistoryShuffleMeta=null;});
    await open();
    assert.ok((await modal.locator('#seat-track-rule-mode').innerText()).includes('適用外'));
    assert.ok((await modal.locator('#seat-track-source').innerText()).includes('未確定'));
    assert.equal(await target.locator('.track-cell-history').innerText(),'1');
    assert.deepEqual(await modal.locator('#seat-track-pairs .track-pair-label').allTextContents(),['今回','1回前','2回前','3回前','4回前','5回前','6回前']);
    assert.ok((await modal.locator('.seat-track-peer-adjacent.is-reference').innerText()).includes('参考'));
    await close.click();
    // 99 NG peers stress the badge labels through CU. No overflowing badges or number overlap.
    if(width===320||width===390||width===428){
      await p.evaluate(()=>{
        currentStudents=Array.from({length:100},(_,i)=>({id:String(i+1).padStart(3,'0'),name:'架空'+(i+1),flags:'',kana:'',gender:'',attr1:'',attr2:''}));
        currentStudents[0].flags='@(1,2,3,4,5,6,7,8,9,10)';
        seatAssignment=[...currentStudents];inactiveSeats=new Set();previewAssignment=null;sortPreview=null;committedNumberOrder=false;
        document.getElementById('overall-rules').value='@001(1,2,3,4,5,6,7,8,9,10)\nNG(001,*)';
        histories=Array.from({length:20},(_,n)=>{const assignment=Array(100).fill(null);assignment[n===19?99:n+1]=currentStudents[0];return {cols:10,rows:10,assignment,inactiveSeats:[]};});
        initGrid();renderAssignments();updateCounters();
      });
      const first=p.locator('#seat-grid .seat[data-index="0"]');
      await first.scrollIntoViewIfNeeded();await first.press('Shift+F10');
      await modal.waitFor({state:'visible'});
      assert.equal(await modal.locator('.track-cell-peer').count(),99);
      assert.equal(await modal.locator('.track-cell-specified.track-cell-personal').count(),100);
      assert.deepEqual(await measureBands(),[],'no stripe/text intersections with 99 peers and dual bands');
      assert.equal(await modal.locator('.track-cell[data-index="99"] .track-cell-peer-badge').innerText(),'◆CU');
      const bounds=await modal.locator('.track-cell[data-index="99"]').evaluate(cell=>{
        const d=cell.querySelector('.track-cell-history'),b=cell.querySelector('.track-cell-peer-badge'),rect=cell.getBoundingClientRect(),rr=d.getBoundingClientRect(),br=b.getBoundingClientRect();
        const range=document.createRange();range.selectNodeContents(b);const text=range.getBoundingClientRect(), cs=getComputedStyle(cell,'::before');
        return {rect:rect.toJSON(),number:rr.toJSON(),badge:br.toJSON(),text:text.toJSON(),bandLeft:Number.parseFloat(cs.left),bandWidth:Number.parseFloat(cs.width)};
      });
      assert.ok(bounds.text.right<=bounds.rect.right+1 && bounds.text.left>=bounds.rect.left-1,JSON.stringify(bounds));
      assert.ok(bounds.number.top>=bounds.badge.bottom-.5,JSON.stringify(bounds));
      assert.ok(bounds.number.left>=bounds.rect.left+bounds.bandLeft+bounds.bandWidth-1,JSON.stringify(bounds));
      await p.screenshot({path:path.join(artifacts,`${engine}-${width}-many.png`)});
      await close.click();
    }
    assert.deepEqual(errors,[]);assert.deepEqual(net,[]);
    results.push({width,height,geo,errors,net});await p.close();
  }
  // Reproduce the owner's original @(3,4) case on the regular entry in a fresh,
  // isolated browser context, with a synthetic roster and no global placement rule.
  const p=await b.newPage({viewport:{width:428,height:926},locale:'ja-JP',hasTouch:true,isMobile:true});
  const errors=[],net=[];p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  p.on('request',r=>{if(!r.url().startsWith(site))net.push(r.url())});
  await p.route('**/*',async route=>{
    const url=route.request().url();if(!url.startsWith(site))return route.abort();
    if(!local)return route.continue();
    const relative=new URL(url).pathname.slice(1)||'index.html';
    if(!/^[\w.-]+\.(html|js|css|json)$/.test(relative))return route.abort();
    const file=path.join(root,relative);if(!fs.existsSync(file))return route.abort();
    return route.fulfill({path:file});
  });
  await p.goto(site+'index.html');
  await p.evaluate(()=>{
    setGridDimensions(6,7);
    currentStudents=Array.from({length:35},(_,i)=>({id:'2A'+String(i+1).padStart(2,'0'),name:'架空 '+String(i+1).padStart(2,'0'),flags:i===14?'@(3,4)':'',kana:'',gender:'',attr1:'',attr2:''}));
    document.getElementById('overall-rules').value='';
    seatAssignment=[...currentStudents,...Array(7).fill(null)];inactiveSeats=new Set([41]);previewAssignment=null;sortPreview=null;committedNumberOrder=false;
    const board={assignment:[...seatAssignment],inactiveSeats:[...inactiveSeats]};
    const hist=(index)=>{const assignment=Array(42).fill(null);if(index!==null)assignment[index]=currentStudents[14];return {cols:6,rows:7,assignment,inactiveSeats:[]};};
    const legacy=hist(15);delete legacy.cols;delete legacy.rows;
    histories=[{cols:7,rows:6,...board,memo:'異なる縦横数'}, {cols:6,rows:7,...board,memo:'以前の配置'},legacy,hist(1),hist(15),hist(null),hist(19),hist(41)];
    initGrid();renderAssignments();updateCounters();updateHistorySelect();
    // The formal entry initially presents the roster rather than the sample's filled board.
    switchTab('tab-main',null,{skipRosterDirtyPrompt:true});
  });
  const snap=()=>p.evaluate(()=>JSON.stringify([currentStudents,seatAssignment,histories,[...inactiveSeats],{...localStorage}]));
  const before=await snap(),seat=p.locator('#seat-grid .seat[data-index="14"]'),modal=p.locator('#seat-track-modal');
  await seat.scrollIntoViewIfNeeded();await seat.press('Shift+F10');await modal.waitFor({state:'visible'});
  assert.equal(await modal.locator('.track-cell-personal').count(),12);
  assert.equal(await modal.locator('.track-cell-specified').count(),0);
  assert.equal(await modal.locator('.seat-track-shared').count(),0);
  assert.deepEqual(await modal.locator('.track-cell-personal').evaluateAll(es=>es.map(e=>Number(e.dataset.index)).sort((a,b)=>a-b)),Array.from({length:12},(_,i)=>12+i));
  assert.ok((await modal.locator('.seat-track-personal').innerText()).includes('行：3・4'));
  assert.ok((await modal.locator('.seat-track-personal').innerText()).includes('12席'));
  const hit=modal.locator('.track-cell[data-index="15"]');
  assert.equal(await hit.evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(196, 181, 253)');
  assert.equal(await hit.evaluate(e=>getComputedStyle(e,'::after').backgroundColor),'rgb(138, 45, 98)');
  assert.equal(await hit.locator('.track-cell-history').innerText(),'2');
  assert.match(await hit.getAttribute('aria-label'),/個人指定の範囲.*履歴：2回前、4回前/);
  assert.equal(await modal.locator('.track-cell[data-index="14"] .track-cell-history').innerText(),'1','restored older matching board remains a historical entry');
  assert.equal(await modal.locator('.track-cell[data-index="41"] .track-cell-history').innerText(),'7','historical position still visible on a currently inactive seat');
  assert.equal(await modal.locator('.track-cell[data-index="41"]').evaluate(e=>getComputedStyle(e).borderTopStyle),'dashed');
  assert.deepEqual(await modal.locator('#seat-track-pairs .track-pair-label').allTextContents(),['今回','1回前','2回前','3回前','4回前','5回前','6回前','7回前']);
  assert.equal(await modal.locator('#seat-track-pairs li').nth(5).locator('.track-pair-name').innerText(),'記録なし');
  assert.doesNotMatch(await modal.innerText(),/別配置|異なる縦横数|7×6/);
  await p.screenshot({path:path.join(artifacts,`${engine}-428-personal-only.png`)});
  await p.emulateMedia({media:'print'});
  assert.ok(await modal.evaluate(e=>getComputedStyle(e).display==='none'),'tracking rules excluded from printing');
  await p.emulateMedia({media:'screen'});
  await p.locator('#btn-seat-track-close').click();await modal.waitFor({state:'hidden'});
  assert.equal(await snap(),before);
  await p.evaluate(()=>{document.body.classList.add('print-mode');openSeatTrackModal(14);});
  assert.equal(await modal.evaluate(e=>e.open),false,'no tracking modal in print mode');
  await p.evaluate(()=>document.body.classList.remove('print-mode'));
  const originalHistory=await p.evaluate(()=>JSON.stringify(histories));
  const restore=async(index)=>{
    await p.locator('#btn-open-history').click();
    assert.equal(await p.locator('#seat-history-select option').count(),8,'history management still sees every room shape');
    await p.locator('#seat-history-select').selectOption(String(index));
    await p.locator('#btn-history-restore').click();await p.locator('#app-dialog-ok').click();
    await p.locator('#seat-history-dialog').waitFor({state:'hidden'});
    assert.equal(await p.evaluate(()=>JSON.stringify(histories)),originalHistory);
  };
  await restore(0);
  assert.deepEqual(await p.evaluate(()=>getGridDimensions()),{cols:7,rows:6});
  await seat.scrollIntoViewIfNeeded();await seat.press('Shift+F10');await modal.waitFor({state:'visible'});
  assert.equal(await modal.locator('.track-cell-history').count(),0);
  assert.deepEqual(await modal.locator('#seat-track-pairs .track-pair-label').allTextContents(),['今回']);
  await p.locator('#btn-seat-track-close').click();await modal.waitFor({state:'hidden'});
  await restore(1);
  assert.deepEqual(await p.evaluate(()=>getGridDimensions()),{cols:6,rows:7});
  await seat.scrollIntoViewIfNeeded();await seat.press('Shift+F10');await modal.waitFor({state:'visible'});
  assert.equal(await modal.locator('.track-cell[data-index="14"] .track-cell-history').innerText(),'1');
  assert.deepEqual(await modal.locator('#seat-track-pairs .track-pair-label').allTextContents(),['今回','1回前','2回前','3回前','4回前','5回前','6回前','7回前']);
  await p.locator('#btn-seat-track-close').click();await modal.waitFor({state:'hidden'});
  assert.deepEqual(errors,[]);assert.deepEqual(net,[]);
  results.push({regularEntry:true,originalPersonalRows:12,printIsolation:true,unchangedStorage:true,allHistoriesRestorable:true,errors,net});
  await p.close();
  console.log(JSON.stringify(results,null,2));
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1;});
