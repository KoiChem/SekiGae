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
        if (error) return error.replace('「名簿管理」でクラス名を保存','「クラス管理」でクラス名を保存')
            .replaceAll('「名簿管理」','「名簿」').replaceAll('「座席表・設定」','「座席表」');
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
            <p class="sg-view-caption"></p>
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
            const first = target === gapClose ? gapList.querySelector('button') : byId('ps-color-swatch-1');
            const action = (first ?? target).getBoundingClientRect();
            const paper = root.getBoundingClientRect();
            const stageTop = stage.getBoundingClientRect().top;
            const needed = action.bottom + 10 - footer.getBoundingClientRect().top;
            const showPaper = Math.min(0, paper.top - stageTop);
            const maxShift = paper.bottom - stageTop - Math.min(paper.height, 176);
            stage.scrollTop += Math.min(Math.max(needed, showPaper), maxShift);
        }
    }

    // The same physical boundary IDs are used in both views and in saved class data.
    // Reorder the presentation, not the underlying gap widths.
    const gapDialog = byId('seat-gap-dialog');
    const boardGaps = byId('btn-seat-gaps');
    const editor = document.createElement('div');
    editor.className = 'sg-editor';
    editor.dataset.layout = 'list';
    editor.innerHTML = `
        <div class="sg-picker">
            <div class="sg-target"><strong aria-live="polite"></strong><span>印刷時の幅</span></div>
            <div class="sg-widths" role="group" aria-label="印刷時の幅">
                ${[1,3,5].map(value => `<button type="button" class="sg-width" data-mm="${value}">
                    <i aria-hidden="true" style="--sg-example:${value*2}px"></i>${value} mm</button>`).join('')}
            </div>
            <p class="sg-error" role="alert" hidden></p>
        </div>
        <div class="sg-chooser">
            <div class="sg-room" aria-hidden="true">
                <div class="sg-map"></div><span class="sg-desk">教卓</span>
            </div>
            <div class="sg-axes"></div>
        </div>
        <p class="sg-empty" hidden>調整できる座席の間隔はありません。</p>`;
    const chooser = editor.querySelector('.sg-chooser');
    const map = editor.querySelector('.sg-map');
    const axes = editor.querySelector('.sg-axes');
    const hoverMark = document.createElement('i');
    hoverMark.className = 'sg-aisle-hint';
    const picker = editor.querySelector('.sg-picker');
    const empty = editor.querySelector('.sg-empty');
    const gapError = editor.querySelector('.sg-error');
    const target = editor.querySelector('.sg-target strong');
    let selected = null;
    let selectedClass = null;
    let geometry = '';
    let mapWidth = 0;
    let mapHeight = 0;
    const gapName = (axis, index) => `${index+1}–${index+2}${axis === 'columns' ? '列' : '行'}の間`;
    const reversed = (axis, student) => axis === 'columns' ? student : !student;
    const currentView = () => mode() ? getPrintStudentView() : isStudentView;
    const isSameGap = (button, gap) =>
        gap && button.dataset.axis === gap.axis && Number(button.dataset.index) === gap.index;

    function selectBoundary(button) {
        if (!isSameGap(button,selected)) gapError.hidden = true;
        selected = {axis:button.dataset.axis,index:Number(button.dataset.index)};
        syncGapList();
    }

    function mapBoundaryAt(event) {
        if (editor.dataset.layout !== 'map') return null;
        // The same centered 44px hit width as each edge button. One nearest
        // boundary wins at a crossing; a tie favors the current selection.
        let best = null, distance = 22;
        for (const button of axes.querySelectorAll('.sg-boundary')) {
            const col = button.dataset.axis === 'columns';
            const r = button.getBoundingClientRect();
            const offset = Math.abs(col ? event.clientX-r.left-r.width/2 : event.clientY-r.top-r.height/2);
            if (offset < distance || offset === distance && (!best || isSameGap(button,selected))) {
                best = button;
                distance = offset;
            }
        }
        return best;
    }

    function showMapHint(button) {
        map.classList.toggle('sg-aiming',Boolean(button));
        if (!button || isSameGap(button,selected)) {
            hoverMark.remove();
            return;
        }
        const track = button.style.getPropertyValue('--sg-track');
        const col = button.dataset.axis === 'columns';
        hoverMark.style.gridColumn = col ? track : '1/-1';
        hoverMark.style.gridRow = col ? '1/-1' : track;
        if (!hoverMark.isConnected) map.append(hoverMark);
    }

    map.addEventListener('pointermove', event => {
        if (event.pointerType !== 'touch') showMapHint(mapBoundaryAt(event));
    });
    map.addEventListener('pointerleave', () => showMapHint(null));
    map.addEventListener('click', event => {
        const button = mapBoundaryAt(event);
        if (!button) return;
        selectBoundary(button);
        button.focus({preventScroll:true});
    });

    function syncEditorLayout() {
        if (!editor.getClientRects().length) return;
        // Seat tracks of at least 48px leave room for adjacent 44px targets,
        // even at the narrowest drawn gap. Include room padding and the side rail.
        // Keep list controls on short screens, even if the viewport is wide.
        const layout = chooser.getBoundingClientRect().width >= mapWidth + 72 &&
            document.documentElement.clientHeight >= mapHeight + 235 ? 'map' : 'list';
        if (layout === editor.dataset.layout) return;
        editor.dataset.layout = layout;
        showMapHint(null);
        const focused = document.activeElement;
        if (axes.contains(focused)) focused.scrollIntoView({block:'nearest',inline:'nearest'});
    }

    function buildGapList(b, student) {
        const key = [b.currMinC,b.currMaxC,b.currMinR,b.currMaxR,student].join('/');
        if (key === geometry) return null;
        geometry = key;
        editor.dataset.view = student ? 'student' : 'teacher';
        const previousFocus = axes.contains(document.activeElement) ? document.activeElement.dataset : null;
        const groups = document.createDocumentFragment();
        for (const axis of ['columns','rows']) {
            const col = axis === 'columns';
            const start = col ? b.currMinC : b.currMinR;
            const end = col ? b.currMaxC : b.currMaxR;
            if (start === end) continue;
            const group = document.createElement('div');
            const title = col ? '横（左から）' : '縦（上から）';
            const groupLabel = col ? '列と列の間、表示の左から' : '行と行の間、表示の上から';
            group.innerHTML = `<div class="sg-axis-label">${icon('SeparatorVertical',17)}${title}</div>
                <div class="sg-strip" role="group" aria-label="${groupLabel}"></div>`;
            group.dataset.axis = axis;
            const strip = group.lastElementChild;
            for (let position=0; position<end-start; position++) {
                const index = reversed(axis,student) ? end-1-position : start+position;
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'sg-boundary';
                button.dataset.axis = axis;
                button.dataset.index = String(index);
                button.style.setProperty('--sg-track', String(position*2+2));
                button.innerHTML = `${index+1}–${index+2}<small></small>`;
                button.addEventListener('click', () => selectBoundary(button));
                strip.append(button);
            }
            groups.append(group);
        }
        axes.replaceChildren(groups);
        const axisSize = n => n * 48 + (n - 1) * 9;
        mapWidth = axisSize(b.currMaxC-b.currMinC+1);
        mapHeight = axisSize(b.currMaxR-b.currMinR+1);
        chooser.style.setProperty('--sg-map-height',mapHeight+'px');
        return previousFocus ? {axis:previousFocus.axis,index:Number(previousFocus.index)} : null;
    }

    function drawRoom(b, student) {
        const gaps = getVisiblePrintGaps(b);
        // Keep small list-mode diagrams legible even with nine widened aisles.
        // In map mode, these same tracks also place the buttons exactly beside their aisles.
        const track = (axis, values) => {
            const visual = reversed(axis,student) ? values.slice().reverse() : values;
            return ['minmax(0,1fr)', ...visual.flatMap(n =>
                [`min(${n*1.5+1.5}px, ${n*.75+1.25}%)`, 'minmax(0,1fr)'])].join(' ');
        };
        chooser.style.setProperty('--sg-columns',track('columns',gaps.columns));
        chooser.style.setProperty('--sg-rows',track('rows',gaps.rows));
        const seats = document.createDocumentFragment();
        for (let r=b.currMinR; r<=b.currMaxR; r++) {
            for (let c=b.currMinC; c<=b.currMaxC; c++) {
                const seat = document.createElement('span');
                const x = student ? b.currMaxC-c : c-b.currMinC;
                const y = student ? r-b.currMinR : b.currMaxR-r;
                seat.style.gridColumn = String(x*2+1);
                seat.style.gridRow = String(y*2+1);
                if (inactiveSeats.has(r*NUM_COLS+c)) seat.className = 'sg-vacant';
                seats.append(seat);
            }
        }
        if (selected) {
            const aisle = document.createElement('i');
            aisle.className = 'sg-highlight';
            const col = selected.axis === 'columns';
            const start = col ? b.currMinC : b.currMinR;
            const end = col ? b.currMaxC : b.currMaxR;
            const pos = reversed(selected.axis,student) ? end-1-selected.index : selected.index-start;
            const trackNumber = pos*2+2;
            aisle.style.gridColumn = col ? String(trackNumber) : '1/-1';
            aisle.style.gridRow = col ? '1/-1' : String(trackNumber);
            seats.append(aisle);
        }
        map.replaceChildren(seats);
    }

    function syncGapList() {
        const b = getGridBoundaries();
        const student = currentView();
        if (selectedClass !== appData.currentClassId) {
            selectedClass = appData.currentClassId;
            selected = null;
        }
        const caption = (mode() ? gaps : gapDialog).querySelector('.sg-view-caption');
        const description = `${student ? '生徒視点' : '教員視点'}・${mode() ? 'プレビュー' : '座席表'}と同じ向き`;
        if (caption.textContent !== description) caption.textContent = description;
        const previousFocus = buildGapList(b,student);
        const buttons = [...axes.querySelectorAll('button')];
        const active = buttons.find(btn => isSameGap(btn,selected)) || buttons[0];
        picker.hidden = !active;
        empty.hidden = Boolean(active);
        if (!active) {
            selected = null;
            drawRoom(b,student);
            if (previousFocus) (mode() ? gapClose : gapDialog.querySelector('.sg-close')).focus({preventScroll:true});
            return;
        }
        const axis = active.dataset.axis;
        const index = Number(active.dataset.index);
        selected = {axis,index};
        for (const button of buttons) {
            const a = button.dataset.axis;
            const i = Number(button.dataset.index);
            const mm = printSeatGaps[a][i];
            button.setAttribute('aria-pressed',String(button === active));
            button.setAttribute('aria-label',`${gapName(a,i)}、印刷時 ${mm} mm`);
            button.querySelector('small').textContent = mm + ' mm';
        }
        if (mode()) {
            for (const wedge of root.querySelectorAll('.print-gap-button')) {
                wedge.classList.toggle('sg-current', isSameGap(wedge,selected));
            }
        }
        editor.dataset.axis = axis;
        const name = gapName(axis,index);
        if (target.textContent !== name) target.textContent = name;
        for (const button of editor.querySelectorAll('.sg-width')) {
            button.setAttribute('aria-pressed',String(Number(button.dataset.mm) === printSeatGaps[axis][index]));
        }
        drawRoom(b,student);
        syncEditorLayout();
        if (previousFocus) (buttons.find(btn=>isSameGap(btn,previousFocus)) || active).focus();
    }

    function mountEditor(host) {
        gapError.hidden = true;
        // The two view switches are outside the editor. Retain the selected
        // physical gap when closing and reopening it on the same class.
        if (editor.parentElement !== host) host.append(editor);
        syncGapList();
    }

    const gapResize = new ResizeObserver(() => {
        syncEditorLayout();
        if (!picker.hidden) editor.style.setProperty('--sg-picker-height',picker.offsetHeight+'px');
    });
    gapResize.observe(chooser);
    gapResize.observe(picker);
    window.addEventListener('resize', syncEditorLayout);

    // Do not mutate the live gaps before the class snapshot is committed.
    // Neither changing a gap nor clicking a paper marker changes placement.
    function setGap(axis,index,value,fromPaper) {
        if (isCalculating || exceptionMode || !['columns','rows'].includes(axis)
            || !Number.isInteger(index) || index < 0 || index >= printSeatGaps[axis].length
            || ![1,3,5].includes(value)) return;
        selected = {axis,index};
        const next = normalizePrintSeatGaps(printSeatGaps);
        gapError.hidden = true;
        if (next[axis][index] === value) return;
        next[axis][index] = value;
        if (!saveCurrentClassData({printSeatGaps:next})) {
            syncGapList();
            gapError.textContent = '間隔を保存できませんでした。変更前の幅を維持しています。';
            gapError.hidden = false;
            gapError.scrollIntoView({block:'nearest',inline:'nearest'});
            return;
        }
        printSeatGaps = next;
        updateGridRowsVisibility();
        autoFitText();
        if (mode()) renderPrintLayout(fromPaper ? selected : null);
        else syncGapList();
    }
    cyclePrintGap = function (axis,index) {
        const value = printSeatGaps[axis]?.[index];
        if (value !== undefined) setGap(axis,index,value === 1 ? 3 : value === 3 ? 5 : 1,true);
    };
    for (const button of editor.querySelectorAll('.sg-width')) {
        button.addEventListener('click', () => {
            if (selected) setGap(selected.axis,selected.index,Number(button.dataset.mm),false);
        });
    }
    boardGaps.addEventListener('click', () => {
        if (mode() || isCalculating || exceptionMode || gapDialog.open) return;
        mountEditor(gapDialog);
        gapDialog.showModal();
        syncEditorLayout();
        gapDialog.scrollTop = 0;
    });
    gapDialog.querySelector('.sg-close').addEventListener('click', () => gapDialog.close());
    gapDialog.addEventListener('close', () => boardGaps.focus({preventScroll:true}));
    gapDialog.addEventListener('keydown', e => {
        if (e.key === 'Escape') e.stopPropagation();
    });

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
            mountEditor(gapList);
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
        for (const wedge of root.querySelectorAll('.print-gap-button')) {
            const label = wedge.title.replaceAll('倍',' mm');
            wedge.title = label;
            wedge.setAttribute('aria-label', label);
        }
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
        const inactive = byId('btn-print-inactive-toggle');
        const frames = printInactiveMode === 'frame';
        inactive.innerHTML = action('SquareDashed', '使わない席', frames ? '枠のみ' : '非表示');
        inactive.setAttribute('aria-label', frames ? '使わない席は枠のみ。非表示に切り替えます' : '使わない席は非表示。枠のみに切り替えます');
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
