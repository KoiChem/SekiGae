// node tests/redesign-arrangement-dialogs.browser.cjs [webkit] — isolated fictional class.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium, webkit } = require('playwright');

(async () => {
    const safari = process.argv[2] === 'webkit';
    const browser = await (safari ? webkit.launch() : chromium.launch({channel:'chrome'}));
    try {
        const page = await browser.newPage({viewport:{width:900, height:1440}, hasTouch:true});
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(5000);
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.origin !== 'https://seat.test' || !/^\/[\w.-]+\.(html|js|css|json)$/.test(url.pathname)) return route.abort();
            return route.fulfill({path:path.join(__dirname, '..', url.pathname.slice(1))});
        });
        await page.goto('https://seat.test/redesign.html');
        await page.evaluate(() => {
            applyParsedRosterRows(Array.from({length:40}, (_,i) => ({
                id:String(i+1).padStart(2,'0'), name:'架空'+(i+1), kana:'', gender:i<23?'男':'女', attr1:'', attr2:'', flags:''
            })), 'replace');
            switchTab('tab-main');
            inactiveSeats = new Set([36,41]);
            updateCounters();
            renderAssignments();
        });
        const sort = page.locator('button[onclick="openSortModal()"]');
        const checker = page.locator('button[onclick="openCheckerboardPatternModal()"]');
        const shuffle = page.locator('#btn-shuffle');
        const pattern = page.locator('#checkerboard-pattern-modal');
        const order = page.locator('#sort-modal-overlay');
        const exception = page.locator('#modal-overlay');
        const edge = page.locator('#edge-attr-warning-modal');
        const focused = async element => assert.ok(await element.evaluate(el => document.activeElement === el), 'Focus: '+element);
        async function doubleTap(dialogAction) {
            await dialogAction.scrollIntoViewIfNeeded();
            const r = await dialogAction.boundingBox();
            const x = Math.round(r.x + r.width/2), y = Math.round(r.y + r.height/2);
            await page.touchscreen.tap(x,y);
            await page.waitForTimeout(80);
            await page.touchscreen.tap(x,y);
        }
        const state = () => page.evaluate(() => JSON.stringify([previewAssignment, histories, shuffleCandidates,
            checkerboardOffset, [...currentExceptions], lastShuffleLog, manualSwapUndoStack, pendingHistoryShuffleMeta]));
        async function trap(dialog) {
            await dialog.waitFor();
            for (const key of ['', 'Shift+Tab','Tab','Tab','Tab','Tab','Tab','Tab','Tab']) {
                if (key) await page.keyboard.press(key);
                assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)), 'Focus escaped '+dialog+' after '+key);
            }
        }
        const esc = async (dialog, origin) => {
            await page.keyboard.press('Escape');
            await dialog.waitFor({state:'hidden'});
            await focused(origin);
        };
        await sort.press('Enter');
        await trap(order);
        await esc(order,sort);
        await page.evaluate(() => { edgeMin = EDGE_WINDOW; edgeMax = EDGE_WINDOW; });
        await checker.press('Enter');
        await trap(edge);
        await esc(edge,checker);
        await page.evaluate(() => { edgeMin = EDGE_CORRIDOR; });
        await shuffle.click();
        await page.waitForFunction(() => !isCalculating && !!lastShuffleLog);
        const shuffled = await state();
        for (const student of [false,true]) {
            if (student) await page.locator('#btn-main-view-toggle').click();
            await checker.press('Enter');
            await trap(pattern);
            const start = await pattern.locator('.cb-mini-wrap').first().evaluate(root => {
                const box = selector => root.querySelector(selector).getBoundingClientRect();
                const grid = box('.cb-mini-grid'), badge = box('.cb-a1-badge'), desk = box('.cb-mini-desk');
                return [badge.x > grid.x+grid.width/2, badge.y < grid.y+grid.height/2, desk.y < grid.y];
            });
            assert.deepEqual(start, [student,student,student]);
            await esc(pattern,checker);
            assert.equal(await state(), shuffled);
        }
        await page.setViewportSize({width:390,height:844});
        await sort.click();
        await order.locator('[name="sort-start"][value="right"]').check();
        await order.locator('[name="sort-dir"][value="side"]').check();
        await order.locator('[name="sort-pattern"][value="s"]').check();
        await doubleTap(order.locator('[onclick="executeSort()"]'));
        assert.ok(await page.evaluate(() => manualMoveSourceIdx === null &&
            document.querySelector('#alert-box').textContent.includes('番号順に並べました')), 'A repeated tap must not operate the exposed seat board');
        await focused(page.locator('#board-title'));
        assert.ok(await page.evaluate(() => previewAssignment === sortPreview && previewAssignment[5].id === '01' &&
            previewAssignment[6].id === '07' && !previewAssignment[36] && !previewAssignment[41] &&
            document.getElementById('tab-main').scrollTop < 2 && !lastShuffleLog));
        const ordered = await state();
        const manualSeat = page.locator('#seat-grid .seat:not(.inactive)').nth(5);
        await manualSeat.tap();
        assert.notEqual(await page.evaluate(() => manualMoveSourceIdx), null, 'A tap elsewhere remains available');
        await page.keyboard.press('Escape');
        for (const onBoard of [false,true]) {
            await checker.click();
            await pattern.locator('button[onclick="selectCheckerboardPattern(1)"]').click();
            await trap(exception);
            if (onBoard) await exception.locator('[onclick="startExceptionSelection()"]').click();
            await esc(exception,checker);
            assert.equal(await state(),ordered);
            assert.equal(await page.locator('#btn-show-log').isVisible(),false);
        }
        await page.evaluate(() => applyPreviewSwap(0,1));
        const edited = await state();
        for (const action of [sort,checker,shuffle]) {
            await action.click();
            await page.locator('#app-dialog').waitFor();
            await esc(page.locator('#app-dialog'),action);
            assert.equal(await state(),edited);
        }
        await sort.click();
        await page.locator('#app-dialog-ok').click();
        await order.locator('[onclick="executeSort()"]').click();
        assert.ok(await page.evaluate(() => !manualSwapUndoStack.length && previewAssignment === sortPreview &&
            !histories.length && shuffleCandidates.length === 1));
        await checker.click();
        await pattern.locator('button[onclick="selectCheckerboardPattern(0)"]').click();
        await exception.locator('[onclick="startExceptionSelection()"]').click();
        await page.evaluate(() => {
            const originalYield = yieldToBrowser;
            yieldToBrowser = () => new Promise(resolve => setTimeout(resolve,120)).then(originalYield);
            for (let i=0; i<TOTAL_SEATS && exceptionMode; i++) {
                if (!inactiveSeats.has(i) && getDefaultSeatGender(i)==='女') handleSeatClick(i);
            }
        });
        assert.ok(await page.evaluate(() => isCalculating && !document.querySelector('dialog[open]') &&
            document.getElementById('tab-main').closest('[inert]') && !document.getElementById('progress-modal').inert));
        await page.keyboard.press('Tab');
        await focused(page.locator('#progress-modal button'));
        await page.waitForFunction(() => !isCalculating && pendingHistoryShuffleMeta?.isCheckerboard);
        assert.ok(await page.evaluate(() => !document.getElementById('tab-main').closest('[inert]') &&
            !document.getElementById('btn-checkerboard').closest('[inert]')));
        await focused(page.locator('#board-title'));
        assert.ok(await page.evaluate(() => currentExceptions.size === 3 && lastShuffleLog.seed === pendingHistoryShuffleMeta.seed &&
            !histories.length && shuffleCandidates.length === 2 && !document.querySelector('dialog[open]')));
        // A hand edit made after committing a shuffle has no run of its own.
        // Cancelling the exception flow must not revive the committed run's log.
        await page.locator('#btn-commit').click();
        await page.waitForFunction(() => histories.length === 1 && !previewAssignment);
        await page.evaluate(() => applyPreviewSwap(0,1));
        const manual = await state();
        await checker.click();
        await page.locator('#app-dialog-ok').click();
        await pattern.locator('button[onclick="selectCheckerboardPattern(1)"]').click();
        await exception.locator('button[onclick="cancelExceptionMode()"]').click();
        await focused(checker);
        assert.equal(await state(), manual);
        assert.equal(await page.locator('#btn-show-log').isVisible(),false, 'No unrelated run log on a hand-edited draft');
        // Opening the pattern chooser is not a commitment to stop editing seats.
        await page.evaluate(() => { cancelPreview(); document.getElementById('btn-edit-inactive').click(); });
        await checker.click();
        await pattern.locator('[onclick="cancelCheckerboardPattern()"]').click();
        assert.ok(await page.evaluate(() => document.body.classList.contains('editing-inactive-seats') &&
            document.getElementById('btn-edit-inactive').getAttribute('aria-pressed') === 'true' &&
            document.getElementById('seat-state').textContent.includes('使わない席を選択中')));
        assert.deepEqual(errors,[]);
        console.log('PASS: '+browser.browserType().name()+' arrangement dialogs, orientation, undo safety, exception cancel/finish and log ownership.');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
