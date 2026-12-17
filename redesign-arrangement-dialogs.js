// Only the redesign uses native dialogs for the three placement actions.
// app.js still validates the roster, assigns seats and owns all settings.
(() => {
    'use strict';
    if (document.body.inert || !window.onload) return;
    const byId = id => document.getElementById(id);
    const board = byId('tab-main');
    const checker = byId('checkerboard-pattern-modal');
    const order = byId('sort-modal-overlay');
    let origin = byId('btn-shuffle');

    // A fast second tap on a closing modal button must not become a tap on
    // the seat or other action revealed under it. Match only the pointer and
    // position that activated the modal; keyboard and other points remain live.
    const methodDialogs = [checker, order, byId('modal-overlay'), byId('edge-attr-warning-modal')];
    let lastModalClick = null;
    function repeatsModalClick(point) {
        return lastModalClick && point.time - lastModalClick.time < 520 &&
            (!point.type || point.type === lastModalClick.type) && Math.hypot(point.x - lastModalClick.x, point.y - lastModalClick.y) < 9;
    }
    function pointerPoint(event) {
        return {x:event.clientX, y:event.clientY, time:performance.now(), type:event.pointerType};
    }
    function preventRepeatFocus(event) {
        if (event.button === 0 && repeatsModalClick(pointerPoint(event))) event.preventDefault();
    }
    window.addEventListener('pointerdown', preventRepeatFocus, true);
    // A newly exposed seat also handles touchend directly, before click.
    // Suppress the matching second touch at its real point, before the browser
    // can retarget the compatibility click to the centre of a different seat.
    window.addEventListener('touchstart', event => {
        if (event.touches.length !== 1) return;
        const touch = event.changedTouches[0];
        if (touch && repeatsModalClick({x:touch.clientX, y:touch.clientY, type:'touch', time:performance.now()})) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    }, {capture:true, passive:false});
    // WebKit's compatibility mousedown can still focus the underlying seat.
    window.addEventListener('mousedown', preventRepeatFocus, true);
    window.addEventListener('click', event => {
        if (!event.detail) return;
        const point = pointerPoint(event);
        if (repeatsModalClick(point)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
        }
        const button = event.target.closest('button');
        lastModalClick = button && methodDialogs.some(dialog => dialog.open && dialog.contains(button)) ? point : null;
    }, true);

    function showBoard(created) {
        if (created) board.dispatchEvent(new CustomEvent('arrangement-created'));
        board.scrollTop = 0;
        byId('board-title').focus({preventScroll:true});
    }
    function returnToMethod() {
        // The board releases exception-mode inert in a MutationObserver.
        queueMicrotask(() => {
            origin.focus({preventScroll:true});
            origin.scrollIntoView({block:'nearest', inline:'nearest'});
        });
    }

    // Manual changes to a shuffle are recorded with its candidate. Edits to
    // a confirmed seat map, a numeric order or an Excel draft are not.
    function begin(button, proceed) {
        if (isCalculating || exceptionMode || appDialogPending || button.disabled) return;
        origin = button;
        if (!previewAssignment || pendingHistoryShuffleMeta || previewAssignment === sortPreview) return proceed();
        const draft = previewAssignment;
        const classId = appData.currentClassId;
        button.focus({preventScroll:true});
        return appConfirm('次の候補ができると、編集中の配置は破棄されます。続けますか？','続ける').then(ok => {
            if (ok && draft === previewAssignment && classId === appData.currentClassId &&
                !button.disabled && !isCalculating && !exceptionMode) return proceed();
        });
    }
    const openSort = openSortModal;
    const shuffle = prepareShuffle;
    openSortModal = () => begin(byId('btn-number-order'), openSort);
    // Checking available patterns must not exit seat editing; the existing
    // shuffle preparation clears editing only once a candidate is requested.
    openCheckerboardPatternModal = () => begin(byId('btn-checkerboard'), () =>
        guardBothEdgesWindowForShuffle(openCheckerboardPatternModalImpl));
    prepareShuffle = (pattern, options) => options?.skipEdgeGuard
        ? shuffle(pattern, options)
        : begin(byId('btn-shuffle'), () => shuffle(pattern, options));

    function labelPatterns() {
        checker.classList.toggle('is-student-view', isStudentView);
        checker.querySelectorAll('.cb-option-card').forEach((card, index) => {
            const gender = index === 0 ? '男' : '女';
            const grid = card.querySelector('.cb-mini-grid');
            grid.style.setProperty('--cb-cols', NUM_COLS);
            grid.style.setProperty('--cb-rows', NUM_ROWS);
            card.querySelector('.cb-a1-badge').title = 'a1席（教卓から見て左端）';
            card.querySelector('.cb-option-title').textContent = 'a1：' + gender;
            const action = card.querySelector('button');
            if (!action.disabled) action.textContent = 'この枠で作る';
            action.setAttribute('aria-label', action.textContent + '（a1：' + gender + '）');
        });
    }

    // The original handlers toggle display, including after the two-windows
    // warning and on the exception-seat path. Mirror those exact transitions
    // into the top layer without replacing their callbacks or touching the
    // search progress overlay's independent busy/inert lock.
    function bindDialog(dialog, cancel) {
        const heading = dialog.querySelector('h2');
        heading.tabIndex = -1;
        heading.autofocus = true;
        new MutationObserver(() => {
            if (dialog.style.display === 'flex' && !dialog.open) {
                if (dialog === checker) labelPatterns();
                dialog.querySelector('.modal-content').scrollTop = 0;
                dialog.showModal();
                heading.focus({preventScroll:true});
            } else if (dialog.style.display === 'none' && dialog.open) {
                dialog.close();
            }
        }).observe(dialog, {attributes:true, attributeFilter:['style']});
        function dismiss(event) {
            event.preventDefault();
            event.stopPropagation();
            cancel();
            dialog.close();
            returnToMethod();
        }
        dialog.addEventListener('cancel', dismiss);
        dialog.addEventListener('keydown', event => {
            if (event.isComposing) return;
            if (event.key === 'Escape') return dismiss(event);
            if (event.key !== 'Tab') return;
            const controls = [...dialog.querySelectorAll('button:enabled,input[type="radio"]:checked')];
            const current = controls.indexOf(document.activeElement);
            const next = current < 0 ? (event.shiftKey ? controls.length-1 : 0)
                : (current + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
            event.preventDefault();
            controls[next].focus();
        });
        // Safari does not automatically focus a clicked button. Route pointer
        // cancellation through the same cleanup and return point as Escape.
        const cancelButton = dialog.querySelector('button.btn-outline[onclick]');
        cancelButton.addEventListener('click', event => {
            event.stopImmediatePropagation();
            dismiss(event);
        }, true);
    }
    bindDialog(order, closeSortModal);
    bindDialog(checker, cancelCheckerboardPattern);
    bindDialog(byId('edge-attr-warning-modal'), cancelEdgeAttrShuffleConfirm);
    bindDialog(byId('modal-overlay'), () => cancelExceptionMode());

    // Release the native modal before an action can synchronously acquire
    // the progress lock. No dialog borrows the search's inert attributes.
    const proceedEdge = proceedEdgeAttrShuffleConfirm;
    proceedEdgeAttrShuffleConfirm = function() {
        byId('edge-attr-warning-modal').close();
        proceedEdge();
    };
    const selectPattern = selectCheckerboardPattern;
    selectCheckerboardPattern = function(offset) {
        checker.close();
        selectPattern(offset);
    };
    const cancelExceptions = cancelExceptionMode;
    cancelExceptionMode = function() {
        const onBoard = exceptionMode && !byId('modal-overlay').open;
        cancelExceptions();
        if (onBoard) returnToMethod();
    };
    document.addEventListener('keydown', event => {
        if (!exceptionMode || event.key !== 'Escape' || event.isComposing || document.querySelector('dialog[open]')) return;
        event.preventDefault();
        cancelExceptionMode();
    }, true);
    const startExceptions = startExceptionSelection;
    startExceptionSelection = function() {
        byId('modal-overlay').close();
        startExceptions();
        board.scrollTop = 0;
        byId('alert-box').querySelector('button')?.focus({preventScroll:true});
    };

    // The search restores buttons after cancel/failure. A log can survive
    // a commit, but the new manual or imported preview doesn't own that run.
    const setActions = setActionButtons;
    setActionButtons = function(commitVisible, logVisible) {
        const ownRun = pendingHistoryShuffleMeta && lastShuffleLog?.seed === pendingHistoryShuffleMeta.seed;
        setActions(commitVisible, Boolean(logVisible && ownRun));
    };

    const sort = executeSort;
    executeSort = function() {
        const previous = previewAssignment;
        order.close();
        sort();
        const created = previous !== previewAssignment && previewAssignment === sortPreview;
        if (created) {
            // The old run's log/undo and import memo must not follow the new
            // arrangement, even after a subsequent checkerboard is cancelled.
            lastShuffleLog = null;
            clearManualSwapUndoStack();
            pendingHistoryMemoOnCommit = null;
            showAlert('番号順の候補を作りました。','success');
        }
        showBoard(created);
    };
    const search = executeSmartShuffle;
    executeSmartShuffle = async function(students, pattern, run) {
        const previous = previewAssignment;
        await search(students, pattern, run);
        if (isCalculating || run?.classId !== appData.currentClassId) return;
        if (previewAssignment !== previous && pendingHistoryShuffleMeta?.seed === run.seed) {
            pendingHistoryMemoOnCommit = null;
            showBoard(true);
        } else {
            returnToMethod();
        }
    };
})();
