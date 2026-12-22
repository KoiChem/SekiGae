const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const src = fs.readFileSync(require('node:path').join(__dirname,'../app.js'),'utf8');
function targets(system, data, ids) {
    const source = src.match(/function getBackupImportTargets\(ids\) \{[\s\S]*?\n\}/)?.[0];
    assert.ok(source, 'shared preview and confirm classifier');
    return vm.runInNewContext(source+';getBackupImportTargets(ids)',{ids, PREFIX:'test_',readClassStorage:key=>key==='test_system' ? (system && JSON.stringify(system)) : data[key] ?? null});
}
test('An empty UI placeholder is not an overwrite; persisted IDs are, regardless of names/order',()=>{
    assert.equal(targets(null,{},['class_default']).size,0);
    const m=targets({classes:[{id:'z',name:'旧名'},{id:'a',name:'同名'}]}, {}, ['a','new','z']);
    assert.equal(m.get('z'),'旧名');assert.equal(m.get('a'),'同名');assert.equal(m.has('new'),false);
});
test('Existing data not in the index is still an overwrite; invalid index stops classification',()=>{
    assert.equal(targets(null,{test_data_lone:'{}'},['lone']).get('lone'),'lone');
    assert.throws(()=>targets({classes:{}},{},['x']));
});
