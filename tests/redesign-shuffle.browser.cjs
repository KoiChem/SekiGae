// node tests/redesign-shuffle.browser.cjs (Playwright/Chrome, isolated fictional class).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({ channel: 'chrome' });
    try {
        const page = await browser.newPage({ viewport:{ width:1366, height:768 } });
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.origin !== 'https://seat.test' || !/^\/[\w.-]+\.(html|js|css|json)$/.test(url.pathname)) return route.abort();
            const file = path.join(__dirname, '..', url.pathname.slice(1));
            return fs.existsSync(file) ? route.fulfill({path:file}) : route.abort();
        });
        await page.goto('https://seat.test/redesign.html');
        await page.locator('#import-tsv').fill(Array.from({ length:40 }, (_,i) =>
            String(i+1).padStart(2,'0')+'\t架空'+(i+1)+'\t\t'+(i<20?'男':'女')).join('\n'));
        await page.locator('#btn-roster-import').click();
        await page.waitForTimeout(600);
        await page.locator('#btn-roster-apply').click();
        await page.waitForFunction(() => currentStudents.length === 40 && document.getElementById('tab-main').classList.contains('active'));

        const shuffle = page.locator('#btn-shuffle');
        const modal = page.locator('#progress-modal');
        const fail = async (fn, message) => assert.ok(await page.evaluate(fn), message);
        const completed = async () => page.waitForFunction(() => getComputedStyle(document.getElementById('progress-modal')).display === 'none' && !isCalculating);
        await page.evaluate(() => {
            window.seeds = []; let seed = 100;
            createAutomaticShuffleSeed = () => { seeds.push(seed); return seed++; };
            const original = yieldToBrowser;
            // Deterministically hold an open loop window so the second independent Enter
            // lands during the same run, even after the unconstrained fast path is enabled.
            yieldToBrowser = () => new Promise(resolve => setTimeout(resolve,160)).then(original);
        });
        await shuffle.focus();
        await page.keyboard.press('Enter');
        await modal.waitFor({state:'visible'});
        await page.keyboard.press('Enter');
        // Old release leaves focus on Shuffle and starts a second search here.
        await fail(() => seeds.length === 1 && isCalculating, 'Only one seed may be allocated while a search owns the controls');
        await completed();
        await fail(() => lastShuffleLog.seed === 100 && shuffleCandidates.length === 1 && shuffleCandidates[0].seed === 100 &&
            previewAssignment.every((v,i) => v?.id === shuffleCandidates[0].assignment[i]?.id) &&
            histories.length === 0, 'Candidate, displayed placement, and log must belong to the same run');

        await page.evaluate(() => {
            window.prior = JSON.stringify([previewAssignment, shuffleCandidates, lastShuffleLog, histories]);
            document.getElementById('btn-shuffle').focus();
        });
        await page.keyboard.press('Enter');
        await modal.waitFor({state:'visible'});
        await page.keyboard.press('Escape');
        await completed();
        await fail(() => /中止/.test(document.getElementById('alert-box').textContent) &&
            JSON.stringify([previewAssignment, shuffleCandidates, lastShuffleLog, histories]) === prior,
            'Immediate cancel must retain previous preview, records, and history');

        await page.evaluate(() => {
            const oldShow = showProgressModal;
            const oldYield = yieldToBrowser;
            window.removeFinishProbe = () => { showProgressModal = oldShow; yieldToBrowser = oldYield; };
            let finishing = false;
            showProgressModal = function(...params) {
                const r = oldShow(...params); finishing = Boolean(params[3]); return r;
            };
            yieldToBrowser = async () => {
                if (finishing) document.querySelector('#progress-modal button').click();
                await oldYield();
            };
        });
        await shuffle.click();
        await completed();
        await fail(() => /中止/.test(document.getElementById('alert-box').textContent) &&
            JSON.stringify([previewAssignment, shuffleCandidates, lastShuffleLog, histories]) === prior,
            'Cancel at the result handoff must not create a result or save a ghost candidate');
        await page.evaluate(() => {
            removeFinishProbe();
            const previousShow = showProgressModal;
            const rules = document.getElementById('overall-rules');
            window.restoreRules = () => { rules.value = ''; showProgressModal = previousShow; };
            showProgressModal = (...params) => {
                if (params[3]) rules.value = 'NG(01,02)';
                return previousShow(...params);
            };
        });
        await shuffle.click();
        await completed();
        await fail(() => /条件が変わった/.test(document.getElementById('alert-box').textContent) &&
            JSON.stringify([previewAssignment, shuffleCandidates, lastShuffleLog, histories]) === prior,
            'A changed rule before the final handoff must not be written to storage');
        await page.evaluate(() => { restoreRules(); openCheckerboardPatternModal(); });
        const checker = page.locator('#checkerboard-pattern-modal button[onclick="selectCheckerboardPattern(0)"]');
        await checker.click();
        await modal.waitFor({state:'visible'});
        await fail(() => isCalculating && activeShuffleRun.isCheckerboard && activeShuffleRun.seed === 104,
            'Checkerboard must use the same busy lock and the correct run');
        await completed();
        await fail(() => lastShuffleLog.seed === 104 && lastShuffleLog.finalScore === 0 &&
            pendingHistoryShuffleMeta.isCheckerboard && pendingHistoryShuffleMeta.seed === 104 &&
            previewAssignment.every((s,i) => !s || s.gender === getDefaultSeatGender(i)),
            'Checkerboard must retain its gender and actual assignment in preview');

        // Simulate drift in one score field to exercise the soft-evaluation safeguard.
        await page.evaluate(() => {
            const real = buildRedesignShuffleScoreContext;
            buildRedesignShuffleScoreContext = (...args) => {
                const ctx = real(...args);
                const numeric = ctx.evaluateAssignment;
                ctx.evaluateAssignment = assignment => ({ ...numeric(assignment), scoreFront:1 });
                return ctx;
            };
        });
        await shuffle.click();
        await completed();
        await fail(() => lastShuffleLog.redesignSearch.reason === 'checked' && lastShuffleLog.finalScore === 0 &&
            lastShuffleLog.details.scoreFront === 0 && shuffleCandidates[0].seed === 105 &&
            /照合/.test(document.getElementById('alert-box').textContent),
            'Detailed-score safeguard must output a validated, exactly scored candidate without claiming optimum');
        await page.evaluate(() => showLogModal());
        assert.match(await page.locator('#log-content-area').innerText(), /・最初の配置：条件を満たすまで配置全体を抽選/);
        assert.match(await page.locator('#log-content-area').innerText(), /・段階的な再調整：省略/);
        assert.doesNotMatch(await page.locator('#log-content-area').innerText(), /ポイント0のため不要/);
        assert.deepEqual(errors, []);
        console.log('PASS: duplicate Enter, same-run result, immediate/final cancel, changed-rule handoff, checkerboard, exact-score fallback and method-specific log.');
    } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
