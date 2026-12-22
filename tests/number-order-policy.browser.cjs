// Uses isolated browser storage and fictional pupils. SEKI_PUBLIC_BASE exercises the deployed files.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
(async () => {
    const publicBase = process.env.SEKI_PUBLIC_BASE, base = publicBase || 'https://number-order.test/';
    const browser = await chromium.launch({ channel:'chrome' });
    try {
        for (const sample of [false, true]) {
            const ctx = await browser.newContext({ viewport:{ width:sample ? 390 : 1440, height:sample ? 844 : 900 } });
            const page = await ctx.newPage(), errors = [];
            page.setDefaultTimeout(6000);
            page.on('pageerror',e=>errors.push(e.message));
            if (!publicBase) await ctx.route('**/*',r=>{
                const u=new URL(r.request().url()), file=u.pathname.slice(1);
                if(u.origin!=='https://number-order.test'||!/^[\w.-]+$/.test(file))return r.abort();
                const target=path.join(__dirname,'..',file);
                return fs.existsSync(target)?r.fulfill({path:target}):r.fulfill({status:404});
            });
            await page.goto(base+(sample?'sample.html':'index.html'));
            if (sample) await page.locator('#sample-mode-modal button').click();
            await page.evaluate(()=>{
                setGridDimensions(4,2);
                const students=['10','02','01'].map(id=>({ id,name:'架空'+id,kana:'',attr1:'',attr2:'',gender:'',flags:id==='01'?'@(d2)NG(02)':'' }));
                inactiveSeats=new Set([0,6]); seatAssignment=Array(8).fill(null);
                if(!saveCurrentClassData({ students,assignment:seatAssignment,inactiveSeats:[0,6],rulesRaw:'NG(02,99)',histories:[],shuffleCandidates:[] }))throw Error('synthetic fixture setup');
                loadCurrentClassData(); switchTab('tab-main');
            });
            if(!sample) await page.reload(); // Reopen a genuinely persisted malformed configuration.
            await page.evaluate(()=>{switchTab('tab-students'); switchTab('tab-main');});
            const btn=s=>page.locator(s);
            await btn('#btn-number-order').click();
            const dialog=btn('#sort-modal-overlay');
            assert.match(await dialog.innerText(),/固定席・NG/);
            await dialog.locator('[name="sort-dir"][value="side"]').check();
            await dialog.locator('[onclick="executeSort()"]').click();
            const expected=[null,'01','02','10',null,null,null,null];
            assert.deepEqual(await page.evaluate(()=>previewAssignment.map(p=>p?.id||null)),expected);
            assert.deepEqual(await page.evaluate(()=>[getPrintError(),getPreviewPointDetails(),histories.length,shuffleCandidates.length]),['',null,0,0]);
            await btn('#btn-trial-print').click();
            assert.equal(await page.locator('#print-seat-grid [data-row-key=name]').count(),3);
            await page.keyboard.press('Escape');
            // Editing a name/number blocks an old preview; editing only a rule never does.
            const cells=page.locator('#students-table tbody tr').first().locator('[contenteditable="true"]');
            const original=await cells.nth(1).innerHTML();
            await cells.nth(1).evaluate(e=>{e.textContent+='未保存';});
            assert.match(await page.evaluate(()=>getPrintError()),/未反映/);
            await page.evaluate(()=>{commitSeats();});
            assert.equal(await page.evaluate(()=>histories.length),0);
            await cells.nth(1).evaluate((e,old)=>{e.innerHTML=old;},original);
            await page.evaluate(()=>{document.getElementById('overall-rules').value='NG(不正,注意)';});
            assert.equal(await page.evaluate(()=>getPrintError()),'');
            await btn('#btn-commit').click();
            const storedRules=()=>page.evaluate(()=>{const saved=JSON.parse(readClassStorage(PREFIX+'data_'+appData.currentClassId));return [saved.rulesRaw,saved.students.find(s=>s.id==='01').flags];});
            assert.deepEqual(await storedRules(),['NG(02,99)','@(d2)NG(02)']);
            if(!sample) await page.reload(); else await page.evaluate(()=>loadCurrentClassData());
            assert.deepEqual(await page.evaluate(()=>[isNumberOrderBoard(),histories.length,histories[0].numberOrder,shuffleCandidates.length,getPrintError(),seatAssignment.map(p=>p?.id||null)]),[true,1,true,0,'',expected]);
            assert.equal(await btn('#btn-shuffle').isDisabled(),true);
            assert.equal(await page.locator('#arrange-methods button:not(#btn-shuffle):not(#btn-number-order)').first().isDisabled(),true);
            assert.deepEqual(await storedRules(),['NG(02,99)','@(d2)NG(02)']);
            assert.deepEqual(errors,[]);
            await ctx.close();
        }
        console.log('PASS: formal and sample, malformed saved rules plus fixed seat/NG, natural IDs and vacancies, trial print, unsaved roster guard, rule preservation, separate history and strict shuffle/checkerboard.');
    } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
