const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {setup} = require('./prototype-harness.cjs');

const redesign = () => {
    const s = setup();
    s.run(fs.readFileSync(path.join(__dirname, '..', 'redesign-excel.js'), 'utf8'));
    return s.context;
};

test('redesign: copying and pasting 40 pupils on 6×7 retains both rear corners', () => {
    const app = redesign();
    const people = Array.from({length:40}, (_,i) => ({id:'K' + String(i+1).padStart(2,'0')}));
    const seats = [...people.slice(0,36), null, ...people.slice(36), null];
    const tsv = app.buildSeatLastTwoDigitsGridTsv(seats, new Set([36,41]));
    assert.equal(tsv.split('\n')[0], '\t37\t38\t39\t40\t');
    const {grid, rows, cols} = app.parseExcelSeatTsv(tsv.replaceAll('\n','\r\n') + '\r\n');
    const check = app.validateExcelImportStep1(grid, rows, cols, people);
    assert.equal(check.ok, true);
    assert.equal(check.emptyInTable, 2);
    const placed = app.buildAssignmentFromExcelImport({rows, cols, resolved:check.resolved, startR:0, startC:0});
    assert.deepEqual(Array.from(placed.inactiveSeats), [36,41]);
    assert.deepEqual(Array.from(placed.assignment), seats);
});

test('redesign: trim common padding only; keep partial grid anchored above and to the right', () => {
    const app = redesign();
    const people = ['01','02','03','04'].map(id=>({id}));
    const {grid, rows, cols} = app.parseExcelSeatTsv('\n\t\t04\t\t\n\t01\t02\t03\t\n\t\t\t\t\n');
    assert.deepEqual([rows,cols], [2,3]);
    assert.equal(app.isValidExcelImportAnchor(5,3,rows,cols), true);
    assert.equal(app.isValidExcelImportAnchor(5,4,rows,cols), false);
    const check = app.validateExcelImportStep1(grid,rows,cols,people);
    assert.equal(check.ok,true);
    const placed = app.buildAssignmentFromExcelImport({rows,cols,resolved:check.resolved,startR:5,startC:3});
    assert.deepEqual(Array.from(placed.assignment.slice(33), s=>s?.id || ''), ['01','02','03','','','','','04','']);
});

test('redesign: existing space, ragged, quoted, common padding and ID validation stay intact', () => {
    const base = setup().context;
    const app = redesign();
    const people = [{id:'P01'},{id:'P02'}];
    for (const text of ['', '  ', '\t\n\t', '01  02', '01\t02\n03', '"01"\t02\n\t03',
        '01\t\t02', '\t01\t\n\t02\t', 'NNN\t02', '01\t01', 'P01\t01', '02']) {
        const a = app.parseExcelSeatTsv(text);
        const b = base.parseExcelSeatTsv(text);
        assert.equal(JSON.stringify(a), JSON.stringify(b), text);
        assert.equal(JSON.stringify(app.validateExcelImportStep1(a.grid, a.rows, a.cols, people)),
            JSON.stringify(base.validateExcelImportStep1(b.grid, b.rows, b.cols, people)), text);
    }
});
