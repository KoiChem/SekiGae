// node tests/print-isolation.browser.cjs (Playwright + Chrome, python3 + pypdf)
// Local files only, in a fresh context. No access to a real roster or printer.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { chromium } = require('playwright');

async function pdf(page, orientation = 'landscape') {
    // Chromium dispatches the native beforeprint/afterprint events during page.pdf.
    const input = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    const report = JSON.parse(execFileSync('python3', ['-c', `
from pypdf import PdfReader
import io, json, sys, unicodedata
pages = PdfReader(io.BytesIO(sys.stdin.buffer.read())).pages
text = unicodedata.normalize("NFKC", "".join(p.extract_text() for p in pages))
box = pages[0].mediabox
print(json.dumps([len(pages), round(float(box.width)), round(float(box.height)), text]))
`], { input }));
    const [count, width, height, raw] = report;
    const text = raw.replace(/[\s\x01]/g, '');
    assert.equal(count, 1, 'Only the seat sheet or a safe notice may print');
    const [w, h] = orientation === 'landscape' ? [842, 595] : [595, 842];
    assert.ok(Math.abs(width - w) < 2 && Math.abs(height - h) < 2, 'A4 ' + orientation);
    assert.doesNotMatch(text, /名簿データ|印刷・PDF|備考|全体ルール|NG\(|表に反映|PASTED|SECRET|HIDDEN/);
    return text;
}

(async () => {
    const browser = await chromium.launch({ channel: 'chrome' });
    try {
        const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(5000);
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.host !== 'seat.test' || !/^\/(sample\.html|index\.html|app\.js|styles\.css|meibo_sample\.json)$/.test(url.pathname)) return route.abort();
            return route.fulfill({ path: path.join(__dirname, '..', url.pathname) });
        });
        // The test double captures button execution; actual PDF generation uses Chromium below.
        await page.addInitScript(() => {
            window.printTitles = [];
            window.print = () => window.printTitles.push(document.title);
        });
        const click = name => page.getByRole('button', { name, exact: true }).click();
        const preview = () => click('印刷プレビュー');
        const close = () => click('印刷プレビューを閉じる');
        const block = async pattern => {
            await preview();
            await page.locator('#app-dialog').waitFor();
            assert.match(await page.locator('#app-dialog-message').innerText(), pattern);
            await click('OK');
            assert.equal(await page.locator('#print-overlay').isVisible(), false);
            const text = await pdf(page);
            assert.match(text, /印刷プレビュー/);
            assert.doesNotMatch(text, /3A\d\d|NEWNAME|OLDNAME|TESTCLASS|[XYZ]0[12]/);
        };
        const sampleSheet = async (orientation = 'landscape') => {
            const text = await pdf(page, orientation);
            assert.match(text, /少年ジャンプ/);
            for (let n = 1; n <= 39; n++) {
                const id = '3A' + String(n).padStart(2, '0');
                assert.equal(text.split(id).length - 1, 1, id + ' printed exactly once');
            }
            assert.equal(await page.title(), 'SekiGae サンプル版');
        };
        await page.goto('https://seat.test/sample.html');
        await click('サンプルを使い始める');
        await page.locator('#class-select').selectOption({ label: '少年ジャンプ' });
        await click('名簿管理');
        await preview();
        for (const orientation of ['landscape', 'portrait']) {
            await page.locator('input[name=print-orientation][value=' + orientation + ']').check();
            for (const student of [false, true]) {
                const button = page.locator('#btn-print-view-toggle');
                if (await button.getAttribute('aria-pressed') !== String(student)) await button.click();
                assert.equal(await page.locator('#print-root').evaluate(el => el.classList.contains('student-view')), student);
                await click('印刷・PDF');
                assert.match(await page.evaluate(() => window.printTitles.at(-1)), /^少年ジャンプ/);
                await sampleSheet(orientation);
                assert.equal(await page.locator('#tab-students').isVisible(), false);
            }
        }
        await page.locator('input[name=print-orientation][value=landscape]').check();
        const gap = page.locator('.print-gap-button').first();
        await gap.waitFor({ state: 'visible' });
        await gap.focus();
        assert.ok(await gap.evaluate(el => document.activeElement === el), 'gap focused before print');
        await sampleSheet();
        assert.ok(await gap.evaluate(el => document.activeElement === el), 'direct print retains keyboard focus');
        const multiplier = await gap.getAttribute('data-multiplier');
        await gap.press('Enter');
        await page.waitForFunction(before => document.querySelector('.print-gap-button')?.dataset.multiplier !== before, multiplier);
        await close();
        assert.equal(await page.locator('#tab-students').isVisible(), true);
        await sampleSheet();
        await click('座席表・設定');
        await sampleSheet();

        await page.goto('https://seat.test/index.html');
        await click('名簿管理');
        await page.locator('#class-name-input').fill('TESTCLASS');
        await click('クラス名を保存');
        const paste = page.locator('#import-tsv');
        await paste.fill('X01\tOLDNAME\t\t\tHIDDEN\t\tNG(X02)\nX02\tOTHER');
        await click('編集表に反映');
        await click('座席表・設定');
        await block(/配置|座席/);
        // Remove the NG rule before the intentionally adjacent two-person sort.
        await click('名簿管理');
        const cell = index => page.locator('#students-table tbody tr').first().locator('td').nth(index);
        await cell(6).fill('');
        await click('座席表・設定');
        await click('整列');
        await page.locator('button[onclick="executeSort()"]').click();
        await preview();
        await page.locator('#ps-print-attr1').uncheck();
        assert.match(await pdf(page), /OLDNAME/);
        await close();
        await click('座席を確定');
        await click('名簿管理');
        await cell(1).fill('NEWNAME');
        const before = await page.evaluate(() => JSON.stringify(localStorage));
        await block(/座席表・設定/);
        assert.equal(await cell(1).innerText(), 'NEWNAME');
        assert.equal(await page.evaluate(() => JSON.stringify(localStorage)), before);
        await cell(0).fill('X02');
        await block(/座席表・設定/);
        assert.equal(await cell(0).innerText(), 'X02');
        await cell(0).fill('X01');
        await click('座席表・設定');
        const changed = await pdf(page);
        assert.match(changed, /NEWNAME/);
        assert.doesNotMatch(changed, /OLDNAME/);
        // A stored seat snapshot may have an old name under a still-valid ID.
        await page.locator('#history-tools summary').click();
        await page.locator('#history-select').selectOption('');
        await page.locator('#history-select').selectOption('0');
        await block(/氏名/);
        await click('名簿管理');
        await click('座席表・設定');
        assert.match(await pdf(page), /NEWNAME/);
        await click('名簿管理');
        await paste.fill('Z01\tPASTED\tSECRET');
        await block(/表に反映/);
        await click('座席表・設定');
        await block(/表に反映/);
        assert.equal(await paste.inputValue(), 'Z01\tPASTED\tSECRET');
        await click('名簿管理');
        await paste.fill('');
        await page.locator('#rule-details summary').click();
        await page.locator('#overall-rules').fill('NG(X01,X02)');
        await block(/座席表・設定/);
        await page.locator('#overall-rules').fill('');
        await page.locator('#class-name-input').fill('UNSAVED');
        await block(/クラス名/);
        await page.locator('#class-name-input').fill('TESTCLASS');
        for (const defect of ['unknown', 'duplicate', 'inactive']) {
            await page.evaluate(defect => {
                previewAssignment = [...seatAssignment];
                const i = previewAssignment.findIndex(Boolean);
                if (defect === 'unknown') previewAssignment[i] = { id: 'Z02', name: 'SECRET' };
                if (defect === 'duplicate') previewAssignment[i] = previewAssignment.find((s, j) => s && j !== i);
                if (defect === 'inactive') inactiveSeats.add(i);
            }, defect);
            await block(/番号|無効|配置/);
            await page.evaluate(() => { previewAssignment = null; inactiveSeats.clear(); });
        }
        await preview();
        await page.evaluate(() => { seatAssignment[seatAssignment.findIndex(Boolean)] = null; });
        await click('印刷・PDF');
        await page.locator('#app-dialog').waitFor();
        assert.deepEqual(await page.evaluate(() => window.printTitles), []);
        assert.match(await pdf(page), /印刷プレビュー/);
        assert.deepEqual(errors, []);
        console.log('PASS: roster and seat tabs, A4 × 2, views × 2, native PDF, pending edits and print recheck');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
