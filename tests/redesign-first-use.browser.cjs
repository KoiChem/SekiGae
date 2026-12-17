// node tests/redesign-first-use.browser.cjs — synthetic roster, isolated browser storage.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({channel:'chrome'});
    try {
        const p = await browser.newPage({viewport:{width:1280,height:720},locale:'ja-JP'});
        const errors = [];
        p.setDefaultTimeout(4500);
        p.on('pageerror', e => errors.push(e.message));
        await p.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.origin !== 'https://ui.test' || !/^\/[\w.-]+\.(html|js|css|json)$/.test(url.pathname)) return route.abort();
            return route.fulfill({path:path.join(__dirname,'..',url.pathname)});
        });
        const el = selector => p.locator(selector);
        const press = selector => el(selector).click();
        const key = name => p.keyboard.press(name);
        const rows = () => el('#students-table tbody tr').evaluateAll(items =>
            items.map(tr => Array.from(tr.cells,td => td.textContent.trim()).slice(0,7)));
        await p.goto('https://ui.test/redesign.html');
        assert.equal(await el('.tab-header a').getAttribute('href'),'./redesign-guide.html');
        const source = '番号\t氏名\t性別\n01\t架空 一\t男\n02\t架空 二\t女';
        await el('#import-tsv').fill('番号\t氏名');
        assert.ok(await el('#btn-roster-import').isDisabled());
        await press('#btn-paste-clear');
        await el('#import-tsv').fill(source);
        await el('#paste-preview').focus();
        await key('Tab');
        assert.equal(await p.evaluate(()=>document.activeElement.id),'omit-heading');
        await key('Space');
        await key('Tab');
        await key('Space');
        assert.equal(await el('#roster-count').innerText(),'2');
        assert.equal(await el('#import-tsv').inputValue(),source);
        await el('#omit-heading').uncheck();
        assert.equal(await el('#roster-count').innerText(),'3');
        await el('#omit-heading').check();
        await press('#btn-roster-import');
        const expected = [['01','架空 一','','男','','',''],['02','架空 二','','女','','','']];
        assert.deepEqual(await rows(),expected);
        await press('#btn-paste');
        await el('#import-tsv').fill('03\t架空 三\tさん\t男\tA\tB');
        assert.equal(await el('#import-check').isVisible(),false);
        await press('#btn-roster-import');
        await press('[onclick="appendRosterImportMode()"]');
        assert.deepEqual(await rows(),[...expected,['03','架空 三','さん','男','A','B','']]);
        await press('#btn-undo-roster');
        assert.deepEqual(await rows(),expected);
        await press('#btn-paste');
        await el('#import-tsv').fill('出席番号\t名前\n04\t架空 四\t女\t男');
        assert.equal(await el('#move-gender').isVisible(),false,'never overwrite existing gender');
        assert.equal(await el('#omit-heading').isChecked(),false);
        await el('#omit-heading').check();
        await press('#btn-roster-import');
        await press('[onclick="cancelRosterImportMode()"]');
        assert.equal(await el('#omit-heading').isChecked(),true);
        await press('#btn-roster-import');
        await press('[onclick="replaceRosterImportMode()"]');
        assert.deepEqual(await rows(),[['04','架空 四','女','男','','','']]);
        await press('#btn-undo-roster');
        assert.deepEqual(await rows(),expected);
        // This action occupies the previous import button's position (double-tap guard).
        await el('#btn-roster-apply').press('Enter');
        await p.reload();
        assert.equal(await el('#btn-main-view-toggle svg').count(),1);
        assert.match(await el('#btn-main-view-toggle').getAttribute('aria-label'),/生徒視点に切り替え/);
        await press('#btn-edit-inactive');
        await press('#seat-grid .seat[data-index="41"]');
        await press('#btn-edit-inactive');
        assert.match(await el('#btn-edit-inactive').innerText(),/使わない席\s*1席/);
        await press('#btn-number-order');
        await p.getByRole('button',{name:'この順で並べる'}).click();
        await el('#alert-box').filter({hasText:'番号順に並べました'}).waitFor();
        await p.waitForTimeout(450);
        await press('#btn-settings-layout');
        await el('#sl-color-name').selectOption('4');
        const swatch = selector => el(selector).evaluate(e=>[e.value,getComputedStyle(e).backgroundColor]);
        const color = await swatch('#sl-color-name');
        assert.deepEqual(color,['4','rgb(56, 102, 65)']);
        await key('Escape');
        await press('#btn-open-print');
        await press('#btn-print-inactive-toggle');
        assert.match(await el('#btn-print-inactive-toggle').innerText(),/使わない席\s*枠のみ/);
        assert.equal(await el('.print-seat-inactive').count(),1);
        await press('#btn-print-settings-toggle');
        assert.deepEqual(await swatch('#ps-color-name'),color);
        await el('#ps-color-name').selectOption('3');
        assert.deepEqual(await swatch('#sl-color-name'),await swatch('#ps-color-name'));
        await key('Escape');
        for (const [width,height] of [[1280,720],[1366,768],[1024,600],[820,1180],[390,844],[320,568]]) {
            await p.setViewportSize({width,height});
            await press('#bp-gap-toggle');
            await p.waitForTimeout(180);
            const visible = await el('#bp-gaps .sg-width').evaluateAll(buttons => buttons.map(e=>{
                const r=e.getBoundingClientRect();
                return [r.y+2,r.bottom-2].every(y=>e.contains(document.elementFromPoint(r.x+r.width/2,y)));
            }));
            assert.deepEqual(visible,[true,true,true],'width controls on opening at '+width);
            assert.ok(await el('#bp-gaps .sg-strip').evaluateAll(strips=>strips.every(s=>s.scrollWidth<=s.clientWidth+1)));
            await press('#bp-gaps .sg-boundary[data-axis="rows"][data-index="5"]');
            await press('#bp-gaps .sg-width[data-mm="5"]');
            assert.equal(await el('.print-gap-button.sg-current').getAttribute('data-multiplier'),'5');
            await press('.bp-gap-close');
        }
        assert.deepEqual(errors,[]);
        console.log('PASS roster corrections and undo, number order, color, inactive seats, print gap sizes');
    } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
