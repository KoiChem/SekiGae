// node tests/redesign-arrange-layout.browser.cjs — use only a mock origin and a fictional class.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');

async function check(browser, width, height) {
    const phone = width <= 760;
    const portraitPC = !phone && height > width;
    const page = await browser.newPage({ viewport:{ width, height }, isMobile:phone, hasTouch:phone, locale:'ja-JP' });
    const errors = [];
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== 'https://seat.test' || !/^\/[\w.-]+\.(html|js|css|json)$/.test(url.pathname)) return route.abort();
        const file = path.join(__dirname, '..', url.pathname.slice(1));
        return fs.existsSync(file) ? route.fulfill({ path:file }) : route.abort();
    });
    await page.goto('https://seat.test/redesign.html');
    const activate = selector => phone ? page.tap(selector) : page.click(selector);
    await page.fill('#import-tsv', Array.from({length:40}, (_,i) =>
        'P' + String(i+1).padStart(2,'0') + '\t生徒' + String(i+1).padStart(2,'0') + '\t\t' + (i % 2 ? '女' : '男')).join('\n'));
    await activate('#btn-roster-import');
    await page.waitForTimeout(550); // The import/apply buttons share a position and guard accidental double activation.
    await activate('#btn-roster-apply');
    await page.waitForFunction(() => currentStudents.length === 40 && document.querySelector('#tab-main.active'));
    for (const i of [36,41]) await page.click('.seat[data-index="' + i + '"]');
    await page.waitForFunction(() => inactiveSeats.size === 2 && inactiveSeats.has(36) && inactiveSeats.has(41));

    const methods = page.locator('#arrange-methods button');
    const capture = async (state, primary) => {
        await page.waitForFunction(s => document.getElementById('tab-main').dataset.board === s && !isCalculating, state);
        await page.mouse.move(0,0);
        await page.waitForTimeout(240);
        assert.deepEqual(await methods.allTextContents().then(a => a.map(s => s.trim())), ['シャッフル','市松','番号順']);
        const snapshot = await page.evaluate(() => {
            const box = el => {
                const r = el.getBoundingClientRect();
                return { x:r.x, y:r.y + document.getElementById('tab-main').scrollTop, w:r.width, h:r.height, overflow:el.scrollWidth - el.clientWidth };
            };
            const node = id => document.getElementById(id);
            return {
                buttons:[...node('arrange-methods').querySelectorAll('button')].map(box),
                compare:[...node('compare-methods').querySelectorAll('button')].map(box),
                active:[...document.querySelectorAll('#tab-main .b-primary:not(:disabled)')].filter(b => b.getClientRects().length).map(b => b.id),
                board:box(node('seat-grid')), desk:box(node('desk-class-title')), panel:box(document.querySelector('#tab-main .b-surface')),
                overflow:document.documentElement.scrollWidth - innerWidth
            };
        });
        if (process.env.SEKI_LAYOUT_SHOTS) {
            await page.screenshot({path:path.join(process.env.SEKI_LAYOUT_SHOTS, width+'-'+state+'.png')});
        }
        const {buttons, active, board, desk, panel, overflow} = snapshot;
        assert.deepEqual(active,[primary]);
        assert.ok(overflow <= 1, 'No horizontal page overflow');
        for (const [i,b] of buttons.entries()) {
            assert.ok(b.h >= 44 && b.w >= 44 && b.x >= 0 && b.x + b.w <= width + 1 && b.overflow <= 1, JSON.stringify(b));
            if (height >= 810) assert.ok(b.y + b.h <= height, 'Methods visible in tall workspaces');
            if (i) {
                const prev = buttons[i-1];
                const gap = portraitPC && i === 1 ? b.y - prev.y - prev.h : b.x - prev.x - prev.w;
                assert.ok(gap >= 7.99, 'Adjacent controls are separated');
            }
        }
        const [recent, history] = snapshot.compare;
        assert.ok(recent.y === history.y && history.x - recent.x - recent.w >= 7.99);
        for (const b of snapshot.compare) assert.ok(b.h >= 44 && b.overflow <= 1, JSON.stringify(b));
        const lastMethod = buttons[2];
        assert.ok(recent.y - lastMethod.y - lastMethod.h >= 7.99 && recent.y - lastMethod.y - lastMethod.h <= 36,
            'Comparison always immediately follows the creation controls');
        if (portraitPC) {
            assert.equal(buttons[1].y,buttons[2].y);
            assert.ok(board.h > height * .31 && desk.y + desk.h <= panel.y + panel.h);
            if (width === 900) assert.ok(board.h > 730);
            if (state === 'draft') assert.ok(await page.evaluate(() => {
                const scroller = document.getElementById('settings-bottom');
                return scroller.scrollHeight <= scroller.clientHeight + 1;
            }), 'The draft controls should fit together on a portrait PC');
        } else {
            assert.equal(buttons[0].y,buttons[1].y);
            assert.equal(buttons[0].y,buttons[2].y);
        }
        if (phone) assert.ok(Math.abs(buttons[0].y - panel.y - panel.h) < 36);
        return buttons.map(b => [b.x,b.y,b.w,b.h].map(Math.round));
    };
    const setup = await capture('setup','btn-shuffle');
    if (phone) await activate('#btn-shuffle');
    else await page.press('#btn-shuffle','Enter');
    assert.deepEqual(await capture('draft','btn-commit'),setup);
    await activate('#btn-commit');
    await page.waitForFunction(() => histories.length === 1);
    assert.deepEqual(await capture('confirmed','btn-board-print'),setup);
    if (width === 390) {
        await activate('#btn-open-candidates');
        await activate('#candidate-list [data-candidate-index="0"]');
        await page.waitForFunction(() => previewAssignment && pendingHistoryShuffleMeta);
        assert.equal(await page.locator('#tab-main').evaluate(el => el.scrollTop), 0);
        await activate('#btn-commit');
        await page.waitForFunction(() => histories.length === 2);
        assert.equal(await page.locator('#tab-main').evaluate(el => el.scrollTop), 0);
    }
    assert.deepEqual(errors,[]);
    console.log(width, height, 'PASS', setup);
    await page.close();
}

(async () => {
    const browser = process.env.WEBKIT ? await webkit.launch() : await chromium.launch({channel:'chrome'});
    try {
        for (const [w,h] of [[1440,900],[900,1440],[820,1180],[768,1024],[1024,1366],[800,620],[390,844],[320,568]]) {
            await check(browser,w,h);
        }
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
