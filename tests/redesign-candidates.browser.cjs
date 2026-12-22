// node tests/redesign-candidates.browser.cjs — only synthetic students, mocked origin.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({channel:'chrome'});
    try {
        const p = await browser.newPage({viewport:{width:1440,height:900},locale:'ja-JP'});
        const errors = [];
        p.on('pageerror', e => errors.push(e.message));
        p.setDefaultTimeout(5000);
        await p.route('**/*', route => {
            const u = new URL(route.request().url());
            if (u.origin !== 'https://seat.test' || !/^\/[\w.-]+\.(html|js|css|json)$/.test(u.pathname)) return route.abort();
            return route.fulfill({path:path.join(__dirname, '..', u.pathname.slice(1))});
        });
        await p.goto('https://seat.test/index.html');
        await p.evaluate(() => {
            applyParsedRosterRows(Array.from({length:40}, (_,i) => ({
                id:String(i+1).padStart(2,'0'), name:'架空'+(i+1), gender:i%2?'女':'男'
            })), 'replace');
            switchTab('tab-main');
            inactiveSeats = new Set([36,41]);
            updateCounters(); renderAssignments();
        });
        const activate = id => p.locator('#'+id).press('Enter');
        const text = id => p.locator('#'+id).innerText();
        const recent = p.locator('#candidate-dialog [data-candidate-index]');
        assert.equal(await p.locator('.b-tools #btn-open-candidates').count(),1);
        await activate('btn-open-candidates');
        assert.equal(await text('candidate-title'),'シャッフル・市松の候補');
        await p.keyboard.press('Escape');
        assert.equal(await p.evaluate(()=>document.activeElement.id),'btn-open-candidates');
        await activate('btn-shuffle');
        await p.waitForFunction(()=>!isCalculating && shuffleCandidates.length===1);
        assert.match(await text('seat-state'),/未確定.*シャッフル/);
        assert.ok(!await p.isVisible('#btn-candidate-older'));
        await activate('btn-checkerboard');
        await p.locator('[onclick="selectCheckerboardPattern(0)"]').click();
        await p.waitForFunction(()=>!isCalculating && shuffleCandidates.length===2);
        assert.match(await text('seat-state'), /未確定.*市松/);
        assert.match(await text('candidate-panel'), /最新/);
        await activate('btn-candidate-older');
        assert.match(await text('candidate-panel'), /1回前/);
        assert.match(await text('seat-state'), /シャッフル/);
        await activate('btn-candidate-newer');
        assert.match(await text('seat-state'), /市松/);
        await activate('btn-number-order');
        await p.locator('[onclick="executeSort()"]').click();
        assert.match(await text('seat-state'), /番号順/);
        assert.ok(!await p.isVisible('#btn-candidate-older'));
        assert.doesNotMatch(await text('candidate-panel'), /市松|シャッフル/);
        await activate('btn-open-candidates');
        assert.equal(await recent.count(),2);
        assert.match(await recent.nth(0).innerText(),/市松/);
        assert.match(await recent.nth(1).innerText(),/シャッフル/);
        assert.match(await recent.nth(1).innerText(),/\d{2}:\d{2}/);
        const created = await p.evaluate(()=>shuffleCandidates.map(c=>c.createdAt));
        await p.keyboard.press('Shift+Tab');
        assert.equal(await p.evaluate(()=>document.activeElement.dataset.candidateIndex),'1');
        await p.keyboard.press('Tab');
        assert.ok(await p.evaluate(()=>document.activeElement.matches('#candidate-dialog .b-close')));
        await recent.nth(1).click();
        await p.click('#app-dialog-cancel');
        assert.match(await text('seat-state'),/番号順/);
        await activate('btn-open-candidates');
        await recent.nth(1).click();
        await p.click('#app-dialog-ok');
        await p.waitForFunction(()=>shuffleCandidateIndex===1);
        await activate('btn-trial-print');
        await p.waitForFunction(()=>document.getElementById('print-advice').textContent.includes('印刷しても確定履歴には入りません'));
        assert.equal(await p.locator('.bp-state').innerText(),'未確定');
        assert.equal(await p.locator('.print-toolbar-print').innerText(),'印刷・PDF');
        await p.keyboard.press('Escape');
        assert.equal(await p.evaluate(()=>histories.length),0);
        await activate('btn-commit');
        await activate('btn-open-print');
        await p.waitForFunction(()=>document.getElementById('print-seat-grid').childElementCount>0);
        assert.doesNotMatch(await text('print-advice'),/印刷しても確定履歴には入りません/);
        await p.keyboard.press('Escape');
        assert.ok(await p.evaluate(()=>histories.length===1 && histories[0].seed===shuffleCandidates[1].seed && shuffleCandidates.length===2));
        await p.reload();
        await p.evaluate(()=>switchTab('tab-main'));
        await activate('btn-open-candidates');
        assert.equal(await recent.count(),2);
        assert.match(await recent.nth(1).innerText(),/\d{2}:\d{2}/);
        await recent.nth(0).click();
        await p.waitForFunction(()=>shuffleCandidateIndex===0);
        await activate('btn-cancel-preview');
        assert.ok(await p.evaluate(()=>!previewAssignment && histories.length===1 && shuffleCandidates.length===2));
        assert.deepEqual(await p.evaluate(()=>shuffleCandidates.map(c=>c.createdAt)), created,
            'Recent selections and reload do not alter creation times');
        await activate('btn-open-candidates');
        await recent.nth(0).click();
        await activate('btn-commit');
        await activate('btn-open-candidates');
        await recent.nth(1).click();
        const state = () => p.evaluate(()=>JSON.stringify({
            previewAssignment, seatAssignment, shuffleCandidateIndex, shuffleCandidates, histories,
            inactiveSeats:[...inactiveSeats], manualSwapUndoStack, pendingHistoryShuffleMeta,
            dimensions:getGridDimensions(), selection:document.getElementById('history-select').value
        }));
        const before = await state();
        await activate('btn-open-history');
        assert.equal(await text('seat-history-title'),'確定した配置');
        await activate('btn-history-older');
        assert.equal(await p.locator('#seat-history-select').inputValue(),'1');
        await activate('btn-history-zoom');
        await activate('btn-history-restore');
        assert.match(await text('app-dialog-message'),/未確定.*[\s\S]*最近の候補2件/);
        await activate('app-dialog-cancel');
        await p.keyboard.press('Escape');
        assert.equal(await state(),before,'Browsing and cancelling restore preserve both the live desk and draft');
        assert.equal(await p.evaluate(()=>document.activeElement.id),'btn-open-history');
        await activate('btn-open-history');
        await p.locator('#seat-history-dialog summary').click();
        const copies = p.getByRole('group', {name:'教員視点・番号の末尾2文字'});
        assert.equal(await copies.getByRole('button', {name:'この履歴をコピー',exact:true}).count(), 1);
        assert.equal(await copies.getByRole('button', {name:'現在の座席をコピー',exact:true}).count(), 1);
        await p.fill('#seat-history-name','初期配置');
        await activate('btn-history-name');
        await activate('btn-history-restore');
        await activate('app-dialog-ok');
        await p.waitForFunction(()=>!previewAssignment && !shuffleCandidates.length);
        assert.match(await text('desk-class-title'), /初期配置/);
        await activate('btn-shuffle');
        await p.waitForFunction(()=>!isCalculating && !!previewAssignment);
        assert.doesNotMatch(await text('desk-class-title'), /初期配置/);
        await activate('btn-cancel-preview');
        assert.match(await text('desk-class-title'), /初期配置/);
        // A full list must scroll, never squeeze timestamps out of the tap targets.
        await p.evaluate(()=>{
            shuffleCandidates = Array.from({length:10}, (_,i)=>({
                ...shuffleCandidates[0], manuallyModified:true, isCheckerboard:i%2===0
            }));
            renderAssignments();
        });
        for (const [width,height] of [[320,568],[568,320]]) {
            await p.setViewportSize({width,height});
            await activate('btn-open-candidates');
            assert.equal(await recent.count(),10);
            assert.ok(await recent.evaluateAll(rows=>rows.every(row=>
                row.scrollHeight <= row.clientHeight + 1 && row.scrollWidth <= row.clientWidth + 1)));
            await recent.last().scrollIntoViewIfNeeded();
            assert.ok(await recent.last().evaluate(row=>{
                const r=row.getBoundingClientRect();
                return r.top>=0 && r.bottom<=innerHeight;
            }));
            await p.keyboard.press('Escape');
        }
        assert.deepEqual(errors,[]);
        console.log('PASS candidate creation, navigation, sorting, cancellation, persistence, commit, history isolation, explicit restore and draft title');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
