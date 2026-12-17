// node tests/redesign-settings.browser.cjs — synthetic class; no network or real saved data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');

async function check(browser, width, height) {
    const phone = width <= 760;
    const page = await browser.newPage({ viewport:{width,height}, isMobile:phone, hasTouch:phone, locale:'ja-JP' });
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== 'https://seat.test' || !/^\/[\w.-]+\.(html|js|css|json)$/.test(url.pathname)) return route.abort();
        const file = path.join(__dirname, '..', url.pathname.slice(1));
        return fs.existsSync(file) ? route.fulfill({path:file}) : route.abort();
    });
    const btn = id => page.locator('#' + id);
    const activate = id => phone ? btn(id).tap() : btn(id).click();
    const fold = btn('btn-show-setup');
    const sheet = btn('btn-settings-layout');
    const checkSettings = async open => {
        assert.ok(await fold.isVisible() && await sheet.isVisible(), 'Independent settings and format controls');
        assert.equal(await fold.getAttribute('aria-expanded'), String(open));
        assert.equal(await btn('btn-open-layout').count(), 0, 'One consistent entry for format settings');
        assert.equal(await btn('main-status-controls').isVisible(), open);
        const [a,b,c] = await Promise.all([btn('btn-main-view-toggle').boundingBox(),sheet.boundingBox(),fold.boundingBox()]);
        assert.ok(c.height >= 44 && c.y - b.y - b.height >= 7.99);
        assert.ok(Math.abs(a.y-b.y) < 1 && b.x-a.x-a.width >= 7.99 && a.height >= 44 && b.height >= 44);
        if (open) {
            const controls = ['btn-seat-size','btn-seat-gaps','btn-edit-inactive','btn-board-rules'];
            const [x,y,i,r] = await Promise.all(controls.map(id => btn(id).boundingBox()));
            assert.ok(x.y === y.y && i.y === r.y && i.y-x.y-x.height >= 7.99 && y.x-x.x-x.width >= 7.99);
        }
        const overflow = await page.evaluate(() => [...document.querySelectorAll('#main-action-controls button')]
            .filter(b => b.offsetHeight && b.scrollWidth > b.clientWidth + 1).map(b => b.id));
        assert.deepEqual(overflow, []);
    };
    const checkPanel = async id => {
        await btn(id).scrollIntoViewIfNeeded();
        const scroll = () => page.evaluate(() => ['tab-main','settings-bottom'].map(id => document.getElementById(id).scrollTop));
        const before = await scroll();
        await activate(id);
        assert.equal(await page.locator('#layout-tools').count(),1);
        const color = await btn('color-swatch-1').boundingBox();
        assert.ok(color.y >= 0 && color.y+color.height <= height, 'First format control visible');
        await activate('color-swatch-1');
        await page.keyboard.press('Escape');
        assert.ok(await btn('layout-tools').isVisible());
        assert.equal(await btn('color-swatch-1').getAttribute('aria-expanded'),'false');
        await page.keyboard.press('Escape');
        assert.equal(await page.evaluate(() => document.activeElement.id), id);
        assert.deepEqual(await scroll(),before);
        assert.equal(await page.evaluate(() => window.scrollY), 0, 'Tools scroll inside the app only');
    };

    await page.goto('https://seat.test/redesign.html');
    await btn('import-tsv').fill(Array.from({length:40}, (_,i) => 'P'+(i+1)+'\t生徒'+(i+1)+'\t\t'+(i%2?'女':'男')).join('\n'));
    await activate('btn-roster-import');
    await page.waitForTimeout(550); // Guard for a double activation of the import/apply buttons.
    await activate('btn-roster-apply');
    await page.waitForFunction(() => currentStudents.length === 40 && document.querySelector('#tab-main.active'));
    for (const i of [36,41]) await page.click('.seat[data-index="'+i+'"]');
    await checkSettings(true);
    await activate('btn-shuffle');
    await page.waitForFunction(() => previewAssignment && !isCalculating);
    await checkSettings(!phone);
    if (!phone) {
        assert.ok(await btn('settings-bottom').evaluate(s => s.scrollHeight - s.clientHeight <= 1),
            'All draft options visible without rail scrolling at '+width);
    } else await checkPanel('btn-settings-layout');
    await activate('btn-show-setup');
    await checkSettings(phone);
    await checkPanel('btn-settings-layout');
    await activate('btn-open-history');
    await page.keyboard.press('Escape');
    assert.ok(await btn('btn-open-history').evaluate(e => {
        const r = e.getBoundingClientRect();
        return e === document.activeElement && e.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2));
    }), 'Visible history entry regains focus');
    await checkSettings(phone);
    await activate('btn-commit');
    await page.waitForFunction(() => histories.length === 1);
    await checkSettings(phone); // explicit choice outlives a board state change
    if (!phone) await activate('btn-show-setup');
    await activate('btn-edit-inactive');
    assert.ok(await sheet.isDisabled() && await fold.isDisabled());
    if (phone) {
        assert.equal(await btn('tab-main').evaluate(el => el.scrollTop),0);
        const box = await btn('btn-end-inactive').boundingBox();
        const zoom = await btn('btn-board-zoom').boundingBox();
        assert.ok(Math.abs(box.y + box.height/2 - zoom.y - zoom.height/2) < 1, 'Ending vacancy keeps the phone toolbar in one row');
        const tap = () => page.touchscreen.tap(box.x+box.width/2, box.y+box.height/2);
        await tap();
        await page.waitForTimeout(65);
        await tap();
        assert.ok(!(await btn('layout-tools').isVisible()), 'A second tap on End must not open formatting');
        await activate('btn-edit-inactive');
        await page.keyboard.press('Escape');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-board-zoom', 'Escape restores a visible target');
    } else await page.keyboard.press('Escape');
    assert.equal(await btn('btn-edit-inactive').getAttribute('aria-pressed'),'false');
    assert.ok(await sheet.isEnabled() && await fold.isEnabled());
    await checkSettings(true);
    assert.deepEqual(errors,[]);
    console.log(width,height,'settings PASS');
    await page.close();
}

(async () => {
    const browser = process.env.WEBKIT ? await webkit.launch() : await chromium.launch({channel:'chrome'});
    try {
        for (const [w,h] of [[900,1440],[768,1024],[1280,720],[1440,900],[390,844],[320,568]]) await check(browser,w,h);
    } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
