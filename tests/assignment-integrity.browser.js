// Run from index.html with Playwright; only a fresh isolated browser and fictional students.
async page => {
    const base = new URL('./', page.url());
    const context = await page.context().browser().newContext({ hasTouch: true, viewport: { width: 1366, height: 900 } });
    const p = await context.newPage(), errors = [], checks = [];
    p.on('pageerror', e => errors.push(e.message));
    const check = (ok, message) => { if (!ok) throw new Error(message); checks.push(message); };
    const seat = index => p.locator(`#seat-grid .seat[data-index="${index}"]`);
    const mode = p.locator('#btn-edit-inactive');
    const snapshot = () => p.evaluate(() => JSON.stringify([
        previewAssignment, seatAssignment, [...inactiveSeats], histories, shuffleCandidates
    ]));
    const resize = async (cols, rows) => {
        await p.locator('#btn-seat-size').click();
        await p.locator('#seat-size-cols').selectOption(String(cols));
        await p.locator('#seat-size-rows').selectOption(String(rows));
        await p.locator('#seat-size-apply').click();
    };
    try {
        await p.goto(new URL('index.html', base).href);
        await p.getByRole('button', { name: '座席表・設定', exact: true }).click();
        await resize(4, 4);
        await p.locator('.tab-btn').nth(1).click();
        await p.locator('#import-tsv').fill(Array.from({length:16}, (_,i) => [
            String(i+1).padStart(2,'0'), '架空'+(i+1), 'かくう'+(i+1), i%2?'女':'男', '', '', i===0?'@(a1)':''
        ].join('\t')).join('\n'));
        await p.locator('button[onclick="applyTSVToTable()"]').click();
        await p.locator('.tab-btn').first().click();
        await p.locator('button[onclick="prepareShuffle(false)"]').click();
        await p.waitForFunction(() => !isCalculating && !!previewAssignment);
        check(await p.evaluate(() => previewAssignment.filter(Boolean).length===16 && previewAssignment[0].id==='01'), '16 shuffled students including fixed a1');
        const original = await snapshot();
        await seat(0).click();
        await seat(1).tap();
        check(await snapshot()===original, 'full-board mouse and touch taps preserve every student and candidate');
        await mode.click();
        await seat(0).click();
        await seat(1).press('Enter');
        check(await snapshot()===original && await p.locator('#alert-box[role=alert]').isVisible(), 'even explicit editing refuses occupied seats by mouse and keyboard');
        await p.keyboard.press('Escape');
        check(await mode.getAttribute('aria-pressed')==='false','Escape leaves layout editing');
        await p.evaluate(() => { window.__missing = previewAssignment[1]; previewAssignment[1]=null; });
        const incomplete = await snapshot();
        await p.locator('#btn-commit').click();
        check(await snapshot()===incomplete && (await p.locator('#alert-box').innerText()).includes('15/16'), 'missing student cannot be committed and can be recovered');
        await p.evaluate(() => { previewAssignment[1]=window.__missing; });
        await p.locator('#btn-commit').click();
        await p.reload();
        check(await p.evaluate(() => seatAssignment.filter(Boolean).length===16 && histories[0].assignment.filter(Boolean).length===16), 'complete history survives reload');
        const committed = await snapshot();
        await seat(0).click();
        await seat(0).click({button:'right'});
        await p.locator('#seat-track-modal').waitFor({state:'visible'});
        await p.locator('#seat-track-modal button[onclick="closeSeatTrackModal()"]').click();
        check(await snapshot()===committed,'committed placement and context-menu history are non-destructive');
        await seat(0).press('Enter');
        await seat(1).press('Space');
        await p.locator('#swap-confirm-proceed-btn').click();
        check(await p.evaluate(() => previewAssignment[1].id==='01' && !getAssignmentIntegrityError()), 'teacher can explicitly approve a fixed-seat swap');
        await p.locator('#btn-commit').click();
        check(await p.evaluate(() => histories[0].assignment[1].id==='01'), 'teacher-approved swap can still be confirmed');
        await p.locator('#history-select').selectOption('1');
        await resize(5, 4);
        await seat(4).click();
        check(await p.evaluate(() => !inactiveSeats.has(4)), 'a plain click cannot disable an empty seat after placement');
        await mode.click();
        await seat(4).press('Space');
        await seat(0).tap();
        check(await p.evaluate(() => inactiveSeats.has(4) && inactiveSeats.size===1 && !getAssignmentIntegrityError()),'layout editing changes only unoccupied seats');
        await mode.click();
        await seat(0).click();
        await seat(1).click();
        check(await p.evaluate(() => manualMoveSourceIdx===1), 'clicking another student changes relocation source');
        await seat(0).click();
        await seat(4).click();
        check(await p.evaluate(() => !previewAssignment && seatAssignment[0].id==='01' && !getAssignmentIntegrityError()), 'moving off the only permitted fixed seat remains blocked');
        const move = async () => {
            await seat(1).click();
            await seat(4).click();
            if (await p.locator('#swap-confirm-modal').isVisible()) await p.locator('#swap-confirm-proceed-btn').click();
        };
        await move();
        check(await p.evaluate(() => previewAssignment[4].id===seatAssignment[1].id && inactiveSeats.has(1) && !inactiveSeats.has(4) && !getAssignmentIntegrityError()), 'relocation always activates the target before finalization');
        await p.locator('#btn-undo-manual-swap').click();
        check(await p.evaluate(() => previewAssignment[1].id===seatAssignment[1].id && inactiveSeats.has(4) && !getAssignmentIntegrityError()), 'undo restores active seats and placement');
        await p.locator('#btn-cancel-preview').click();
        await move();
        await p.locator('#btn-commit').click();
        check(await p.evaluate(() => !!histories[0].assignment[4] && histories[0].inactiveSeats.includes(1)), 'moved student and new vacancy persist in history');
        await p.locator('#history-select').selectOption('2');
        check(await p.evaluate(() => NUM_COLS===4 && !getAssignmentIntegrityError() && seatAssignment[0].id==='01'), 'historical layout restores its own dimensions and active seats');
        await p.locator('.tab-btn').nth(1).click();
        await p.locator('#students-table tbody tr').nth(1).locator('td').first().fill('99');
        await p.locator('.tab-btn').first().click();
        check((await p.locator('#alert-box').innerText()).includes('15/16'), 'roster ID edit invalidates a formerly complete placement immediately');
        await p.locator('#history-select').selectOption('0');
        check(await p.evaluate(() => getAssignmentIntegrityError().includes('名簿にない') && currentStudents.some(s=>s.id==='99') && histories[0].assignment.some(s=>s?.id==='02')), 'old roster IDs never change the current roster or silently pass validation');

        await p.goto(new URL('sample.html',base).href);
        await p.getByRole('button',{name:'サンプルを使い始める'}).click();
        const first = await p.evaluate(() => seatAssignment.findIndex(Boolean));
        const sample = await snapshot();
        await seat(first).tap();
        check(await snapshot()===sample && await p.evaluate(() => !getAssignmentIntegrityError()),'sample entry retains all placements after tapping an occupied seat');
        for (const [width,height,layout] of [[1366,900,'landscape'],[768,1024,'portrait'],[390,844,'portrait']]) {
            await p.setViewportSize({width,height});
            await p.evaluate(l => applyUiLayoutMode(l,false),layout);
            const gap = await p.evaluate(() => {
                const a=document.querySelector('#btn-seat-size').getBoundingClientRect();
                const b=document.querySelector('#btn-edit-inactive').getBoundingClientRect();
                return Math.max(b.left-a.right,b.top-a.bottom);
            });
            check(gap>=6,`seat settings remain separated at ${width}px`);
        }
        check(!errors.length, 'no uncaught browser errors: '+errors.join('; '));
        return checks;
    } finally { await context.close(); }
}
