const {test}=require('node:test');
const assert=require('node:assert/strict');
const {setup}=require('./prototype-harness.cjs');
const fs=require('node:fs'),path=require('node:path');
const prefix='SekigaeKun_v7_',old='SekigaeKun_v6_',sys=classes=>JSON.stringify({classes,currentClassId:classes[0].id});
const x=(id,name)=>({id,name}), cls=tag=>JSON.stringify({students:[{id:'01',name:tag}]});
test('manual recovery recognizes the exact renamed auto-copy, not a same-name or different ID/data class',()=>{
    const s=setup(), d=cls('元'), changed=cls('変更');
    s.storage.set(old+'system',sys([x('x','東'),x('new','東')]));
    s.storage.set(old+'data_x',d);s.storage.set(old+'data_new',d);
    s.storage.set(prefix+'system',sys([x('x','西'),x('x_legacy2','東（旧版）')]));
    s.storage.set(prefix+'data_x',changed);s.storage.set(prefix+'data_x_legacy2',d);
    assert.deepEqual(s.json('getRegularRecoveryCandidates().map(x=>x.id)'),['new']);
    s.storage.set(old+'data_x',changed);
    assert.deepEqual(s.json('getRegularRecoveryCandidates().map(x=>x.id)'),['x','new']);
});
test('backup status excludes old ambiguous timestamps and keeps separate browser-local export receipts',()=>{
    const s=setup();
    s.run("lastBackupAt='1999';refreshBackupStatus()");
    assert.match(s.elements.get('backup-status').textContent,/記録なし/);
    s.run("appStorage.setItem(PREFIX+'export_started_test','2026-12-22T01:23:45Z');refreshBackupStatus()");
    assert.match(s.elements.get('backup-status').textContent,/書き出し開始.*2026/);
    s.run("appData.currentClassId='other';refreshBackupStatus()");
    assert.match(s.elements.get('backup-status').textContent,/記録なし/);
});
test('sample uses official version label; roster names its intermediate review and final action',()=>{
    const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
    assert.doesNotMatch(html,/通常版を開く/);assert.match(html,/正式版を開く/);
    assert.match(html,/id="btn-roster-import"[^\n]*名簿の内容を確認/);
    assert.match(html,/id="btn-roster-apply"[^\n]*名簿を反映して座席表へ/);
});

test('regular versions survive local edits, recognize a new old-source version and do not survive replacing their target',async()=>{
    const s=setup(), api=s.context;
    api.TextEncoder=TextEncoder;
    s.storage.set(old+'system',sys([x('x','東')]));
    const first=cls('最初'),next=cls('次回');
    s.storage.set(old+'data_x',first);
    s.storage.set(prefix+'system',sys([x('x','西')]));
    s.storage.set(prefix+'data_x',cls('別クラス'));
    await api.prepareRegularVersions();
    assert.equal(api.recoverRegularClasses(['x']),1);
    s.run("writeClassStorage(PREFIX+'data_x_legacy',"+JSON.stringify(cls('改名後の編集'))+")");
    assert.equal(api.getRegularRecoveryCandidates().length,0);
    s.storage.set(old+'data_x',next); await api.prepareRegularVersions();
    assert.deepEqual(s.json('getRegularRecoveryCandidates().map(x=>x.id)'),['x']);
    assert.equal(api.recoverRegularClasses(['x']),1);
    assert.equal(api.getRegularRecoveryCandidates().length,0);
    s.storage.set(old+'data_x',first); await api.prepareRegularVersions();
    assert.equal(api.getRegularRecoveryCandidates().length,0);
    api.mergeImportedBackupIntoLocalStorage({[prefix+'data_x_legacy']:cls('外部の別クラス')},['x_legacy']);
    assert.deepEqual(s.json('getRegularRecoveryCandidates().map(x=>x.id)'),['x']);
    assert.equal(api.readClassStorage(prefix+'data_x_legacy2'),next);
});
test('an actual source ID equal to a legacy suffix is reserved; an unmatched class is still available',()=>{
    const s=setup(),api=s.context;
    s.storage.set(old+'system',sys([x('x','東'),x('x_legacy','東（旧版）')]));
    s.storage.set(old+'data_x',cls('旧'));s.storage.set(old+'data_x_legacy',cls('旧'));
    s.storage.set(prefix+'system',sys([x('x','西'),x('x_legacy','東（旧版）')]));
    s.storage.set(prefix+'data_x',cls('新'));s.storage.set(prefix+'data_x_legacy',cls('旧'));
    assert.deepEqual(s.json('getRegularRecoveryCandidates().map(x=>x.id)'),['x']);
    assert.equal(api.recoverRegularClasses(['x']),1);
    assert.equal(api.readClassStorage(prefix+'data_x_legacy2'),cls('旧'));
});

test('a shuffle success is only a candidate; feedback does not report zero points when scoring was off or cannot be verified',()=>{
    const s=setup();
    s.run("let seen; showAlert=(text,tone)=>{seen=[text,tone]}; syncShuffleCandidateControls=()=>{};");
    for (const state of ['off','no-history','unchecked','scored']) {
        s.run("finalizeShuffleSuccess([],0,'"+state+"')");
        assert.match(s.run("seen[0]"),/候補/);assert.match(s.run("seen[0]"),/確定/);
        assert.doesNotMatch(s.run("seen[0]"),/完了|0点|ポイント|重複/);
        assert.equal(s.run("seen[1]"),state==='unchecked'?'warning':'success');
    }
    s.run("finalizeShuffleSuccess([],80,'scored')");
    assert.match(s.run("seen[0]"),/金枠/);assert.equal(s.run("seen[1]"),'warning');
    s.run("finalizeShuffleSuccess([],80,'unchecked')");
    assert.doesNotMatch(s.run("seen[0]"),/金枠|重複/);
});
