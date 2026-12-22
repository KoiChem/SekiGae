// The workbench owns presentation only. app.js remains the source of truth for
// roster edits, assignments, undo, validation, print settings and persistence.
(() => {
    'use strict';
    if (document.body.inert || !window.onload) return;
    const byId = id => document.getElementById(id);
    const one = s => document.querySelector(s);
    const all = s => Array.from(document.querySelectorAll(s));
    const students = byId('tab-students');
    const main = byId('tab-main');
    const paste = byId('import-tsv');
    const preview = byId('paste-preview');
    const grid = byId('seat-grid');
    const body = document.body;
    const isPrinting = () => body.classList.contains('print-mode');
    const isRoster = () => students.classList.contains('active');
    const set = (id, value) => {
        const element = byId(id);
        if (element.textContent !== String(value)) element.textContent = value;
    };
    const expanded = (id, value) => byId(id).setAttribute('aria-expanded', String(value));
    function icon(name, size = 18) {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        const use = document.createElementNS(ns, 'use');
        svg.setAttribute('class', 'b-icon');
        svg.setAttribute('width', size);
        svg.setAttribute('height', size);
        svg.setAttribute('aria-hidden', 'true');
        use.setAttribute('href', '#symbol-' + name);
        svg.append(use);
        return svg;
    }
    function label(id, glyph, value) {
        const element = byId(id);
        if (element.textContent !== value || !element.querySelector('svg')) {
            element.replaceChildren(icon(glyph), document.createTextNode(value));
        }
    }
    function badge(id, value, tone) {
        const el = byId(id);
        el.hidden = !value;
        if (!value || (el.dataset.tone === tone && el.textContent === value)) return;
        el.dataset.tone = tone;
        const glyph = { warning: 'CircleDashed', pending: 'ClipboardPaste', done: 'CircleCheck', error: 'CircleAlert' }[tone] || 'CircleDashed';
        el.replaceChildren(icon(glyph, 16), document.createTextNode(value));
    }

    // Keep the two original class selectors and their change handlers, with one
    // current control in the same header position across both workspaces.
    const menus = { 'data-tools': 'btn-open-data', 'class-tools': 'btn-class-tools', 'orientation-tools': 'btn-open-other' };
    function toggleMenu(target = '', focus = false) {
        for (const [id, trigger] of Object.entries(menus)) {
            const el = byId(id);
            const wasOpen = !el.hidden;
            const open = !wasOpen && target === id;
            el.hidden = !open;
            expanded(trigger, open);
            if (focus && wasOpen && !target) byId(trigger).focus({preventScroll:true});
            if (open) {
                el.scrollTop = 0;
                one('.b-class-name').textContent = getCurrentClassName();
                el.querySelector('button').focus({preventScroll:true});
            }
        }
    }
    // Menus close when a dialog opens; restore focus to a visible trigger,
    // not to a now-hidden item, when the user cancels out of that dialog.
    let menuReturn = null;
    document.addEventListener('click', e => {
        const menu = e.target.closest('.b-popover');
        if (menu && e.target.closest('button')) menuReturn = byId(menus[menu.id]);
    }, true);
    document.addEventListener('focusin', e => {
        if (!e.target.closest('dialog,.modal-overlay,.b-popover')) menuReturn = null;
    });
    document.addEventListener('close', e => {
        // Chrome may still report the closed dialog's cancel button until blur.
        const orphaned = document.activeElement === body || e.target.contains(document.activeElement);
        if (menuReturn && orphaned && !one('dialog[open],.modal-overlay[style*="flex"]')) {
            menuReturn.focus({preventScroll:true});
        }
    }, true);
    for (const [id, trigger] of Object.entries(menus)) {
        byId(trigger).addEventListener('click', () => toggleMenu(id));
        byId(id).addEventListener('click', e => {
            const button = e.target.closest('button');
            if (!button || button.closest('dialog')) return;
            if (button.matches('.b-close')) toggleMenu('', true);
            else if (!button.matches('#btn-auto-layout, #btn-ui-layout-toggle')) toggleMenu();
        });
    }
    document.addEventListener('pointerdown', e => {
        if (!e.target.closest('.b-popover,#btn-open-data,#btn-open-other,#btn-class-tools')) toggleMenu();
    });
    document.addEventListener('focusin', e => {
        if (!e.target.closest('.b-popover,#btn-open-data,#btn-open-other,#btn-class-tools')) toggleMenu();
    });
    byId('class-name-input').addEventListener('input', () => {
        if (isRoster()) updateRosterStatus();
        else updateBoard();
    });

    const pendingClassName = () => byId('class-name-input').value.trim() !== getCurrentClassName().trim();
    function editClassName() {
        if (byId('class-tools').hidden) toggleMenu('class-tools');
        byId('class-name-input').focus();
    }
    const saveName = saveClassName;
    saveClassName = function() {
        saveName();
        if (!isRoster()) updateBoard();
    };
    function syncNav() {
        const printing = isPrinting();
        const roster = isRoster();
        byId('class-select').hidden = roster;
        byId('class-select-students').hidden = !roster;
        for (const id of ['class-select','class-select-students','btn-open-data','btn-open-other','btn-class-tools']) {
            byId(id).disabled = printing;
        }
        for (const button of all('.tab-header nav button')) {
            const selected = printing ? button.id === 'btn-open-print' : button.getAttribute('aria-controls') === (roster ? 'tab-students' : 'tab-main');
            button.classList.toggle('active', selected);
            button.setAttribute('aria-pressed', String(selected));
        }
        if (printing) toggleMenu();
    }
    const nativeSwitch = switchTab;
    switchTab = function(tabId, event, options) {
        if (exceptionMode || isCalculating) return;
        if (isPrinting()) togglePrintMode();
        if (tabId === 'tab-main' && isRoster() && !options?.skipRosterDirtyPrompt && paste.value.trim()) {
            // No silent discard or implicit save of unreviewed pasted text.
            showPaste();
            showFormNotice('貼り付けを確認するか、「クリア」で取り消してください。','warning');
            byId('btn-roster-import').focus({preventScroll:true});
            byId('roster-alert').scrollIntoView({block:'nearest'});
            return;
        }
        if (tabId === 'tab-main' && isRoster() && !options?.skipRosterDirtyPrompt) {
            if (pendingClassName()) {
                editClassName();
                return;
            }
            openPanel();
        }
        const result = nativeSwitch(tabId, event, options);
        syncNav();
        return result;
    };
    const originalLoad = loadCurrentClassData;
    loadCurrentClassData = function(...args) {
        const result = originalLoad(...args);
        openPanel();
        const hasTable = Boolean(getRosterTableBody().rows.length);
        students.dataset.view = hasTable ? 'edit' : 'paste';
        resetCorrections();
        preview.replaceChildren();
        lastPreview = '';
        rawEditing = false;
        students.querySelector('.b-scroller').scrollTop = 0;
        if (isRoster()) updateRosterStatus({revealRuleError:true});
        else updateBoard();
        return result;
    };
    const portrait = matchMedia('(orientation: portrait)');
    let auto = true;
    const portraitOrLandscape = () => portrait.matches ? 'portrait' : 'landscape';
    const originalLayout = applyUiLayoutMode;
    applyUiLayoutMode = function(value, persist = false) {
        if (persist) auto = false;
        originalLayout(value, persist);
        byId('btn-auto-layout').setAttribute('aria-pressed', String(auto));
    };
    const originalLoadUi = loadUiLayoutMode;
    loadUiLayoutMode = function() {
        try { auto = !appStorage.getItem(UI_LAYOUT_STORAGE_KEY); } catch { auto = true; }
        originalLoadUi();
        if (auto) applyUiLayoutMode(portraitOrLandscape());
    };
    byId('btn-auto-layout').addEventListener('click', () => {
        try { appStorage.removeItem(UI_LAYOUT_STORAGE_KEY); }
        catch (error) { reportSaveFailure(error); return; }
        auto = true;
        applyUiLayoutMode(portraitOrLandscape());
    });
    portrait.addEventListener('change', () => {
        if (auto) applyUiLayoutMode(portraitOrLandscape());
    });

    // Paste first, then an editable roster. Preview cells are text nodes only,
    // not another independent source of names, edits or HTML.
    let rawEditing = false;
    let lastPreview = '';
    const rosterScroll = one('.roster-scroll');
    SekiRoster.initSizing(rosterScroll);
    const pasteFrame = one('.b-paste-frame');
    function updateRange() {
        const onTable = students.dataset.view === 'edit';
        const container = onTable ? rosterScroll : preview;
        const rows = onTable ? getRosterTableBody().rows : preview.children;
        const total = rows.length;
        const row = rows[0];
        one('.b-list-bottom').hidden = !total || (!onTable && preview.hidden);
        if (!row || !container.clientHeight) return;
        // A long value can wrap while editing. Locate visible rows by their
        // real positions so the range does not assume equal heights.
        const box = container.getBoundingClientRect();
        const header = onTable ? one('#students-table thead').offsetHeight : 0;
        const firstAfter = y => {
            let low = 0, high = total;
            while (low < high) {
                const mid = (low + high) >>> 1;
                if (rows[mid].getBoundingClientRect().bottom <= y) low = mid + 1;
                else high = mid;
            }
            return Math.min(total, low + 1);
        };
        const begin = firstAfter(box.top + header), end = firstAfter(box.bottom - 1);
        set('roster-range', begin + '–' + Math.max(begin, end) + ' / ' + total + '行');
    }
    for (const event of ['focusin','focusout','input']) {
        rosterScroll.addEventListener(event, () => requestAnimationFrame(updateRange));
    }
    [rosterScroll,preview].forEach(el => {
        el.addEventListener('scroll', updateRange, {passive:true});
        new ResizeObserver(updateRange).observe(el);
    });
    function showPaste() {
        students.dataset.view = 'paste';
        updateRosterStatus();
        (paste.hidden ? preview : paste).focus();
    }
    function showEdit() {
        students.dataset.view = 'edit';
        updateRosterStatus();
    }
    function newRow() {
        showEdit();
        addRowToTable();
        focusRosterEditableCell(getRosterTableBody().rows.length - 1, 0);
    }
    function showRules() {
        if (!isRoster()) switchTab('tab-students');
        if (!isRoster()) return;
        showEdit();
        const details = byId('rule-details');
        details.open = true;
        byId('overall-rules').focus();
        details.scrollIntoView({ block:'nearest' });
    }
    byId('btn-manual').onclick = newRow;
    byId('btn-add-row').onclick = newRow;
    byId('btn-paste').onclick = showPaste;
    byId('btn-paste-back').onclick = showEdit;
    byId('btn-roster-rules').onclick = showRules;
    byId('btn-board-rules').onclick = showRules;
    byId('btn-continue-draft').onclick = () => {
        if (paste.value.trim()) showPaste();
        else editClassName();
    };
    byId('btn-paste-clear').onclick = () => {
        byId('roster-alert').hidden = true;
        resetCorrections();
        paste.value = '';
        rawEditing = false;
        showPaste();
    };
    byId('btn-paste-raw').onclick = () => {
        rawEditing = !rawEditing;
        updateRosterStatus();
        (rawEditing ? paste : preview).focus();
    };
    // Corrections affect the preview and import only. Editing the source
    // starts a fresh check, even if the next paste has the same columns.
    const check = byId('import-check');
    const omitHeading = byId('omit-heading');
    const moveGender = byId('move-gender');
    function resetCorrections() {
        omitHeading.checked = moveGender.checked = false;
    }
    function checkedPaste() {
        const text = paste.value.trim();
        byId('btn-roster-import').disabled = false;
        if (!text || rawEditing) {
            check.hidden = true;
            set('import-hint', '');
            return text;
        }
        const rows = text.split('\n').map(line => line.split('\t'));
        const [id, name] = rows[0].map(value => value.trim());
        const header = /^(出席)?番号$/.test(id) && /^(氏名|名前)$/.test(name);
        const first = header ? 1 : 0;
        const data = rows.slice(first).filter(row => row.some(value => value.trim()));
        const gender = data.some(row => row[2]?.trim()) && data.every(row =>
            /^(男|女)?$/.test(row[2]?.trim() || '') && !row[3]?.trim());
        check.hidden = !header && !gender;
        if (check.hidden) {
            set('import-hint', '');
            return text;
        }
        omitHeading.parentElement.hidden = !header;
        omitHeading.disabled = !data.length;
        byId('btn-roster-import').disabled = header && !data.length;
        moveGender.parentElement.hidden = !gender;
        const hints = [];
        if (header) hints.push(!data.length ? '見出しの下に名簿を貼り付けてください' :
            omitHeading.checked ? '見出しを除外済み' : '1行目が見出しのようです');
        if (gender) hints.push(moveGender.checked ? '性別列へ移動済み' : 'かな欄に男・女があります');
        set('import-hint', hints.join(' ／ '));
        if (gender && moveGender.checked) {
            for (const row of data) {
                if (!row[2]?.trim()) continue;
                row[3] = row[2];
                row[2] = '';
            }
        }
        if (header && data.length && omitHeading.checked) rows.shift();
        return rows.map(row => row.join('\t')).join('\n');
    }
    check.addEventListener('change', () => updateRosterStatus());
    byId('btn-roster-import').onclick = () => {
        if (rawEditing) {
            rawEditing = false;
            updateRosterStatus();
            if (!check.hidden) {
                preview.focus();
                return;
            }
        }
        applyTSVToTable(checkedPaste());
    };
    function renderPaste(text) {
        const hasText = Boolean(text);
        const showGrid = hasText && !rawEditing;
        const prevFocus = document.activeElement === paste;
        paste.hidden = showGrid;
        preview.hidden = !showGrid;
        one('.b-splash').hidden = hasText;
        pasteFrame.classList.toggle('has-text', hasText);
        pasteFrame.classList.toggle('raw', hasText && rawEditing);
        byId('btn-paste-raw').hidden = !hasText;
        byId('btn-paste-clear').hidden = !hasText;
        byId('btn-paste-back').hidden = hasText || !getRosterTableBody().rows.length;
        byId('btn-manual').hidden = hasText || Boolean(getRosterTableBody().rows.length);
        label('btn-paste-raw', rawEditing ? 'Table2' : 'Pencil', rawEditing ? '表で確認' : '元データを編集');
        if (!hasText) rawEditing = false;
        if (text !== lastPreview) {
            lastPreview = text;
            preview.replaceChildren();
            if (showGrid) {
                const fragment = document.createDocumentFragment();
                for (const line of text.split('\n')) {
                    const cells = line.split('\t');
                    const row = document.createElement('div');
                    row.className = 'b-columns';
                    for (let i=0; i<7; ++i) {
                        const cell=document.createElement('span');
                        cell.textContent = (cells[i] || '').trim();
                        cell.title = cell.textContent;
                        row.appendChild(cell);
                    }
                    fragment.appendChild(row);
                }
                preview.appendChild(fragment);
            } else if (text) lastPreview = '';
        }
        preview.classList.toggle('mark-heading', !check.hidden && !omitHeading.parentElement.hidden && !omitHeading.checked);
        preview.classList.toggle('mark-gender', !check.hidden && !moveGender.parentElement.hidden && !moveGender.checked);
        if (showGrid && prevFocus) preview.focus({preventScroll:true});
    }
    paste.addEventListener('input', e => {
        resetCorrections();
        if (e.isComposing) return;
        rawEditing = Boolean(paste.value.trim()) && (rawEditing || (e.inputType !== 'insertFromPaste' && !paste.value.includes('\t')));
    });
    preview.addEventListener('paste', e => {
        if (!e.clipboardData) return;
        e.preventDefault();
        resetCorrections();
        paste.value = e.clipboardData.getData('text/plain');
        rawEditing = false;
        updateRosterStatus();
    });
    // Focus follows the control on screen, not the intervening settings tree.
    for (const field of [paste, preview]) field.addEventListener('keydown', e => {
        if (e.key !== 'Tab' || e.shiftKey || e.isComposing || byId('btn-roster-import').hidden) return;
        if (!check.hidden) return;
        e.preventDefault();
        byId('btn-roster-import').focus();
    });
    check.addEventListener('keydown', e => {
        if (e.key !== 'Tab' || e.shiftKey) return;
        const choices = check.querySelectorAll('label:not([hidden]) input:enabled');
        if (e.target !== choices[choices.length - 1]) return;
        e.preventDefault();
        byId('btn-roster-import').focus();
    });
    const originalApply = applyParsedRosterRows;
    applyParsedRosterRows = function(...args) {
        students.dataset.view = 'edit';
        byId('roster-alert').hidden = true;
        rawEditing = false;
        const result = originalApply(...args);
        resetCorrections();
        preview.replaceChildren();
        lastPreview = '';
        return result;
    };
    const originalStatus = updateRosterStatus;
    updateRosterStatus = function(options) {
        originalStatus(options);
        const text = checkedPaste();
        const onTable = students.dataset.view === 'edit';
        const count = buildTempStudentsFromRosterTable().length;
        const seats = TOTAL_SEATS - inactiveSeats.size;
        const dirty = rosterHasPendingEdits();
        const invalidRule = !byId('ng-rule-status').hidden && byId('rules-active').textContent.includes('要確認');
        const pendingName = pendingClassName();
        if (!onTable) renderPaste(text);
        const raw = !onTable && Boolean(text);
        set('roster-count', raw ? text.split('\n').length : count);
        set('roster-unit', raw ? '行' : '名');
        set('roster-total-label', raw ? '貼付データ' : onTable ? '編集表' : '名簿');
        set('roster-seats', seats);
        set('roster-balance', count > seats ? (count-seats) + '席不足' : '');
        set('roster-title', onTable ? '名簿の編集' : '名簿の貼り付け');
        byId('roster-foot').hidden = !SAMPLE_MODE && !onTable && !text && !pendingName;
        one('.b-storage-hint').hidden = !SAMPLE_MODE || raw || onTable || pendingName;
        byId('btn-roster-import').hidden = !raw;
        byId('btn-roster-apply').hidden = Boolean(text || pendingName);
        byId('btn-continue-draft').hidden = raw || !(text || pendingName);
        if (text || pendingName) label('btn-continue-draft',text?'ClipboardPaste':'Pencil',text?'貼り付けを確認':'クラス名を確認');
        if (text) badge('roster-state','確認待ち','pending');
        else if (invalidRule) badge('roster-state','全体ルールを確認','error');
        else if (pendingName) badge('roster-state','クラス名が未保存','warning');
        else if (dirty) badge('roster-state','座席表に未反映','warning');
        else badge('roster-state', count ? '反映済み' : '', 'done');
        if (!onTable && options?.revealRuleError && invalidRule) {
            students.dataset.view = 'edit';
            updateRosterStatus();
            return;
        }
        updateRange();
    };
    for (const details of all('.roster-options details')) {
        details.addEventListener('toggle', () => {
            if (details.open && isRoster()) details.querySelector('summary').scrollIntoView({block:'nearest'});
        });
    }

    // Seat dimensions keep the existing resize transaction (including the
    // destructive-change dialog). One entrance shows both dimensions.
    const sizeButton = updateSeatSizeButton;
    updateSeatSizeButton = function() {
        sizeButton();
        body.classList.toggle('b-extended-grid', NUM_COLS > 8 || NUM_ROWS < 4);
        const depth = endRowDepth(NUM_ROWS);
        set('desk-pair-label', getDeskPairLabels().join(' / '));
        set('front-band-label', `前列（最前${depth}段）`);
        set('back-band-label', `後列（最後${depth}段）`);
        set('fb-band-label', `前・後ろ：${depth}行ずつ`);
        refreshFairnessLabels();
        const size = byId('btn-seat-size');
        const value = NUM_COLS + '列 × ' + NUM_ROWS + '行';
        const text = document.createElement('span');
        const caption = document.createElement('small');
        caption.textContent = '座席数';
        text.append(caption, value);
        size.replaceChildren(icon('LayoutGrid'),text,icon('ChevronRight',15));
        size.setAttribute('aria-label','座席数 ' + value + 'を変更');
        byId('btn-seat-gaps').disabled = size.disabled;
    };
    // Keep the original physical boundaries; narrow screens only compress the
    // on-screen gutters. Print and the stored millimetres remain independent.
    const layoutGrid = updateGridRowsVisibility;
    updateGridRowsVisibility = function () {
        layoutGrid();
        const gaps = getVisiblePrintGaps();
        const tracks = values => ['minmax(0,1fr)', ...values.flatMap(n =>
            ['calc(' + n + ' * var(--b-gap-unit,4px))','minmax(0,1fr)'])].join(' ');
        grid.style.gridTemplateColumns = tracks(gaps.columns);
        grid.style.gridTemplateRows = tracks(gaps.rows);
        grid.style.setProperty('--row-gaps', 'calc(' + gaps.rows.reduce((a,b) => a+b,0) + ' * var(--b-gap-unit,4px))');
    };
    const originalView = updateMainViewToggleUi;
    updateMainViewToggleUi = function() {
        originalView();
        label('btn-main-view-toggle','ArrowDownUp',isStudentView?'生徒視点':'教員視点');
        byId('btn-main-view-toggle').setAttribute('aria-label', isStudentView
            ? '生徒視点（教員視点に切り替え）' : '教員視点（生徒視点に切り替え）');
    };
    updateMainViewToggleUi();
    const zoom = toggleBoardZoom;
    toggleBoardZoom = function() {
        zoom();
        const isZoom = byId('classroom').classList.contains('zoomed');
        label('btn-board-zoom',isZoom ? 'ZoomOut' : 'ZoomIn',isZoom ? '全体表示' : '拡大');
    };
    label('btn-board-zoom','ZoomIn','拡大');
    const edgeButtons = updateEdgeToggleButtons;
    updateEdgeToggleButtons = function() {
        edgeButtons();
        for (const id of ['edge-btn-min','edge-btn-max']) {
            const b=byId(id);
            b.prepend(icon(b.textContent === '廊下' ? 'DoorOpen' : 'PanelsTopLeft'));
            b.append(icon('RefreshCw',13));
        }
    };

    // The existing per-row hidden font input remains the serialized value and
    // the shared print editor continues to synchronize it through app.js.
    const syncFonts = syncSeatLayoutFontButtons;
    syncSeatLayoutFontButtons = function(key, fontKey) {
        syncFonts(key,fontKey);
        const select = byId('b-font-' + key);
        if (select) select.value = byId('sl-font-' + key).value;
    };
    const initLayout = initSeatLayoutTable;
    initSeatLayoutTable = function() {
        initLayout();
        for (const meta of SEAT_LAYOUT_FIXED_META) {
            const row = one('#seat-layout-tbody [data-layout-key="' + meta.key + '"]');
            if (!row || byId('b-font-' + meta.key)) continue;
            const selector = document.createElement('select');
            selector.id = 'b-font-' + meta.key;
            selector.setAttribute('aria-label', meta.label + 'の書体');
            for (const key of SEAT_LAYOUT_FONT_KEYS) selector.add(new Option(SEAT_LAYOUT_FONT_LABELS[key],key));
            selector.value = byId('sl-font-' + meta.key).value;
            selector.onchange = () => setSeatLayoutRowFont(meta.key,selector.value);
            row.querySelector('.seat-layout-font-btns').replaceWith(selector);
            row.cells[0].textContent = meta.label;
        }
    };

    // These are workspace choices only. Never add them to a class backup.
    const phone = matchMedia('(max-width:760px)');
    const setupByClass = new Map();
    const rail = byId('settings-bottom');
    let panel = '';
    let panelReturn = null;
    function openPanel(kind = '', focus = false, trigger = null) {
        if (kind && body.classList.contains('editing-inactive-seats')) return;
        if (kind) {
            panelReturn = { trigger, board:main.scrollTop, rail:panelReturn?.rail ?? rail.scrollTop };
        }
        panel = kind;
        closeColorPalette();
        byId('main-action-controls').hidden = Boolean(kind);
        byId('layout-tools').hidden = kind !== 'layout';
        expanded('btn-settings-layout', kind === 'layout');
        main.dataset.panel = kind;
        rail.scrollTop = 0;
        if (kind) {
            const head = byId(kind + '-tools').querySelector('.b-close');
            head.focus({preventScroll:true});
            // On phones the rail is below the board. Reveal fields, not just the X.
            if (phone.matches) {
                // scrollIntoView(start) can also scroll the outer document,
                // taking the fixed-height app header out of the viewport.
                main.scrollTop += head.parentElement.getBoundingClientRect().top - main.getBoundingClientRect().top - 8;
            } else head.parentElement.scrollIntoView({block:'nearest'});
        } else {
            if (focus && panelReturn) {
                main.scrollTop = panelReturn.board;
                rail.scrollTop = panelReturn.rail;
                const origin = panelReturn.trigger;
                origin.focus({preventScroll:true});
                origin.scrollIntoView({block:'nearest',inline:'nearest'});
            }
            panelReturn = null;
        }
    }
    main.addEventListener('arrangement-created', () => {
        // Placement commands remain available while Format is open.
        if (panel) openPanel();
        else byId('settings-bottom').scrollTop = 0;
    });
    function updateCopySource() {
        const select = byId('history-select');
        set('copy-source', '番号コピー：' + (select.value !== '' ? '選択中の履歴' : '現在の盤面'));
    }
    byId('history-select').addEventListener('change', updateCopySource);
    byId('btn-settings-layout').onclick = event => openPanel('layout', true, event.currentTarget);
    byId('layout-tools').querySelector('.b-close').onclick = () => openPanel('', true);
    byId('btn-open-history').onclick = event => {
        if (panel) openPanel();
        window.openSeatHistoryBrowser(event.currentTarget);
    };
    window.refreshSeatHistoryControls = () => set('history-count', histories.length);

    // Only the redesign adds optional capture times. Legacy candidates retain
    // their original order; do not invent a date when loading older backups.
    const normalizeCandidate = normalizeShuffleCandidate;
    normalizeShuffleCandidate = function(raw) {
        const entry = normalizeCandidate(raw);
        if (entry && typeof raw.deskName === 'string' && raw.deskName) entry.deskName = raw.deskName.slice(0,10);
        if (entry && Number.isSafeInteger(raw.createdAt) && raw.createdAt > 0 && raw.createdAt <= 8640000000000000) {
            entry.createdAt = raw.createdAt;
        }
        return entry;
    };
    const recordCandidate = recordShuffleCandidate;
    recordShuffleCandidate = function() {
        const previous = shuffleCandidates[0];
        recordCandidate();
        if (shuffleCandidates[0] && shuffleCandidates[0] !== previous) shuffleCandidates[0].createdAt = Date.now();
    };
    const methodName = item => item.isCheckerboard ? '市松' : 'シャッフル';
    const recency = index => index === 0 ? '最新' : index + '回前';
    const candidateDialog = byId('candidate-dialog');
    const candidateList = byId('candidate-list');
    const candidateOpener = byId('btn-open-candidates');
    const candidateTime = new Intl.DateTimeFormat('ja-JP', {
        month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'
    });
    async function selectCandidate(index) {
        if (isCalculating || exceptionMode || !shuffleCandidates[index]) return;
        if (index === shuffleCandidateIndex && pendingHistoryShuffleMeta && previewAssignment) return;
        if (panel) openPanel();
        const restored = await restoreShuffleCandidate(index);
        if (restored && phone.matches) {
            main.scrollTop = 0;
            byId('board-title').focus({preventScroll:true});
        }
    }
    for (const [id,step] of [['btn-candidate-older',1],['btn-candidate-newer',-1]]) {
        byId(id).onclick = async event => {
            const trigger = event.currentTarget;
            const keyboard = !event.detail;
            await selectCandidate(shuffleCandidateIndex + step);
            if (keyboard && trigger.disabled && !phone.matches) {
                one('.b-pager button:not(:disabled)')?.focus({preventScroll:true});
            }
        };
    }
    candidateOpener.onclick = () => {
        if (isCalculating || exceptionMode || candidateDialog.open) return;
        candidateList.replaceChildren();
        if (!shuffleCandidates.length) {
            const empty = document.createElement('p');
            empty.textContent = 'シャッフル・市松で作った案が、ここに最大10件残ります。';
            candidateList.append(empty);
        }
        shuffleCandidates.forEach((item,index) => {
            const row = document.createElement('button');
            row.type = 'button';
            row.dataset.candidateIndex = index;
            const current = index === shuffleCandidateIndex && !!pendingHistoryShuffleMeta && !!previewAssignment;
            if (current) row.setAttribute('aria-current','true');
            const title = document.createElement('strong');
            title.textContent = recency(index) + '・' + methodName(item);
            const description = document.createElement('small');
            description.textContent = [item.createdAt && candidateTime.format(item.createdAt),
                item.manuallyModified && '手直しあり', current && '表示中'].filter(Boolean).join('　');
            row.append(icon(item.isCheckerboard ? 'Grid2x2' : 'Shuffle'), title, description,
                icon(current ? 'Check' : 'ChevronRight'));
            row.onclick = () => {
                candidateDialog.close();
                if (item === shuffleCandidates[index]) selectCandidate(index);
            };
            candidateList.append(row);
        });
        candidateDialog.showModal();
        candidateList.scrollTop = 0;
    };
    candidateDialog.querySelector('.b-close').onclick = () => candidateDialog.close();
    candidateDialog.addEventListener('keydown', e => {
        if (e.key === 'Escape') e.stopPropagation();
        if (e.key !== 'Tab') return;
        const buttons = candidateDialog.querySelectorAll('button:not(:disabled)');
        const first = buttons[0], last = buttons[buttons.length - 1];
        if (document.activeElement === (e.shiftKey ? first : last)) {
            e.preventDefault();
            (e.shiftKey ? last : first).focus();
        }
    });
    // Use the redesigned wording in existing, shared validation notices too.
    const alertBoard = showAlert;
    showAlert = function(message, ...args) {
        return alertBoard(String(message ?? '')
            .replaceAll('「座席を確定」','「この案で確定」')
            .replaceAll('名簿管理タブ','「名簿」タブ')
            .replaceAll('空席設定','使わない席')
            .replace('使わない席を終了して','設定を終了して'), ...args);
    };
    function updateSetup() {
        const editing = body.classList.contains('editing-inactive-seats');
        const autoOpen = !phone.matches || main.dataset.board === 'setup';
        const visible = editing || (setupByClass.get(appData.currentClassId) ?? autoOpen);
        byId('settings-status-slot').hidden = !visible;
        expanded('btn-show-setup', visible);
        for (const id of ['btn-show-setup','btn-settings-layout','btn-open-history','btn-open-candidates']) {
            byId(id).disabled = editing;
        }
        const end = byId('btn-end-inactive');
        if (document.activeElement === end && !editing && phone.matches) {
            byId('btn-board-zoom').focus({preventScroll:true});
        }
        end.hidden = !phone.matches || !editing;
    }
    phone.addEventListener('change', updateSetup);
    byId('btn-show-setup').onclick = () => {
        const opening = byId('settings-status-slot').hidden;
        setupByClass.set(appData.currentClassId, opening);
        updateSetup();
        if (opening) byId('settings-status-slot').scrollIntoView({block:'nearest'});
    };
    byId('btn-edit-inactive').addEventListener('click', () => {
        if (phone.matches && body.classList.contains('editing-inactive-seats')) {
            main.scrollTop = 0;
            byId('btn-end-inactive').focus({preventScroll:true});
        }
    });
    function updateBoard() {
        const count = currentStudents.length;
        const seats = TOTAL_SEATS - inactiveSeats.size;
        const placed = (previewAssignment || seatAssignment).filter(Boolean).length;
        const shortage = count - seats;
        const invalid = getRosterRuleError();
        const naming = pendingRosterInputs().length;
        const orderProblem = getNumberOrderInputError();
        const strictProblem = !count || shortage > 0 || invalid || naming;
        const problem = isNumberOrderBoard() ? orderProblem : strictProblem;
        const integrity = placed ? getAssignmentIntegrityError() : '';
        const previewing = Boolean(previewAssignment);
        const state = previewing ? 'draft' : placed ? 'confirmed' : 'setup';
        updateDeskTitleDisplay(); // Also refresh between two candidates without a board-state transition.
        if (state !== main.dataset.board) {
            main.dataset.board = state;
            byId('settings-bottom').scrollTop = 0;
            // On phones, restoring from the pager or committing below the board
            // should reveal the result, not leave the class scrolled out of view.
            if (phone.matches && (state === 'confirmed' || pendingHistoryShuffleMeta)) {
                main.scrollTop = 0;
            }
        }
        const editing = body.classList.contains('editing-inactive-seats');
        set('board-count', placed ? placed + ' / ' + count : count);
        set('board-total-label', placed ? '配置人数' : '名簿');
        set('counter-seats', seats);
        set('inactive-count', inactiveSeats.size + '席');
        set('seat-balance', shortage>0 ? shortage + '席不足' : placed && !integrity ? '' : '全' + TOTAL_SEATS + '枠　使わない' + inactiveSeats.size + '枠');
        one('.b-gender-counts').hidden = !placed || !!integrity || shortage > 0;
        main.classList.toggle('b-shortage', shortage>0);
        const activeCandidate = previewing && pendingHistoryShuffleMeta && shuffleCandidateIndex >= 0;
        const method = activeCandidate ? methodName(pendingHistoryShuffleMeta)
            : previewAssignment === sortPreview ? '番号順' : pendingHistoryMemoOnCommit === EXCEL_IMPORT_MEMO ? 'Excel' : '手動調整';
        if (problem || integrity) badge('seat-state', naming?'未保存の入力':invalid?'条件を確認':!count?'名簿なし':shortage>0 ? shortage + '席不足' : '配置を確認', 'error');
        else if (editing) badge('seat-state','使わない席を選択中','warning');
        else if (previewing) badge('seat-state','未確定・' + method,'warning');
        else if (placed) badge('seat-state',byId('history-select').value !== '' ? '確定済み・履歴' : '確定済み','done');
        else badge('seat-state','未配置','neutral');

        const secondary = state !== 'setup';
        set('candidate-count', shuffleCandidates.length);
        window.refreshSeatHistoryControls();
        byId('candidate-panel').hidden = !previewing;
        const arrows = activeCandidate && shuffleCandidates.length > 1;
        for (const id of ['btn-candidate-older','btn-candidate-newer']) byId(id).hidden = !arrows;
        set('candidate-heading', method);
        const details = activeCandidate ? [recency(shuffleCandidateIndex),
            pendingHistoryShuffleMeta.manuallyModified && '手直しあり'].filter(Boolean).join('・') : '未確定';
        set('candidate-ordinal', details);
        const blocked = Boolean(problem);
        for (const button of byId('arrange-methods').querySelectorAll('button')) {
            button.disabled = Boolean(button.id === 'btn-number-order' ? orderProblem : strictProblem);
        }
        byId('btn-shuffle').classList.toggle('b-primary', !secondary && !blocked);
        byId('board-foot').hidden = state !== 'confirmed' && !blocked && !integrity;
        byId('btn-trial-print').hidden = !previewing;
        byId('btn-board-print').hidden = state !== 'confirmed' || Boolean(problem || integrity);
        byId('btn-repair').hidden = !problem && !integrity;
        byId('btn-commit').hidden = Boolean(problem || integrity);
        if (pendingClassName()) label('btn-repair','Pencil','クラス名を確認');
        else if (invalid || naming || !count) label('btn-repair','UsersRound', invalid ? '配置条件を確認' : '名簿を開く');
        else if (shortage>0) label('btn-repair','LayoutGrid','座席数を変更');
        else if (integrity) label('btn-repair','Shuffle','配置をやり直す');
        updateSetup();
        updateCopySource();
        syncNav();
    }
    byId('btn-repair').onclick = () => {
        if (pendingClassName()) editClassName();
        else if (getRosterRuleError()) showRules();
        else if (!currentStudents.length || pendingRosterInputs().length) switchTab('tab-students');
        else if (currentStudents.length > TOTAL_SEATS - inactiveSeats.size) openSeatSizeModal();
        else prepareShuffle(false);
    };
    const originalRender = renderAssignments;
    renderAssignments = function() {
        originalRender();
        if (!exceptionMode) updateBoard();
    };
    // Active layout changes can originate in a class switch, native print,
    // async roster validation or a user action. Don't depend on click order.
    new MutationObserver(() => {
        syncNav();
        for (const el of [one('.tab-header'),one('#tab-main .b-tools'),one('#tab-main .b-title')]) {
            if (body.classList.contains('exception-mode-active')) {
                if (!el.inert) { el.inert = true; el.dataset.bException = '1'; }
            } else if (el.dataset.bException) {
                el.inert = false;
                delete el.dataset.bException;
            }
        }
    }).observe(body,{attributes:true,attributeFilter:['class']});
    new ResizeObserver(() => {
        if (body.classList.contains('ui-layout-portrait') && grid.clientWidth && grid.querySelector('.seat-content.is-fitted')) autoFitText();
    }).observe(grid);

    // A second click at the fixed primary position must never confirm/print a
    // state created by the first. Held keys also must not trigger a new action.
    // Landing on a different control after a panel slides away or a phone
    // scrolls back to the board is the same hazard as confirming on a double tap.
    const movingTools = '#btn-end-inactive,#btn-edit-inactive,#btn-show-setup,#btn-settings-layout,#btn-open-history,#btn-open-candidates,#candidate-dialog button,#seat-history-dialog button,#app-dialog button,#settings-bottom .b-close';
    let pointerAction = null;
    let touchStart = null;
    document.addEventListener('pointerdown', e => {
        // Safari may move a synthesized click to the nearest button. For
        // duplicate taps, compare the points the user actually touched.
        touchStart = e.pointerType === 'touch' && e.isPrimary
            ? {x:e.clientX, y:e.clientY, time:performance.now()} : null;
    },true);
    document.addEventListener('pointercancel', () => { touchStart = null; },true);
    document.addEventListener('click', e => {
        const now = performance.now();
        const {x, y} = touchStart && now - touchStart.time < 520
            ? touchStart : {x:e.clientX, y:e.clientY};
        touchStart = null;
        if (!e.detail) {
            // A deliberate keyboard activation starts a separate interaction.
            if (e.isTrusted) pointerAction = null;
            return;
        }
        const tool = e.target.closest(movingTools);
        const button = tool || e.target.closest('.b-foot button, .b-decision button, #arrange-methods button, .print-toolbar-print');
        // A short phone can scroll a seat under the tap when Commit reveals the result.
        const revealedSeat = pointerAction?.target.id === 'btn-commit' && e.target.closest('#seat-grid .seat');
        if (!button && !revealedSeat && !pointerAction?.tool) return;
        // A fast shuffle can finish before the second tap of a double click.
        const sameButton = button === pointerAction?.target;
        const guardMs = !sameButton ? 520 : button.id === 'btn-shuffle' ? 300 : 0;
        if (pointerAction && now - pointerAction.time < guardMs &&
            Math.hypot(x-pointerAction.x, y-pointerAction.y) < 9) {
            e.preventDefault();
            e.stopImmediatePropagation();
            return;
        }
        if (button) pointerAction = {target:button, time:now, x, y, tool:Boolean(tool)};
    },true);
    document.addEventListener('keydown', e => {
        if (e.isComposing) return;
        if (e.repeat && (e.key === 'Enter' || e.key === ' ') && e.target.closest('button,summary')) {
            e.preventDefault();
            e.stopImmediatePropagation();
            return;
        }
        if (e.key !== 'Escape' || e.defaultPrevented || isPrinting() || one('dialog[open]') ||
            one('.modal-overlay[style*="flex"]') || exceptionMode) return;
        // The board also listens for Escape. Close only the innermost surface.
        if (activeColorPaletteTarget) {
            // Let the palette consume its own one-shot key listener. Handle
            // Escape here as well if focus has left it or Tab consumed it.
            e.preventDefault();
            if (manualMoveEscListener) e.stopPropagation();
            closeColorPalette(true);
        } else if (one('.b-popover:not([hidden])')) {
            e.stopPropagation();
            e.preventDefault();
            toggleMenu('',true);
        } else if (panel) {
            e.preventDefault();
            e.stopPropagation();
            openPanel('',true);
        }
    }, true);
})();
