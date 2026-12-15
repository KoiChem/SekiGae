// node tests/redesign-print-mobile.browser.cjs (Playwright + Chrome, python3 + pypdf)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');

const base = path.resolve(__dirname, '..');
const device = { viewport: { width: 430, height: 731 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 };
async function measure(page) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
    return page.evaluate(() => {
        const get = s => document.querySelector(s);
        const stage = get('#print-preview-stage');
        const root = get('#print-root');
        const paper = get('#print-root .print-page').getBoundingClientRect();
        const gap = get('.print-toolbar-print').getBoundingClientRect();
        const fit = root.getBoundingClientRect();
        const scale = printScreenScale;
        const margin = 20 * 96 / 25.4 * scale;
        const top = Math.max(fit.top, stage.getBoundingClientRect().top);
        const bottom = Math.min(fit.bottom, gap.top, innerHeight);
        return { visible: Math.max(0, bottom - top), width: paper.width + margin, height: paper.height + margin, fit: fit.width, frame: fit.height,
            scrollX: root.scrollWidth - root.clientWidth, stageX: stage.scrollWidth - stage.clientWidth,
            pan: root.scrollLeft, footer: gap.top >= 0 && gap.bottom <= innerHeight + 1,
            narrow: document.documentElement.scrollWidth <= innerWidth + 1,
            count: root.querySelectorAll('.print-seat:not(.print-seat-inactive)').length };
    });
}
async function pdf(page) {
    const file = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    return JSON.parse(execFileSync('python3', ['-c', `
from pypdf import PdfReader
import hashlib, io, json, sys
pages=PdfReader(io.BytesIO(sys.stdin.buffer.read())).pages
print(json.dumps([(float(p.mediabox.width), float(p.mediabox.height), p.extract_text(),
    hashlib.sha256(p.get_contents().get_data()).hexdigest()) for p in pages]))
`], { input: file }));
}
const closeTo = (a, b, why) => assert.ok(Math.abs(a - b) <= 1, why + ': ' + a + ' vs ' + b);

(async () => {
    const browser = await chromium.launch({ channel: 'chrome' });
    try {
        const page = await browser.newPage(device);
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        page.setDefaultTimeout(5000);
        await page.route('**/*', route => {
            const u = new URL(route.request().url()), f = path.join(base, u.pathname);
            if (u.hostname !== 'print.test' || !/^\/[a-z_.0-9-]+$/i.test(u.pathname) || !fs.existsSync(f)) return route.abort();
            return route.fulfill({ path: f });
        });
        await page.goto('https://print.test/redesign.html?sample=1');
        const tap = sel => page.locator(sel).tap();
        await page.getByRole('button', { name: 'サンプルを使い始める' }).tap();
        await page.locator('#class-select:visible, #class-select-students:visible').selectOption({ label: '少年ジャンプ' });
        await tap('#btn-open-print');
        const initial = await measure(page);
        await tap('#bp-gap-toggle');
        const gapOpen = await measure(page);
        assert.ok(gapOpen.width >= 344, '430px sample with gap editor needs >=80% paper width: ' + gapOpen.width);
        closeTo(initial.width, gapOpen.width, 'no shrinking when opening gap editor');
        assert.ok(gapOpen.visible >= 170, 'the iPhone shows a useful part of the paper alongside the gap editor');
        assert.ok(await page.locator('.bp-gap-list button').first().evaluate(el => {
            const r = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2));
        }));
        await page.locator('#bp-zoom-toggle').tap();
        assert.ok((await measure(page)).visible >= 170, 'zoom reveals the paper, not only the settings');
        await page.locator('#bp-zoom-toggle').tap();
        await tap('.bp-gap-close');

        for (const [width, height] of [[320,568], [375,667], [390,844], [428,926], [430,730], [430,731], [852,393]]) {
            await page.setViewportSize({ width, height });
            for (const o of ['landscape', 'portrait']) {
                await page.locator('input[name=print-orientation][value=' + o + ']').check();
                const fit = await measure(page);
                assert.ok(fit.width >= width * .76 && fit.narrow && !fit.stageX && fit.footer, JSON.stringify({width, height, o, fit}));
                assert.ok(Math.abs(fit.width / fit.height - (o === 'landscape' ? 297/210 : 210/297)) < .007);
                assert.equal(fit.count, 39);
                await tap('#bp-gap-toggle'); closeTo(fit.width, (await measure(page)).width, 'gap');
                await tap('.bp-gap-close');
                await tap('#btn-print-settings-toggle'); closeTo(fit.width, (await measure(page)).width, 'settings');
                await tap('#ps-color-swatch-2'); closeTo(fit.width, (await measure(page)).width, 'palette');
                await page.keyboard.press('Escape'); await tap('.bp-style-close');
            }
        }

        await page.setViewportSize(device.viewport);
        const zoom = page.locator('#bp-zoom-toggle');
        assert.ok(await zoom.isVisible());
        for (const o of ['landscape', 'portrait']) {
            await page.locator('input[name=print-orientation][value=' + o + ']').check();
            for (const student of [true, false]) {
                await tap('#btn-print-view-toggle');
                assert.equal(await page.locator('#btn-print-view-toggle').getAttribute('aria-pressed'), String(student));
                const baseline = await pdf(page);
                assert.equal(baseline.length, 1);
                assert.ok(Math.abs(baseline[0][0] - (o === 'landscape' ? 842 : 595)) < 2);
                assert.deepEqual(baseline[0][2].match(/3A\d\d/g).sort(), Array.from({length:39},(_,i)=>'3A'+String(i+1).padStart(2,'0')));
                assert.doesNotMatch(baseline[0][2], /拡大|全体表示|印刷・PDF|名簿管理|座席の間隔/);
                const fit = await measure(page);
                await zoom.press('Enter');
                assert.equal(await zoom.getAttribute('aria-pressed'), 'true');
                assert.match(await zoom.innerText(), /全体表示/);
                const enlarged = await measure(page);
                assert.ok(enlarged.width >= fit.width * 1.95);
                closeTo(fit.frame, enlarged.frame, 'viewport size independent of zoom');
                assert.ok(enlarged.narrow && enlarged.footer && !enlarged.stageX);
                const root = page.locator('#print-root');
                const edges = () => root.evaluate(el => {
                    const bounds = el.getBoundingClientRect();
                    const paper = el.querySelector('.print-page').getBoundingClientRect();
                    return [paper.left >= bounds.left, paper.top >= bounds.top, paper.right <= bounds.right, paper.bottom <= bounds.bottom];
                });
                assert.deepEqual((await edges()).slice(0,2), [true,true], 'no clipped left/top edges at pan origin');
                await root.evaluate(el => el.scrollTo(el.scrollWidth, el.scrollHeight));
                assert.deepEqual((await edges()).slice(2), [true,true], 'right and bottom edges are reachable');
                await root.evaluate(el => el.scrollTo(0, 0));
                await root.focus();
                await root.evaluate(el => {
                    window.arrowPan = 0;
                    const end = () => {
                        if (!el.scrollLeft) return;
                        window.arrowPan = el.scrollLeft;
                        el.removeEventListener('scrollend', end);
                    };
                    el.addEventListener('scrollend', end);
                });
                await page.keyboard.press('ArrowRight');
                await page.waitForFunction(() => window.arrowPan > 0);
                assert.ok(await page.evaluate(() => window.arrowPan) > 0, 'the preview pans with the keyboard');
                await root.evaluate(el => {el.scrollLeft = 123;});
                await tap('#bp-gap-toggle');
                closeTo((await measure(page)).width, enlarged.width, 'zoom remains while adjusting gaps');
                assert.equal((await measure(page)).pan, 123);
                await tap('.bp-gap-close');
                assert.deepEqual(await pdf(page), baseline, 'PDF is identical while zoomed');
                const restored = await measure(page);
                closeTo(restored.width, enlarged.width, 'restore screen zoom');
                assert.equal(restored.pan, 123, 'print does not move the enlarged preview');
                assert.equal(await zoom.getAttribute('aria-pressed'), 'true');
                await zoom.tap();
                assert.equal(await zoom.getAttribute('aria-pressed'), 'false');
                closeTo((await measure(page)).width, fit.width, 'return to fit');
            }
        }
        await zoom.tap();
        await tap('.print-toolbar-cancel');
        await tap('#btn-open-print');
        assert.equal(await zoom.getAttribute('aria-pressed'), 'false');
        assert.equal((await measure(page)).pan, 0);
        assert.deepEqual(errors, []);
        console.log('redesign mobile print: PASS');
    } finally {
        await browser.close();
    }
})().catch(e => { console.error(e); process.exitCode = 1; });
