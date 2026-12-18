const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createAnalyzer } = require('../redesign-print-contrast.js');

const white = '#FFFFFF';
const tints = { '男': '#FCEEEF', '女': '#ECF4F4' };
const style = (student, cfg, printing) => {
    assert.equal(printing, true);
    if (!cfg.isGbActive || !cfg.gbFill || !tints[student.gender]) return null;
    return { backgroundColor: tints[student.gender] };
};
const field = (key, colorNum, print = true) => ({ key, colorNum, print });
function config() {
    return {
        currentData: [{id: '01', name: '見本', gender: '男'}],
        seatLayoutFields: [field('id', 2), field('name', 1)],
        colors: {c1: '#1F2937', c2: '#4B5563', c3: '#F7B32B', c4: white},
        isGbActive: false, gbFill: false
    };
}

test('standard dark text on paper passes; yellow and white are correctly measured', () => {
    const analyzer = createAnalyzer();
    const cfg = config();
    assert.deepEqual(analyzer.analyze(cfg, new Set(), style), {pairCount: 2, issues: []});
    cfg.colors.c1 = white;
    cfg.colors.c2 = '#F7B32B';
    const report = analyzer.analyze(cfg, new Set(), style);
    assert.equal(report.pairCount, 2);
    const name = report.issues.find(row => row.key === 'name');
    assert.equal(name.ratio, 1);
    assert.equal(name.color, white);
    assert.equal(name.background, white);
    assert.ok(Math.abs(report.issues.find(row => row.key === 'id').ratio - 1.84) < .01);
});

test('use raw 4.5:1 without rounding up and use the rendered fill rather than its border', () => {
    const cfg = config();
    cfg.colors.c1 = '#777777'; // About 4.478 on white: still below 4.5.
    const analyzer = createAnalyzer();
    assert.equal(analyzer.analyze(cfg, new Set(), style).issues.length, 1);
    cfg.colors.c1 = '#767676'; // About 4.542 on white, but below threshold on the pale boy fill.
    assert.equal(analyzer.analyze(cfg, new Set(), style).issues.length, 0);
    cfg.isGbActive = true;
    assert.equal(analyzer.analyze(cfg, new Set(), style).issues.length, 0);
    cfg.gbFill = true;
    const report = analyzer.analyze(cfg, new Set(), style);
    assert.equal(report.issues.length, 1);
    assert.equal(report.issues[0].background, tints['男']);
});

test('only nonempty enabled text in occupied active seats contributes to actual pairs', () => {
    const cfg = config();
    Object.assign(cfg, {isGbActive: true, gbFill: true});
    cfg.seatLayoutFields = [field('id', 1), field('attr1', 3), field('kana', 4, false)];
    cfg.currentData = [null, {id:0, attr1:'', kana:'a', gender:'男'},
        {id:'', attr1:'部', gender:'女'}, {id:'', attr1:'　', gender:''},
        {id:'', attr1:'出さない', gender:'男'}];
    const report = createAnalyzer().analyze(cfg, new Set([4]), style);
    assert.equal(report.pairCount, 2);
    assert.deepEqual(report.issues.map(({key,background})=>[key,background]), [['attr1',tints['女']]]);
});

test('aliases share one color pair; every affected field can still be identified', () => {
    const cfg = config();
    cfg.colors.c1 = white;
    cfg.colors.c2 = '#ffffff';
    cfg.currentData = Array.from({length:100},(_,i)=>({id:i, name:'例', gender:'男'}));
    const report = createAnalyzer().analyze(cfg, new Set(), style);
    assert.equal(report.pairCount, 1);
    assert.deepEqual(report.issues.map(x=>x.key).sort(), ['id','name']);
});

test('100 occupied seats need at most 15 distinct comparisons, with no per-seat style lookup', () => {
    const cfg = config();
    cfg.seatLayoutFields = ['id','name','kana','attr1','attr2'].map((key,i)=>field(key,i+1));
    cfg.colors.c5 = '#777777';
    Object.assign(cfg,{isGbActive:true, gbFill:true});
    cfg.currentData = Array.from({length:100},(_,i)=>({id:i, name:'例', kana:'れい',
        attr1:'部', attr2:'係', gender:['男','女',''][i%3]}));
    let reads = 0;
    const report = createAnalyzer().analyze(cfg,new Set(),(...args)=>{reads++;return style(...args);});
    assert.equal(report.pairCount, 15);
    assert.equal(reads, 3);
});

test('cache follows ink, families of visible fields and inactive seats even if their objects mutate', () => {
    const cfg = config();
    cfg.colors.c1 = white;
    const inactive = new Set();
    const analyzer = createAnalyzer();
    const first = analyzer.analyze(cfg, inactive, style);
    cfg.currentData[0].name = '別の架空例';
    assert.equal(analyzer.analyze(cfg, inactive, style), first);
    inactive.add(0);
    assert.deepEqual(analyzer.analyze(cfg, inactive, style), {pairCount:0, issues:[]});
    inactive.delete(0);
    cfg.currentData[0].name = '';
    assert.deepEqual(analyzer.analyze(cfg, inactive, style), {pairCount:1, issues:[]});
    cfg.currentData[0].name = '復帰';
    cfg.seatLayoutFields[1].print = false;
    assert.deepEqual(analyzer.analyze(cfg, inactive, style), {pairCount:1, issues:[]});
    cfg.seatLayoutFields[1].print = true;
    cfg.colors.c1='#1F2937';
    const last = analyzer.analyze(cfg, inactive, style);
    assert.deepEqual(last, {pairCount:2, issues:[]});
    analyzer.reset();
    assert.notEqual(analyzer.analyze(cfg, inactive, style), last);
});

test('helper does not mutate inputs and exports the same API to a plain browser script', () => {
    const context = vm.createContext({});
    vm.runInContext(fs.readFileSync(require.resolve('../redesign-print-contrast.js'),'utf8'), context);
    const cfg = config();
    const before = JSON.stringify(cfg);
    const report = context.SekiPrintContrast.createAnalyzer().analyze(cfg,new Set(),style);
    assert.equal(report.pairCount, 2);
    assert.equal(JSON.stringify(cfg),before);
});
