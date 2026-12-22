// node tests/redesign-print.browser.cjs (Playwright + Chrome, python3 + pypdf)
// A4 previews and Ctrl/Command-P in index.html. Synthetic data; no real printer.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { chromium } = require('playwright');

async function pdf(page, orientation = 'landscape') {
    const input = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    const [pages, width, height, raw] = JSON.parse(execFileSync('python3', ['-c', `
from pypdf import PdfReader
import io, json, sys, unicodedata
pages = PdfReader(io.BytesIO(sys.stdin.buffer.read())).pages
box = pages[0].mediabox
text = unicodedata.normalize("NFKC", "".join(p.extract_text() for p in pages))
print(json.dumps([len(pages), round(float(box.width)), round(float(box.height)), text]))
`], { input }));
    assert.equal(pages, 1);
    const [w, h] = orientation === 'landscape' ? [842, 595] : [595, 842];
    assert.ok(Math.abs(width - w) < 2 && Math.abs(height - h) < 2);
    const text = raw.replace(/[\s\x01]/g, '');
    assert.doesNotMatch(text, /名簿データ|印刷・PDF|配置人数|全体ルール|NG\(|HIDDEN|SECRET|OLDMEMO/);
    return text;
}

(async () => {
    const browser = await chromium.launch({ channel: 'chrome' });
    try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        const errors = [];
        page.setDefaultTimeout(5000);
        page.on('pageerror', e => errors.push(e.message));
        await page.route('**/*', route => {
            const u = new URL(route.request().url());
            if (u.host !== 'print.test' || !/^\/[\w.-]+\.(?:html|js|css)$/.test(u.pathname)) return route.abort();
            return route.fulfill({ path: path.join(__dirname, '..', u.pathname) });
        });
        const go = selector => page.locator(selector).click();
        const esc = () => page.keyboard.press('Escape');
        const ids = Array.from({ length: 40 }, (_, i) => 'S' + String(i + 1).padStart(2, '0'));
        const sheet = async orientation => assert.deepEqual(((await pdf(page, orientation)).match(/S\d{2}/g) || []).sort(), ids);
        await page.goto('https://print.test/index.html');
        await page.evaluate(ids => {
            applyParsedRosterRows(ids.map(id => ({ id, name: '架空', kana: 'かくう', gender: '', attr1: 'HIDDEN', attr2: 'SECRET', flags: '' })), 'replace');
            switchTab('tab-main');
            inactiveSeats = new Set([36, 41]);
            let n = 0;
            seatAssignment = Array.from({ length: 42 }, (_, i) => inactiveSeats.has(i) ? null : currentStudents[n++]);
            [seatAssignment[1], seatAssignment[38]] = [seatAssignment[38], seatAssignment[1]];
            histories = [{ ...getGridDimensions(), assignment: seatAssignment.slice(), inactiveSeats: [...inactiveSeats], memo: 'OLDMEMO' }];
            updateHistorySelect();
            const settings = readSeatAppearanceSettingsFromMainUi();
            settings.seatLayoutFields.forEach(field => { field.print = ['id', 'name', 'kana'].includes(field.key); });
            writeSeatAppearanceSettingsToMainUi(settings);
            renderAssignments();
            updateCounters();
            executeSort();
        }, ids);
        // The number export still uses the selected history; trial printing must not.
        assert.deepEqual(await page.evaluate(() => [getTailExportSource().memo, buildPrintFilenameBase() === getCurrentClassName()]), ['OLDMEMO', true]);
        await go('#btn-trial-print');
        assert.match(await page.locator('.bp-state').innerText(), /未確定/);
        for (const [width, height] of [[1440, 900], [900, 1440], [320, 568]]) {
            await page.setViewportSize({ width, height });
            await page.waitForFunction(() => {
                const root = document.querySelector('#print-root').getBoundingClientRect();
                const paper = document.querySelector('.print-page').getBoundingClientRect();
                return paper.width > 180 && paper.x >= root.x && paper.right <= root.right &&
                    paper.y >= root.y && paper.bottom <= root.bottom && document.documentElement.scrollWidth <= innerWidth;
            });
        }
        await page.setViewportSize({ width: 900, height: 1440 });
        await go('#btn-print-settings-toggle');
        await page.locator('#ps-print-kana').uncheck();
        assert.equal(await page.locator('#print-seat-grid [data-row-key=kana]').count(), 0);
        await page.locator('#ps-print-kana').check();
        assert.equal(await page.locator('#print-seat-grid [data-row-key=kana]').count(), 40);
        await page.locator('#ps-color-swatch-3').press('Enter');
        await page.locator('#ps-color-palette .color-palette-chip').nth(5).press('Enter');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'ps-color-swatch-3');
        await esc();
        assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-print-settings-toggle');
        await go('#bp-gap-toggle');
        const gap = page.locator('.print-gap-button').first();
        await gap.press('Enter');
        assert.equal(await gap.getAttribute('data-multiplier'), '3');
        await page.locator('#bp-gaps .sg-width[data-mm="5"]').press('Enter');
        assert.equal(await gap.getAttribute('data-multiplier'), '5');
        await esc();
        for (const orientation of ['portrait', 'landscape']) {
            await page.locator('input[name=print-orientation][value=' + orientation + ']').check();
            for (const student of [true, false]) {
                await go('#btn-print-view-toggle');
                assert.equal(await page.locator('#print-root').evaluate(el => el.classList.contains('student-view')), student);
                await sheet(orientation);
            }
        }
        await esc();

        // A new NG after sorting does not alter the number preview or the native PDF.
        await page.evaluate(() => {
            document.getElementById('overall-rules').value = 'NG(S01,S02)';
            finishRosterCommitFromTable(buildTempStudentsFromRosterTable());
        });
        assert.deepEqual(await page.evaluate(() => [validatePlacementRulesForAssignment(previewAssignment), getPrintError()]), [false, '']);
        await go('#btn-open-print');
        await sheet('landscape');
        await esc();
        await sheet('landscape');

        // A missing pupil is a data error, not a rule: native PDF must be blocked.
        await page.evaluate(() => { window.omittedPupil = previewAssignment[0]; previewAssignment[0] = null; });
        const blocked = await pdf(page);
        assert.match(blocked, /印刷を中止/);
        assert.doesNotMatch(blocked, /S\d{2}|架空/);
        await page.evaluate(() => { previewAssignment[0] = window.omittedPupil; });

        // An explicitly acknowledged manual exception remains printable.
        await page.evaluate(() => { cancelPreview(); requestSeatDrop(38, 1); });
        await go('#swap-confirm-proceed-btn');
        assert.deepEqual(await page.evaluate(() => [validatePlacementRulesForAssignment(previewAssignment), getPrintError()]), [false, '']);
        await go('#btn-trial-print');
        await sheet();
        await esc();
        assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-trial-print');
        assert.deepEqual(errors, []);
        console.log('redesign print: PASS');
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
