const {test}=require('node:test');
const assert=require('node:assert/strict');
const {setup}=require('./prototype-harness.cjs');
function classroom(flags='',rules='') {
    const s=setup('','redesign'); s.context.f=flags; s.context.r=rules;
    s.run(`setGridDimensions(4,2);
        currentStudents=['2F10','2F02','2F01'].map(id=>({id,name:'架空'+id,flags:id==='2F01'?f:''}));
        inactiveSeats=new Set([0,6]);seatAssignment=Array(8).fill(null);
        const field=document.getElementById('overall-rules'); field.value=r;
        let msg=''; showAlert=m=>{msg=m||''};hideAlert=()=>{msg=''};
        closeSortModal=()=>{}; getCheckedRadioValue=g=>({'sort-start':'left','sort-dir':'side','sort-pattern':'s'})[g];`);
    return s;
}
for(const [why,flags,rules] of [
    ['global NG','','NG(2F01,2F02)'],['wildcard','','NG(2F0*,2F10)'],
    ['global seat/row','','@2F(2)'],['individual fixed and NG','@(d2)NG(2F02)',''],
    ['rule with missing target','NG(99)','NG(2F0*,X*)'],['malformed rules','@(不正)','NG(2F01,)'],
    ['incompatible personal/global','@(a2)','@2F(1)']
]) test('number order ignores '+why+' without changing class settings or making a shuffle candidate',()=>{
    const s=classroom(flags,rules); assert.equal(s.context.validateForSort(),true); s.context.executeSort();
    assert.deepEqual(s.json('previewAssignment?.map(s=>s?.id||null) || []'),[null,'2F01','2F02','2F10',null,null,null,null]);
    assert.equal(s.context.getPreviewPointDetails(),null);
    assert.deepEqual(s.json('[field.value,currentStudents[2].flags]'),[rules,flags]);
    assert.equal(s.run('histories.length+shuffleCandidates.length'),0);
    s.context.commitSeats();assert.equal(s.run('histories.length'),1);
    assert.equal(s.run('shuffleCandidates.length'),0);
    assert.deepEqual(s.json('[field.value,currentStudents[2].flags]'),[rules,flags]);
    assert.equal(s.run('histories[0].numberOrder'),true);
    assert.equal(s.run("JSON.parse(readClassStorage(PREFIX+'data_test')).numberOrder"),true);
});
for(const [why,mutation] of [
    ['empty roster','currentStudents=[]'],['blank ID',"currentStudents[0].id=' '"],
    ['nonunique ID',"currentStudents[0].id=' 2f01 '"],['capacity','inactiveSeats=new Set([0,1,2,3,4,5])'],
    ['invalid vacancy','inactiveSeats.add(8)']
]) test('number order still refuses '+why+' without replacing an existing draft',()=>{
    const s=classroom();s.run("previewAssignment=seatAssignment.slice();const previous=previewAssignment;"+mutation);
    s.context.executeSort();assert.equal(s.run('previewAssignment===previous && sortPreview!==previous && !histories.length'),true);
    assert.match(s.run('msg'),/名簿|番号|座席/);
});
