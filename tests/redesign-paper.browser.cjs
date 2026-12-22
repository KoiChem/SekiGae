// Real print on an isolated Chrome profile. npm Playwright on NODE_PATH, python3 + pypdf.
const {chromium}=require('playwright');
const {execFileSync}=require('node:child_process');
const {readFileSync,writeFileSync,mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const assert=require('node:assert/strict');
const path=require('node:path');
const paperText=async page=>{
    const pdf=await page.pdf({preferCSSPageSize:true,printBackground:true});
    const dir=mkdtempSync(path.join(tmpdir(),'sekigae-paper-test-'));
    let result;
    try {
        const file=path.join(dir,'sheet.pdf');writeFileSync(file,pdf);
        result=JSON.parse(execFileSync('python3',['-c',`
import json,sys,io
from pypdf import PdfReader
p=PdfReader(sys.argv[1]).pages
print(json.dumps([len(p),p[0].extract_text()]))
`,file],{timeout:20000}));
    } finally {rmSync(dir,{recursive:true,force:true});}
    assert.equal(result[0],1);
    // Chrome's extracted CJK glyph maps may use Kangxi radicals or U+2027 for the middle dot; normalize the test oracle only.
    return result[1].normalize('NFKC').replace(/‧/gu,'・').replace(/[\s\x01]/gu,'');
};
const title='架空組', memo='この配置のテストメモ', raw='マルティネス・アレハンドロ・海斗';
(async()=>{
    const browser=await chromium.launch(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {channel:'chrome'});
    try{
        const page=await browser.newPage({viewport:{width:1440,height:900}});
        page.setDefaultTimeout(6000);
        const errors=[];page.on('pageerror',e=>errors.push(e.message));
        await page.route('**/*',route=>{
            const u=new URL(route.request().url());
            if(u.origin!=='https://paper.test' || !/^\/[\w-]+\.(?:js|css|html|json)$/.test(u.pathname)) return route.abort();
            return route.fulfill({body:readFileSync(path.join(__dirname,'..',u.pathname)),
                contentType:({'js':'text/javascript','css':'text/css','html':'text/html','json':'application/json'})[u.pathname.split('.').pop()]});
        });
        await page.goto('https://paper.test/index.html');
        await page.evaluate(({title,memo,raw})=>{
            appData.classes.find(c=>c.id===appData.currentClassId).name=title;
            document.getElementById('class-name-input').value=title;
            setGridDimensions(6,7);inactiveSeats=new Set();seatAssignment=Array(42).fill(null);initGrid();
            const people=Array.from({length:40},(_,i)=>({id:'X'+String(i+1).padStart(2,'0'),name:i===0?raw:i===1?'久・田　光':'テスト 花',gender:'',kana:'',attr1:'',attr2:'',flags:''}));
            applyParsedRosterRows(people,'replace');switchTab('tab-main');
            inactiveSeats=new Set([36,41]);let i=0;seatAssignment=Array.from({length:42},(_,s)=>inactiveSeats.has(s)?null:currentStudents[i++]);
            histories=[{...getGridDimensions(),assignment:seatAssignment.slice(),inactiveSeats:[...inactiveSeats],memo}];
            updateHistorySelect();document.getElementById('history-select').value='0';
            const cfg=readSeatAppearanceSettingsFromMainUi();cfg.colors.c1='#FFFFFF';cfg.seatLayoutFields.forEach(f=>f.print=f.key==='id'||f.key==='name');
            writeSeatAppearanceSettingsToMainUi(cfg);saveCurrentClassData();renderAssignments();updateCounters();
        },{title,memo,raw});
        const storage=await page.evaluate(()=>JSON.stringify(localStorage));
        const go=s=>page.locator(s).click(), names=page.locator('#print-root [data-row-key=name] .seat-fixed-text');
        const ready=()=>page.waitForFunction(()=>document.querySelector('#print-root .bp-name-two') && !document.getElementById('print-advice').hidden);
        await go('#btn-open-print');await ready();
        assert.equal(await page.locator('#print-class-name-in-desk').textContent(),title);
        assert.equal(await page.locator('.print-history-note').textContent(),memo);
        async function checkDesk(note=memo) {
            const d=await page.locator('#print-root .print-desk').evaluate(desk=>{
                const title=desk.querySelector('.print-class-name-in-desk'), memo=desk.querySelector('.print-history-note');
                const box=desk.getBoundingClientRect(), a=title.getBoundingClientRect(), b=memo?.getBoundingClientRect();
                const font=el=>parseFloat(getComputedStyle(el).fontSize);
                // A zero-size inline marker's top edge is the text baseline, including on the last memo line.
                const baseline=el=>{const mark=document.createElement('i');mark.style.cssText='display:inline-block;width:0;height:0';
                    el.append(mark);const y=mark.getBoundingClientRect().top;mark.remove();return y;};
                return {delta:b && Math.abs(baseline(title)-baseline(memo)), centered:Math.abs((a.left+a.right-box.left-box.right)/2)<1,inside:!!memo, text:memo?.textContent, classPx:font(title), memoPx:memo && font(memo),
                    inline:b && a.right+1<=b.left, enclosed:b && b.bottom<=box.bottom+.25 && a.left>=box.left && b.right<=box.right+.25,
                    elsewhere:!!document.querySelector('#print-root .print-page > .print-history-note')};
            });
            assert.equal(d.elsewhere,false,'memo must not leave a footer');
            assert.equal(d.inside,!!note,'memo only in the desk');
            if(note) {
                assert.ok(d.delta<1,'title and final memo line share a baseline: '+JSON.stringify(d));
                assert.equal(d.text,note); assert.ok(d.inline && d.enclosed,'class and memo must appear in reading order within the same desk');
                assert.ok(Math.abs(d.memoPx/d.classPx-.8)<.001,`size ratio: ${JSON.stringify(d)}`);
            } else assert.ok(d.centered,'a lone title stays centered');
            return d.classPx;
        }
        for(const direction of ['landscape','portrait']){
            await page.locator('input[value='+direction+'][name=print-orientation]').check();await ready();
            for(let n=0;n<2;n++){
                await checkDesk();
                const selected=await names.first().textContent();
                assert.equal(selected,'マルティネス\nアレハンドロ・海斗');
                assert.equal(await names.nth(1).textContent(),'久・田　光');
                const text=await paperText(page);
                assert.equal((text.match(/X\d\d/g)||[]).length,40);
                for(const v of [title,memo,'マルティネス','アレハンドロ・海斗','久・田']) assert.ok(text.includes(v), "Missing "+v+" in "+text);
                assert.ok(!text.includes('マルティネス・'));
                await go('#btn-print-view-toggle');await ready();
            }
        }
        const multi='１学期末\n２回目';
        await page.evaluate(v=>{histories[0].memo=v;renderPrintLayout();},multi);await ready();await checkDesk(multi);
        await page.evaluate(v=>{histories[0].memo=v;renderPrintLayout();},memo);await ready();
        const normalSize=await checkDesk();
        await page.evaluate(title=>{appData.classes.find(c=>c.id===appData.currentClassId).name=title;
            document.getElementById('class-name-input').value=title; renderPrintLayout();}, '架空の長いクラス名'.repeat(6));
        await ready();
        assert.ok(await checkDesk()<normalSize,'memo must follow the actually fitted class name');
        await page.evaluate(title=>{appData.classes.find(c=>c.id===appData.currentClassId).name=title;
            document.getElementById('class-name-input').value=title; renderPrintLayout();}, title);
        await ready();
        const ink=()=>names.first().evaluate(el=>getComputedStyle(el).color);
        assert.equal(await ink(),'rgb(255, 255, 255)');
        await go('#bp-print-dark');assert.equal(await ink(),'rgb(31, 41, 55)');
        assert.ok((await page.evaluate(()=>JSON.stringify(localStorage)))===storage,'Saved class or settings changed');
        assert.equal(await page.evaluate(()=>currentStudents[0].name),raw);
        await go('.print-toolbar-cancel');await go('#btn-open-print');await ready();
        assert.equal(await ink(),'rgb(255, 255, 255)');
        assert.equal(await page.locator('#bp-print-dark').getAttribute('aria-pressed'),'false');
        await page.evaluate(()=>{histories[0].memo='取り込んだ長すぎるメモ'.repeat(300);renderPrintLayout();});
        await page.locator('#bp-print-memo').waitFor();
        let text=await paperText(page);
        assert.ok(text.includes('履歴メモが教卓枠に収まりません'));assert.ok(!text.includes('X01'));
        await go('#bp-print-memo');await ready();
        await checkDesk('');
        text=await paperText(page);
        assert.ok(text.includes('X01'));assert.ok(!text.includes('取り込んだ長すぎる'));
        assert.equal(await page.evaluate(()=>buildPrintFilenameBase()),title);
        assert.ok((await page.evaluate(()=>JSON.stringify(localStorage)))===storage,'Saved class or settings changed');
        assert.deepEqual(errors,[]);
        console.log('redesign paper: 4 orientations/views plus blocked/recovered memo PDFs, intact delimiter source and print-only color PASS');
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
