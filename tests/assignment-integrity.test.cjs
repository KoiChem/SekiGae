const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./prototype-harness.cjs');

function board() {
    const s = setup();
    s.run(`
        setGridDimensions(4,4);
        currentStudents = Array.from({length:16}, (_,i) => ({id:'S' + (i+1),name:'架空' + (i+1)}));
        seatAssignment = [...currentStudents];
        previewAssignment = [...seatAssignment];
        inactiveSeats.clear();
        let message = '';
        showAlert = text => { message = text; };
        hideAlert = () => { message = ''; };
    `);
    return s;
}

test('full board: clicking an occupied seat never unassigns a student in preview or after commit', () => {
    const s = board();
    s.context.handleSeatClick(0);
    assert.equal(s.run('previewAssignment.filter(Boolean).length'), 16);
    assert.equal(s.run('inactiveSeats.size'), 0);
    assert.equal(s.run('manualMoveSourceIdx'), null);
    s.context.commitSeats();
    const before = s.json('[seatAssignment,histories,[...inactiveSeats]]');
    s.context.handleSeatClick(0);
    assert.deepEqual(s.json('[seatAssignment,histories,[...inactiveSeats]]'), before);
});

test('an empty seat on a populated board requires explicit layout editing; blank setup stays direct', () => {
    const s = board();
    s.run('currentStudents.pop(); previewAssignment[15]=null; seatAssignment[15]=null');
    s.context.handleSeatClick(15);
    assert.equal(s.run('inactiveSeats.size'), 0);
    s.run('previewAssignment=null; seatAssignment.fill(null)');
    s.context.handleSeatClick(15);
    assert.equal(s.run('inactiveSeats.has(15)'), true);
    s.context.handleSeatClick(15);
    assert.equal(s.run('inactiveSeats.size'), 0);
});

for (const [label, mutation, reason] of [
    ['missing student', 'previewAssignment[1]=null', /未配置.*1名/],
    ['duplicate normalized ID', 'previewAssignment[1]={id:" s1 "}', /重複/],
    ['foreign historical ID', 'previewAssignment[1]={id:"former"}', /名簿にない/],
    ['occupied inactive seat', 'inactiveSeats.add(0)', /無効|使わない/],
    ['bad seat count', 'previewAssignment.pop()', /座席数/],
    ['duplicate roster ID', 'currentStudents[1]={id:" s1 "}', /重複/],
    ['empty roster', 'currentStudents=[];previewAssignment.fill(null)', /名簿/]
]) test(`confirmation and print validator reject ${label} without altering history, candidate or preview`, () => {
    const s = board();
    s.run('pendingHistoryShuffleMeta={seed:42}; recordShuffleCandidate(); histories=[{assignment:[...seatAssignment]}];');
    s.run(mutation);
    const expr = '[previewAssignment,seatAssignment,histories,shuffleCandidates,[...inactiveSeats],currentStudents]';
    const before = s.json(expr);
    s.context.commitSeats();
    assert.deepEqual(s.json(expr), before);
    assert.equal(s.storage.size, 0);
    assert.match(s.run('message'), reason);
    assert.equal(s.context.getAssignmentIntegrityError(), s.run('message'));
});

test('spare active seats and deliberate teacher overrides are not placement errors', () => {
    const s = board();
    s.run('currentStudents.pop(); previewAssignment[15]=null; currentStudents[0].flags="@(b1)"; previewAssignment[0]={id:" s1 "}');
    assert.equal(s.context.getAssignmentIntegrityError(), '');
    s.context.commitSeats();
    assert.equal(s.run('histories[0].assignment.filter(Boolean).length'), 15);
    assert.equal(s.context.getAssignmentIntegrityError(), '');
});

test('roster remap preserves number-order provenance without enforcing placement rules', () => {
    const s = board();
    s.run(`
        sortPreview = previewAssignment;
        syncConstraintsBaselineFromPersisted = clearRosterUndoHistory = setRosterDeleteMode = () => {};
        document.getElementById('overall-rules').value = 'NG(S1,S2)';
        finishRosterCommitFromTable(currentStudents.map(student=>({...student})));
    `);
    s.context.commitSeats();
    assert.equal(s.run('histories.length'), 1);
    assert.equal(s.run('histories[0].numberOrder'), true);
    assert.equal(s.run('histories[0].assignment[0].id'), 'S1');
});

test('a disabled seat cannot receive a swap; old hidden occupants can be reactivated without duplication', () => {
    const s = board();
    s.run('inactiveSeats.add(0)');
    s.context.applyPreviewSwap(0,1);
    assert.equal(s.run('previewAssignment[0].id'), 'S1');
    s.run('document.body.classList.contains = name => name === "editing-inactive-seats"');
    s.context.handleSeatClick(0);
    assert.equal(s.context.getAssignmentIntegrityError(), '');
    assert.equal(s.run('previewAssignment[0].id'), 'S1');
    assert.equal(s.run('inactiveSeats.size'), 0);
});
