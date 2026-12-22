// Test both public entry points in clean browser profiles with a synthetic roster.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const base = process.env.SEKIGAE_TEST_URL || 'https://sekigae.test/';
const root = path.resolve(__dirname, '..');

(async () => {
    const b = await chromium.launch({channel:'chrome'});
    try {
        for (const width of [390, 1440]) {
            const ctx = await b.newContext({viewport:{width,height:width===390?844:900},locale:'ja-JP'});
            if (!process.env.SEKIGAE_TEST_URL) await ctx.route('**/*', route => {
                const url = new URL(route.request().url());
                if (url.origin !== 'https://sekigae.test' || !/^\/[\w.-]+$/.test(url.pathname)) return route.abort();
                const file = path.join(root,url.pathname);
                return fs.existsSync(file) ? route.fulfill({path:file}) : route.fulfill({status:404});
            });
            const page = await ctx.newPage();
            page.setDefaultTimeout(5000);
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            const at = sel => page.locator(sel);
            async function openPaste(sample) {
                await page.goto(base+(sample?'sample.html':'index.html'));
                if (sample) {
                    await page.waitForURL('**/index.html?sample=1');
                    const official=page.locator('#sample-mode-modal').getByRole('link',{name:'正式版を開く',exact:true});
                    assert.match(await official.getAttribute('href'),/index\.html$/);
                    await page.getByRole('button',{name:'サンプルを使い始める'}).click();
                }
                await at('.tab-btn[aria-controls="tab-students"]').click();
                if (await at('#btn-paste').isVisible()) await at('#btn-paste').click();
                await at('#import-tsv').waitFor();
            }
            await openPaste(false);
            assert.equal(await at('.b-storage-hint').isVisible(),false,'official must not display a trial/sample notice');
            assert.equal(await at('#tab-students .b-foot').isVisible(),false,'no blank action strip');
            const before = await page.evaluate(()=>({...localStorage}));
            await openPaste(true);
            assert.equal(await at('.b-storage-hint').isVisible(),true,'sample has its own reset notice');
            assert.equal(await at('.b-storage-hint').innerText(),'再読み込みで初期状態に戻ります');
            await at('#import-tsv').fill('01\t架空 名');
            assert.equal(await at('.b-storage-hint').isVisible(),false);
            assert.equal(await at('#btn-roster-import').isVisible(),true);
            assert.equal((await at('#btn-roster-import').innerText()).trim(),'名簿の内容を確認');
            assert.equal(await at('#roster-state').innerText(),'確認待ち');
            assert.deepEqual(await page.evaluate(()=>({...localStorage})),before,'sample cannot change official data');
            await openPaste(false);
            await at('#import-tsv').fill('01\t架空 名');
            await at('#btn-roster-import').click();
            assert.equal(await at('#btn-roster-apply').isVisible(),true,'editing still has its normal action');
            assert.equal(await at('.b-storage-hint').isVisible(),false);
            assert.deepEqual(errors,[]);
            await ctx.close();
            console.log('PASS official/sample roster notice and actions at '+width+'px');
        }
    } finally { await b.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
