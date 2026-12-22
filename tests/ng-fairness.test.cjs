const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./prototype-harness.cjs');

test('global NG requires two targets on one line and reports the original line number', () => {
    const s = setup();
    for (const line of ['NG(01,02,03)', 'NG(01)', 'NG(01,)', 'NG(,02)', 'NG(01,  )', 'NG(01,,02)', 'NG(01,02) NG(02,03)']) {
        const text = '\nNG(01,02)\n' + line;
        const result = s.context.validateRosterSaveConstraints(s.run('currentStudents'), text);
        assert.equal(result.ok, false, line);
        assert.equal(result.field, 'overall-rules');
        assert.match(result.html, /3行目/);
        assert.equal(s.context.parseOverallRulesText(text).ngRules.length, 1);
    }
    const result = s.context.validateRosterSaveConstraints(s.run('currentStudents'), 'NG(01,02,03)');
    assert.match(result.html, /NG\(01,02\).*NG\(01,03\).*NG\(02,03\)/);
});

test('a valid NG cannot hide an unknown ID, empty wildcard or self-only pairing', () => {
    const s = setup();
    for (const [line, reason] of [['NG(01,03)', /03.*名簿/], ['NG(9*,02)', /9\*.*0名/],
        ['NG(01,01)', /0組/], ['NG(01,01*)', /0組/]]) {
        const result = s.context.validateRosterSaveConstraints(s.run('currentStudents'), 'NG(01,02)\n' + line);
        assert.equal(result.ok, false, line);
        assert.match(result.html, /2行目/);
        assert.match(result.html, reason);
    }
});

test('aggregate matches are distinct, symmetric, normalized and additive to personal NG', () => {
    const s = setup();
    s.run(`currentStudents=[{id:' A01 ', flags:'NG(b1)'},{id:'A02'},{id:'a03'},{id:'B1'}];
        const rules='ＮＧ（ａ＊，Ａ＊）\\nNG(a02,A01)\\nNG(A01,A*)';
        const map=buildNgPairsMap(currentStudents,rules);`);
    assert.equal(s.run('validateRosterSaveConstraints(currentStudents, rules).ok'), true);
    assert.deepEqual(s.json('Object.fromEntries(Object.entries(map).map(([id,set])=>[id,[...set].sort()]))'),
        {' A01 ':['A02','B1','a03'], A02:[' A01 ','a03'], a03:[' A01 ','A02'], B1:[' A01 ']});
    s.run(`currentStudents[0].flags='NG(a01)'`);
    assert.equal(s.run("validateRosterSaveConstraints(currentStudents,'').ok"), false);
    s.run(`currentStudents[0].flags='NG(a02,a03)'`);
    assert.equal(s.run("validateRosterSaveConstraints(currentStudents,'').field"), 'flags');
});

test('legacy invalid rules block checkerboard, shuffle and non-numbered commit, not number order', async () => {
    const s = setup();
    s.run(`document.getElementById('overall-rules').value='NG(01,9*)';
        let alertText=''; showAlert=t=>alertText=t;hideAlert=()=>alertText='';
        previewAssignment=seatAssignment.slice();`);
    assert.equal(s.context.validateForSort(), true);
    assert.equal(s.context.validatePlacementRulesForAssignment(s.run('seatAssignment')), false);
    s.context.openCheckerboardPatternModalImpl();
    assert.match(s.run('alertText'), /9\*/);
    await s.context.prepareShuffle(false, {skipEdgeGuard:true});
    assert.match(s.run('alertText'), /9\*/);
    assert.equal(s.run('isCalculating'), false);
    s.context.commitSeats();
    assert.match(s.run('alertText'), /9\*/);
    assert.equal(s.run('histories.length'), 0);
    assert.equal(s.storage.size, 0);
});

function score(from, to, {flags='',rules='',pastInactive=[],nowInactive=[],cols=6,rows=7,depth=0,fair=5,manual=false}={}) {
    const s=setup();
    s.context.params={from,to,flags,rules,pastInactive,nowInactive,cols,rows,depth,fair,manual};
    return s.json(`(() => {
        const {from,to,flags,rules,pastInactive,nowInactive,cols,rows,depth,fair,manual}=params;
        currentStudents=[{id:'01',flags}];
        document.getElementById('overall-rules').value=rules;
        fairFB=fair;
        inactiveSeats=new Set(nowInactive);
        histories=Array.from({length:depth+1},()=>({cols,rows,assignment:Array(cols*rows).fill(null),inactiveSeats:pastInactive}));
        histories[depth].assignment[from]={id:'01'};
        const now=Array(TOTAL_SEATS).fill(null);
        const manualCtx=buildManualSwapEvalContext();
        now[to]=manual ? {id:'01',fairnessExemptions:{edge:false}} : manualCtx.preparedById.get('01');
        const d=manualCtx.evaluateAssignment(now);
        return [d.scoreFront,d.scoreBack,d.scoreWindow,d.scoreCorridor];
    })()`);
}

test('both ends use the same two-row bands for current and prior placements, including depth limits', () => {
    for (const [from,to] of [[1,10],[7,4],[7,10]]) {
        assert.deepEqual(score(from,to),[1000,0,0,0]);
        assert.deepEqual(score(41-from,41-to),[0,1000,0,0]);
    }
    assert.deepEqual(score(7,4,{fair:0}),[0,0,0,0]);
    assert.deepEqual(score(7,4,{fair:1,depth:1}),[0,0,0,0]);
    assert.deepEqual(score(7,4,{fair:2,depth:1}),[950,0,0,0]);
    assert.deepEqual(score(13,4),[0,0,0,0]);
    assert.deepEqual(score(7,16),[0,0,0,0]);
});

test('each layout uses its own dimensions and inactive end seats; one short column can span both bands', () => {
    assert.deepEqual(score(9,16,{cols:4,rows:4,pastInactive:[1],nowInactive:[4]}),[1000,0,0,0]);
    assert.deepEqual(score(9,16,{cols:4,rows:4,pastInactive:[1,9],nowInactive:[4]}),[0,0,0,0]);
    assert.deepEqual(score(13,16,{pastInactive:[1,7,19,25,31,37],nowInactive:[4,10,22,28,34,40]}),[1000,1000,0,0]);
    assert.deepEqual(score(13,4,{pastInactive:[7]}),[0,0,0,0]);
});

test('global and individual placements exempt the same window/corridor score, even in stale saved previews', () => {
    assert.deepEqual(score(12,24),[0,0,0,300]);
    assert.deepEqual(score(17,29),[0,0,900,0]);
    for (const [from,to,col] of [[12,24,'a'],[17,29,'f']]) {
        for (const item of ['5',col,col+'5']) {
            assert.deepEqual(score(from,to,{flags:'@('+item+')'}),[0,0,0,0]);
            for (const manual of [false,true]) assert.deepEqual(score(from,to,{rules:'@01('+item+')',manual}),[0,0,0,0]);
        }
    }
});

test('adding a mandatory NG to an existing candidate blocks stale approval, not a previously accepted manual exception', () => {
    const s = setup();
    s.run(`previewAssignment=Array(42).fill(null);previewAssignment[0]=currentStudents[0];previewAssignment[1]=currentStudents[1];
        pendingHistoryShuffleMeta={seed:42};recordShuffleCandidate();
        const field=document.getElementById('overall-rules');field.value='NG(01,02)';`);
    assert.match(s.context.getAssignmentIntegrityError(), /必須ルール/);
    s.context.commitSeats();
    assert.equal(s.run('histories.length'),0);
    s.run(`pendingHistoryShuffleMeta={seed:43, manuallyModified:true};recordShuffleCandidate();`);
    assert.equal(s.context.getAssignmentIntegrityError(),'');
    s.run(`currentStudents[0].name='架空改名'`);
    assert.equal(s.context.getAssignmentIntegrityError(),'');
});

test('history compares normalized roster IDs without reviving removed or inactive partners', () => {
    const s = setup();
    s.run(`const histAssignment=Array(42).fill(null);
        histAssignment[6]={id:' q01 '}; histAssignment[7]={id:'Q02'}; histAssignment[8]={id:'OLD'};
        const past=buildPastConstraintMaps([{id:'Q01'},{id:'q02'}],[{assignment:histAssignment,inactiveSeats:[7]}]);`);
    assert.deepEqual(s.json('past.pastFront.Q01'),[0]);
    assert.deepEqual(s.json('past.pastFront.q02'),[]);
    assert.deepEqual(s.json('past.pastPairsMap.Q01'),[]);
});
