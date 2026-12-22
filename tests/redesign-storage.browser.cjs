// node tests/redesign-storage.browser.cjs (isolated Chrome, synthetic data only)
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const root = path.join(__dirname, '..');
const site = 'https://redesign-storage.test/';
const key = 'SekiGaeRedesign_v7';
const sys = 'SekigaeKun_v7_system', data = 'SekigaeKun_v7_data_', restored = 'SekigaeKun_v7_restored';
const student = { id: 'A01', name: '架空 一郎', gender: '男' };
const assignment = [student, ...Array(41).fill(null)];
const old = {
    [sys]: JSON.stringify({ classes: [{id:'class_default',name:'架空A組'}, {id:'other',name:'架空B組'}], currentClassId:'other' }),
    [data+'class_default']: JSON.stringify({students:[student], assignment, histories:[{assignment, memo:'架空の記録'}], printInactiveMode:'frame'}),
    [data+'other']: JSON.stringify({students:[{id:'B02',name:'仮名 二郎'}], colors:['#ffffff','#aa0000','#ffcc00','#0000ff','#00cc00','#000000']})
};
const store = p => p.evaluate(() => ({...localStorage}));
const view = p => p.evaluate(() => [getCurrentClassName(), currentStudents[0]?.name, histories[0]?.memo || '']);
const set = (p, obj) => p.evaluate(obj => Object.entries(obj).forEach(([k,v]) => localStorage.setItem(k,v)), obj);
const open = async p => {
    await p.goto(site+'index.html');
    assert.equal(await p.evaluate(() => document.body.inert), false, 'safe storage adapter enabled');
};
const action = (p, selector) => p.locator(selector).evaluate(el => el.click());
const ok = p => p.locator('#app-dialog-ok').click();
const cancel = p => p.locator('#app-dialog-cancel').click();
(async () => {
    const errors = [];
    const browser = await chromium.launch({channel:'chrome'});
    try {
        const scene = async initial => {
            const c = await browser.newContext({acceptDownloads:true});
            c.setDefaultTimeout(4000);
            c.on('page', p => p.on('pageerror', e => errors.push(e.message)));
            await c.route('**/*', route => {
                const u = new URL(route.request().url()), name = u.pathname.slice(1);
                if (u.origin+'/' !== site || !/^[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*$/i.test(name)) return route.abort();
                const file = path.join(root, name);
                return fs.existsSync(file) ? route.fulfill({path:file}) : route.fulfill({status:404});
            });
            const p = await c.newPage();
            await p.goto(site+'sample.html');
            await p.waitForURL('**/index.html?sample=1');
            await set(p, initial);
            return p;
        };
        // Older writes may still be separate even when a restored overlay exists.
        const original = {unrelated:'unrelated', [data+'other']:old[data+'other'], [restored]:JSON.stringify({[sys]:old[sys], [data+'class_default']:old[data+'class_default']})};
        const p = await scene(original);
        await open(p);
        assert.deepEqual(Object.fromEntries(Object.entries(await store(p)).filter(([k])=>k!==key)), original);
        const migrated = (await store(p))[key];
        await p.reload();
        assert.equal((await store(p))[key], migrated, 'migration is idempotent');
        for (const [k,v] of Object.entries(old)) assert.equal(JSON.parse((await store(p))[key])[k],v);
        assert.deepEqual(await view(p), ['架空B組','仮名 二郎','']);
        await p.reload();
        assert.equal(await p.locator('#redesign-storage-button').getAttribute('hidden'),null);
        assert.equal(await p.locator('#legacy-data-tools').getAttribute('hidden'),null);
        assert.equal(await p.locator('#legacy-data-tools').getAttribute('open'),null);
        await p.evaluate(() => { document.getElementById('class-select').value='class_default'; switchClass(); });
        assert.deepEqual(await view(p), ['架空A組','架空 一郎','架空の記録']);
        const [download] = await Promise.all([p.waitForEvent('download'), p.evaluate(async () => {await openExportBackupModal(); await confirmExportBackup();})]);
        const exported = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
        assert.deepEqual(Object.keys(exported).sort(), Object.keys(old).sort());
        assert.equal(JSON.parse(exported[data+'class_default']).histories[0].memo,'架空の記録');
        assert.equal(await p.evaluate(o => validateImportedTrialBackup(o, ['class_default','other']), exported),null);
        assert.deepEqual(Object.fromEntries(Object.entries(await store(p)).filter(([k])=>k!==key)), original);
        console.log('PASS automatic cold load, idempotence, class/history/overlay and portable export');
        const second = await p.context().newPage();
        await open(second);
        await p.evaluate(() => { document.getElementById('class-name-input').value='架空変更'; saveClassName(); });
        const fresh = await store(p);
        assert.equal(await second.evaluate(() => saveCurrentClassData()), false);
        assert.deepEqual(await store(p), fresh);
        assert.equal(await second.locator('#redesign-storage-conflict').isVisible(),true);
        await second.close();
        console.log('PASS another tab cannot replace the newer saved version');
        await p.evaluate(() => { switchTab('tab-students');document.getElementById('import-tsv').value='03\t仮名';createNewClass(); });
        await cancel(p);
        assert.equal(await p.locator('#import-tsv').inputValue(),'03\t仮名');
        await p.evaluate(() => {document.getElementById('class-select').value='other';switchClass();});
        await ok(p);
        assert.deepEqual(await view(p), ['架空B組','仮名 二郎','']);
        assert.equal(await p.locator('#import-tsv').inputValue(),'');
        await p.evaluate(() => {applyParsedRosterRows([{id:'03', name:'仮名'}],'replace');createNewClass();});
        await cancel(p);
        assert.equal(await p.evaluate(() => buildTempStudentsFromRosterTable()[0].name),'仮名');
        await p.evaluate(() => {document.getElementById('overall-rules').value='NG(03,04)';createNewClass();});
        await ok(p);
        assert.equal(await p.evaluate(()=>currentStudents.length),0);
        assert.equal(JSON.parse(JSON.parse((await store(p))[key])[data+'other']).rulesRaw,'');
        console.log('PASS staged table and pending paste guarded, discard never leaks across classes');
        await p.evaluate(() => {document.getElementById('delete-all-data-confirm-input').value='全削除';confirmDeleteAllData();});
        await p.waitForFunction(()=>typeof getCurrentClassName==='function' && getCurrentClassName()==='新しいクラス' && appData.classes.length===1);
        assert.deepEqual(Object.fromEntries(Object.entries(await store(p)).filter(([k])=>k!==key)),original);
        assert.deepEqual(Object.keys(JSON.parse((await store(p))[key])),['SekigaeKun_v7_official_202612']);
        await p.goto(site+'index.html?sample=1');
        await p.locator('#sample-mode-modal').waitFor();
        await p.evaluate(()=>saveCurrentClassData());
        assert.deepEqual(Object.fromEntries(Object.entries(await store(p)).filter(([k])=>k!==key)),original);
        assert.deepEqual(Object.keys(JSON.parse((await store(p))[key])),['SekigaeKun_v7_official_202612']);
        console.log('PASS delete-all and sample leave original/other apps unchanged');
        const emptyOld = await scene({[restored]:'{}'});
        await open(emptyOld);
        assert.notEqual(await emptyOld.locator('#legacy-data-tools').getAttribute('hidden'),null,'an empty old overlay has no export/recovery actions');
        await emptyOld.close();
        const q = await scene({ ...old, [key]:JSON.stringify({[data+'class_default']:JSON.stringify({students:[{id:'01', name:'保持'}]})}) });
        await open(q);
        await q.waitForFunction(()=>typeof appData!=='undefined' && appData.classes.length===3);
        const snap=JSON.parse((await store(q))[key]);
        assert.equal(JSON.parse(snap[data+'class_default']).students[0].name,'保持');
        assert.equal(JSON.parse(snap[sys]).classes.length,3);
        assert.ok(Object.entries(snap).some(([k,v])=>k!==data+'class_default' && v===old[data+'class_default']));
        console.log('PASS additive local copy preserves conflicting IDs');
        const r = await scene(old);
        await r.addInitScript(() => {
            const orig=Storage.prototype.setItem;
            Storage.prototype.setItem=function(k,v){if(k==='SekiGaeRedesign_v7')throw new DOMException('quota','QuotaExceededError'); return orig.call(this,k,v);};
        });
        await open(r);
        assert.match(await r.locator('p[role=alert]').first().innerText(),/保存容量/);
        assert.deepEqual(await store(r),old);
        assert.deepEqual(await view(r),['架空B組','仮名 二郎','']);
        const [fallback] = await Promise.all([r.waitForEvent('download'), r.evaluate(async () => {await openExportBackupModal(); await confirmExportBackup();})]);
        assert.equal(JSON.parse(fs.readFileSync(await fallback.path(),'utf8'))[data+'other'],old[data+'other']);
        console.log('PASS quota failure: both originals intact and full backup still available');
        const s = await scene({[key]:JSON.stringify({[data+'class_default']:old[data+'class_default']})});
        await open(s);
        // The very first class may have no separate system key until renamed.
        const inject = (p, payload) => p.evaluate(async payload => {
            pendingImportBackupData=payload;
            await openImportBackupModal();
        }, payload);
        assert.notEqual(await s.locator('#legacy-data-tools').getAttribute('hidden'),null);
        await inject(s,{[data+'other']:old[data+'other']});
        assert.deepEqual(await s.locator('.import-merge-badge').allTextContents(),['追加']);
        await s.locator('#import-backup-confirm').click();
        await s.locator('#app-dialog[open]').waitFor();
        assert.equal(JSON.parse(JSON.parse((await store(s))[key])[sys]).classes.length,2);
        await Promise.all([s.waitForEvent('load'),ok(s)]);
        const before = await store(s);
        await inject(s,old);
        assert.deepEqual(await s.locator('.import-merge-badge').allTextContents(),['上書き','上書き']);
        await s.locator('#import-backup-confirm').click();
        await s.locator('#app-dialog[open]').waitFor();
        assert.match(await s.locator('#app-dialog-message').innerText(),/上書き/);
        await cancel(s);
        assert.deepEqual(await store(s),before);
        await s.locator('#import-backup-confirm').click();
        await ok(s);
        await s.locator('#app-dialog[open]').waitFor();
        assert.deepEqual(JSON.parse(JSON.parse((await store(s))[key])[sys]).classes,JSON.parse(old[sys]).classes);
        await Promise.all([s.waitForEvent('load'),ok(s)]);
        console.log('PASS JSON import preserves default class, explicit duplicate ID overwrite and cancel');
        await s.evaluate(()=>{appStorage.setItem(UI_LAYOUT_STORAGE_KEY,'portrait'); appStorage.removeItem(UI_LAYOUT_STORAGE_KEY);});
        await s.reload();
        assert.equal(await s.evaluate(()=>appStorage.getItem(UI_LAYOUT_STORAGE_KEY)),null);
        console.log('PASS manual to automatic layout reset');
        const onlyDefault = {[data+'class_default']:old[data+'class_default']};
        const bare = await scene(onlyDefault);
        await open(bare);
        assert.deepEqual(await view(bare),['新しいクラス','架空 一郎','架空の記録']);
        assert.equal((await store(bare))[data+'class_default'],onlyDefault[data+'class_default']);
        console.log('PASS conventional first class with no system record copies without renaming');
        const historical = {SekigaeKun_v6_data_class_default:old[data+'other']};
        const both = await scene({...onlyDefault,...historical});
        await open(both);
        assert.equal(await both.locator('#app-dialog').isVisible(), false, 'old v6 must not obscure the newer v7 source');
        assert.deepEqual(await view(both),['新しいクラス','架空 一郎','架空の記録']);
        assert.equal(await both.locator('#btn-recover-regular-data').evaluate(el=>el.hidden),false);
        await action(both,'#btn-recover-regular-data');
        await both.locator('#import-backup-confirm').click();
        await ok(both);
        assert.equal(await both.evaluate(()=>appData.classes.length),2);
        assert.equal((await store(both)).SekigaeKun_v6_data_class_default,historical.SekigaeKun_v6_data_class_default);
        console.log('PASS v7 takes priority while older classes are still recoverable by choice');
        // Generated with released clients and fictional people (v6 a589f14, v7 5d6d3c1).
        const fixtures = path.join(__dirname, 'fixtures');
        const importFile = async(p,file) => {
            await p.locator('#import-file').setInputFiles(file);
            await p.locator('#import-backup-confirm').click();
            await p.locator('#app-dialog[open]').waitFor();
            assert.match(await p.locator('#app-dialog-message').innerText(),/復元完了/);
            await Promise.all([p.waitForEvent('load'),ok(p)]);
        };
        for (const name of ['genuine-v6','genuine-v6-unfinished','genuine-v6-placed-case','genuine-v7-from-legacy-placed']) {
            const file = path.join(fixtures,name+'.json'), original = JSON.parse(fs.readFileSync(file,'utf8'));
            const jsonKey = Object.keys(original).find(k => k.endsWith('_data_class_default'));
            const raw = JSON.parse(original[jsonKey]);
            const p = await scene({}); await open(p); await importFile(p,file);
            assert.equal(await p.evaluate(() => readClassStorage(PREFIX+'data_class_default')),original[jsonKey]);
            if(name==='genuine-v6') {
                assert.equal(await p.evaluate(() => appData.classes.length),3);
                assert.deepEqual(await p.evaluate(() => JSON.parse(readClassStorage(PREFIX+'data_v5_only_blank'))), {students:[]});
                await p.context().close(); continue;
            }
            const q = await scene({}); await open(q);
            const [download] = await Promise.all([p.waitForEvent('download'), p.evaluate(async () => {await openExportBackupModal();await confirmExportBackup();})]);
            const backup=fs.readFileSync(await download.path());
            await importFile(q,{name:'legacy-roundtrip.json',mimeType:'application/json',buffer:backup});
            assert.equal(await q.evaluate(() => readClassStorage(PREFIX+'data_class_default')),original[jsonKey]);
            assert.equal(await q.evaluate(() => validateForSort()),false);
            if(name!=='genuine-v6-unfinished'){
                const updated = await q.evaluate(() => {
                    const input = buildTempStudentsFromRosterTable().map((s,i) => i===0?{...s,id:'A02'}:s);
                    const prev = JSON.stringify(histories);
                    previewAssignment = [...seatAssignment];
                    if(!finishRosterCommitFromTable(input)) throw Error('correction not saved');
                    return [seatAssignment,previewAssignment,JSON.parse(readClassStorage(PREFIX+'data_class_default')).assignment].map(a =>
                        a.map(x => x && [x.id,x.name])).concat([prev===JSON.stringify(histories)]);
                });
                const first=raw.students[0], expected = raw.assignment.map(s => s && [s.id===first.id?'A02':s.id,s.name]);
                assert.deepEqual(updated,[expected,expected,expected,true]);
            }
            await p.context().close(); await q.context().close();
        }
        console.log('PASS actual v6/v7 file import, draft IDs, missing empty class, second export/import and repair without seat identity or history loss');
        const failedScript = await scene(onlyDefault);
        await failedScript.route('**/redesign-storage.js*',route=>route.fulfill({status:404}));
        await failedScript.goto(site+'index.html');
        assert.equal(await failedScript.evaluate(()=>document.body.inert && !window.onload), true);
        assert.deepEqual(await store(failedScript),onlyDefault);
        console.log('PASS missing storage adapter cannot start against ordinary data');
        const unavailable=await scene({});
        await unavailable.addInitScript(() => {
            Storage.prototype.getItem = () => {throw new DOMException('unavailable','SecurityError')};
        });
        await unavailable.goto(site+'index.html');
        await unavailable.locator('#redesign-storage-error').waitFor();
        assert.equal(await unavailable.evaluate(()=>document.body.inert),true);
        await unavailable.locator('#redesign-storage-error a').click();
        await unavailable.locator('#sample-mode-modal').waitFor();
        console.log('PASS disabled browser storage gives safe, usable sample fallback');
        assert.deepEqual(errors,[]);
    } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
