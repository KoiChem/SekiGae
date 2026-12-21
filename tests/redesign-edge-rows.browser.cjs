// Isolated, fictional roster in a fresh browser context; default tests the working tree.
// SEKI_PUBLIC_SMOKE=1 uses the actual published static assets without modifying server data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
(async()=>{
    const browser=await chromium.launch({channel:'chrome'});
    try{
        const page=await browser.newPage({viewport:{width:1366,height:768}});
        const errors=[];page.on('console',m=>{if(m.type()==='error'&&!m.text().includes('favicon')&&!m.text().includes('net::ERR_FAILED'))console.error(m.text());});page.on('pageerror', e=>errors.push(e.message));
        const published=process.env.SEKI_PUBLIC_SMOKE==='1';
        const base=published?'https://koichem.github.io/SekiGae/redesign.html':'https://row.test/redesign.html';
        const routeFixture = async p => {if(!published) await p.route('**/*', route=>{
            const u=new URL(route.request().url());
            if(u.origin!=='https://row.test'||!/^\/[\w.-]+\.(html|js|css|json)$/.test(u.pathname))return route.abort();
            const f=path.join(__dirname,'..',u.pathname.slice(1));
            return fs.existsSync(f)?route.fulfill({path:f}):route.abort();
        });};
        await routeFixture(page);
        page.setDefaultTimeout(7000);
        await page.goto(base);
        const setting=page.locator('#redesign-edge-balance');
        const read=()=>page.evaluate(()=>JSON.parse(readClassStorage(PREFIX+'data_'+appData.currentClassId)));
        const openRules=async()=>{
            await page.evaluate(()=>switchTab('tab-main'));
            if(!(await page.locator('#btn-board-rules').isVisible()))await page.click('#btn-show-setup');
            await page.click('#btn-board-rules');
            const summary=page.locator('.fairness-panel-compact summary');
            if(!(await setting.isVisible()))await summary.click();
        };
        await page.evaluate(()=>{
            switchTab('tab-students');
            applyParsedRosterRows(Array.from({length:35},(_,i)=>({id:String(i+1).padStart(2,'0'),name:'試験'+i,gender:i%2?'女':'男'})),'replace');
            switchTab('tab-main');
        });
        await openRules();assert.ok(await setting.isChecked(),'a new class defaults to ON');
        const enabledKey=await page.evaluate(()=>getShuffleCandidateContextKey());
        assert.equal((await read()).redesignBalanceEdges,true);
        await setting.focus();await page.keyboard.press('Space');
        assert.equal((await read()).redesignBalanceEdges,false,'a deliberate opt-out is saved explicitly');
        const offKey=await page.evaluate(()=>getShuffleCandidateContextKey());
        assert.notEqual(enabledKey,offKey);
        assert.equal(Object.hasOwn(JSON.parse(offKey).fairness,'redesignBalanceEdges'),false,
            'OFF uses the same key as the prior release');
        for(const [width,height] of [[320,568],[390,844],[844,390],[900,1440],[1440,900]]){
            await page.setViewportSize({width,height});await setting.scrollIntoViewIfNeeded();
            const r=await setting.evaluate(el=>{const p=el.closest('label'),b=p.getBoundingClientRect();
                return [b.height, b.left, b.right, innerWidth, p.scrollWidth,p.clientWidth];});
            assert.ok(r[0]>=44 && r[1]>=0 && r[2]<=r[3]+1 && r[4]<=r[5]+1,JSON.stringify({width,r}));
        }
        const firstClass=await page.evaluate(()=>appData.currentClassId);
        await page.reload();
        assert.ok(!await setting.isChecked(),'explicit OFF survives reload');
        await page.evaluate(()=>createNewClass());assert.ok(await setting.isChecked(),'another new class defaults to ON');
        await page.evaluate(id=>{const select=document.getElementById('class-select');select.value=id;return switchClass();},firstClass);
        assert.ok(!await setting.isChecked(),'opening original class restores its own choice');
        const normal=await page.evaluate(()=>JSON.stringify(localStorage));
        await page.goto(base+'?sample=1');
        await page.click('[onclick="closeSampleWelcomeModal()"]');
        await openRules();assert.ok(await setting.isChecked());await setting.uncheck();assert.ok(!await setting.isChecked());
        assert.equal(await page.evaluate(()=>JSON.stringify(localStorage)),normal);
        await page.goto(base);
        await openRules();
        await page.evaluate(()=>{window.realSave=saveCurrentClassData;saveCurrentClassData=()=>false;});
        await setting.click();
        assert.ok(!await setting.isChecked(),'failed save restores switch');
        await page.evaluate(()=>{saveCurrentClassData=window.realSave;});
        assert.equal(await page.evaluate(()=>getShuffleCandidateContextKey()),offKey);
        await page.evaluate(()=>{
            for(const k of ['front','back','pair','window','corridor','seat'])document.getElementById('soft-'+k+'-base').value='0';
            syncSoftScoresFromInputs();saveCurrentClassData();switchTab('tab-main');
            let seed=87900;createAutomaticShuffleSeed=()=>++seed;
        });
        await page.click('#btn-number-order');await page.click('[onclick="executeSort()"]');await page.click('#btn-commit');
        const counts=()=>page.evaluate(()=>histories.length);
        assert.equal(await counts(),1);
        const run=async()=>{
            const n=await page.evaluate(()=>lastUsedShuffleSeed);
            await page.locator('#btn-shuffle').press('Enter');try {await page.waitForFunction(old=>!!lastShuffleLog&&lastShuffleLog.seed!==old&&!isCalculating,n);} catch(e){
                console.error(await page.evaluate(()=>({active:isCalculating,last:lastShuffleLog?.seed,used:lastUsedShuffleSeed,alert:document.getElementById('alert-box').textContent})));throw e;}
            return page.evaluate(()=>lastShuffleLog.redesignSearch);
        };
        const instrument=()=>page.evaluate(()=>{
            buildRedesignShuffleScoreContext=()=>{throw Error('disabled scoring entered solver')};
            const draw=redesignTryUnbiasedInitial;
            redesignTryUnbiasedInitial=async(...args)=>{
                const result=await draw(...args);window.preFinishIds=result.assignment?.map(s=>s?.id||null);return result;
            };
        });
        await instrument();
        const orig=await page.evaluate(()=>histories[0].assignment);
        let info=await run();
        assert.equal(info.initialMethod,'unbiased');assert.ok(info.samples>=1&&info.samples<=128);
        assert.deepEqual(info.edgeBalance,{enabled:false,changed:false,attempts:0,noHistory:false});
        assert.equal(await counts(),1);
        assert.equal(await page.evaluate(()=>previewAssignment.reduce((c,s,i)=>c+Number((s?.id||null)!==window.preFinishIds[i]),0)),0,
            'turning off the final correction leaves the draw unchanged');
        const [download] = await Promise.all([
            page.waitForEvent('download'),
            page.evaluate(async () => {await openExportBackupModal();await confirmExportBackup();})
        ]);
        const backup=JSON.parse(fs.readFileSync(await download.path(),'utf8'));
        const key=await page.evaluate(()=>PREFIX+'data_'+appData.currentClassId);
        const oldWithoutPreference=JSON.parse(backup[key]);
        assert.equal(oldWithoutPreference.redesignBalanceEdges,false);
        assert.deepEqual(oldWithoutPreference.histories[0].assignment,orig);
        assert.equal(oldWithoutPreference.shuffleCandidates.length,1);
        delete oldWithoutPreference.redesignBalanceEdges;
        // Simulate the previous release's omitted OFF. Changing effective default
        // must not rewrite class history, nor make the stored candidate disappear.
        await page.evaluate(([k,data])=>writeClassStorage(k,JSON.stringify(data)),[key,oldWithoutPreference]);
        await page.reload();
        await openRules();assert.ok(await setting.isChecked(),'legacy class without a stored choice uses the new default');
        assert.deepEqual(await page.evaluate(()=>histories[0].assignment),orig);
        const candidate=async()=>{
            await page.locator('#btn-open-candidates').press('Enter');
            await page.locator('#candidate-dialog [data-candidate-index="0"]').click();
        };
        await page.evaluate(()=>switchTab('tab-main'));
        await candidate();assert.ok(await page.evaluate(()=>previewAssignment===null&&shuffleCandidates.length===1));
        await openRules();await setting.uncheck();await page.evaluate(()=>switchTab('tab-main'));
        await candidate();assert.ok(await page.evaluate(()=>previewAssignment!==null&&shuffleCandidateIndex===0),
            'legacy OFF candidate works again with matching setting and is not deleted');
        await page.locator('#btn-cancel-preview').press('Enter');
        // Reload the old class one more time to see the default-ON search, not a manually set switch.
        await page.evaluate(([k,data])=>writeClassStorage(k,JSON.stringify(data)),[key,oldWithoutPreference]);
        await page.reload();assert.ok(await setting.isChecked());
        await page.evaluate(()=>{switchTab('tab-main');let seed=89800;createAutomaticShuffleSeed=()=>++seed;});
        await instrument();
        let changed=0;
        for(let i=0;i<4;i++){
            info=await run();assert.equal(info.edgeBalance.enabled,true);
            assert.equal(info.initialMethod,'unbiased','edge-only option changes the finish, not the initial lottery');
            assert.equal(await page.evaluate(()=>previewAssignment.reduce((c,s,i)=>c+Number((s?.id||null)!==window.preFinishIds[i]),0)),
                info.edgeBalance.changed?2:0,'zero or one two-person swap from the sampled base');
            assert.ok(info.edgeBalance.attempts>0&&info.edgeBalance.attempts<=24);
            changed+=Number(info.edgeBalance.changed);
            assert.equal(await counts(),1);
            assert.deepEqual(await page.evaluate(()=>histories[0].assignment),orig);
            assert.equal(await page.evaluate(()=>new Set(previewAssignment.filter(Boolean).map(s=>s.id)).size),35);
        }
        assert.ok(changed>0,'at least one committed-history comparison helped');
        await page.evaluate(()=>showLogModal());assert.match(await page.locator('#log-content-area').innerText(),/最前列・最後列の偏り/);
        await page.click('#log-modal [onclick="closeLogModal()"]');
        await page.locator('#btn-commit').press('Enter');assert.equal(await counts(),2);
        await page.reload();assert.ok(await setting.isChecked());assert.equal(await counts(),2);
        const recovery=await browser.newPage();
        await routeFixture(recovery);
        await recovery.goto(base);
        await recovery.locator('#import-file').setInputFiles({
            name:'fictional-seki-backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(backup))
        });
        await recovery.locator('#import-backup-modal[open] button[onclick="confirmImportBackup()"]').click();
        await recovery.locator('#app-dialog-ok').click();
        await recovery.waitForFunction(() => !document.body.inert && currentStudents.length===35);
        assert.ok(!await recovery.locator('#redesign-edge-balance').isChecked(),'exported explicit OFF survives reinserting the real file');
        assert.deepEqual(await recovery.evaluate(()=>histories[0].assignment),orig);
        assert.deepEqual(errors,[]);
        console.log('PASS default ON; explicit OFF across reload, class and backup; old omitted value and candidate compatibility; draw with and without optional polish; 35 people; read-only previews and explicit commit; sample isolation, five viewport sizes.');
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
