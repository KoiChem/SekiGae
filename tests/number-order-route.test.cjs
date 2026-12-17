const {test} = require('node:test');
const assert = require('node:assert/strict');
const {setup} = require('./prototype-harness.cjs');

test('number-order traversal matches classroom coordinates, including empty lanes and S parity', () => {
    const {context} = setup('', 'redesign');
    assert.equal(typeof context.numberOrderRoute, 'function');
    // Independent oracle: sort seats by their lane key then in-lane rank.
    for (let cols=4; cols<=10; cols++) for (let rows=2; rows<=10; rows++)
    for (const start of ['left','right']) for (const dir of ['side','back']) for (const pattern of ['z','s']) {
        const seats = Array.from({length:cols*rows},(_,i)=>i);
        const blocked = new Set(seats.filter(i=>i%cols<=1 || Math.floor(i/cols)===rows-1 || i%7===3));
        const key = i => {
            const col = i%cols, row = Math.floor(i/cols), x = start==='left'?col:cols-1-col;
            const lane = dir==='side'?row:x, step = dir==='side'?x:row;
            return lane*100+(pattern==='s' && lane%2 ? -step : step);
        };
        const expected = seats.filter(i=>!blocked.has(i)).sort((a,b)=>key(a)-key(b));
        assert.deepEqual([...context.numberOrderRoute(cols,rows,blocked,start,dir,pattern)], expected);
    }
});
