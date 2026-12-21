const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {setup} = require('./prototype-harness.cjs');
function harness(){
    const h=setup('','redesign');
    h.run(readFileSync(path.join(__dirname,'../redesign-edge-rows.js'),'utf8'));
    return h;
}
test('bands follow the nearest/farthest active physical row, not each column or view',()=>{
    const h=harness();
    assert.deepEqual(h.json('Array.from(redesignEdgeBands(4,4,new Set([0,1,2,3,12,15])))'),
        [0,0,0,0,1,1,1,1,0,0,0,0,0,2,2,0]);
    assert.deepEqual(h.json('Array.from(redesignEdgeBands(4,2,new Set([0,1,2,3])))'),Array(8).fill(0));
});
test('participation-adjusted histories use the saved grid and drop the 20th prior confirmation',()=>{
    const h=harness();
    const a=h.json(`(()=>{
        const entry={cols:4,rows:3,inactiveSeats:[8,11],
            assignment:['s1','t1',null,null,'s2',null,null,null,null,'s3',null,null].map(id=>id?{id}:null)};
        const m=redesignEdgeExposure([entry,...Array(18).fill({}),entry]);
        return ['s1','s2','s3','S4'].map(id=>m.get(normalizeRosterId(id))||[0,0]);
    })()`);
    assert.deepEqual(a,[[0.5,-0.25],[-0.5,-0.25],[-0.5,0.75],[0,0]]);
});
test('bounded polish is reproducible, improves a row, respects exact existing priorities, locks and vacancies',()=>{
    const h=harness();
    h.run(`const p=id=>({id}); const people=['A','B','C','D','E','F','G'].map(p);
        const base=[people[0],people[1],people[2],null,people[3],people[4],people[5],people[6],null,null,null,null];
        const past={cols:4,rows:3,assignment:base.slice(),inactiveSeats:[8,9,10,11]};
        const protectedId='B'; base[1].hasFixed=true;
        const details=(p=0)=>({totalScore:p,maxIndividualPenalty:p,studentPenaltyById:p?{D:p}:{},penalizedStudentCount:p?1:0});
        const exact=a=>details(a.indexOf(people[1])===1?0:10);
        const call=(seed,opts={})=>redesignPolishEdgeRows({assignment:base,history:[past,past,past],cols:4,rows:3,
            inactive:new Set(past.inactiveSeats),random:createSeededRandom(seed),hasTime:()=>true,
            hardValid:a=>a.indexOf(people[2])===2,baseline:details(),evaluate:exact,...opts});
    `);
    for(const seed of [1,2,3,4,5]){
        const v=h.json(`(()=>{const first=call(${seed}),second=call(${seed});return [first.assignment.map(s=>s?.id||null),
        second.assignment.map(s=>s?.id||null),first.gainFront,first.gainBack,first.attempts,first.changed]})()`);
        assert.deepEqual(v[0],v[1]);assert.equal(v[0][1],'B');assert.equal(v[0][2],'C');assert.equal(v[0][3],null);
        assert.ok(v[2]>=0&&v[3]>=0&&v[2]+v[3]>0);assert.ok(v[4]<=24);assert.ok(v[5]);
    }
    assert.deepEqual(h.json(`[call(1,{evaluate:()=>details(1)}),call(1,{hasTime:()=>false}),call(1,{hardValid:()=>false})].map(r=>r.assignment===base)`),[true,true,true]);
});
test('old untagged 6×7 history, normalized class ID, new arrival and omitted or ambiguous records',()=>{
    const h=harness();
    const result=h.json(`(()=>{
        const record={assignment:Array(42).fill(null)};
        record.assignment[0]={id:'  A1 '};record.assignment[18]={id:'s2'};record.assignment[41]={id:'s3'};
        const duplicate={assignment:record.assignment.slice()};duplicate.assignment[7]={id:'a1'};
        const broken={cols:4,rows:2,assignment:[{id:'failure'}]};
        const singleRow={cols:4,rows:2,inactiveSeats:[0,1,2,3],assignment:Array(8).fill(null)};singleRow.assignment[6]={id:'s2'};
        const m=redesignEdgeExposure([record,duplicate,broken,singleRow]);
        return [['a1','s2','s3','new'].map(id=>m.get(normalizeRosterId(id))||null),redesignEdgeExposure([record],()=>false)];
    })()`);
    const expected=[[2/3,-1/3],[-1/3,-1/3],[-1/3,2/3],null];
    result[0].forEach((pair,i)=>pair?pair.forEach((v,k)=>assert.ok(Math.abs(v-expected[i][k])<1e-8)):assert.equal(expected[i],null));
    assert.equal(result[1],null);
});
test('independently recomputed squared deviations never increase on either edge over 128 seeds',()=>{
    const h=harness();
    const r=h.json(`(()=>{
        const roster=Array.from({length:35},(_,i)=>({id:String(i+1),hasFixed:i===3}));
        const grid=roster.concat(Array(7).fill(null));

        const history=Array.from({length:15},(_,k)=>({cols:6,rows:7,inactiveSeats:[],
            assignment:grid.map((s,i)=>grid[(i+Math.floor(k/4))%grid.length])}));
        const ex=redesignEdgeExposure(history), bands=redesignEdgeBands(6,7,new Set());
        const counts=(a,band)=>a.reduce((x,s,i)=>x+(s&&bands[i]===band?1:0),0);
        const calc=(a,band)=>a.reduce((ss,s,i)=>ss+(s?((ex.get(s.id)||[0,0])[band-1]+Number(bands[i]===band)-counts(a,band)/35)**2:0),0);
        const comparative={studentPenaltyById:{x:3},maxIndividualPenalty:3,totalScore:3};
        let improvements=0, valid=true;const forms=new Set();
        for(let seed=1;seed<=128;seed++){
            const out=redesignPolishEdgeRows({assignment:grid,history,cols:6,rows:7,inactive:new Set(),random:createSeededRandom(seed),
                hasTime:()=>true,hardValid:a=>a[3]===grid[3],baseline:comparative,evaluate:()=>comparative});
            const a=out.assignment, changed=a.reduce((n,s,i)=>n+(s!==grid[i]),0);
            const f=calc(grid,1)-calc(a,1),b=calc(grid,2)-calc(a,2);
            valid&&=Math.abs(f-2*out.gainFront)<1e-7&&Math.abs(b-2*out.gainBack)<1e-7&&f>=-1e-8&&b>=-1e-8;
            valid&&=out.attempts<=24&&changed===(out.changed?2:0)&&a[3]===grid[3]&&a.slice(35).every(x=>x===null);
            if(out.changed){improvements++;forms.add(a.map(s=>s?.id||'').join(','));}
        }
        return {improvements,forms:forms.size,valid};})()`);
    assert.equal(r.valid,true);assert.ok(r.improvements>100);assert.ok(r.forms>5,'near-best lottery varies actual placement');
});
