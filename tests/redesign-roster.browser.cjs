// Synthetic data and isolated browser contexts only. Optional SEKI_PUBLIC=1 verifies deployed UI.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
(async () => {
    const browser = process.env.SEKI_WEBKIT ? await webkit.launch({executablePath:process.env.SEKI_WEBKIT_PATH}) : await chromium.launch({channel:'chrome'});
    try {
        for (const [width,height,capName,capKana] of [
            [320,568,7.5,10.5],[390,844,7.5,10.5],[844,390,8.5,11.5],[900,1440,9.5,13.5],[1440,900,11,16]
        ]) {
            const p = await browser.newPage({viewport:{width,height},locale:'ja-JP'});
            const errors=[]; p.on('pageerror',e=>errors.push(e.message));
            const url=process.env.SEKI_PUBLIC ? 'https://koichem.github.io/SekiGae/redesign.html' : 'https://ui.test/redesign.html';
            if (!process.env.SEKI_PUBLIC) await p.route('https://ui.test/**', route=>{
                const name=new URL(route.request().url()).pathname.slice(1);
                if (!/^[\w.-]+$/.test(name)) return route.abort();
                return route.fulfill({path:path.join(__dirname,'..',name)});
            });
            await p.goto(url);
            const names=['架空 花子','架空 花子','架空 太郎'];
            await p.locator('#import-tsv').fill(names.map((n,i)=>['2F0'+(i+1),n,'かくう はなこ','', '部','委員',''].join('\t')).join('\n'));
            await p.locator('#btn-roster-import').click();
            const mode=p.locator('#btn-roster-delete-mode'), rows=p.locator('#students-table tbody tr');
            const row=i=>rows.nth(i), cell=(r,c)=>row(r).locator('td[contenteditable=true]').nth(c);
            assert.equal(await mode.innerText(),'行を削除');
            assert.equal(await row(0).locator('.btn-icon-trash').isVisible(),false);
            const columnWidths=()=>row(0).locator('[contenteditable]').evaluateAll(a=>a.map(c=>c.getBoundingClientRect().width));
            const visibleTextBudgets = () => row(0).locator('[contenteditable]').evaluateAll(a=>[1,2].map(i=>{
                const c=a[i], s=getComputedStyle(c);
                return (c.getBoundingClientRect().width-parseFloat(s.paddingLeft)-parseFloat(s.paddingRight)
                    -parseFloat(s.borderLeftWidth)-parseFloat(s.borderRightWidth))/parseFloat(s.fontSize);
            }));
            // Width means usable fullwidth-glyph space, excluding padding and border.
            const settle=()=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
            await settle();
            const budget=await visibleTextBudgets();
            assert.ok(Math.abs(budget[0]-6.5)<0.15 && Math.abs(budget[1]-8.5)<0.15,
                'expected name/kana budgets ~6.5/8.5 em at '+width+'px, got '+budget.join('/'));
            const bg=loc=>loc.evaluate(e=>getComputedStyle(e).backgroundColor);
            assert.notEqual(await bg(cell(0,2)),await bg(cell(1,2)));
            // Ensure the mode's width redistribution is settled in the click turn itself.
            const afterToggle=await mode.evaluate(b=>{
                b.click();
                return [...document.querySelector('#students-table tbody tr').querySelectorAll('[contenteditable]')].map(c=>c.getBoundingClientRect().width);
            });
            await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
            assert.deepEqual(await columnWidths(),afterToggle,'no delayed mode resize');
            assert.deepEqual(await visibleTextBudgets(),budget,'delete mode keeps name/kana budgets');
            assert.equal(await mode.getAttribute('aria-pressed'),'true');
            assert.equal(await row(1).locator('td').nth(2).locator('button').count(),1);
            const target=row(1).locator('.btn-icon-trash');
            const end=await target.boundingBox(); assert.ok(end.x+end.width<=width,'trash initially reachable beside the name');
            const widths=await columnWidths(), updated='架空 花子・名前変更'.repeat(8);
            await cell(1,1).fill(updated);
            assert.deepEqual(await columnWidths(),widths,'typing does not resize columns');
            await target.click();
            assert.ok((await p.locator('#app-dialog-message').innerText()).includes('2F02'));
            assert.ok((await p.locator('#app-dialog-message').innerText()).includes(updated));
            assert.equal(await p.evaluate(()=>document.activeElement.id),'app-dialog-cancel');
            await p.keyboard.press('Escape');
            assert.equal(await rows.count(),3); assert.ok(await target.evaluate(e=>document.activeElement===e));
            await target.click(); await p.locator('#app-dialog-ok').click();
            assert.equal(await rows.count(),2);
            assert.equal(await cell(1,0).innerText(),'2F03');
            await p.locator('#btn-undo-roster').click();
            assert.equal(await cell(1,0).innerText(),'2F02'); assert.equal(await cell(1,1).innerText(),updated);
            await cell(0,6).focus(); await p.keyboard.press('ArrowDown');
            assert.ok(await cell(1,6).evaluate(e=>document.activeElement===e));
            const writeRoster=async (name,kana)=>{
                await p.goto(url);
                const paste=p.locator('#import-tsv');
                await paste.fill(['2F01',name,kana,'','部','委員',''].join('\t'));
                await p.locator('#btn-roster-import').click();
                await settle();
            };
            const assertBudget=async (name,kana,label)=>{
                const got=await visibleTextBudgets();
                assert.ok(Math.abs(got[0]-name)<0.15 && Math.abs(got[1]-kana)<0.15,
                    label+' expected '+name+'/'+kana+'em at '+width+'x'+height+', got '+got.join('/')+'em');
            };
            let longKana='あ'.repeat(120), longName='名'.repeat(120);
            await writeRoster('氏名名名名名名','あいうえおかきくけこ');
            await assertBudget(7,10,'sized from pasted content, not to cap');
            await cell(0,1).fill(longName);
            await cell(0,2).fill(longKana);
            assert.equal(await cell(0,2).innerText(),longKana);
            await assertBudget(7,10,'preserve size when editing or leaving a cell');
            await p.locator('#btn-roster-apply').click();
            await p.locator('nav [aria-controls="tab-students"]').click();
            await settle();
            await assertBudget(capName,capKana,'saved edits resized up to device cap on roster return');
            assert.equal(await cell(0,2).innerText(),longKana);
            const beforeToggle=await visibleTextBudgets();
            await mode.click();
            await settle();
            assert.deepEqual(await visibleTextBudgets(),beforeToggle,'delete mode keeps capped name/kana budgets');
            await row(0).locator('.btn-icon-trash').click();
            assert.ok((await p.locator('#app-dialog-message').innerText()).includes(longName));
            await p.keyboard.press('Escape');
            if (width===1440) {
                await p.setViewportSize({width:390,height:844});
                await settle();
                await assertBudget(7.5,10.5,'resizing limits an existing long roster');
                await p.setViewportSize({width,height});
                await settle();
                await assertBudget(capName,capKana,'the wide window restores wide limits');
            }
            assert.deepEqual(errors,[]); await p.close();
            console.log(width+'x'+height+' passed');
        }
    } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
