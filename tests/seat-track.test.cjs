const {test}=require('node:test');
const assert=require('node:assert/strict');
const {setup}=require('./prototype-harness.cjs');

// The model is computed without editing the roster/assignment or running the shuffle.
function classroom(){
 const s=setup('','redesign');
 s.run(String.raw`
  setGridDimensions(10,10);
  currentStudents=[
    {id:'2F07',name:'架空07',flags:'@(j10)NG(3A12)'},
    {id:'2F12',name:'架空12',flags:''},
    {id:'2F21',name:'架空21',flags:'NG(2F07)'},
    {id:'3A12',name:'架空未配置',flags:''}
  ];
  const rulesField=document.getElementById('overall-rules');
  rulesField.value='@2f07(1,2,3)\n@2F(b,c,d,e)\nNG(2F07,2F12)\nNG(2F07,X*)';
  inactiveSeats=new Set([21,90,99]);
  seatAssignment=Array(100).fill(null);
  seatAssignment[12]=currentStudents[0];seatAssignment[35]=currentStudents[1];seatAssignment[3]=currentStudents[2];
  previewAssignment=null; committedNumberOrder=false;
  const hist=(cols,rows,i)=>{const a=Array(cols*rows).fill(null);a[i]=currentStudents[0];return {cols,rows,assignment:a,inactiveSeats:[]};};
  histories=[
   {cols:10,rows:10,assignment:[...seatAssignment],inactiveSeats:[...inactiveSeats]},
   hist(4,4,1),hist(10,10,21),hist(10,10,12),hist(10,10,12)
  ];
  `);
 return s;
}
test('global prefix rules intersect; alternatives in a line are OR; no personal, inactive or checkerboard filtering leaks into the global region',()=>{
 const s=classroom();
 const before=s.run('JSON.stringify([currentStudents,seatAssignment,previewAssignment,histories,[...inactiveSeats],rulesField.value])');
 const model=s.json('buildSeatTrackModel(12)');
 assert.deepEqual(model.specifiedSeats,[1,2,3,4,11,12,13,14,22,23,24]);
 assert.equal(model.specifiedStatus,'matched');
 assert.equal(model.placementRules.length,2);
 assert.equal(model.cells[12].specified,true);
 assert.equal(model.cells[21].inactive,true);
 assert.equal(model.cells[21].specified,false);
 assert.equal(s.run('JSON.stringify([currentStudents,seatAssignment,previewAssignment,histories,[...inactiveSeats],rulesField.value])'),before);
 assert.equal(s.storage.size,0);
});
test('history numbers share pair history numbering, exclude matching current board, preserve inactive historical locations and report other room sizes',()=>{
 const s=classroom();const m=s.json('buildSeatTrackModel(12)');
 assert.deepEqual(m.cells[21].history,[2]);
 assert.deepEqual(m.cells[12].history,[3,4]);
 assert.equal(m.cells[12].current,true);
 assert.deepEqual(m.otherLayouts,[{number:1,cols:4,rows:4}]);
 assert.deepEqual(m.pairRows.map(r=>r.number),[0,1,2,3,4]);
});
test('NG links include both directions, actual diagonal adjacency, known unplaced students and missing wildcard targets',()=>{
 const s=classroom();const m=s.json('buildSeatTrackModel(12)');
 assert.deepEqual(m.peers.map(({badge,id,seatIndex,status,adjacent})=>[badge,id,seatIndex,status,adjacent]),[
  ['A','2F12',35,'placed',false],['B','2F21',3,'placed',true],
  ['C','3A12',-1,'unassigned',false],['D','x*',-1,'unknown',false]
 ]);
 assert.equal(m.cells[35].peer.badge,'A');assert.equal(m.cells[3].peer.badge,'B');
});
test('a conflicting pair of global rules has zero matching seats and differs from no rules and from malformed placement rules',()=>{
 const s=classroom();
 s.run("rulesField.value='@2F07(1)\\n@2F07(2)'");
 assert.equal(s.run('buildSeatTrackModel(12).specifiedStatus'),'empty');
 s.run("rulesField.value='@2F08(2)'");
 assert.equal(s.run('buildSeatTrackModel(12).specifiedStatus'),'none');
 s.run("rulesField.value='@2F07(11)'");
 assert.equal(s.run('buildSeatTrackModel(12).specifiedStatus'),'unknown');
});
test('number order remains a reference-only view, candidate uses candidate coordinates and does not remove latest confirmed history',()=>{
 const s=classroom();
 s.run("committedNumberOrder=true");
 assert.equal(s.run('buildSeatTrackModel(12).numberOrder'),true);
 assert.equal(s.run('buildSeatTrackModel(12).source'),'current');
 s.run('previewAssignment=[...seatAssignment];previewAssignment[3]=null;previewAssignment[77]=currentStudents[2];sortPreview=previewAssignment;');
 const model=s.json('buildSeatTrackModel(12)');
 assert.equal(model.numberOrder,true);
 assert.equal(model.source,'preview');
 assert.equal(model.peers.find(p=>p.id==='2F21').seatIndex,77);
 assert.deepEqual(model.cells[12].history,[1,4,5]);
 assert.deepEqual(model.pairRows.map(r=>r.number),[0,1,2,3,4,5]);
});
test('missing assignment IDs do not receive guessed matches or sensitive positions',()=>{
 const s=classroom();s.run("seatAssignment[12]={id:'退学01',name:'旧名簿',flags:'NG(2F12)'}");
 const m=s.json('buildSeatTrackModel(12)');
 assert.equal(m.specifiedStatus,'unknown');
 assert.equal(m.peers.length,0);
});
test('multiple matching wildcards and case variants deduplicate NG peers; badge IDs continue past Z',()=>{
 const s=classroom();s.run(String.raw`
   currentStudents=Array.from({length:100},(_,i)=>({id:String(i+1).padStart(3,'0'),name:'架空'+(i+1),flags:''}));
   seatAssignment=[...currentStudents];inactiveSeats=new Set();
   rulesField.value='NG(001,*)\nNG(*,001)';histories=[];
 `);
 const m=s.json('buildSeatTrackModel(0)');
 assert.equal(m.peers.length,99);
 assert.equal(m.peers[0].badge,'A');
 assert.equal(m.peers[25].badge,'Z');
 assert.equal(m.peers[26].badge,'AA');
 assert.equal(m.peers.at(-1).badge,'CU');
 assert.equal(m.peers.filter(p=>p.adjacent).length,3);
});

test('personal row alternatives @(3,4) are highlighted independently of the global zone, and their intersection is counted',()=>{
 const s=classroom();s.run("currentStudents[0].flags='@(3,4)'");
 const before=s.run('JSON.stringify([currentStudents,seatAssignment,previewAssignment,histories,[...inactiveSeats],rulesField.value])');
 const m=s.json('buildSeatTrackModel(12)');
 assert.equal(m.personalSpecifiedStatus,'matched');
 assert.deepEqual(m.personalSpecifiedSeats,[20,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39]);
 assert.deepEqual(m.specifiedSeats,[1,2,3,4,11,12,13,14,22,23,24]);
 assert.deepEqual(m.sharedSpecifiedSeats,[22,23,24]);
 assert.equal(m.sharedSpecifiedStatus,'matched');
 assert.equal(m.cells[12].specified,true);assert.equal(m.cells[12].personalSpecified,false);
 assert.equal(m.cells[35].specified,false);assert.equal(m.cells[35].personalSpecified,true);
 assert.equal(m.cells[22].specified,true);assert.equal(m.cells[22].personalSpecified,true);
 assert.equal(m.cells[21].personalSpecified,false);assert.deepEqual(m.cells[21].history,[2]);
 assert.equal(s.run('JSON.stringify([currentStudents,seatAssignment,previewAssignment,histories,[...inactiveSeats],rulesField.value])'),before);
 assert.equal(s.storage.size,0);
});
test('personal seat/row/column rules use the existing placement semantics, including concrete seat precedence and unions',()=>{
 const s=classroom();
 s.run("currentStudents[0].flags='@(1)@(2,3)@(b)@(c)'");
 let m=s.json('buildSeatTrackModel(12)');
 assert.deepEqual(m.personalSpecifiedSeats,[1,2,11,12,22]);
 assert.deepEqual(m.sharedSpecifiedSeats,[1,2,11,12,22]);
 s.run("currentStudents[0].flags='@(1)@(b)@(d4)@(c2,e3,c2,j10)'");
 m=s.json('buildSeatTrackModel(12)');
 assert.deepEqual(m.personalSpecifiedSeats,[12,24,33]);
 assert.deepEqual(m.sharedSpecifiedSeats,[12,24]);
 // Display effective personal scope, not the overridden row/column requests.
 assert.deepEqual(m.personalPlacementRules,[{kind:'seat',values:[33,12,24,99]}]);
});
test('no individual position, zero active seats, disjoint zones and unknown individual syntax have distinct states',()=>{
 const s=classroom();
 let m=s.json('buildSeatTrackModel(12)');
 assert.equal(m.personalSpecifiedStatus,'empty');assert.equal(m.sharedSpecifiedStatus,'empty');
 s.run("currentStudents[0].flags='NG(2F12)'");
 m=s.json('buildSeatTrackModel(12)');assert.equal(m.personalSpecifiedStatus,'none');assert.equal(m.sharedSpecifiedStatus,'none');
 s.run("currentStudents[0].flags='@(j9)'");
 m=s.json('buildSeatTrackModel(12)');assert.equal(m.personalSpecifiedStatus,'matched');assert.equal(m.sharedSpecifiedStatus,'empty');
 assert.deepEqual(m.personalSpecifiedSeats,[89]);assert.deepEqual(m.sharedSpecifiedSeats,[]);
 s.run("currentStudents[0].flags='@(11)'");
 m=s.json('buildSeatTrackModel(12)');assert.equal(m.personalSpecifiedStatus,'unknown');assert.equal(m.sharedSpecifiedStatus,'unknown');assert.equal(m.ruleWarning,true);
 s.run("currentStudents[0].flags='@(3)NG()'");
 m=s.json('buildSeatTrackModel(12)');assert.equal(m.personalSpecifiedStatus,'matched');assert.equal(m.ruleWarning,true);
 s.run("rulesField.value='@2F07(11)'");
 m=s.json('buildSeatTrackModel(12)');assert.equal(m.specifiedStatus,'unknown');assert.equal(m.personalSpecifiedStatus,'matched');assert.equal(m.sharedSpecifiedStatus,'unknown');
});
test('the current roster defines personal marks for candidates and number order, never a stale snapshot or an absent student',()=>{
 const s=classroom();
 s.run("currentStudents[0].flags='@(3,4)';seatAssignment[12]={...currentStudents[0],flags:'@(j10)'};previewAssignment=[...seatAssignment];sortPreview=previewAssignment");
 let m=s.json('buildSeatTrackModel(12)');assert.equal(m.source,'preview');assert.equal(m.numberOrder,true);
 assert.equal(m.cells[24].personalSpecified,true);assert.equal(m.cells[99].personalSpecified,false);
 s.run("previewAssignment[12]={id:'転出99',name:'架空旧名',flags:'@(1)'}");
 m=s.json('buildSeatTrackModel(12)');assert.equal(m.personalSpecifiedStatus,'unknown');assert.equal(m.personalSpecifiedSeats.length,0);assert.equal(m.sharedSpecifiedStatus,'unknown');
});
