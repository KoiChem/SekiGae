const {test} = require('node:test');
const assert = require('node:assert/strict');
const {setup} = require('./prototype-harness.cjs');
const redesign = () => setup('', 'redesign');

test('redesign supports all 63 grid shapes; regular and sample keep their original bounds', () => {
    for (const [s, expanded] of [[redesign(),true],[setup(),false],[setup('?sample=1'),false]]) {
        for (let cols = 3; cols <= 11; cols++) for (let rows = 1; rows <= 11; rows++) {
            const ok = cols >= 4 && cols <= (expanded ? 10 : 8) && rows >= (expanded ? 2 : 4) && rows <= 10;
            assert.equal(s.context.validGridDimensions(cols, rows), ok, cols+'x'+rows);
            const entry = {cols, rows, assignment:Array(cols * rows).fill(null)};
            assert.equal(s.context.validateTrialClassData(entry) === null, ok);
            if (!ok) continue;
            s.context.setGridDimensions(cols, rows);
            for (let i = 0; i < cols * rows; i++) {
                const label = String.fromCharCode(97 + i % cols) + (1 + Math.floor(i / cols));
                assert.equal(s.context.getSeatLabel(i), label);
                assert.equal(s.context.getIndexFromLabel(label), i);
            }
        }
        for (const pair of [[4,2.5],[9.5,7],['10',6],[8,NaN]]) assert.equal(s.context.validGridDimensions(...pair),false);
        const range = expanded ? '横4〜10列、縦2〜10行' : '横4〜8列、縦4〜10行';
        assert.equal(s.context.planSeatResize(11,2).message,range+'で設定してください。');
        assert.equal(s.context.validateTrialClassData({cols:10,rows:11}), '座席数は'+range+'である必要があります。');
    }
});

test('new coordinates survive resize and backups, and personal/overall out-of-range rules block shrinking', () => {
    const s = redesign();
    const plan = s.context.planSeatResize(10,10);
    assert.ok(plan.ok);
    assert.deepEqual([...plan.inactiveSeats], [11,65]);
    assert.equal(plan.assignment[12].id,'02');
    s.run('setGridDimensions(10,10);seatAssignment=Array(100).fill(null);inactiveSeats=new Set()');
    assert.deepEqual(s.json("parsePlacementItems('i,j')"), {kind:'col',values:[8,9]});
    assert.deepEqual(s.json("parsePlacementItems('i10,j10')"), {kind:'seat',values:[98,99]});
    for (const token of ['j0','j11','k','k1','i01','ij','10j']) assert.equal(s.context.parsePlacementItems(token), null);
    const rules = s.context.document.getElementById('overall-rules');
    for (const [item, cols, rows] of [['j10',9,10],['i',8,10],['3',10,2],['Ｊ１０',10,9]]) {
        s.run('currentStudents[0].flags="@('+item+')"');
        assert.equal(s.context.planSeatResize(cols,rows).ok,false);
        s.run('currentStudents[0].flags=""');
        rules.value = '@01('+item+')';
        assert.equal(s.context.planSeatResize(cols,rows).ok,false);
        assert.equal(s.context.planSeatResize(10,10).ok,true);
        rules.value = '';
    }
    const old = {assignment:Array(42).fill(null)};
    const wide = {cols:10,rows:10,assignment:Array(100).fill(null),inactiveSeats:[99]};
    const small = {cols:4,rows:2,assignment:Array(8).fill(null)};
    const mixed = {...small, histories:[old,wide], shuffleCandidates:[small]};
    assert.equal(s.context.validateTrialClassData(mixed,true),null);
    assert.ok(s.context.validateTrialClassData({...wide,inactiveSeats:[100]}));
    assert.ok(s.context.validateTrialClassData({...mixed,shuffleCandidates:[{...wide,assignment:old.assignment}]}));
    assert.ok(setup().context.validateTrialClassData(wide));
    s.run('setGridDimensions(9,3)');
    assert.equal(s.context.getPairSeatIndex(8),-1);
    assert.equal(s.context.getIndexFromLabel('j1'),-1);
    assert.equal(s.context.getIndexFromLabel('i4'),-1);
});

test('two/three-row layouts use distinct outer rows for historical and current fairness; normal layouts still use two', () => {
    const s = redesign();
    function score(rows, pastRows, row, pastRow, disabled = []) {
        s.context.fixture = {rows,pastRows,row,pastRow,disabled};
        return s.json(`(() => {
            const {rows,pastRows,row,pastRow,disabled} = fixture;
            setGridDimensions(4,rows);
            currentStudents = [{id:'01',flags:''}];
            inactiveSeats = new Set(disabled);
            histories = [{cols:4,rows:pastRows,assignment:Array(4*pastRows).fill(null),inactiveSeats:disabled}];
            histories[0].assignment[pastRow*4+1] = currentStudents[0];
            const a = Array(TOTAL_SEATS).fill(null);
            invalidateManualSwapEvalCache();
            const ctx = buildManualSwapEvalContext();
            a[row*4+1] = ctx.preparedById.get('01');
            const result = ctx.evaluateAssignment(a);
            return [result.scoreFront,result.scoreBack];
        })()`);
    }
    for (const rows of [2,3]) {
        assert.deepEqual(score(rows,rows,0,0),[1000,0]);
        assert.deepEqual(score(rows,rows,rows-1,rows-1),[0,1000]);
        assert.deepEqual(score(rows,rows,0,rows-1),[0,0]);
        assert.deepEqual(score(rows,4,0,1),[1000,0]);
        assert.deepEqual(score(4,rows,2,rows-1),[0,1000]);
    }
    assert.deepEqual(score(3,3,1,1),[0,0]);
    assert.deepEqual(score(2,2,0,0,[5]),[0,0]);
});
