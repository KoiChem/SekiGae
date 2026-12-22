const {test}=require('node:test');
const assert=require('node:assert/strict');
const {setup}=require('./prototype-harness.cjs');
const p=(id,name)=>({id,name});
const cases=[
  ['case-sensitive old peers retain their seats, even if table order changed',
   [p('a01','架空甲'),p('A01','架空乙')], [p('A01','架空乙'),p('A02','架空甲')], ['A02','A01']],
  ['original literal IDs disambiguate otherwise equal names when one ID changes',
   [p('a01','同名'),p('A01','同名')], [p('A01','同名'),p('A02','同名')], ['A02','A01']],
  ['two identical old rows are not guessed from table position',
   [p('','同名'),p('','同名')], [p('01','同名'),p('02','同名')], [null,null]],
  ['ordinary IDs keep the old case-insensitive behavior',
   [p('a01','甲'),p('02','乙')], [p('A01','改名'),p('02','乙')], ['A01','02']]
];
for(const [label,prior,next,expected] of cases)test(label,()=>{
  const {context}=setup();
  const remap=context.createRosterSeatRemapper(prior,next);
  assert.deepEqual(Array.from(remap(prior),s=>s?.id??null),expected);
});
