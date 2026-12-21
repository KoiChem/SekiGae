// node tests/redesign-gap-view.browser.cjs — real redesign UI, fresh class data, no network.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

async function check(browser) {
    const p = await browser.newPage({viewport:{width:390,height:844},locale:'ja-JP'});
    p.setDefaultTimeout(5000);
    const errors = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.route('**/*',route => {
        const u = new URL(route.request().url());
        if (u.origin !== 'https://gap.test' || !/^\/[\w.-]+\.(html|js|css|json)$/.test(u.pathname)) return route.abort();
        return route.fulfill({path:path.join(__dirname, '..', u.pathname)});
    });
    const editor = p.locator('.sg-editor:visible');
    const order = axis => editor.locator('.sg-boundary[data-axis='+axis+']').evaluateAll(ns=>ns.map(b=>Number(b.dataset.index)));
    const control = (axis,index) => editor.locator(`.sg-boundary[data-axis=${axis}][data-index="${index}"]`);
    const gapState = () => p.evaluate(() => JSON.parse(JSON.stringify({gaps:printSeatGaps,seats:seatAssignment,
        inactive:[...inactiveSeats],histories,stored:readClassStorage(PREFIX+'data_'+appData.currentClassId)})));
    const expectOrder = async (columns,rows) => {
        assert.deepEqual(await order('columns'),columns,'column DOM order follows left-to-right screen order');
        assert.deepEqual(await order('rows'),rows,'row DOM order follows top-to-bottom screen order');
    };
    const layout = name => p.waitForFunction(name=>document.querySelector('.sg-editor')?.dataset.layout===name,name);
    const board = async () => {
        if (!await p.locator('#btn-seat-gaps').isVisible()) await p.locator('#btn-show-setup').click();
        await p.locator('#btn-seat-gaps').click();
    };
    const closeBoard = () => p.keyboard.press('Escape');
    const printGaps = () => p.locator('#bp-gap-toggle').click();
    const closePrintGaps = () => p.locator('.bp-gap-close').click();
    const seed = (cols,rows,missing) => p.evaluate(({cols,rows,missing})=>{
        const students=Array.from({length:Math.min(12,cols*rows-missing.length)},(_,i)=>({
            id:'Q'+String(i+1).padStart(2,'0'),name:'架空'+(i+1),kana:'かくう',attr1:'',attr2:'',flags:'',gender:i%2?'女':'男'
        }));
        let i=0;
        const assignment=Array.from({length:cols*rows},(_,j)=>missing.includes(j)?null:students[i++]||null);
        const sequence = [1,5,3,1,3,5,3,1,5];
        assertFixture(saveCurrentClassData({cols,rows,students,assignment,inactiveSeats:missing,histories:[],printInactiveMode:'hide',
            printSeatGaps:{columns:sequence.slice(0,cols-1),rows:sequence.slice(1).concat(3).slice(0,rows-1)}}));
        loadCurrentClassData();
        function assertFixture(ok) { if (!ok) throw Error('fixture save failed'); }
    },{cols,rows,missing});
    const assertColumnRailAboveMap = async () => {
        const column = await editor.locator('.sg-boundary[data-axis="columns"]').first().boundingBox();
        const map = await editor.locator('.sg-map').boundingBox();
        const widths = await editor.locator('.sg-widths').boundingBox();
        assert.ok(widths.y + widths.height <= column.y + 1, 'width buttons precede column gap controls');
        assert.ok(column.y + column.height <= map.y + 1, 'column gap controls stay above the map in either view');
    };
    const assertMapTargets = async total => {
        assert.equal(await editor.locator('.sg-boundary').count(),total);
        const measure = await editor.evaluate(el=>{
            const map=el.querySelector('.sg-map');
            const bounds=map.getBoundingClientRect();
            const hit=[...el.querySelectorAll('.sg-boundary')].map(b=>{
                const r=b.getBoundingClientRect(), axis=b.dataset.axis;
                const track=axis==='columns'?'gridTemplateColumns':'gridTemplateRows';
                const dims=getComputedStyle(map)[track].split(' ').map(parseFloat);
                const adjacent=[...b.parentElement.children].indexOf(b);
                const target=adjacent*2+1;
                const expected=(axis==='columns'?bounds.left:bounds.top)+dims.slice(0,target).reduce((s,n)=>s+n,0)+dims[target]/2;
                return {axis, x:r.x,y:r.y,w:r.width,h:r.height,
                    aligned:Math.abs(expected-(axis==='columns'?r.x+r.width/2:r.y+r.height/2))<1};
            });
            return {hit,hasOverflow: el.scrollWidth > el.clientWidth + 1};
        });
        assert.equal(measure.hasOverflow,false);
        for(const a of measure.hit) assert.ok(a.aligned&&a.w>=43.9&&a.h>=43.9,JSON.stringify(a));
        for (const [i,a] of measure.hit.entries()) for(const b of measure.hit.slice(i+1)) {
            const apart=a.x+a.w<=b.x-3||b.x+b.w<=a.x-3||a.y+a.h<=b.y-3||b.y+b.h<=a.y-3;
            assert.ok(apart,JSON.stringify({a,b}));
        }
    };
    try {
        await p.goto('https://gap.test/redesign.html');
        await p.locator('nav button[aria-controls="tab-main"]').click();
        await seed(6,5,[8]);
        await board();
        await expectOrder([0,1,2,3,4],[3,2,1,0]);
        await layout('list');
        const pristine = await gapState();
        await control('columns',2).click();
        assert.match(await editor.locator('.sg-target strong').textContent(), /3–4列/);
        assert.equal(await control('columns',2).getAttribute('aria-pressed'),'true');
        assert.deepEqual(await gapState(),pristine,'selecting target does not save or mutate');
        await closeBoard();
        assert.equal(await p.evaluate(()=>document.activeElement.id),'btn-seat-gaps');
        await p.locator('#btn-main-view-toggle').click();
        await board();
        await expectOrder([4,3,2,1,0],[0,1,2,3]);
        assert.equal(await control('columns',2).getAttribute('aria-pressed'),'true','selection persists through close, view flip, and reopen');
        assert.equal(await editor.locator('.sg-width[data-mm="3"]').getAttribute('aria-pressed'),'true');
        await control('columns',2).focus();
        await p.setViewportSize({width:1440,height:900});
        await layout('map');
        assert.equal(await control('columns',2).evaluate(e=>document.activeElement===e),true,'map/list change keeps the same button and focus');
        await assertMapTargets(9);
        await assertColumnRailAboveMap();
        await closeBoard();
        await p.locator('#btn-main-view-toggle').click();
        await board(); await layout('map'); await assertColumnRailAboveMap();
        await closeBoard();
        await p.locator('#btn-main-view-toggle').click();
        await board(); await layout('map');
        // Directly click the aisle (not the rail), with a little tolerance on either axis.
        const seat = await editor.locator('.sg-map span').first().boundingBox();
        const colRail = await control('columns',4).boundingBox();
        const rowRail = await control('rows',1).boundingBox();
        await p.mouse.click(colRail.x+colRail.width/2+10,seat.y+seat.height/2);
        assert.equal(await control('columns',4).getAttribute('aria-pressed'),'true','click near the drawn column aisle');
        assert.equal(await control('columns',4).evaluate(e=>document.activeElement===e),true);
        await p.mouse.click(seat.x+seat.width/2,rowRail.y+rowRail.height/2-10);
        assert.equal(await control('rows',1).getAttribute('aria-pressed'),'true','click near the drawn row aisle');
        await p.mouse.click(seat.x+seat.width/2,seat.y+seat.height/2);
        assert.equal(await control('rows',1).getAttribute('aria-pressed'),'true','click in the center of a seat is not an aisle selection');
        await p.mouse.click(colRail.x+colRail.width/2+9,rowRail.y+rowRail.height/2+2);
        assert.equal(await control('rows',1).getAttribute('aria-pressed'),'true','in an intersection, select the nearer of the two aisles only');
        await control('columns',3).press('Enter');
        await p.keyboard.press('Tab');
        assert.equal(await control('columns',2).evaluate(e=>document.activeElement===e),true,'Tab follows visual left-to-right direction');
        await control('columns',2).press('Space');
        assert.equal(await control('columns',2).getAttribute('aria-pressed'),'true');
        await p.setViewportSize({width:375,height:667});
        await layout('list');
        assert.equal(await control('columns',2).evaluate(e=>document.activeElement===e),true);
        assert.deepEqual(await gapState(),pristine,'view and viewport changes leave canonical settings and storage unchanged');
        await closeBoard();

        await p.setViewportSize({width:1440,height:900});
        await p.locator('#btn-open-print').click();
        assert.ok(await p.evaluate(()=>getPrintStudentView()));
        await p.locator('#btn-print-view-toggle').click();
        assert.deepEqual(await p.evaluate(()=>[isStudentView,getPrintStudentView()]),[true,false]);
        await printGaps();
        // Wide paper sidebar is not guaranteed to fit the entire diagram.
        if (await editor.getAttribute('data-layout') === 'map') await assertColumnRailAboveMap();
        await expectOrder([0,1,2,3,4],[3,2,1,0]);
        assert.equal(await control('columns',2).getAttribute('aria-pressed'),'true');
        await control('rows',3).click();
        await editor.locator('.sg-width[data-mm="5"]').click();
        const changed=await gapState();
        assert.deepEqual(changed.gaps,{columns:pristine.gaps.columns,rows:[5,3,1,5]},'only original selected boundary changes');
        assert.deepEqual(changed.seats,pristine.seats);
        assert.deepEqual(changed.histories,pristine.histories);
        await closePrintGaps();
        await p.locator('#btn-print-view-toggle').click();
        await printGaps();
        await expectOrder([4,3,2,1,0],[0,1,2,3]);
        assert.equal(await control('rows',3).getAttribute('aria-pressed'),'true');
        await p.setViewportSize({width:390,height:844});
        await layout('list');
        assert.equal(await editor.locator('.sg-room').isVisible(),false,'narrow print shows the paper and the controls, not a second map above the controls');
        await p.setViewportSize({width:1440,height:900});
        await p.evaluate(()=>{
            inactiveSeats=new Set([0,1,2,3,4,5,6,12,18,24]);
            renderPrintLayout();
        });
        await expectOrder([4,3,2,1],[1,2,3]);
        assert.equal(await control('rows',3).getAttribute('aria-pressed'),'true','retains original ID after crop');
        assert.deepEqual((await gapState()).gaps,changed.gaps);
        await p.reload();
        assert.deepEqual((await gapState()).gaps,changed.gaps,'reloading restores widths by original boundary IDs');
        await p.locator('nav button[aria-controls="tab-main"]').click();
        await seed(4,2,[7]);
        await board();
        await layout('map');
        assert.equal(await editor.locator('.sg-boundary').count(),4);
        await assertMapTargets(4);
        await closeBoard();
        await seed(10,10,[18,90]);
        await board();
        await layout('map');
        await assertMapTargets(18);
        await p.setViewportSize({width:320,height:568});
        await layout('list');
        assert.equal(await editor.locator('.sg-boundary').count(),18);
        assert.equal(await editor.evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
        await control('rows',8).click();
        assert.equal(await control('rows',8).getAttribute('aria-pressed'),'true');
        assert.deepEqual(errors,[]);
        console.log('PASS 6x5/4x2/10x10, mirrored DOM and physical marker centers, keyboard and live resizing, cropped print, storage retention');
    } finally { await p.close(); }
}

(async()=>{
    const browser = await chromium.launch(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {channel:'chrome'});
    try { await check(browser); } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
