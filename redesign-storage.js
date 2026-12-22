// 正式版は以前のリデザイン版の保存先を継続。従来版の原本は読み取り専用。
// バックアップとクラスデータのキーは従来の v7 のまま。
(() => {
    'use strict';
    const byId = id => document.getElementById(id);
    const STORE = 'SekiGaeRedesign_v7';
    const PROMOTED = PREFIX + 'official_202612';
    const SYSTEM = PREFIX + 'system';
    const DATA = PREFIX + 'data_';
    let snapshot;
    let stale = false;
    let pendingSnapshot = null;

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
        pendingSnapshot = null;
    }

    function installStore() {
        snapshot = localStorage.getItem(STORE);
        // アプリの一括書込と同じ、一つの復元スナップショットだけを公開。
        // 空でも {} を返し、旧版データの自動取り込みはせず、明示操作でコピーする。
        appStorage.getItem = key => {
            if (key === restoredDataKey) return pendingSnapshot ?? snapshot ?? '{}';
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
            if (key === restoredDataKey) return writeSnapshot(hasPriorSource() ? JSON.stringify({ [PROMOTED]: '1' }) : null);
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
            if (!pendingRegularRecovery) {
                byId('import-backup-note').textContent = '選んだクラスを追加します。同じクラスIDがある場合は、上書きの前に確認します。' +
                    (repairableBackupRows.get(pendingImportBackupData)?.size ? '番号に空欄・重複がある記録は、そのまま復元します。新しく配置する前に名簿で番号を確認してください。' : '');
            }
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
        return { prefix, currentClassId: system.currentClassId, classes };
    }

    function readSources(all = false) {
        const current = sourceFor(PREFIX);
        if (current && !all) return [current];
        return [current, sourceFor(OLD_REGULAR_PREFIX), sourceFor(OLD_TRIAL_PREFIX)].filter(Boolean);
    }

    function hasPriorSource() {
        return [PREFIX, OLD_TRIAL_PREFIX, ...OLD_REGULAR_DATA_PREFIXES].some(p =>
            ['restored', 'system', 'data_class_default'].some(k => localStorage.getItem(p + k) !== null));
    }

    // Keep full class JSON strings (including newer/unknown fields), not reserialized UI models.
    function merged(base, sources, recordOrigins = false) {
        const out = { ...base };
        const read = k => Object.hasOwn(base, k) ? base[k] : null;
        const existing = readPreviousClassSystem(PREFIX, read);
        const classes = existing ? existing.classes.map(c => ({ ...c })) : [];
        const ids = new Set(classes.map(c => c.id));
        if (ids.size !== classes.length) throw new Error('クラス重複');
        const reserved = new Set(sources.flatMap(source => source.classes.map(c => c.id)));
        let active = existing?.currentClassId || '';
        for (const source of sources) {
            let sourceActive = '';
            for (const {id, name, data} of source.classes) {
                let next = id;
                if (ids.has(id) || Object.hasOwn(out, DATA + id)) {
                    const sourceRow = {id,name,data};
                    const same = classes.find(c => recoveryIdentityMatches(sourceRow,c,reserved) && (out[DATA + c.id] ?? null) === data);
                    if (same) {
                        if (recordOrigins && source.prefix === OLD_REGULAR_PREFIX)
                            rememberRegularVersion(out,sourceRow,same.id,()=>null);
                        if (source.currentClassId === id) sourceActive = same.id;
                        continue;
                    }
                    next = id + '_legacy';
                    let n = 2;
                    while (ids.has(next) || reserved.has(next) || Object.hasOwn(out, DATA + next)) next = id + '_legacy' + n++;
                }
                ids.add(next);
                classes.push({id: next, name: next === id ? name : name + '（旧版）'});
                if (data !== null) out[DATA + next] = data;
                if (recordOrigins && source.prefix === OLD_REGULAR_PREFIX)
                    rememberRegularVersion(out,{id,name,data},next,()=>null);
                if (id === source.currentClassId) sourceActive = next;
            }
            active ||= sourceActive;
        }
        if (classes.length) out[SYSTEM] = JSON.stringify({...existing, classes,
            currentClassId: ids.has(active) ? active : classes[0].id});
        return out;
    }

    function saveOldBackup() {
        try {
            const out = merged({}, readSources(true));
            if (!out[SYSTEM]) return appAlert('書き出せる旧版のクラスはありません。');
            for (const c of JSON.parse(out[SYSTEM]).classes) {
                out[DATA + c.id] ??= JSON.stringify({students: []});
                markExportedLegacyRoster(out, c.id, out[DATA + c.id]);
            }
            const link = document.createElement('a');
            const url = URL.createObjectURL(new Blob([JSON.stringify(out)], {type:'application/json'}));
            link.href = url;
            link.download = 'SekiGae_旧版バックアップ.json';
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 30000);
        } catch {
            appAlert('旧版のバックアップを作れませんでした。元データは変更していません。');
        }
    }

    function setupPromotion() {
        const main = byId('redesign-storage-button');
        const raw = readRestoredData();
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('保存形式');
        const has = hasPriorSource();
        main.hidden = !has;
        main.addEventListener('click', saveOldBackup);
        // Preserve an old v7 backup even if there was a previous manual trial import.
        // An import marker from that trial does NOT prove the two versions still agree.
        if (has && raw[PROMOTED] !== '1') {
            const sources = readSources();
            if (sources.length) {
                const out = merged(raw, sources, true);
                const legacyOverlay = JSON.parse(localStorage.getItem(restoredDataKey) || '{}');
                for (const k of [UI_LAYOUT_STORAGE_KEY, regularRecoveryKey, regularRecoveryNoticeKey]) {
                    const v = Object.hasOwn(legacyOverlay, k) ? legacyOverlay[k] : localStorage.getItem(k);
                    if (!Object.hasOwn(out, k) && typeof v === 'string') out[k] = v;
                }
                out[PROMOTED] = '1';
                const next = JSON.stringify(out);
                try { writeSnapshot(next); }
                catch (e) {
                    if (e.name !== 'QuotaExceededError') throw e;
                    // Do not present an empty classroom. The merged data remain exportable without
                    // writing anything. Subsequent saves still report failures through the normal UI.
                    pendingSnapshot = next;
                    const warning = document.createElement('p');
                    warning.setAttribute('role','alert');
                    warning.textContent = '保存容量が不足しています。両版のデータは変更せずに表示しています。「データ → バックアップ保存」で全クラスを端末に保存してください。ブラウザのサイトデータは消さないでください。';
                    document.body.prepend(warning);
                }
            }
        }
        // On an already-promoted installation, record only byte-identical,
        // identifiable copies. This prevents future edits from making the same
        // old input look new. No hidden merges, rewrites or automatic deletions.
        if (has && raw[PROMOTED] === '1' && raw[SYSTEM] && regularSourceVersions.size) {
            try {
                const classes = JSON.parse(raw[SYSTEM]).classes;
                const rows = regularSourceRows();
                const reserved = new Set(rows.map(r=>r.id));
                const updates = Object.create(null);
                for (const row of rows) {
                    const match = findRegularCopy(row,classes,reserved);
                    if (match) rememberRegularVersion(updates,row,match.id);
                }
                if (Object.keys(updates).length) writeClassStorageBatch(updates);
            } catch (error) { console.warn('旧版の取り込み記録は更新していません。',error); }
        }
        if (localStorage.getItem(restoredDataKey) !== null || localStorage.getItem(SYSTEM) !== null ||
            localStorage.getItem(DATA + 'class_default') !== null) offerRegularRecoveryOnStartup = async () => {};
        byId('delete-all-data-title').textContent = 'このブラウザの座席データをすべて削除しますか？';
        byId('delete-all-data-modal').querySelector('p').textContent = '現在の全クラス・名簿・座席配置・履歴・候補・ルール・設定を削除します。旧版から引き継いだときの元データは削除されません。元に戻せません。';
        showDeleteAllDataCompleteNotice = () => {
            const url = new URL(location.href);
            if (url.searchParams.get('cleared') !== '1') return;
            url.searchParams.delete('cleared');
            history.replaceState(null, '', url);
            showFormNotice('現在の座席データを削除しました。', 'success');
        };
    }

    function storageError() {
        document.body.inert = true;
        const dialog = document.createElement('dialog');
        dialog.id = 'redesign-storage-error';
        dialog.className = 'app-dialog';
        dialog.setAttribute('aria-label', 'ブラウザの保存設定を確認してください');
        const message = document.createElement('p');
        message.textContent = '保存データを安全に開けなかったため、上書きせず停止しました。サイトデータは削除せず、ブラウザの保存設定を確認して再読み込みしてください。サンプルは保存せずに利用できます。';
        const link = document.createElement('a');
        link.href = './index.html?sample=1';
        link.textContent = 'サンプルで試す';
        dialog.append(message,link);
        document.body.append(dialog);
        dialog.showModal();
    }
    if (!SAMPLE_MODE) {
        try { installStore(); } catch { storageError(); return; }
    }
    guardClassChanges();
    // Other UI modules install their listeners synchronously. Keep the page
    // non-interactive until promotion (including origin receipts) is atomic.
    document.documentElement.inert = true;
    document.body.inert = false;
    window.onload = async () => {
        try {
            if (!SAMPLE_MODE) {
                // Lack of Web Crypto or a malformed unselected legacy source
                // must not block intact current data; exact comparisons remain.
                try { await prepareRegularVersions(); } catch (e) { console.warn('旧版の版を確認できません。',e); }
                setupPromotion();
            }
        } catch {
            document.documentElement.inert = false;
            storageError();
            return;
        }
        document.documentElement.inert = false;
        await redesignStartup();
    };
})();
