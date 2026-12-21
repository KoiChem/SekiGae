// Isolated browser context with synthetic rosters; never writes to the real app.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');

(async()=>{
    const browser = await chromium.launch({channel:'chrome'});
    try {
        const page = await browser.newPage({viewport:{width:1440,height:900},locale:'ja-JP'});
        const errors = [];
        page.on('pageerror',e=>errors.push(e.message));
        await page.route('**/*', route=>{
            const u = new URL(route.request().url());
            if (u.origin!=='https://desk.test' || !/^\/[\w.-]+\.(?:js|css|html|json)$/.test(u.pathname)) return route.abort();
            return route.fulfill({path:path.join(__dirname,'..',u.pathname)});
        });
        page.setDefaultTimeout(4500);
        await page.goto('https://desk.test/redesign.html');
        const desk=page.locator('#desk-class-title'), input=page.locator('#desk-name-input');
        const dlg=page.locator('#desk-name-dialog');
        const read=()=>desk.innerText().then(s=>s.trim()), click=s=>page.locator(s).click();
        await page.evaluate(()=>switchTab('tab-main'));
        assert.equal(await read(),'教卓','show only the fallback, not the class name');
        assert.ok(await desk.isDisabled(),'empty classroom is not a history');
        await page.evaluate(()=>{
            appData.classes.find(c=>c.id===appData.currentClassId).name='架空クラス';
            document.getElementById('class-name-input').value='架空クラス';
            saveAppSystemData();
            switchTab('tab-students');
            applyParsedRosterRows(Array.from({length:4},(_,i)=>({id:String(i+1),name:'試験'+(i+1),gender:i%2?'女':'男'})),'replace');
            switchTab('tab-main');
        });
        const order=async()=>{await click('#btn-number-order');await click('[onclick="executeSort()"]');};
        const rename=async value=>{await desk.click();assert.equal(await page.evaluate(()=>document.activeElement.id),'desk-name-input');
            await input.fill(value);await click('#desk-name-save');};
        await order();
        await rename('最初の案');
        assert.equal(await read(),'最初の案');
        assert.equal(await page.evaluate(()=>histories.length),0,'naming a preview must not create history');
        await click('#btn-commit');
        assert.equal(await read(),'最初の案');
        assert.equal(await page.evaluate(()=>histories[0].memo),'最初の案');
        const before=()=>page.evaluate(()=>JSON.stringify({seats:seatAssignment,history:histories.map(({memo,...h})=>h),grid:getGridDimensions()}));
        const initial=await before();
        await desk.press('Enter');await input.fill('取消予定');await page.keyboard.press('Escape');
        assert.equal(await read(),'最初の案');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'desk-class-title');
        await desk.press('Space');await input.fill('前期の配置');
        await input.evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true})));
        assert.ok(await dlg.isVisible(),'IME confirmation alone must not submit');
        await input.press('Enter');
        assert.equal(await read(),'前期の配置');assert.equal(await before(),initial);
        await page.reload();await page.evaluate(()=>switchTab('tab-main'));
        assert.equal(await read(),'前期の配置','confirmed memo survives reload');
        await click('#btn-main-view-toggle');assert.equal(await read(),'前期の配置');
        await click('#btn-open-print');
        assert.equal(await page.locator('#print-class-name-in-desk').innerText(),'架空クラス');
        assert.equal(await page.locator('#print-root .print-history-note').innerText(),'前期の配置');
        assert.equal(await page.locator('#print-root #desk-name-pencil').count(),0);
        await page.evaluate(()=>togglePrintMode());
        await rename('    ');assert.equal(await read(),'教卓');assert.equal(await page.evaluate(()=>histories[0].memo),'');
        await desk.click();await input.fill('消さない');await page.evaluate(()=>{window.realDeskSave=saveCurrentClassData;saveCurrentClassData=()=>false;});
        await click('#desk-name-save');assert.ok(await dlg.isVisible());assert.equal(await input.inputValue(),'消さない');
        assert.equal(await page.evaluate(()=>histories[0].memo),'');await page.evaluate(()=>{saveCurrentClassData=window.realDeskSave;});
        await click('#desk-name-save');assert.equal(await read(),'消さない');
        await click('#btn-open-history');await page.locator('#seat-history-dialog summary').click();
        assert.equal(await page.locator('#seat-history-name').inputValue(),'消さない');
        await page.locator('#seat-history-name').fill('履歴から');await click('#btn-history-name');await page.keyboard.press('Escape');
        assert.equal(await read(),'履歴から');
        await rename('長い配置名の文字確認');
        for (const [width,height] of [[320,568],[844,390],[900,1440],[1440,900]]) {
            await page.setViewportSize({width,height});await desk.scrollIntoViewIfNeeded();
            const g=await desk.evaluate(b=>{const l=b.querySelector('#b-desk-label'),r=b.getBoundingClientRect(),s=l.getBoundingClientRect();
                return {w:r.width,h:r.height,ok:r.left>=0&&r.right<=innerWidth+1&&s.left>=r.left&&s.right<=r.right&&l.scrollWidth<=l.clientWidth+1&&l.scrollHeight<=l.clientHeight+1};});
            assert.ok(g.ok && g.h>=44 && g.w>=44,JSON.stringify({width,height,g}));
            await desk.click();assert.equal(await input.inputValue(),'長い配置名の文字確認');await page.keyboard.press('Escape');
        }
        await click('#btn-shuffle');await page.waitForFunction(()=>!isCalculating && !!previewAssignment);
        await rename('候補甲');assert.equal(await page.evaluate(()=>histories[0].memo),'長い配置名の文字確認');
        await page.locator('#btn-shuffle').press('Enter');await page.waitForFunction(()=>!isCalculating && shuffleCandidates.length===2);
        assert.equal(await read(),'教卓','new candidate must not inherit the previous name');
        await click('#btn-candidate-older');assert.equal(await read(),'候補甲');
        await click('#btn-cancel-preview');assert.equal(await read(),'長い配置名の文字確認');
        await page.reload();await page.evaluate(()=>switchTab('tab-main'));
        await click('#btn-open-candidates');await page.locator('[data-candidate-index="1"]').click();
        assert.equal(await read(),'候補甲','restored recent candidate keeps its own name');
        await click('#btn-commit');assert.equal(await read(),'候補甲');assert.equal(await page.evaluate(()=>histories[0].memo),'候補甲');
        // Even two identical seat maps are separate named records. A stale UI must not rename either one by accident.
        await page.evaluate(()=>{
            const copy = {...histories[0], memo:'別の履歴'};
            histories = [copy,histories[0]];updateHistorySelect();
            document.getElementById('history-select').value='1';updateDeskTitleDisplay();
        });
        await rename('二番目');assert.deepEqual(await page.evaluate(()=>histories.map(h=>h.memo)),['別の履歴','二番目']);
        await desk.click();await input.fill('他に書かない');
        await page.evaluate(()=>{document.getElementById('history-select').value='0';updateDeskTitleDisplay();});
        await click('#desk-name-save');assert.ok(await dlg.isVisible());
        assert.deepEqual(await page.evaluate(()=>histories.map(h=>h.memo)),['別の履歴','二番目']);
        await page.keyboard.press('Escape');
        await page.evaluate(()=>{histories=[];updateHistorySelect();renderAssignments();});
        assert.equal(await read(),'教卓');assert.ok(await desk.isDisabled(),'orphaned seats never silently recreate a deleted history');
        const normalStorage=await page.evaluate(()=>JSON.stringify(localStorage));
        await page.goto('https://desk.test/redesign.html?sample=1');
        await click('[onclick="closeSampleWelcomeModal()"]');await page.evaluate(()=>switchTab('tab-main'));
        await rename('見本配置');assert.equal(await read(),'見本配置');
        assert.equal(await page.evaluate(()=>JSON.stringify(localStorage)),normalStorage,'sample rename must not change normal data');
        assert.deepEqual(errors,[]);
        console.log('PASS main desk fallback, named history/draft, direct editing, IME-key guard/cancel/focus, save failure, history isolation, responsive sizes, print separation and reload.');
    } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
