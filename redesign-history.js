// The legacy history select represents the live board (including its print title).
// Browsing another entry must not change that select, the board, or storage.
(() => {
    'use strict';
    const byId = id => document.getElementById(id);
    const live = byId('history-select');
    if (!live || !byId('btn-open-history') || byId('redesign-storage-error')) return;
    const dialog = document.createElement('dialog');
    dialog.id = 'seat-history-dialog';
    dialog.setAttribute('aria-labelledby', 'seat-history-title');
    dialog.innerHTML = `
        <header>
            <h2 id="seat-history-title">確定した履歴</h2>
            <button type="button" id="btn-history-close">閉じる</button>
        </header>
        <div class="sh-body">
            <div id="seat-history-record">
                <div class="sh-pick">
                    <button type="button" id="btn-history-older" aria-label="古い履歴へ">‹</button>
                    <select id="seat-history-select" aria-label="確定した配置を選んで見る"></select>
                    <button type="button" id="btn-history-newer" aria-label="新しい履歴へ">›</button>
                </div>
                <div class="sh-range">
                    <div id="seat-history-info" aria-live="polite"><span id="seat-history-caption"></span><span id="seat-history-view"></span></div>
                    <button type="button" id="btn-history-zoom" aria-pressed="false">拡大</button>
                </div>
                <div class="sh-window" tabindex="0" role="region" aria-label="履歴の座席表（閲覧のみ）">
                    <div class="sh-room">
                        <div class="sh-grid" role="list" aria-label="座席"></div>
                        <div class="sh-desk">教卓</div>
                    </div>
                </div>
            </div>
            <p id="seat-history-empty" hidden>座席を確定すると、ここに履歴が残ります。</p>
            <details>
                <summary>履歴の管理・Excel</summary>
                <div class="sh-actions">
                    <div class="sh-edit">
                        <label for="seat-history-name">この履歴の配置名</label>
                        <div class="sh-name">
                            <input id="seat-history-name" maxlength="10" placeholder="10文字まで">
                            <button type="button" id="btn-history-name">名前を保存</button>
                        </div>
                    </div>
                    <button type="button" id="btn-history-copy">この履歴の番号をコピー</button>
                    <button type="button" id="btn-history-copy-current">現在の盤面の番号をコピー</button>
                    <button type="button" id="btn-history-import">Excelの座席表を取り込む</button>
                    <button type="button" id="btn-history-delete">この履歴を削除</button>
                </div>
            </details>
        </div>
        <footer>
            <div id="seat-history-status" role="status"></div>
            <button type="button" id="btn-history-restore">この配置に戻す</button>
        </footer>`;
    document.body.append(dialog);
    const picker = byId('seat-history-select');
    const name = byId('seat-history-name');
    const status = byId('seat-history-status');
    const restore = byId('btn-history-restore');
    const viewport = dialog.querySelector('.sh-window');
    const room = dialog.querySelector('.sh-room');
    const grid = dialog.querySelector('.sh-grid');
    const zoom = byId('btn-history-zoom');
    const selected = () => histories[picker.value];
    let origin;
    let classId;

    function describe(entry) {
        const {cols, rows} = getHistoryDimensions(entry);
        const method = entry.isCheckerboard ? '市松' : entry.seed != null ? 'シャッフル' : '';
        return [entry.memo, method !== entry.memo ? method : '', entry.manuallyModified ? '手直し済み' : '',
            entry.date, cols + '列×' + rows + '行'].filter(Boolean).join(' ・ ');
    }

    function setZoom(on) {
        room.classList.toggle('sh-large', on);
        zoom.setAttribute('aria-pressed', String(on));
        zoom.textContent = on ? '全体' : '拡大';
        viewport.scrollTop = viewport.scrollLeft = 0;
    }

    function renderRecord() {
        const entry = selected();
        status.textContent = '';
        name.value = entry?.memo || '';
        byId('seat-history-empty').hidden = !!entry;
        for (const item of [byId('seat-history-record'), restore, dialog.querySelector('.sh-edit'),
            byId('btn-history-copy'), byId('btn-history-delete')]) item.hidden = !entry;
        grid.replaceChildren();
        if (!entry) return;
        const {cols, rows} = getHistoryDimensions(entry);
        const off = getInactiveSetForHistoryEntry(entry);
        const seats = entry.assignment;
        const valid = Array.isArray(seats) && seats.length === cols * rows
            && [...off].every(i => Number.isInteger(i) && i >= 0 && i < seats.length && !seats[i]);
        restore.disabled = byId('btn-history-copy').disabled = !valid;
        byId('btn-history-older').disabled = picker.selectedIndex >= picker.length - 1;
        byId('btn-history-newer').disabled = picker.selectedIndex <= 0;
        byId('seat-history-caption').textContent = describe(entry) + ' ｜ ';
        byId('seat-history-view').textContent = (isStudentView ? '生徒視点' : '教員視点')
            + ' ・ ' + (valid ? seats.filter(Boolean).length : '—') + '名';
        room.classList.toggle('sh-student', isStudentView);
        room.style.setProperty('--sh-cols', cols);
        if (!valid) {
            status.textContent = '履歴の座席数と配置が一致しないため、復元できません。';
            return;
        }
        for (let y = 0; y < rows; y++) {
            for (let x = 0; x < cols; x++) {
                const col = isStudentView ? cols - 1 - x : x;
                const row = isStudentView ? y : rows - 1 - y;
                const i = row * cols + col;
                const student = seats[i];
                const cell = document.createElement('div');
                cell.setAttribute('role', 'listitem');
                const label = off.has(i) ? '使わない席' : student ? student.id + ' ' + student.name : '空席';
                cell.title = GRID_COLUMNS[col] + (row + 1) + '　' + label;
                cell.setAttribute('aria-label', cell.title);
                if (student) {
                    const id = document.createElement('small');
                    id.textContent = student.id;
                    const full = document.createElement('strong');
                    full.textContent = student.name;
                    cell.append(id, full);
                } else if (off.has(i)) cell.className = 'sh-off';
                else cell.textContent = '空';
                grid.append(cell);
            }
        }
        viewport.scrollTop = viewport.scrollLeft = 0;
    }

    function populate(index) {
        picker.replaceChildren();
        histories.forEach((entry, i) => {
            const option = new Option(describe(entry), String(i));
            option.dataset.historyIndex = i;
            picker.add(option);
        });
        picker.selectedIndex = Math.min(index, picker.length - 1);
        renderRecord();
    }
    picker.onchange = renderRecord;
    byId('btn-history-older').onclick = () => { picker.selectedIndex++; renderRecord(); };
    byId('btn-history-newer').onclick = () => { picker.selectedIndex--; renderRecord(); };
    zoom.onclick = () => setZoom(!room.classList.contains('sh-large'));
    function close() {
        dialog.close();
        origin.setAttribute('aria-expanded', 'false');
        origin.focus({preventScroll:true});
        grid.replaceChildren();
        picker.replaceChildren();
        name.value = '';
        byId('seat-history-caption').textContent = '';
        byId('seat-history-view').textContent = '';
        status.textContent = '';
    }
    byId('btn-history-close').onclick = close;
    dialog.oncancel = event => { event.preventDefault(); close(); };
    dialog.onkeydown = event => {
        if (event.isComposing) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
        } else if (event.key === 'Tab') {
            const controls = [...dialog.querySelectorAll('button:enabled,select:enabled,input:enabled,summary,[tabindex="0"]')]
                .filter(control => control.getClientRects().length);
            const index = controls.indexOf(document.activeElement);
            if (event.shiftKey ? index <= 0 : index === controls.length - 1 || index < 0) {
                event.preventDefault();
                (event.shiftKey ? controls.at(-1) : controls[0]).focus();
            }
        }
    };
    window.openSeatHistoryBrowser = button => {
        if (dialog.open || button.disabled || isCalculating || exceptionMode || appDialogPending) return;
        origin = button;
        classId = appData.currentClassId;
        dialog.querySelector('details').open = false;
        setZoom(false);
        populate(Number(live.value) || 0);
        origin.setAttribute('aria-expanded', 'true');
        dialog.showModal();
        dialog.querySelector('.sh-body').scrollTop = 0;
        (selected() ? picker : byId('btn-history-close')).focus({preventScroll:true});
    };

    function unchanged(record) {
        return dialog.open && classId === appData.currentClassId && selected() === record
            && !isCalculating && !exceptionMode;
    }
    restore.onclick = async () => {
        const record = selected();
        if (!record || !unchanged(record)) return;
        const {cols,rows} = getHistoryDimensions(record);
        const count = shuffleCandidates.length;
        const draft = previewAssignment;
        const lines = [describe(record), '現在の座席をこの配置に戻します。'];
        if (!sameGridDimensions(record)) lines.push('座席数は' + NUM_COLS + '列×' + NUM_ROWS + '行から' + cols + '列×' + rows + '行に変わります。');
        const off = getInactiveSetForHistoryEntry(record);
        if (off.size !== inactiveSeats.size || [...off].some(i => !inactiveSeats.has(i))) {
            lines.push('「使わない席」の設定も履歴の状態に戻ります。');
        }
        if (draft) lines.push('未確定の変更は破棄されます。');
        if (count) lines.push('最近の候補' + count + '件がすべて消えます。');
        const roster = new Map(currentStudents.map(s => [normalizeRosterId(s.id), s]));
        const assigned = record.assignment.filter(Boolean);
        if (roster.size !== assigned.length || assigned.some(s => {
            const current = roster.get(normalizeRosterId(s.id));
            return !current || current.name !== s.name;
        })) {
            lines.push('現在の名簿と異なります。復元後、印刷前に配置の確認が必要です。');
        }
        if (!await appConfirm(lines.join('\n'), 'この配置に戻す')) return;
        if (!unchanged(record) || count !== shuffleCandidates.length || draft !== previewAssignment) {
            status.textContent = '編集中の配置が変わりました。いったん閉じて、もう一度選んでください。';
            return;
        }
        // Only the confirmed transaction reaches the application's save-first path.
        const previous = live.value;
        live.value = picker.value;
        if (applyHistorySelectionToBoard() === false) {
            live.value = previous;
            status.textContent = '保存できなかったため、現在の座席は変わっていません。';
            return;
        }
        syncHistoryMemoInput();
        updateHistorySelectTitle();
        updateDeskTitleDisplay();
        close();
    };

    // The legacy delete action reapplies a board. Management here saves only
    // the history collection, retaining the current candidate and undo stack.
    async function manage(remove) {
        const record = selected();
        if (!record || !unchanged(record)) return;
        const index = picker.selectedIndex;
        if (remove && !await appConfirm(describe(record) + '\nこの履歴を削除しますか？', '履歴を削除')) return;
        if (!unchanged(record)) return;
        const next = histories.slice();
        if (remove) next.splice(index, 1);
        else next[index] = {...record, memo:name.value.slice(0,10)};
        if (!saveCurrentClassData({histories:next})) {
            status.textContent = '履歴を保存できませんでした。';
            return;
        }
        const oldIndex = live.value === '' ? -1 : Number(live.value);
        const activeIndex = !remove ? oldIndex : oldIndex === index ? -1 : oldIndex > index ? oldIndex - 1 : oldIndex;
        histories = next;
        if (remove) invalidateManualSwapEvalCache();
        updateHistorySelect();
        live.value = live.dataset.appliedValue = activeIndex < 0 ? '' : String(activeIndex);
        syncHistoryMemoInput();
        updateHistorySelectTitle();
        updateDeskTitleDisplay();
        renderAssignments();
        populate(index);
        status.textContent = remove ? '履歴を削除しました。' : '配置名を保存しました。';
        if (remove) (selected() ? picker : byId('btn-history-close')).focus();
    }
    byId('btn-history-name').onclick = () => manage(false);
    byId('btn-history-delete').onclick = () => manage(true);

    // Excel always uses the teacher's perspective. An older grid can have a
    // different size, so never borrow or swap the main board's dimensions.
    async function copy(history) {
        const record = history ? selected() : null;
        const {cols,rows} = record ? getHistoryDimensions(record) : getGridDimensions();
        const seats = record ? record.assignment : previewAssignment || seatAssignment;
        const off = record ? getInactiveSetForHistoryEntry(record) : inactiveSeats;
        const values = seats.map((s,i) => {
            const id = String(s?.id ?? '').trim();
            return !id || off.has(i) ? '' : id.padStart(2, '0').slice(-2);
        });
        const lines = [];
        for (let r = rows - 1; r >= 0; r--) lines.push(values.slice(r*cols,(r+1)*cols).join('\t'));
        try {
            await copyTextToClipboardSafe(lines.join('\n'));
            status.textContent = (record ? 'この履歴' : '現在の盤面') + 'の番号下2桁を教員視点でコピーしました。';
        } catch {
            status.textContent = 'コピーできませんでした。ブラウザの権限を確認してください。';
        }
    }
    byId('btn-history-copy').onclick = () => copy(true);
    byId('btn-history-copy-current').onclick = () => copy(false);
    byId('btn-history-import').onclick = () => {
        close();
        openExcelImportModal();
        byId('excel-import-tsv').focus();
    };
})();
