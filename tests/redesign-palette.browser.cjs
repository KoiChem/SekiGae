// node tests/redesign-palette.browser.cjs [webkit] — iPad-size sample, isolated storage.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium, webkit} = require('playwright');

(async () => {
    const browser = await (process.argv[2] === 'webkit' ? webkit.launch() : chromium.launch({channel:'chrome'}));
    try {
        const page = await browser.newPage({hasTouch:true, isMobile:true, locale:'ja-JP'});
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        page.setDefaultTimeout(5000);
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.origin !== 'https://palette.test' || !/^\/[\w.-]+\.(html|js|css|json)$/.test(url.pathname)) return route.abort();
            return route.fulfill({path:path.join(__dirname,'..',url.pathname)});
        });
        for (const [width,height] of [[1366,904],[1280,846],[1024,660],[820,1060],[390,844],[320,568]]) {
            await page.setViewportSize({width,height});
            await page.goto('https://palette.test/redesign.html?sample=1');
            await page.getByRole('button',{name:'サンプルを使い始める'}).tap();
            for (const print of [false,true]) {
                if (print) await page.tap('#btn-open-print');
                await page.tap(print ? '#btn-print-settings-toggle' : '#btn-settings-layout');
                const palette = page.locator(print ? '#ps-color-palette' : '#color-palette-panel');
                for (const index of [6,1]) {
                    const swatch = page.locator((print ? '#ps-color-swatch-' : '#color-swatch-') + index);
                    await swatch.tap();
                    await palette.waitFor();
                    const result = await palette.evaluate(panel => {
                        const r = panel.getBoundingClientRect();
                        const rail = panel.closest('#settings-bottom,#print-overlay').getBoundingClientRect();
                        const buttons = [...panel.querySelectorAll('button')];
                        const hit = buttons.every(btn => {
                            const b = btn.getBoundingClientRect();
                            return [b.left+4,b.right-4].every(x => btn.contains(document.elementFromPoint(x,b.y+b.height/2)));
                        });
                        return [r.left>=rail.left && r.right<=rail.right,r.top>=0 && r.bottom<=innerHeight,
                            panel.scrollWidth<=panel.clientWidth+1, buttons.length,hit];
                    });
                    assert.deepEqual(result,[true,true,true,25,true],JSON.stringify({width,height,print,index,result}));
                    if (index === 6) {
                        const other = palette.locator('.color-palette-other');
                        const original = await page.locator('#color-6').inputValue();
                        await other.tap();
                        const editor = palette.locator('.custom-color-editor');
                        const red = editor.locator('input[type=range]').first();
                        const cells = editor.locator('svg path');
                        assert.equal(await cells.count(),142);
                        await cells.nth(63).tap();
                        assert.equal(await red.inputValue(),'255');
                        await cells.last().tap();
                        assert.equal(await red.inputValue(),'0');
                        await cells.nth(67).tap();
                        assert.equal(await editor.locator('strong').innerText(),'#FF00FF');
                        await red.fill('17');
                        assert.equal(await editor.locator('strong').innerText(),'#1100FF');
                        await editor.getByText('戻る').tap();
                        assert.equal(await page.locator('#color-6').inputValue(),original);
                        await other.tap();
                        await red.fill('17');
                        await editor.getByText('適用').tap();
                        await palette.waitFor({state:'hidden'});
                        assert.equal(await page.locator('#color-6').inputValue(),'#11'+original.slice(3));
                        await swatch.tap();
                        const last = palette.locator('.color-palette-chip').last();
                        const color = await last.getAttribute('data-color');
                        await last.tap();
                        await palette.waitFor({state:'hidden'});
                        assert.equal((await page.locator('#color-6').inputValue()).toUpperCase(),color.toUpperCase());
                    } else {
                        await page.keyboard.press('Escape');
                        await palette.waitFor({state:'hidden'});
                        assert.equal(await swatch.getAttribute('aria-expanded'),'false');
                    }
                }
                await page.keyboard.press('Escape');
            }
            console.log('PASS',width,height);
        }
        assert.deepEqual(errors,[]);
    } finally { await browser.close(); }
})().catch(e=>{ console.error(e); process.exitCode=1; });
