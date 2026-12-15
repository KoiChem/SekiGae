const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {setup}=require('./prototype-harness.cjs');

const make=(script)=>{
    const s=setup();
    s.context.performance=performance;

    s.run('var legacyDetailed=analyzeSoftConstraintsWithContext;',s.context);
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../redesign-shuffle-score.js'),'utf8'),s.context);
    s.run(`
        const configure=(options={})=>{
            const {cols=6,rows=7,n=32,holes=[36,41],depth=5,seed=742,checker=false,restrictions=false}=options;
            setGridDimensions(cols,rows);
            currentExceptions=new Set(options.exceptions||[]);
            checkerboardOffset=options.offset||0;
            inactiveSeats=new Set(holes);
            let people=Array.from({length:n},(_,i)=>({id:'S'+i,name:'架空'+i,gender:i%2?'女':'男',flags:''}));
            if(restrictions){
                people[0].flags='@(a1)';
                people[1].flags='@(1,2) NG(S2)';
                people[3].flags='@(4,5)';
                people[4].flags='@(a,b)';
            }
            currentStudents=people;
            const rnd=createSeededRandom(seed),active=collectActiveSeats();
            histories=Array.from({length:depth},(_,i)=>{
                const changed=i%3===2 && cols>4,oldCols=changed?cols-1:cols;
                const prevHoles=changed?[]:holes;
                const board=Array(oldCols*rows).fill(null);
                const allowedPast=Array.from({length:board.length},(_,i)=>i).filter(i=>!prevHoles.includes(i));
                const shuffled=shuffleArray(allowedPast,rnd);
                for(let j=0;j<Math.min(shuffled.length,n);j++)board[shuffled[j]]={id:people[j].id};
                return {cols:oldCols,rows,assignment:board,inactiveSeats:prevHoles,edgeMin:i%2===0?EDGE_WINDOW:EDGE_CORRIDOR,edgeMax:EDGE_WINDOW};
            });
            const rulesText=restrictions?'NG(S5,S6)\\nNG(S7,S8)':'';
            document.getElementById('overall-rules').value=rulesText;
            assignPlacementRulesToStudents(people, parseOverallRulesText(rulesText,people));
            const ec=buildShuffleExecutionContext(people, checker, {searchEndDeadline:Infinity,totalEndDeadline:Infinity},createShuffleRandomStreams(seed));
            const sc=buildRedesignShuffleScoreContext(people,checker,ec);
            return {ec,sc,people,active,rnd};
        };
        const signature=d=>[
            d.totalScore,d.maxIndividualPenalty,d.penalizedStudentCount,d.scoreFront,d.scoreBack,d.scoreWindow,d.scoreCorridor,d.scorePair,d.scoreSeat,
            currentStudents.map(s=>d.studentPenaltyById[s.id]||0)
        ];
    `);
    return s;
};

test('numerical and exact score and validators agree on dynamic fixtures',async()=>{
    const s=make();
    const r=await s.run(`(async()=>{
        let checked=0,legal=0;
        for(let seed=0;seed<20;seed++){
            const options={seed,n:seed%4===0?75:30,cols:seed%4===0?8:6,rows:seed%4===0?10:7,holes:seed%4===0?[32,44]:[36,41],
                depth:seed%15+1,checker:seed%3===0,restrictions:seed%2===0,exceptions:seed%3===0?[12,13]:[]};
            const {ec,sc,people,active,rnd}=configure(options);
            const {assignment}=await buildInitialByBacktracking(0,ec.backtrackingContext);
            for(let j=0;j<80;j++){
                let a=assignment.slice(),[x,y]=chooseTwoDistinctItems(active,rnd);
                if(j%8===0)a[x]=a[y];
                else if(j%8===1){const src=a.findIndex(Boolean);a[options.holes[0]]=a[src];a[src]=null}
                else if(j%8===2)a[x]={id:'ABSENT'};
                else if(j%8===3)a=a.slice(0,-1);
                else [a[x],a[y]]=[a[y],a[x]];
                const hard=ec.swapValidators.isAssignmentHardValid(a),fast=sc.isAssignmentHardValid(a);
                if(hard!==fast)throw Error('hard parity seed='+seed+' run='+j);
                checked++;
                if(!hard)continue;
                legal++;
                const ref=legacyDetailed(a,buildScoreContext(getGridBoundaries(),buildPastConstraintMaps(people,histories)));
                if(JSON.stringify(signature(ref))!==JSON.stringify(signature(sc.evaluateAssignment(a))))throw Error('score parity seed='+seed+' run='+j);
                if(JSON.stringify(ref)!==JSON.stringify(sc.evaluateDetailed(a)))throw Error('detailed parity');
            }
        }
        return {checked,legal};
    })()`);
    assert.equal(r.checked,1600);
    assert.ok(r.legal>100 && r.legal<r.checked);
});

test('each physical desk contributes once even for colliding underscore IDs',()=>{
    const s=make();
    assert.deepEqual(s.json(`(()=>{
        setGridDimensions(4,4); inactiveSeats=new Set();
        const people=currentStudents=['A','B_C','A_B','C'].map(id=>({id,name:id,flags:''}));
        const a=Array(16).fill(null);people.forEach((o,i)=>a[i]=o);
        histories=[{cols:4,rows:4,assignment:a.slice(),inactiveSeats:[]}];
        document.getElementById('overall-rules').value='';
        const ec=buildShuffleExecutionContext(people,false,{searchEndDeadline:Infinity,totalEndDeadline:Infinity},createShuffleRandomStreams(3));
        const sc=buildRedesignShuffleScoreContext(people,false,ec),d=sc.evaluateDetailed(a),f=sc.evaluateAssignment(a);
        return [legacyDetailed(a,buildScoreContext(getGridBoundaries(),buildPastConstraintMaps(people,histories))).scorePair,d.scorePair,d.pastPairStrs.length,people.map(s=>d.studentPenaltyBreakdownById[s.id].pair),signature(f).join('|')===signature(d).join('|')];
    })()`),[200,400,2,[100,100,100,100],true]);
});

test('certificate equals exact optimum on an exhaustive small-board fixture grid, including vacancies',async()=>{
    const s=make();
    const r=await s.run(`(async()=>{
        let exacts=0,nonzeros=0,valid=0,enumerated=0;
        for(let seed=0;seed<24;seed++){
            const n=seed%2===0?5:6;
            const {people,active}=configure({seed,n,cols:4,rows:4,holes:[3,7,8,9,10,11,12,13,14,15],depth:1+seed%4});
            if(seed%3===0)people[2].flags='@(1)';
            document.getElementById('overall-rules').value=seed%2===0?'NG(S0,S1)':'';
            const ec=buildShuffleExecutionContext(people,false,{searchEndDeadline:Infinity,totalEndDeadline:Infinity},createShuffleRandomStreams(seed));
            const sc=buildRedesignShuffleScoreContext(people,false,ec);
            const a=Array(16).fill(null),used=new Set();
            let best;
            function dfs(i){
                if(i===people.length){
                    enumerated++;
                    if(!ec.swapValidators.isAssignmentHardValid(a))return;
                    const d=ec.evaluateAssignment(a);valid++;
                    if(!best||compareSoftConstraintEvaluations(d,best)<0)best=d;
                    return;
                }
                for(const x of active)if(!used.has(x)){
                    used.add(x);a[x]=people[i];dfs(i+1);a[x]=null;used.delete(x);
                }
            }
            dfs(0);
            const res=await sc.seekCertified({random:createSeededRandom(seed),hasTime:()=>true});
            if(res){
                if(!ec.swapValidators.isAssignmentHardValid(res.assignment)||compareSoftConstraintEvaluations(res.details,best)!==0)throw Error('wrong certificate seed='+seed);
                if(res.details.totalScore>0)nonzeros++;
                exacts++;
            }
        }
        return {exacts,nonzeros,valid,enumerated};
    })()`);
    assert.ok(r.exacts>=6);
    assert.ok(r.nonzeros>=2);
    assert.ok(r.valid>0);
    assert.equal(r.enumerated,24*720);
});

test('certificate misses and cancellation never return an uncertified alternative',async()=>{
    const s=make();
    const r=await s.run(`(async()=>{
        const options={n:2,cols:4,rows:4,holes:[2,3,4,5,6,7,8,9,10,11,12,13,14,15],depth:2,seed:0};
        const {sc}=configure(options);
        let yielded=0, randomCalls=0;
        const random=()=>{randomCalls++;return .5};
        const fail=await sc.seekCertified({random,hasTime:()=>true,maxTries:3,pause:async()=>{yielded++}});
        const cancelled=await sc.seekCertified({random,hasTime:()=>false});
        const noTries=await sc.seekCertified({random,hasTime:()=>true,maxTries:0});
        return [fail,cancelled,noTries,yielded,randomCalls];
    })()`);
    assert.equal(r[0],null);
    assert.equal(r[1],null);
    assert.equal(r[2],null);
    assert.ok(r[3]>0 && r[4]>0);
});

test('fractional settings use detailed scoring and a pause can interrupt preparation',async()=>{
    const s=make();
    const r=await s.run(`(async()=>{
        const {people,ec,sc}=configure({n:4,depth:1,seed:6});
        const {assignment}=await buildInitialByBacktracking(0,ec.backtrackingContext);
        let running=true;
        let randCalls=0;
        const cancelled=await sc.seekCertified({random:()=>{randCalls++;return 0.5},hasTime:()=>running,pause:async()=>{running=false}});
        softPairBase=3.5;
        const exact=buildRedesignShuffleScoreContext(people,false,ec);
        const s=exact.evaluateAssignment(assignment);
        const details=exact.evaluateDetailed(assignment);
        const fractional=await exact.seekCertified({random:createSeededRandom(20)});
        return [cancelled,randCalls,fractional,JSON.stringify(s)===JSON.stringify(details)];
    })()`);
    assert.deepEqual(Array.from(r),[null,0,null,true]);
});
