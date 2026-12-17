// Local assets by default; optionally set SEKI_PUBLIC_BASE for a read-only deployment smoke in an ephemeral browser context.
const assert=require('node:assert/strict'), path=require('node:path');
const {chromium,webkit}=require('playwright');
(async()=>{
    const browser=await (process.argv[2]==='webkit'?webkit.launch():chromium.launch({channel:'chrome'}));
    const base=process.env.SEKI_PUBLIC_BASE||'https://seat.test/';
    try {
        const p=await browser.newPage({viewport:{width:1440,height:900}});
        const errors=[]; p.on('pageerror',e=>errors.push(e.message));
        if (!process.env.SEKI_PUBLIC_BASE) await p.route('**/*',r=>{
            const u=new URL(r.request().url());
            if(u.origin!=='https://seat.test'||!/^\/[\w.-]+\.(js|css|html|json)$/.test(u.pathname))return r.abort();
            return r.fulfill({path:path.join(__dirname,'..',u.pathname.slice(1))});
        });
        await p.goto(base+'redesign.html');
        await p.evaluate(()=>{
            setGridDimensions(6,6);
            applyParsedRosterRows(Array.from({length:35},(_,i)=>({id:String(i+1).padStart(2,'0'),name:'練習'+(i+1),kana:'',gender:i%2?'男':'女',attr1:'',attr2:'',flags:''})),'replace');
            inactiveSeats=new Set([30]); seatAssignment=Array(36).fill(null); initGrid(); updateCounters(); renderAssignments(); switchTab('tab-main');
        });
        const d=p.locator('#sort-modal-overlay'), open=p.locator('#btn-number-order');
        const radio=(group,v)=>d.locator('input[name="sort-'+group+'"][value="'+v+'"]');
        const st=()=>p.evaluate(()=>JSON.stringify([seatAssignment,previewAssignment,histories,shuffleCandidates,manualSwapUndoStack,localStorage.length]));
        const pre=await st();
        // In the 6×6 fixture the return is the only link that differs here.
        // Assert both the missing shaft/tip and the adjacent solid arrows.
        async function noZReturn(figures) {
            for(const [figure,count,turnNumber] of figures) {
                assert.equal(await figure.locator('svg > g > path[stroke-dasharray]').count(),0,'Z must not draw its return line');
                assert.equal(await figure.locator('svg > g > path').count(),count*2,'Z preserves the other arrow shafts and tips');
                assert.deepEqual(await figure.locator('svg > text').allTextContents(),['1','2',turnNumber]);
            }
        }

        const both=['left','right'].map(side=>d.locator('#b-order-'+side));
        const real=d.locator('#b-order-actual');
        await open.click();
        await p.waitForFunction(()=>document.querySelector('#b-order-left svg'));
        await noZReturn([[both[0],5,'6'],[both[1],6,'7']]);
        await p.setViewportSize({width:320,height:568});
        await d.locator('.b-order-detail:not([hidden])').waitFor();
        await noZReturn(both.map(figure=>[figure,3,'4']));
        await noZReturn([[real,5,'6']]);
        await p.setViewportSize({width:1440,height:900});
        await d.locator('.b-order-detail').waitFor({state:'hidden'});
        await radio('pattern','s').check();
        assert.equal(await both[0].locator('svg > g > path').count(),12,'S keeps its turn arrow');
        assert.equal(await both[1].locator('svg > g > path').count(),14,'S keeps its turn arrow');
        await p.waitForFunction(()=>document.getElementById('b-order-desc-left').textContent.includes('b6'));
        assert.match(await d.locator('#b-order-desc-left').textContent(),/6番目で b6/);
        assert.match(await d.locator('#b-order-desc-right').textContent(),/7番目で e6/);
        for(const view of [[1440,900],[900,1440],[390,844],[320,568]]){
            await p.setViewportSize({width:view[0],height:view[1]});
            await p.waitForTimeout(100);
            const boxes=await d.locator('.b-order-card').evaluateAll(els=>els.map(e=>{const b=e.getBoundingClientRect();return [b.x,b.y,b.right,b.bottom]}));
            assert.ok(boxes[0][2]+4<=boxes[1][0]&&Math.abs(boxes[0][1]-boxes[1][1])<2&&boxes[1][2]<=view[0],JSON.stringify(boxes));
            assert.ok(await d.locator('.modal-content').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
            if(process.env.SEKI_SCREEN_DIR)await p.screenshot({path:process.env.SEKI_SCREEN_DIR+'/order-'+view[0]+'.png'});
        }
        for(const student of [false,true]) {
            if(student) {
                await p.keyboard.press('Escape'); assert.equal(await st(),pre);
                await p.locator('#btn-main-view-toggle').click(); await open.click();
            }
            for(const dir of ['side','back']) for (const pattern of ['s','z']) {
                await radio('dir',dir).check(); await radio('pattern',pattern).check();
                for(const side of ['left','right']){
                    await radio('start',side).check();
                    const match=await p.evaluate(({student,dir,pattern,side})=>{
                        const route=numberOrderRoute(NUM_COLS,NUM_ROWS,inactiveSeats,side,dir,pattern);
                        const f=document.getElementById('b-order-'+side), board=f.querySelector('svg').getBoundingClientRect(),desk=f.querySelector('.b-order-desk').getBoundingClientRect();
                        const selected=document.querySelector('[name="sort-start"]:checked').value;
                        return selected===side && (student?desk.bottom<=board.top:desk.top>=board.bottom)&&
                            document.getElementById('b-order-desc-'+side).textContent.includes('1番目は '+getSeatLabel(route[0])+'。');
                    },{student,dir,pattern,side});
                    assert.ok(match,[student,dir,pattern,side]);
                }
            }
        }
        // Constrained layout shows a labelled teaching model AND exact selected layout, not silently substituted geometry.
        await p.keyboard.press('Escape');
        await p.evaluate(()=>{setGridDimensions(10,10); inactiveSeats=new Set([0,9]); seatAssignment=Array(100).fill(null);initGrid();renderAssignments();updateCounters()});
        await open.click();
        await d.locator('.b-order-detail:not([hidden])').waitFor();
        assert.match(await d.locator('#b-order-kind').textContent(),/見本/);
        assert.equal(await d.locator('#b-order-left svg > rect').count(),12);
        assert.equal(await d.locator('#b-order-actual svg > rect').count(),100);
        await radio('dir','side').check();await radio('start','left').check();
        assert.match(await d.locator('#b-order-desc-left').textContent(),/1番目は b1/);
        await radio('start','right').check();
        assert.match(await d.locator('#b-order-desc-right').textContent(),/1番目は i1/);
        assert.equal(await p.evaluate(()=>previewAssignment),null);
        await d.locator('button[onclick="executeSort()"]').click();
        assert.ok(await p.evaluate(()=>previewAssignment===sortPreview&&sortPreview[8].id==='01'&&!histories.length));
        assert.deepEqual(errors,[]);
        console.log('PASS both starts, 8 arrangements, orientations, 6x6 inactive turn, 320/390/900/1440, non-mutating cancel, single candidate and 10x10 dense layout');
    }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
