// node tests/redesign-grid.browser.cjs — exercise real entry points with isolated storage.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');

(async () => {
    const browser = await chromium.launch({channel:'chrome'});
    try {
        const p = await browser.newPage({viewport:{width:1440,height:900}, locale:'ja-JP'});
        const errors = [];
        p.setDefaultTimeout(6000);
        p.on('pageerror', e => errors.push(e.message));
        await p.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.origin !== 'https://grid.test' || !/^\/[\w.-]+\.(html|js|css|json)$/.test(url.pathname)) return route.abort();
            return route.fulfill({path:path.join(__dirname, '..', url.pathname)});
        });
        const dimensions = () => p.evaluate(() => [NUM_COLS,NUM_ROWS,document.querySelectorAll('#seat-grid .seat').length]);
        const options = selector => p.locator(selector+' option').evaluateAll(nodes => nodes.map(o => Number(o.value)));
        const resize = async (cols,rows) => {
            await p.locator('#btn-size-rows').click();
            await p.selectOption('#seat-size-cols', String(cols));
            await p.selectOption('#seat-size-rows', String(rows));
            await p.click('#seat-size-apply');
            assert.deepEqual(await dimensions(), [cols,rows,cols*rows]);
            const label = '前・後ろ：'+(rows<4?1:2)+'行ずつ';
            assert.equal(await p.locator('#fair-btns-fb').getAttribute('aria-label'), label);
            assert.equal(await p.locator('#fb-band-label').textContent(), label);
            for (const side of ['front', 'back']) {
                const name = await p.locator('#'+side+'-band-label').textContent();
                assert.equal(await p.locator('#soft-'+side+'-base').getAttribute('aria-label'), name+'の基準点');
                assert.equal(await p.locator('#soft-'+side+'-step').getAttribute('aria-label'), name+'の1段階の減算');
            }
        };
        for (const entry of ['index.html','sample.html','redesign.html?sample=1','redesign.html']) {
            const expanded = entry.startsWith('redesign');
            await p.goto('https://grid.test/'+entry);
            if (entry.includes('sample')) await p.getByRole('button',{name:'サンプルを使い始める'}).click();
            await p.evaluate(() => openSeatSizeModal());
            assert.deepEqual(await options('#seat-size-cols'), expanded ? [4,5,6,7,8,9,10] : [4,5,6,7,8]);
            assert.deepEqual(await options('#seat-size-rows'), expanded ? [2,3,4,5,6,7,8,9,10] : [4,5,6,7,8,9,10]);
            await p.keyboard.press('Escape');
        }
        await p.evaluate(() => switchTab('tab-main'));
        await resize(4,2);
        await p.reload();
        assert.deepEqual(await dimensions(), [4,2,8]);
        await p.evaluate(() => switchTab('tab-main'));
        await resize(9,3);
        assert.equal(await p.locator('#desk-pair-label').textContent(), 'a-b / c-d / e-f / g-h');
        await resize(10,10);
        assert.match(await p.locator('#desk-pair-label').textContent(), /i-j$/);
        assert.equal(await p.locator('.seat[data-index="99"] .seat-label').textContent(),'j10');
        await p.evaluate(() => {
            switchTab('tab-students');
            applyParsedRosterRows(Array.from({length:100}, (_,i) => ({
                id:'T'+String(i+1).padStart(3, '0'),name:'架空'+(i+1),gender:i%2?'女':'男'
            })), 'replace');
            switchTab('tab-main');
        });
        await p.click('#btn-number-order');
        await p.click('button[onclick="executeSort()"]');
        await p.click('#btn-commit');
        await p.waitForFunction(() => histories.length === 1);
        await p.reload();
        assert.deepEqual(await dimensions(), [10,10,100]);
        assert.deepEqual(await p.evaluate(() => [currentStudents.length, new Set(seatAssignment.map(s=>s.id)).size,
            histories[0].assignment.length, getPrintError()]), [100,100,100,'']);
        await p.evaluate(() => switchTab('tab-main'));
        await p.click('#btn-seat-size');
        await p.selectOption('#seat-size-cols','9');
        assert.ok(await p.locator('#seat-size-apply').isDisabled());
        assert.match(await p.locator('#seat-size-error').textContent(), /100名.*90席/);
        await p.keyboard.press('Escape');
        await p.click('#btn-open-print');
        for (const orientation of ['portrait','landscape']) {
            await p.evaluate(o=>setPrintOrientation(o),orientation);
            await p.waitForFunction(() => {
                const paper = document.querySelector('.print-page').getBoundingClientRect();
                const grid = document.querySelector('#print-seat-grid').getBoundingClientRect();
                return document.querySelectorAll('#print-seat-grid .print-seat').length === 100 &&
                    grid.width > 0 && grid.left >= paper.left-1 && grid.right <= paper.right+1 &&
                    grid.top >= paper.top-1 && grid.bottom <= paper.bottom+1;
            });
        }
        assert.deepEqual(errors,[]);
        console.log('PASS both editions and samples; 4x2, 9x3, 10x10; 100-person sort, reload, blocked shrink and A4 previews');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
