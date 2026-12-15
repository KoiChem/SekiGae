/* B案の印刷画面。紙面と印刷イベント（beforeprint/afterprint）は通常版と共通。
 * #print-preview-stage > #print-root は移動・ラップせず、補助UIをその外に置く。
 */
(() => {
    'use strict';
    const byId = id => document.getElementById(id);
    const stage = byId('print-preview-stage');
    const root = byId('print-root');
    const controls = byId('print-overlay');
    const panel = byId('print-settings-panel');
    const head = controls.querySelector('.print-toolbar-head');
    const title = byId('print-preview-title');
    const cancel = controls.querySelector('.print-toolbar-cancel');
    const footer = controls.querySelector('.print-toolbar-primary-actions');
    const print = controls.querySelector('.print-toolbar-print');
    const options = controls.querySelector('.print-toolbar-controls');
    const orientation = controls.querySelector('.print-orientation-options');
    const styleButton = byId('btn-print-settings-toggle');
    const notice = byId('print-advice');
    const mode = () => document.body.classList.contains('print-mode');
    // 画面の向きだけでなく、横持ちのスマホに相当する高さも判定する。CSSと同じ条件。
    const compact = window.matchMedia('(max-width: 619px), (max-width: 950px) and (max-height: 590px) and (orientation: landscape)');
    const icon = (name, size = 18) =>
        `<svg aria-hidden="true" focusable="false" class="b-icon" width="${size}" height="${size}" viewBox="0 0 24 24"><use href="#symbol-${name}"/></svg>`;
    const action = (name, label, value = '') =>
        icon(name) + label + `<span>${value}</span>` + icon('ChevronRight', 15);

    // 番号順の案だけは、整列後に追加された必須条件を「座席を確定」と同じく再検査。
    // 手動で了承した例外や、有効な案の試し刷りには追加の制約をかけない。
    const originalPrintError = getPrintError;
    getPrintError = function () {
        const error = originalPrintError();
        if (error) return error;
        if (previewAssignment && previewAssignment === sortPreview && !validateSortAssignment(previewAssignment)) {
            return '番号順の配置が必須ルールを満たしません。配置し直してから印刷してください。';
        }
        return '';
    };

    // 番号コピーは選択した履歴を優先する従来仕様。紙面とPDF名は現在の配置だけを表す。
    const historyMemo = getSelectedHistoryMemoForDesk;
    getSelectedHistoryMemoForDesk = function () {
        const selected = getSelectedHistoryEntry();
        return !previewAssignment && selected && historyMatchesCurrentBoard(selected) ? historyMemo() : '';
    };

    document.querySelector('.tab-header').after(stage);
    stage.setAttribute('aria-labelledby', title.id);
    stage.setAttribute('role', 'region');
    title.tabIndex = -1;
    title.setAttribute('role', 'heading');
    title.setAttribute('aria-level', '1');
    const state = document.createElement('span');
    state.className = 'bp-state';
    const zoomRow = document.createElement('div');
    zoomRow.className = 'bp-zoom-row';
    const zoom = document.createElement('button');
    zoom.type = 'button';
    zoom.id = 'bp-zoom-toggle';
    zoom.className = 'btn btn-outline';
    zoom.setAttribute('aria-controls', root.id);
    zoomRow.append(zoom);
    head.append(state, zoomRow, cancel);
    footer.classList.add('bp-footer');
    print.innerHTML = icon('Printer', 22) + '印刷・PDF';
    const lowerCancel = document.createElement('button');
    lowerCancel.type = 'button';
    lowerCancel.className = 'btn btn-outline bp-lower-cancel';
    lowerCancel.addEventListener('click', () => togglePrintMode());
    const summary = document.createElement('div');
    summary.className = 'bp-summary';
    footer.prepend(summary, lowerCancel);
    const stats = document.createElement('div');
    stats.className = 'bp-stats';
    stats.innerHTML = `
        <div>${icon('CircleCheck', 16)}配置人数<strong id="bp-placed"></strong></div>
        <div>${icon('LayoutGrid', 16)}有効座席<strong id="bp-seats"></strong></div>
        <span id="bp-gender"></span>`;
    stage.prepend(head);
    stage.append(controls, footer);
    controls.prepend(stats);
    orientation.append(orientation.querySelector('[value="portrait"]').parentElement);
    for (const label of orientation.querySelectorAll('label')) {
        const input = label.querySelector('input');
        const paper = document.createElement('span');
        paper.className = 'bp-paper-icon';
        label.insertBefore(paper, input.nextSibling);
        label.insertAdjacentHTML('beforeend', icon('Check', 14));
    }
    const gapButton = document.createElement('button');
    gapButton.type = 'button';
    gapButton.id = 'bp-gap-toggle';
    gapButton.className = 'btn btn-outline print-toolbar-btn';
    gapButton.setAttribute('aria-expanded', 'false');
    gapButton.setAttribute('aria-controls', 'bp-gaps');
    gapButton.innerHTML = action('SeparatorVertical', '座席の間隔');
    styleButton.innerHTML = action('Type', '印刷項目・書式');
    options.append(gapButton, styleButton);
    const gaps = document.createElement('section');
    gaps.id = 'bp-gaps';
    gaps.hidden = true;
    gaps.innerHTML = `
        <div class="print-settings-panel-head">
            <h2>座席の間隔</h2>
            <button class="btn btn-outline bp-gap-close" type="button">${icon('ArrowLeft', 16)}戻る</button>
            <p>教卓から見た列・行の間隔</p>
        </div>
        <div class="bp-gap-list"></div>`;
    const gapList = gaps.querySelector('.bp-gap-list');
    const gapClose = gaps.querySelector('.bp-gap-close');
    const styleClose = document.createElement('button');
    styleClose.type = 'button';
    styleClose.className = 'btn btn-outline bp-style-close';
    styleClose.innerHTML = icon('ArrowLeft', 16) + '戻る';
    panel.querySelector('h2').after(styleClose);
    gapClose.setAttribute('aria-label', '座席の間隔から印刷設定に戻る');
    styleClose.setAttribute('aria-label', '印刷項目・書式から印刷設定に戻る');
    controls.append(gaps, panel);
    stage.insertBefore(notice, footer);
    let opening = false;
    let lastTrigger = null;
    let zoomed = false;
    function setZoom(next) {
        zoomed = next;
        zoom.setAttribute('aria-pressed', String(next));
        zoom.innerHTML = next ? icon('ZoomOut', 18) + '全体表示' : icon('ZoomIn', 18) + '拡大';
        root.classList.toggle('bp-zoomed', next);
        if (next) {
            root.tabIndex = 0;
            root.setAttribute('role', 'region');
            root.setAttribute('aria-label', '座席表を拡大表示中。上下左右にスクロールできます');
        } else {
            root.scrollTo(0, 0);
            root.removeAttribute('tabindex');
            root.removeAttribute('role');
            root.removeAttribute('aria-label');
        }
    }
    setZoom(false);
    zoom.addEventListener('click', () => {
        const next = !zoomed;
        setZoom(next);
        applyPrintScreenScale();
        revealPaper();
    });
    function revealPaper() {
        const area = stage.getBoundingClientRect();
        const paper = root.getBoundingClientRect();
        const low = footer.getBoundingClientRect().top - Math.min(160, paper.height);
        if (paper.top < area.top) stage.scrollTop += paper.top - area.top;
        else if (paper.top > low) stage.scrollTop += paper.top - Math.max(area.top, low);
    }
    function focusOption(target, openingPanel) {
        target.focus({preventScroll: true});
        if (!openingPanel) {
            target.scrollIntoView({block: 'nearest'});
        } else if (compact.matches) {
            // 試しに間隔・書式を開いた直後、紙面を飛ばさず最初の設定を見せる。
            const first = target === gapClose ? gapList.querySelector('button') : byId('ps-print-id');
            const action = (first ?? target).getBoundingClientRect();
            const paper = root.getBoundingClientRect();
            const stageTop = stage.getBoundingClientRect().top;
            const needed = action.bottom + 10 - footer.getBoundingClientRect().top;
            const showPaper = Math.min(0, paper.top - stageTop);
            const maxShift = paper.bottom - stageTop - Math.min(paper.height, 176);
            stage.scrollTop += Math.min(Math.max(needed, showPaper), maxShift);
        }
    }

    // 紙面上の楔はそのまま使える。縮小時にも押しやすい同じ操作を右／下にも用意。
    function buildGapList() {
        gapList.replaceChildren();
        const bounds = getGridBoundaries();
        for (const axis of ['columns', 'rows']) {
            const column = axis === 'columns';
            const start = column ? bounds.currMinC : bounds.currMinR;
            const end = column ? bounds.currMaxC : bounds.currMaxR;
            if (start === end) continue;
            const group = document.createElement('div');
            const caption = document.createElement('b');
            const unit = column ? '列' : '行';
            caption.textContent = column ? '左から' : '手前から';
            group.append(caption);
            for (let i = start; i < end; i++) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'btn btn-outline bp-gap-action';
                button.dataset.axis = axis;
                button.dataset.index = String(i);
                button.innerHTML = `${i+1}・${i+2}${unit}間<span></span>`;
                button.addEventListener('click', () => cyclePrintGap(axis, i));
                group.append(button);
            }
            gapList.append(group);
        }
    }

    function syncGapList() {
        for (const button of gapList.querySelectorAll('button')) {
            const value = printSeatGaps[button.dataset.axis][Number(button.dataset.index)];
            button.querySelector('span').textContent = value + 'mm';
            button.classList.toggle('bp-wide', value !== 1);
        }
    }

    function showOptions() {
        const expanded = !gaps.hidden || !panel.hidden;
        stats.hidden = options.hidden = expanded;
        controls.scrollTop = 0;
    }
    function setGapPanel(open) {
        gaps.hidden = !open;
        root.classList.toggle('bp-gap-mode', open);
        gapButton.setAttribute('aria-expanded', String(open));
        if (open) {
            buildGapList();
            syncGapList();
        }
        showOptions();
        focusOption(open ? gapClose : gapButton, open);
        applyPrintScreenScale();
    }
    gapButton.addEventListener('click', () => setGapPanel(true));
    gapClose.addEventListener('click', () => setGapPanel(false));
    styleClose.addEventListener('click', () => togglePrintSettingsPanel(false));
    // 色を確定するとチップがDOMから消える。次のEscは印刷全体でなく書式だけを閉じる。
    const closePalette = closePrintColorPalette;
    closePrintColorPalette = function (returnFocus = false) {
        closePalette(returnFocus || document.activeElement?.matches('#ps-color-palette .color-palette-chip'));
    };
    const nativeSettings = togglePrintSettingsPanel;
    togglePrintSettingsPanel = function (forceOpen) {
        // 通常版は入場時に設定へフォーカスする。B案は紙面を先に見せる。
        const open = !opening && (typeof forceOpen === 'boolean' ? forceOpen : panel.hidden);
        if (!open) closePrintColorPalette();
        if (!open) options.hidden = false;
        nativeSettings(open);
        showOptions();
        if (opening) return;
        focusOption(open ? styleClose : styleButton, open);
    };
    stage.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return;
        if (!byId('ps-color-palette').hidden) closePrintColorPalette(true);
        else if (!gaps.hidden) setGapPanel(false);
        else if (!panel.hidden) togglePrintSettingsPanel(false);
        else return; // 印刷画面を閉じる既存のEscへ
        e.preventDefault();
    });

    function updateChrome() {
        const draft = Boolean(previewAssignment);
        state.classList.toggle('bp-draft', draft);
        state.innerHTML = draft ? icon('CircleDashed', 15) + '未確定' :
            currentStudents.length ? icon('CircleCheck', 15) + '確定済み' : icon('LayoutGrid', 15) + '空の座席表';
        const count = (previewAssignment || seatAssignment).filter(Boolean).length;
        byId('bp-placed').innerHTML = `${count} / ${currentStudents.length}<small>名</small>`;
        byId('bp-seats').innerHTML = `${TOTAL_SEATS - inactiveSeats.size}<small>席</small>`;
        const boys = currentStudents.filter(s => s.gender === '男').length;
        const girls = currentStudents.filter(s => s.gender === '女').length;
        byId('bp-gender').textContent = boys || girls ? `男子 ${boys}名　女子 ${girls}名` : '';
        byId('btn-print-view-toggle').innerHTML = action('ArrowDownUp', '視点', getPrintStudentView() ? '生徒視点' : '教員視点');
        byId('btn-print-inactive-toggle').innerHTML = action('SquareDashed', '空席', printInactiveMode === 'frame' ? '枠表示' : '非表示');
        summary.innerHTML = icon('FileText', 15) + (printOrientation === 'portrait' ? 'A4縦' : 'A4横') + '　1ページ';
        gapButton.disabled = !root.querySelector('.print-gap-button');
        if (!gaps.hidden) syncGapList();
    }

    const render = renderPrintLayout;
    renderPrintLayout = function (focusGap = null) {
        // 一覧操作のあと、紙面側の小さな楔へフォーカスを飛ばさない。
        render(gapList.contains(document.activeElement) ? null : focusGap);
        if (mode()) {
            updateChrome();
            if (compact.matches) applyPrintScreenScale();
        }
    };
    const toggle = togglePrintMode;
    togglePrintMode = function () {
        opening = !mode();
        const trigger = document.activeElement;
        const backLabel = byId('tab-students').classList.contains('active') ? '名簿に戻る' : '座席表に戻る';
        if (opening) {
            setZoom(false);
            gaps.hidden = true;
            root.classList.remove('bp-gap-mode');
            gapButton.setAttribute('aria-expanded', 'false');
        }
        try {
            toggle();
            if (opening && mode()) {
                lastTrigger = trigger?.closest('button');
                lowerCancel.innerHTML = icon('ArrowLeft', 16) + backLabel;
                cancel.innerHTML = icon('ArrowLeft', 16) + `<span class="bp-back-label">${backLabel}</span>`;
                cancel.setAttribute('aria-label', backLabel);
                cancel.title = backLabel;
                title.focus({preventScroll:true});
                stage.scrollTop = 0;
            } else if (!opening && !mode()) {
                setZoom(false);
                closePrintColorPalette();
                if (lastTrigger?.getClientRects().length) lastTrigger.focus();
                lastTrigger = null;
            }
        } finally {
            opening = false;
        }
    };

    // 寸法は紙面の実寸ではなく、余白10mmを含めたプレビューの縮尺だけを調整。
    // ネイティブ印刷時は共通の同期フィットに任せる。
    updatePrintPreviewChromeLayout = function () {
        if (!mode()) return;
        if (compact.matches) applyPrintScreenScale();
        else requestAnimationFrame(() => applyPrintScreenScale());
    };
    applyPrintScreenScale = function () {
        if (!mode() || document.body.matches('.print-preparing, .print-sheet-ready')) return;
        const page = root.querySelector('.print-page');
        const shell = root.querySelector('.print-page-shell');
        if (!page || !shell || !root.clientWidth) return;
        const margin = 10 * 96 / 25.4;
        let scale;
        if (compact.matches) {
            // 枠のサイズは用紙幅だけで決定。用紙の向きや表示倍率を変えずに下の設定を展開できる。
            const reserve = 24; // 紙の周囲に間隔調整の楔（24px）を置くための余地
            const fit = Math.max(0.01, Math.min(1, (root.offsetWidth - 2 * reserve - 1) / (page.offsetWidth + 2 * margin)));
            scale = fit * (zoomed ? 2 : 1);
            root.style.setProperty('--bp-fit-height', Math.ceil((page.offsetHeight + 2 * margin) * fit + 2 * reserve) + 'px');
            root.style.setProperty('--bp-paper-inset', (margin * scale + reserve) + 'px');
            root.style.setProperty('--bp-paper-width', page.offsetWidth * scale + 'px');
            root.style.setProperty('--bp-paper-height', page.offsetHeight * scale + 'px');
        } else {
            if (zoomed) setZoom(false);
            const reserve = gaps.hidden ? (root.clientWidth >= 920 && root.clientHeight >= 640 ? 30 : 10) : 34;
            scale = Math.max(0.01, Math.min(1,
                (root.clientWidth - reserve * 2) / (page.offsetWidth + 2 * margin),
                (root.clientHeight - reserve * 2) / (page.offsetHeight + 2 * margin)));
        }
        printScreenScale = scale;
        page.style.transformOrigin = 'top left';
        page.style.transform = `scale(${scale})`;
        shell.style.width = page.offsetWidth * scale + 'px';
        shell.style.height = page.offsetHeight * scale + 'px';
        positionPrintGapControls();
    };
    new ResizeObserver(() => applyPrintScreenScale()).observe(root);
    compact.addEventListener('change', updatePrintPreviewChromeLayout);
    // 全面操作ボタンの位置が変わらないため、入口のダブルクリックや長押しでは印刷しない。
    print.addEventListener('click', e => {
        if (e.detail > 1) { e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
    print.addEventListener('keydown', e => {
        if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
    });
})();
