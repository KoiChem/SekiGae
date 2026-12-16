// node tests/redesign-controls.browser.cjs — actual Chrome, no network or user storage.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

async function check(browser, width, height) {
    const mobile = width <= 760;
    const p = await browser.newPage({viewport:{width,height},hasTouch:mobile,isMobile:mobile,locale:'ja-JP'});
    p.setDefaultTimeout(4000);
    const errors = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.route('**/*', route => {
        const u = new URL(route.request().url());
        if (u.origin !== 'https://seat.test' || !/^\/[\w.-]+\.(html|js|css|json)$/.test(u.pathname)) return route.abort();
        return route.fulfill({path:path.join(__dirname, '..', u.pathname)});
    });
    const el = s => p.locator(s);
    const press = s => mobile ? el(s).tap() : el(s).click();
    const snap = label => process.env.SHOTS && p.screenshot({path:path.join(process.env.SHOTS,label+'-'+width+'.png')});
    await p.goto('https://seat.test/redesign.html');
    const classBtn = '#btn-class-tools';
    assert.equal(await el(classBtn).count(),1,'one class control shared across tabs');
    for (const tab of ['tab-students','tab-main']) {
        await press('nav button[aria-controls="'+tab+'"]');
        const [s,b] = await Promise.all([el('.b-id select:visible').boundingBox(),el(classBtn).boundingBox()]);
        assert.ok(s.width >= 85 && b.x - s.x - s.width >= 7.9 && Math.abs(s.y-b.y)<5,JSON.stringify({s,b}));
        await press(classBtn);
        const menu = await el('#class-tools').boundingBox();
        assert.ok(menu.x>=0 && menu.x+menu.width<=width && menu.y>=b.y+b.height-1);
        assert.equal(await el('#btn-ui-layout-toggle').isVisible(),false);
        await snap(tab+'-class');
        await p.keyboard.press('Escape');
        assert.equal(await p.evaluate(()=>document.activeElement.id),'btn-class-tools');
        await press('#btn-open-other');
        assert.ok(await el('#orientation-tools #btn-ui-layout-toggle').isVisible());
        await p.keyboard.press('Escape');
    }
    await press(classBtn);
    await press('#class-tools button[onclick*="createNewClass"]');
    await press(classBtn);
    await press('#class-tools button[onclick*="deleteCurrentClass"]');
    await press('#app-dialog-cancel');
    await p.waitForFunction(() => document.activeElement.id === 'btn-class-tools');
    assert.equal(await p.evaluate(()=>appData.classes.length),2);
    assert.match(await el('#btn-seat-size').textContent(), /6列\s*×\s*7行/);
    await press('#btn-seat-size');
    assert.equal(await el('#seat-size-rows option').count(),9);
    assert.equal(await el('#seat-size-cols option').count(),7);
    await p.keyboard.press('Escape');
    const boundary = (axis,i) => '.sg-editor:visible .sg-boundary[data-axis='+axis+'][data-index="'+i+'"]';
    const size = mm => '.sg-editor:visible .sg-width[data-mm="'+mm+'"]';
    await press('#btn-seat-gaps');
    assert.equal(await el('#seat-gap-dialog .sg-boundary').count(),11);
    await press(boundary('columns',1));
    assert.equal(await p.evaluate(()=>printSeatGaps.columns[1]),1,'selection alone must not write');
    await press(size(3));
    assert.equal(await p.evaluate(()=>printSeatGaps.columns[1]),3);
    await snap('editor');
    await p.keyboard.press('Escape');
    assert.equal(await p.evaluate(()=>document.activeElement.id),'btn-seat-gaps');
    await p.reload();
    await press('nav button[aria-controls=tab-main]');
    assert.equal(await p.evaluate(()=>printSeatGaps.columns[1]),3);
    await press('#btn-seat-gaps');
    await press(boundary('columns',1));
    const prev = await p.evaluate(() => {
        window.originalSave = saveCurrentClassData;
        saveCurrentClassData = () => false;
        return localStorage.getItem('SekiGaeRedesign_v7');
    });
    assert.ok(prev);
    await press(size(5));
    assert.equal(await p.evaluate(()=>printSeatGaps.columns[1]),3);
    assert.equal(await el(size(3)).getAttribute('aria-pressed'),'true');
    assert.equal(await p.evaluate(()=>localStorage.getItem('SekiGaeRedesign_v7')),prev);
    await p.evaluate(()=>{ saveCurrentClassData = window.originalSave; });
    await p.keyboard.press('Escape');
    await press('#btn-seat-size');
    await p.selectOption('#seat-size-cols','10');
    await p.selectOption('#seat-size-rows','10');
    await press('#seat-size-apply');
    await press('#btn-seat-gaps');
    for(const axis of ['columns','rows']) {
        for (let i=0;i<9;i++) { await press(boundary(axis,i)); await press(size(5)); }
    }
    assert.ok(await p.evaluate(()=>[...printSeatGaps.columns,...printSeatGaps.rows].every(v=>v===5)));
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.querySelector('#seat-gap-dialog').scrollWidth<=document.querySelector('#seat-gap-dialog').clientWidth+1));
    await snap('ten');
    await el('.sg-map:visible').evaluate(map => { map.style.height='82px'; });
    assert.ok(await el('.sg-map:visible').evaluate(map =>
        map.scrollHeight <= map.clientHeight + 1 && map.firstElementChild.getBoundingClientRect().height >= 4
    ),'10×10 seats remain legible even on a short print mini-map');
    await p.keyboard.press('Escape');
    assert.ok((await el('#seat-grid .seat').first().boundingBox()).width>=24);
    if (width === 390) {
        await p.goto('https://seat.test/redesign.html?sample=1');
        await p.getByRole('button', {name:'サンプルを使い始める'}).tap();
        await el('.b-id select:visible').selectOption({label:'少年ジャンプ'});
        await press('#btn-open-print');
        await press('#bp-gap-toggle');
        await p.evaluate(()=>{ window.originalSave=saveCurrentClassData;saveCurrentClassData = () => false; });
        const wedge = el('.print-gap-button').first();
        await wedge.tap();
        assert.ok(await el('.sg-error:visible').evaluate(e => {
            const rect = e.getBoundingClientRect();
            return rect.top >= 0 && rect.bottom <= document.querySelector('.bp-footer').getBoundingClientRect().top;
        }),'save error should be visible above the sticky footer');
        assert.equal(await wedge.getAttribute('data-multiplier'),'1');
        await p.evaluate(()=>{ saveCurrentClassData = window.originalSave; });
        await press(size(3));
        assert.equal(await wedge.getAttribute('data-multiplier'),'3');
        assert.equal(await el('.sg-error:visible').count(),0);
        await p.keyboard.press('Escape');
        await p.keyboard.press('Escape');
    }
    assert.deepEqual(errors,[]);
    await p.close();
    console.log('class management, seats, gaps, save rollback, 10×10 PASS',width);
}
(async()=>{
    const browser=await chromium.launch({channel:'chrome'});
    try { for (const [w,h] of [[390,844],[1440,900],[900,1440],[320,568],[800,560]]) await check(browser,w,h); }
    finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
