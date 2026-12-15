// 新画面の独立した保存先。app.js の初期化より前に、保存窓口だけを差し替える。
// バックアップとクラスデータのキーは従来の v7 のまま。通常版は読み取りのみ。
(() => {
    'use strict';
    const byId = id => document.getElementById(id);
    const STORE = 'SekiGaeRedesign_v7';
    const COPIED = PREFIX + 'copied';
    const SYSTEM = PREFIX + 'system';
    const DATA = PREFIX + 'data_';
    let snapshot;
    let stale = false;

    function markConflict() {
        if (stale) return;
        stale = true;
        const warning = document.createElement('p');
        warning.id = 'redesign-storage-conflict';
        warning.setAttribute('role', 'alert');
        warning.textContent = '別のタブでデータが更新されました。上書きを防ぐため保存を停止しました。未保存の入力を控えてから、ページを再読み込みしてください。';
        document.body.prepend(warning);
    }

    function writeSnapshot(value) {
        if (stale || localStorage.getItem(STORE) !== snapshot) {
            markConflict();
            throw new Error('別のタブで保存内容が変更されました。');
        }
        if (value === null) localStorage.removeItem(STORE);
        else localStorage.setItem(STORE, value);
        snapshot = value;
    }

    function installStore() {
        snapshot = localStorage.getItem(STORE);
        // アプリの一括書込と同じ、一つの復元スナップショットだけを公開。
        // 空でも {} を返し、旧版データの自動取り込みはせず、明示操作でコピーする。
        appStorage.getItem = key => {
            if (key === restoredDataKey) return snapshot ?? '{}';
            if (!key.startsWith(PREFIX)) return localStorage.getItem(key); // 旧版の引き継ぎ
            const data = readRestoredData();
            // 初期クラスは改名・追加まで一覧キーがない。他のクラスを読み込む時も一覧に残す。
            if (key === SYSTEM && !data[SYSTEM] && data[DATA + 'class_default'] != null) {
                return JSON.stringify({ classes: [{ id: 'class_default', name: '新しいクラス' }], currentClassId: 'class_default' });
            }
            return data[key] ?? null;
        };
        appStorage.setItem = (key, value) => {
            if (key === restoredDataKey) return writeSnapshot(value);
            if (!key.startsWith(PREFIX)) throw new Error('保存対象外のキーです。');
            writeSnapshot(JSON.stringify({ ...readRestoredData(), [key]: String(value) }));
        };
        // writeClassStorageBatch の重複キー掃除は不要。全削除でも新画面の一個だけが対象。
        appStorage.removeItem = key => {
            if (key === restoredDataKey) return writeSnapshot(null);
            if (key === UI_LAYOUT_STORAGE_KEY) {
                const data = readRestoredData();
                delete data[key];
                writeSnapshot(Object.keys(data).length ? JSON.stringify(data) : null);
            }
        };
        Object.defineProperty(appStorage, 'length', { get: () => snapshot === null ? 0 : 1 });
        appStorage.key = index => index === 0 && snapshot !== null ? restoredDataKey : null;
        window.addEventListener('storage', event => {
            if (event.storageArea === localStorage && (event.key === STORE || event.key === null)
                && localStorage.getItem(STORE) !== snapshot) markConflict();
        });
        window.addEventListener('pageshow', () => {
            if (localStorage.getItem(STORE) !== snapshot) markConflict();
        });
        const reportFailure = reportSaveFailure;
        reportSaveFailure = error => stale ? false : reportFailure(error);
        const removeAll = confirmDeleteAllData;
        confirmDeleteAllData = () => {
            try { removeAll(); }
            catch { appAlert('削除できませんでした。保存状態を確認してページを再読み込みしてください。'); }
        };
    }

    function pendingInput() {
        return rosterHasPendingEdits() || pendingRosterInputs().length > 0;
    }

    // クラスの移動・作成で未保存の表を消したり、貼り付け欄を持ち越したりしない。
    function guardClassChanges() {
        const save = saveCurrentClassData;
        saveCurrentClassData = (fields = {}) => {
            // 名簿確定以外の自動保存には、入力途中の全体ルールを混ぜない。
            if (!Object.hasOwn(fields, 'students') && byId('overall-rules').value !== constraintsBaselineRulesRaw) {
                fields = { rulesRaw: constraintsBaselineRulesRaw, ...fields };
            }
            return save(fields);
        };
        const load = loadCurrentClassData;
        loadCurrentClassData = () => {
            byId('import-tsv').value = '';
            return load();
        };
        const discard = () => appConfirm('名簿・条件・クラス名に未保存の入力があります。入力を破棄して続けますか？', '入力を破棄して続ける');
        const change = switchClass;
        switchClass = async (id = 'class-select') => {
            const select = byId(id);
            const next = select.value;
            if (next === appData.currentClassId) return;
            if (pendingInput()) {
                select.value = appData.currentClassId;
                if (!await discard()) return;
                select.value = next;
            }
            change(id);
        };
        const create = createNewClass;
        createNewClass = async () => {
            if (!pendingInput() || await discard()) create();
        };
        const mayReplace = fn => (...args) => {
            if (pendingInput()) return appAlert('まだ保存していない入力があります。名簿・条件・クラス名を保存してからやり直してください。');
            return fn(...args);
        };
        deleteCurrentClass = mayReplace(deleteCurrentClass);
        const openImport = openImportBackupModal;
        openImportBackupModal = async () => {
            await openImport();
            if (!pendingRegularRecovery) byId('import-backup-note').textContent =
                '選んだクラスを追加します。同じクラスIDがある場合は、上書きの前に確認します。';
        };
        const importFile = confirmImportBackup;
        confirmImportBackup = mayReplace(async () => {
            if (!pendingRegularRecovery && pendingImportBackupData) {
                const selected = new Set([...document.querySelectorAll('.import-class-cb:checked')].map(el => el.value));
                let hasClasses;
                try { hasClasses = readClassStorage(SYSTEM) !== null; }
                catch { return appAlert('保存したクラス一覧を読み込めません。元のデータは変更していません。'); }
                const collisions = hasClasses ? appData.classes.filter(c => selected.has(c.id)) : [];
                if (collisions.length && !validateImportedTrialBackup(pendingImportBackupData, [...selected])) {
                    const names = collisions.slice(0, 3).map(c => c.name.slice(0, 24)).join('、');
                    const label = names + (collisions.length > 3 ? ' ほか' : '');
                    if (!await appConfirm('同じクラスIDの「' + label + '」計' + collisions.length
                        + 'クラスの名簿・配置・履歴・設定を上書きします。', '上書きして読み込む')) return;
                }
            }
            return importFile();
        });
        openDeleteAllDataFlow = mayReplace(openDeleteAllDataFlow);
        window.addEventListener('beforeunload', event => {
            if (!pendingInput()) return;
            event.preventDefault();
            event.returnValue = true;
        });
    }

    function sourceFor(prefix) {
        const raw = localStorage.getItem(prefix + 'restored');
        const overlay = raw === null ? {} : JSON.parse(raw);
        if (!overlay || typeof overlay !== 'object' || Array.isArray(overlay)) throw new Error('復元形式');
        const read = key => Object.hasOwn(overlay, key) ? overlay[key] : localStorage.getItem(key);
        const system = readPreviousClassSystem(prefix, read);
        if (!system?.classes.length) return null;
        if (new Set(system.classes.map(c => c.id)).size !== system.classes.length) throw new Error('クラス重複');
        const classes = system.classes.map(({ id, name }) => {
            const data = readPreviousClassData(prefix, id, read);
            // 名称だけ設定されたクラスには data キーがない場合もある。
            if (data !== null && (typeof data !== 'string' || validateTrialClassData(JSON.parse(data)))) {
                throw new Error('クラス形式');
            }
            return { id, name, data };
        });
        return { currentClassId: system.currentClassId, classes };
    }

    function readSources() {
        const current = sourceFor(PREFIX);
        if (current) return [current];
        return [sourceFor(OLD_REGULAR_PREFIX), sourceFor(OLD_TRIAL_PREFIX)].filter(Boolean);
    }

    function addCopies(sources) {
        const out = readRestoredData();
        if (out[COPIED] || systemReadFailed || classReadFailed) throw new Error('現在の保存データを確認してください。');
        const empty = out[SYSTEM] == null && out[DATA + 'class_default'] == null;
        const classes = empty ? [] : [...appData.classes];
        const ids = new Set(classes.map(entry => entry.id));
        let firstId = '';
        for (const source of sources) {
            for (const { id, name, data } of source.classes) {
                let next = id, seq = 1;
                while (ids.has(next) || out[DATA + next] != null) next = id + '_copy' + seq++;
                ids.add(next);
                classes.push({ id: next, name: next === id ? name : name + '（コピー）' });
                out[DATA + next] = data;
                if (!firstId && source.currentClassId === id) firstId = next;
            }
        }
        out[SYSTEM] = JSON.stringify({ classes, currentClassId: firstId || classes[0].id });
        out[COPIED] = '1';
        const layout = localStorage.getItem(UI_LAYOUT_STORAGE_KEY);
        if (!out[UI_LAYOUT_STORAGE_KEY] && (layout === 'portrait' || layout === 'landscape')) out[UI_LAYOUT_STORAGE_KEY] = layout;
        writeSnapshot(JSON.stringify(out));
    }

    async function copy() {
        if (pendingInput() || previewAssignment || isCalculating || exceptionMode) {
            return appAlert('未保存の入力や作業中の配置があります。作業を終えてからコピーしてください。');
        }
        try {
            const sources = readSources();
            const count = sources.reduce((n, item) => n + item.classes.length, 0);
            if (!count) return appAlert('このブラウザにコピーできるクラスがありません。');
            if (!await appConfirm('通常版の' + count + 'クラスを、名簿・配置・履歴・設定ごと追加します。元のデータは残り、以後は別々に保存されます。', 'コピーする')) return;
            if (JSON.stringify(sources) !== JSON.stringify(readSources())) {
                return appAlert('通常版のデータが変わりました。もう一度コピーしてください。');
            }
            addCopies(sources);
            location.reload();
        } catch (error) {
            const reason = error.name === 'QuotaExceededError' ? 'ブラウザの保存容量が不足しています。' : '保存データとブラウザの設定を確認してください。';
            await appAlert('コピーできませんでした。' + reason + '元のデータと現在のクラスはそのままです。');
        }
    }

    function setupCopy() {
        const main = byId('redesign-storage-button');
        const start = byId('redesign-copy-start');
        const hasSource = prefix => ['restored', 'system', 'data_class_default'].some(suffix =>
            localStorage.getItem(prefix + suffix) !== null);
        // 現行の名簿が残っているとき、v6 の古いクラスだけを先に勧めない。
        // 旧通常版の選択復元は「データ」から引き続き利用できる。
        if (hasSource(PREFIX)) offerRegularRecoveryOnStartup = async () => {};
        const available = () => hasSource(PREFIX) || hasSource(OLD_TRIAL_PREFIX)
            || localStorage.getItem(OLD_REGULAR_PREFIX + 'system') !== null
            || OLD_REGULAR_DATA_PREFIXES.some(prefix => localStorage.getItem(prefix + 'data_class_default') !== null);
        const update = () => {
            try {
                const out = readRestoredData();
                main.hidden = !!out[COPIED] || !available();
                start.hidden = main.hidden || out[SYSTEM] != null || out[DATA + 'class_default'] != null;
            } catch {
                main.hidden = start.hidden = true;
            }
        };
        main.addEventListener('click', copy);
        start.addEventListener('click', copy);
        window.addEventListener('storage', update);
        update();
        const note = document.querySelector('.local-data-note');
        if (note) note.textContent = '新画面のデータはこのブラウザ内に保存され、通常版とは同期しません。別の環境へはバックアップで移せます。';
        byId('delete-all-data-title').textContent = 'このブラウザの新画面のデータをすべて削除しますか？';
        byId('delete-all-data-modal').querySelector('p').textContent = '新画面の全クラス・名簿・座席配置・履歴・候補・ルール・設定を削除します。通常版のデータは残ります。元に戻せません。';
        showDeleteAllDataCompleteNotice = () => {
            const url = new URL(location.href);
            if (url.searchParams.get('cleared') !== '1') return;
            url.searchParams.delete('cleared');
            history.replaceState(null, '', url);
            showFormNotice('新画面のデータを削除しました。通常版のデータは残っています。', 'success');
        };
    }

    if (!SAMPLE_MODE) {
        try {
            installStore();
            setupCopy();
        } catch {
            // ストレージが禁止された環境でも、通常版へのフォールバック書込はしない。
            const dialog = document.createElement('dialog');
            dialog.id = 'redesign-storage-error';
            dialog.className = 'app-dialog';
            dialog.setAttribute('aria-label', 'ブラウザの保存設定を確認してください');
            const message = document.createElement('p');
            message.textContent = '保存先を開けません。ブラウザのサイトデータ保存を許可して再読み込みするか、保存せずにサンプルでお試しください。';
            const link = document.createElement('a');
            link.href = './redesign.html?sample=1';
            link.textContent = 'サンプルで試す';
            dialog.append(message, link);
            document.body.append(dialog);
            dialog.showModal();
            return;
        }
    }
    guardClassChanges();
    window.onload = redesignStartup;
    document.body.inert = false;
})();
