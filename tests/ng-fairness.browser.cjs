// node tests/ng-fairness.browser.cjs (Playwright + Chrome). Only fictional data and the public sample.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({ channel: 'chrome' });
    try {
        const page = await browser.newPage({ viewport: {width: 1366, height: 768} });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(8000);
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.host !== 'seat.test' || !/^\/(sample\.html|index\.html|app\.js|styles\.css|meibo_sample\.json)$/.test(url.pathname)) return route.abort();
            return route.fulfill({path: path.join(__dirname, '..', url.pathname)});
        });
        const click = name => page.getByRole('button', {name, exact:true}).click();
        const field = page.locator('#overall-rules');
        const status = page.locator('#ng-rule-status');
        const edit = async () => {
            await click('名簿管理');
            if (!await field.isVisible()) await page.locator('#rule-details summary').click();
        };

        await page.goto('https://seat.test/sample.html');
        await click('サンプルを使い始める');
        await page.locator('#class-select').selectOption({label:'少年ジャンプ'});
        await edit();
        assert.match(await status.innerText(), /2名・1組/);
        await field.fill('NG(3A01,3A02,3A03)');
        assert.equal(await field.getAttribute('aria-invalid'),'true');
        await click('座席表・設定');
        assert.match(await page.locator('#roster-hard-validation-body').innerText(), /1行目.*3人/);
        await click('OK');
        await page.reload();
        await click('サンプルを使い始める');
        await page.locator('#class-select').selectOption({label:'少年ジャンプ'});
        await edit();
        assert.equal(await field.inputValue(),'NG(3A01,3A02)');

        await page.goto('https://seat.test/index.html');
        await click('名簿管理');
        await page.locator('#import-tsv').fill(Array.from({length:40},(_,i)=>String(i+1).padStart(2,'0')+'\t架空'+(i+1)).join('\n'));
        await page.locator('button[onclick="applyTSVToTable()"]').click();
        if (!await field.isVisible()) await page.locator('#rule-details summary').click();
        for (const [line,reason] of [['NG(03,04,05)', /3人/],['NG(04,99)', /99.*名簿/],['NG(01,9*)', /0名/],['NG(01,01)', /0組/]]) {
            await field.fill('NG(01,02)\n'+line);
            assert.match(await status.innerText(), reason);
            await click('座席表・設定');
            assert.match(await page.locator('#roster-hard-validation-body').innerText(), /2行目/);
            await click('OK');
        }
        const rules = 'ＮＧ（０１，０２）\nNG(02,01)\nNG(01,03)\nNG(02,03)\nNG(1*,2*)';
        await field.fill(rules);
        assert.match(await status.innerText(), /23名・103組/);
        assert.equal(await field.getAttribute('aria-invalid'),'false');
        const firstId = page.locator('#students-table tbody tr:first-child td:first-child');
        await firstId.fill('99');
        assert.match(await status.innerText(), /01.*名簿/);
        await firstId.fill('01');
        assert.match(await status.innerText(), /23名・103組/);
        await click('座席表・設定');
        await click('シャッフル');
        await page.waitForFunction(()=>Boolean(previewAssignment));
        const result = await page.evaluate(()=>{
            const positions = Object.fromEntries(previewAssignment.flatMap((student,index)=>student?[[student.id,index]]:[]));
            let illegal=0, adjacent;
            for (const [a,i] of Object.entries(positions)) for (const [b,j] of Object.entries(positions)) {
                if (i>=j || Math.abs(i%6-j%6)>1 || Math.abs(Math.floor(i/6)-Math.floor(j/6))>1) continue;
                adjacent=[a,b];
                if ((+a<4 && +b<4) || (a[0]==='1' && b[0]==='2') || (a[0]==='2' && b[0]==='1')) illegal++;
            }
            return {count:Object.keys(positions).length,illegal,adjacent};
        });
        assert.equal(result.count,40);
        assert.equal(result.illegal,0);
        await edit();
        await field.fill(rules+'\nNG('+result.adjacent.join(',')+')');
        await click('座席表・設定');
        assert.match(await page.locator('#alert-box').innerText(),/必須ルール/);
        assert.match(await page.evaluate(()=>getPrintError()),/必須ルール/);
        if (await page.locator('#btn-commit').isEnabled()) await page.locator('#btn-commit').click();
        assert.equal(await page.evaluate(()=>histories.length),0);
        await click('シャッフル');
        await page.waitForFunction(()=>!!previewAssignment && !isCalculating && !getAssignmentIntegrityError());
        await page.locator('#btn-commit').click();
        assert.equal(await page.evaluate(()=>histories.length),1);
        assert.deepEqual(errors,[]);
        console.log('PASS: sample reset, normal roster, NG errors and unique counts, 40 students, stale preview stopped, re-shuffle and commit.');
    } finally { await browser.close(); }
})().catch(error=>{console.error(error); process.exitCode=1;});
