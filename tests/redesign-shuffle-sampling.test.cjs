const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { setup } = require('./prototype-harness.cjs');

function configure({ cols = 4, rows = 4, active = [0, 1, 2, 3, 4, 5], n = active.length,
    flags = [], rules = '', checkerboard = false, genders = [], exceptions = [] } = {}) {
    const app = setup();
    app.context.performance = performance;
    app.context.samplingFixture = { cols, rows, active, n, flags, rules, checkerboard, genders, exceptions };
    app.context.samplingFixtureAssert = assert;
    const sampling = path.join(__dirname, '../redesign-shuffle-sampling.js');
    if (fs.existsSync(sampling)) app.run(fs.readFileSync(sampling, 'utf8'));
    app.run(`
        yieldToBrowser = async () => {};
        showProgressModal = () => {};
        const { cols, rows, active, n, flags, rules, checkerboard, genders, exceptions } = samplingFixture;
        setGridDimensions(cols, rows);
        currentStudents = Array.from({ length: n }, (_, i) => ({
            id: String(i + 1).padStart(2, '0'), name: '架空' + i, flags: flags[i] || '', gender: genders[i] || ''
        }));
        inactiveSeats = new Set(Array.from({ length: TOTAL_SEATS }, (_, i) => i).filter(i => !active.includes(i)));
        histories = [];
        checkerboardOffset = 0;
        currentExceptions = new Set(exceptions);
        document.getElementById('overall-rules').value = rules;
        assignPlacementRulesToStudents(currentStudents, parseOverallRulesText(rules));
        const timeline = { totalStartTime: 0, searchEndDeadline: Infinity, totalEndDeadline: Infinity };
        const ctx = buildShuffleExecutionContext(currentStudents, checkerboard, timeline, createShuffleRandomStreams(0));
        const pack = a => a.map(x => x?.id || null);
        const bounded = seed => redesignTryUnbiasedInitial(ctx.backtrackingContext, ctx.swapValidators.isAssignmentHardValid, seed);
        const feasible = a => ctx.swapValidators.isAssignmentHardValid(a);
        function enumerateValid() {
            const a = Array(TOTAL_SEATS).fill(null), possibilities = [];
            function place(k) {
                if (k === currentStudents.length) {
                    if (feasible(a)) possibilities.push(pack(a)); return;
                }
                for (const seat of active) {
                    if (a[seat]) continue;
                    a[seat] = currentStudents[k]; place(k + 1); a[seat] = null;
                }
            }
            place(0); return possibilities;
        }
    `);
    return app;
}

test('intersecting placement rules sample in proportion to the number of complete legal arrangements', async () => {
    const s = configure({ flags: ['@(a1,a2)', '@(1)', '@(1)', '@(1)'] });
    assert.equal(s.run('typeof redesignTryUnbiasedInitial'), 'function');
    const valid = s.json('enumerateValid()');
    assert.equal(valid.length, 60);
    assert.equal(valid.filter(a => a[0] === '01').length, 12);
    const expected = new Set(valid.map(a => JSON.stringify(a)));
    const result = await s.run(`(async () => {
        const seen = new Set(); let count = 0;
        for (let seed = 0; seed < 6000; seed++) {
            const draw = await bounded(seed);
            samplingFixtureAssert.equal(draw.reason, 'found');
            samplingFixtureAssert(feasible(draw.assignment));
            if (draw.assignment[0]?.id === '01') count++;
            seen.add(JSON.stringify(pack(draw.assignment)));
        }
        return { count, seen: [...seen] };
    })()`);
    assert.equal(result.seen.length, valid.length);
    for (const candidate of result.seen) assert(expected.has(candidate));
    assert.ok(Math.abs(result.count / 6000 - 12 / 60) < 0.02, 'not the DFS 50/50 split');
});

test('two NG pairs stay mandatory; the algorithm favors their more numerous legal arrangements', async () => {
    const s = configure({ rules: 'NG(01,02)\nNG(02,03)' });
    assert.equal(s.run('typeof redesignTryUnbiasedInitial'), 'function');
    const valid = s.json('enumerateValid()');
    assert.equal(valid.length, 108);
    assert.equal(valid.filter(a => a[3] === '02').length, 72);
    const result = await s.run(`(async () => {
        let count = 0, found = 0;
        for (let seed = 0; seed < 6000; seed++) {
            const draw = await bounded(seed);
            if (draw.reason !== 'found') continue;
            samplingFixtureAssert(feasible(draw.assignment));
            if (draw.assignment[3]?.id === '02') count++;
            found++;
        }
        return { count, found };
    })()`);
    assert.equal(result.found, 6000);
    assert.ok(Math.abs(result.count / result.found - 72 / 108) < 0.025, 'not the DFS 46% share');
});

test('fixed seats and checkerboard exceptions persist with an active vacancy and deterministic seed', async () => {
    const s = configure({ n: 5, checkerboard: true, genders: ['男','女','男','女','男'],
        flags: ['@(a1)'], exceptions: [1] });
    assert.equal(s.run('typeof redesignTryUnbiasedInitial'), 'function');
    const result = await s.run(`(async () => {
        const first = await bounded(4294967295), repeat = await bounded(4294967295);
        samplingFixtureAssert(feasible(first.assignment));
        return { first: pack(first.assignment), repeat: pack(repeat.assignment), reason: first.reason };
    })()`);
    assert.equal(result.reason, 'found');
    assert.deepEqual(result.first, result.repeat);
    assert.equal(result.first[0], '01');
    assert.ok(result.first.slice(6).every(item => item === null));
    assert.equal(result.first.slice(0, 6).filter(item => item === null).length, 1);
    assert.ok([null, '03', '05'].includes(result.first[1]));
});

test('a dense but feasible set may exhaust sampling and remains solvable by the fallback', async () => {
    const active = Array.from({ length: 42 }, (_, i) => i).filter(i => i !== 36 && i !== 41);
    const s = configure({ cols: 6, rows: 7, active, rules: 'NG(0*,0*)' });
    assert.equal(s.run('typeof redesignTryUnbiasedInitial'), 'function');
    assert.equal(s.run('typeof redesignBuildInitialByBacktracking'), 'function');
    const result = await s.run(`(async () => {
        const draw = await bounded(895);
        ctx.backtrackingContext.random = createShuffleRandomStreams(895).initial;
        const fallback = await redesignBuildInitialByBacktracking(0, ctx.backtrackingContext);
        return { draw: draw.reason, attempted: draw.attempted, stop: fallback.stopReason, valid: feasible(fallback.assignment) };
    })()`);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), { draw: 'budget', attempted: 128, stop: null, valid: true });
});

test('deadline and cancellation are reported without validating another proposal', async () => {
    const s = configure();
    assert.equal(s.run('typeof redesignTryUnbiasedInitial'), 'function');
    const result = await s.run(`(async () => {
        const veto = () => { throw Error('must not validate'); };
        timeline.searchEndDeadline = -1;
        const expired = await redesignTryUnbiasedInitial(ctx.backtrackingContext, veto, 0);
        isShuffleCancelled = true;
        const stopped = await redesignTryUnbiasedInitial(ctx.backtrackingContext, veto, 0);
        const fallback = await redesignBuildInitialByBacktracking(0, ctx.backtrackingContext);
        return [expired.reason, expired.attempted, stopped.reason, stopped.attempted, fallback.stopReason];
    })()`);
    assert.deepEqual(Array.from(result), ['time', 0, 'cancelled', 0, 'cancelled']);
});

test('overlapping row groups prune when their remaining shared capacity is too small', async () => {
    const active = Array.from({ length: 42 }, (_, i) => i).filter(i => i !== 36 && i !== 41);
    const flags = [...Array(8).fill('@(1,2)'), ...Array(8).fill('@(2,3)')];
    const s = configure({ cols: 6, rows: 7, active, flags });
    assert.equal(s.run('typeof redesignBuildInitialByBacktracking'), 'function');
    const result = await s.run(`(async () => {
        let calls = 0; const base = ctx.backtrackingContext.canPlaceAt;
        ctx.backtrackingContext.canPlaceAt = (...args) => { calls++; return base(...args); };
        ctx.backtrackingContext.random = createShuffleRandomStreams(1064511240).initial;
        const found = await redesignBuildInitialByBacktracking(0, ctx.backtrackingContext);
        return { calls, stop: found.stopReason, valid: feasible(found.assignment), score: ctx.evaluateAssignment(found.assignment).totalScore };
    })()`);
    assert.equal(result.stop, null);
    assert.equal(result.valid, true);
    assert.equal(result.score, 0);
    assert.ok(result.calls < 50000, 'not the 26 million legality checks of the unpruned baseline');
});

test('nested seat domains are conditioned on only known occupied seats', async () => {
    const s = configure({ active: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], n: 5,
        flags: ['@(a1)', '@(b1,c1)', '@(1)', '@(1)', '@(1,2)'] });
    const optimal = s.json('enumerateValid()');
    assert.equal(optimal.length, 16);
    const result = await s.run(`(async () => {
        const histogram = {};
        for (let seed = 0; seed < 3200; seed++) {
            const draw = await bounded(seed);
            samplingFixtureAssert.equal(draw.attempted, 1, 'known full sub-groups do not require retries');
            samplingFixtureAssert.equal(draw.reason, 'found');
            const key = JSON.stringify(pack(draw.assignment));
            histogram[key] = (histogram[key] || 0) + 1;
        }
        return histogram;
    })()`);
    assert.equal(Object.keys(result).length, 16);
    for (const candidate of optimal) assert.ok(Math.abs(result[JSON.stringify(candidate)] / 3200 - 1 / 16) < 0.02);
});

test('draw-first follows the effective switch for every history category and physical edge', () => {
    const s = configure();
    assert.equal(s.run('typeof redesignHasActiveHistoryScoring'), 'function');
    const results = s.json(`(()=>{
        const opts={fairFB:5,fairPair:5,fairWin:5,fairCor:5,fairSeat:15,fairSeatNear:5,
            softFrontBase:0,softBackBase:0,softPairBase:0,softWindowBase:0,softCorridorBase:0,softSeatBase:0};
        const active=(patch,w=true,c=true)=>redesignHasActiveHistoryScoring({...opts,...patch},w,c);
        return [active({}), ...['Front','Back','Pair','Seat','Window','Corridor'].map(k=>active({['soft'+k+'Base']:1})),
            active({softFrontBase:1,fairFB:0}),active({softPairBase:1,fairPair:0}),
            active({softWindowBase:10},false,true),active({softCorridorBase:10},true,false)];
    })()`);
    assert.deepEqual(results,[false,true,true,true,true,true,true,false,false,false,false]);
});
