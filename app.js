// --- 第3段階リファクタ要点（2026-05） ---
// executeSmartShuffle の可読性向上のため、以下をファイルスコープへ分離:
// - buildPastConstraintMaps / buildNgPairsMap / buildPlacementContext / buildScoreContext
// - buildInitialByBacktracking / runPhaseBSimulatedAnnealing
// - analyzeSoftConstraintsWithContext / formatConstraintProgressHtml
// - createSwapValidators（swap判定の共通化）
// 目的: 見た目・挙動を維持したまま、責務分離と依存の明示化を進める。
// --- 文字列の正規化 ---
function normalizeInputText(str) {
    if(!str) return '';
    return str.replace(/[Ａ-Ｚａ-ｚ０-９]/g, function(s) {
        return String.fromCharCode(s.charCodeAt(0) - 0xFEE0);
    }).replace(/（/g, '(').replace(/）/g, ')').replace(/[、，]/g, ',').replace(/＊/g, '*').replace(/。/g, '.').toLowerCase();
}
const normalizeStr = normalizeInputText;

/** 性別: 男・女に加え m / f（大小無視）を受け付け */
function normalizeGender(raw) {
    const s = String(raw ?? '').trim();
    if (!s) return '';
    const lower = s.toLowerCase();
    if (s === '男' || s === '男子' || lower === 'm') return '男';
    if (s === '女' || s === '女子' || lower === 'f') return '女';
    return '';
}

/** 0〜2^32-1 のseedを正規化する。空欄は指定なしとして扱う。 */
function parseShuffleSeed(raw) {
    const text = String(raw ?? '').trim();
    if (text === '') return { ok: true, isSpecified: false, seed: null };
    if (!/^\d+$/.test(text)) {
        return { ok: false, message: 'seedは 0〜4294967295 の整数で指定してください。' };
    }
    const value = Number(text);
    if (!Number.isSafeInteger(value) || value < 0 || value > UINT32_MAX) {
        return { ok: false, message: 'seedは 0〜4294967295 の整数で指定してください。' };
    }
    return { ok: true, isSpecified: true, seed: value >>> 0 };
}

/** 履歴・バックアップの値を安全に読み込む。旧データのseedなしは null。 */
function coerceStoredShuffleSeed(raw) {
    const parsed = parseShuffleSeed(raw);
    return parsed.ok && parsed.isSpecified ? parsed.seed : null;
}

/** 履歴に保存する合計ポイント。旧データや不正値は未記録として扱う。 */
function coerceStoredTotalScore(raw) {
    if (raw == null || raw === '') return null;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : null;
}

/** シャッフル候補は確定済み履歴と分離し、配置そのものを最新10件保持する。 */
const SHUFFLE_CANDIDATE_LIMIT = 10;

function normalizeShuffleCandidate(raw) {
    if (!raw || typeof raw.contextKey !== 'string' || !Array.isArray(raw.assignment)
        || raw.assignment.length !== TOTAL_SEATS || !Array.isArray(raw.inactiveSeats)) return null;
    const ids = new Set();
    for (const student of raw.assignment) {
        if (student === null) continue;
        if (!student || typeof student.id !== 'string' || !student.id || ids.has(student.id)) return null;
        ids.add(student.id);
    }
    if (raw.inactiveSeats.some(i => !Number.isInteger(i) || i < 0 || i >= TOTAL_SEATS || raw.assignment[i])) return null;
    if (!sameGridDimensions(raw)) return null;
    return {
        ...getGridDimensions(),
        assignment: JSON.parse(JSON.stringify(raw.assignment)),
        inactiveSeats: [...new Set(raw.inactiveSeats)],
        contextKey: raw.contextKey,
        seed: coerceStoredShuffleSeed(raw.seed),
        seedSource: raw.seedSource === 'specified' ? 'specified' : 'automatic',
        algorithmVersion: typeof raw.algorithmVersion === 'string' ? raw.algorithmVersion : undefined,
        isCheckerboard: raw.isCheckerboard === true,
        checkerboardOffset: raw.checkerboardOffset === 1 ? 1 : 0,
        exceptions: Array.isArray(raw.exceptions) ? raw.exceptions.filter(i => Number.isInteger(i) && i >= 0 && i < TOTAL_SEATS) : [],
        manuallyModified: raw.manuallyModified === true,
        confirmed: raw.confirmed === true,
        totalScore: coerceStoredTotalScore(raw.totalScore)
    };
}

function loadShuffleCandidates(raw) {
    return Array.isArray(raw) ? raw.map(normalizeShuffleCandidate).filter(Boolean).slice(0, SHUFFLE_CANDIDATE_LIMIT) : [];
}

/** 自動seedは暗号学的乱数を優先し、非対応環境では時刻由来の値へ退避する。 */
function createAutomaticShuffleSeed() {
    if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
        const values = new Uint32Array(1);
        globalThis.crypto.getRandomValues(values);
        return values[0];
    }
    return (Date.now() ^ Math.floor(performance.now() * 1000)) >>> 0;
}

/** mulberry32: 実行ごとに閉じた状態を持つ、グローバルを書き換えない擬似乱数生成器。 */
function createSeededRandom(seed) {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** 探索段階ごとに乱数列を分離し、将来の入れ替え処理追加が既存段階へ波及しないようにする。 */
function deriveShuffleSeed(masterSeed, streamTag) {
    let value = (masterSeed ^ (streamTag >>> 0)) >>> 0;
    value = Math.imul(value ^ (value >>> 16), 0x7FEB352D) >>> 0;
    value = Math.imul(value ^ (value >>> 15), 0x846CA68B) >>> 0;
    return (value ^ (value >>> 16)) >>> 0;
}

function createShuffleRandomStreams(seed) {
    return {
        initial: createSeededRandom(deriveShuffleSeed(seed, 0x1A2B3C4D)),
        annealing: createSeededRandom(deriveShuffleSeed(seed, 0x5E6F7788)),
        threeCycleAnnealing: createSeededRandom(deriveShuffleSeed(seed, 0x23456789)),
        twoPairAnnealing: createSeededRandom(deriveShuffleSeed(seed, 0x456789AB)),
        hill: createSeededRandom(deriveShuffleSeed(seed, 0x90ABCDEF)),
        threeCycleHill: createSeededRandom(deriveShuffleSeed(seed, 0x13579BDF)),
        twoPairHill: createSeededRandom(deriveShuffleSeed(seed, 0x2468ACE0)),
        targetedRepair: createSeededRandom(deriveShuffleSeed(seed, 0xBADC0FFE)),
        threeCycleTargetedRepair: createSeededRandom(deriveShuffleSeed(seed, 0xC001D00D)),
        twoPairTargetedRepair: createSeededRandom(deriveShuffleSeed(seed, 0x0D15EA5E))
    };
}

// --- 定数・システム管理 ---
const SAMPLE_MODE = new URLSearchParams(window.location.search).get('sample') === '1';
// サンプルはページ内だけで保存し、ブラウザの保存制限・容量に依存しない。
const appStorage = SAMPLE_MODE ? (() => {
    const values = Object.create(null);
    return new Proxy(values, { get(target, key) {
        if (key === 'getItem') return k => target[k] ?? null;
        if (key === 'setItem') return (k, v) => { target[k] = String(v); };
        if (key === 'removeItem') return k => { delete target[k]; };
        if (key === 'key') return i => Object.keys(target)[i] ?? null;
        if (key === 'length') return Object.keys(target).length;
        return target[key];
    }});
})() : {
    getItem: key => localStorage.getItem(key),
    setItem: (key, value) => localStorage.setItem(key, value),
    removeItem: key => localStorage.removeItem(key),
    key: index => localStorage.key(index),
    get length() { return localStorage.length; }
};
const PREFIX = SAMPLE_MODE ? 'SekigaeKun_sample_v7_' : 'SekigaeKun_v7_';
const OLD_REGULAR_PREFIX = 'SekigaeKun_v6_';
const OLD_TRIAL_PREFIX = 'SekiGaeTrial_v1_';
const OLD_REGULAR_DATA_PREFIXES = [OLD_REGULAR_PREFIX, 'SekigaeKun_v5_', 'SekigaeKun_v4_',
    'SekigaeKun_v3_', 'SekigaeKun_v2_', 'SekigaeKun_v1_', 'SekigaeApp_v4_'];
const restoredDataKey = PREFIX + 'restored';
const regularRecoveryKey = PREFIX + 'recovered_regular_classes';
const regularRecoveryNoticeKey = PREFIX + 'regular_recovery_notice_seen';
let classReadFailed = false;
let systemReadFailed = false;

function readRestoredData() {
    const raw = appStorage.getItem(restoredDataKey);
    if (raw === null) return null;
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('復元データの形式が不正です。');
    return data;
}

function readClassStorage(key) {
    const restored = readRestoredData();
    return restored && Object.hasOwn(restored, key) ? restored[key] : appStorage.getItem(key);
}

// 一つの書き込みで公開する。容量不足時は書き込み前の値が残る。
function writeClassStorageBatch(entries) {
    const restored = readRestoredData() || {};
    appStorage.setItem(restoredDataKey, JSON.stringify({ ...restored, ...entries }));
    // 公開後に旧形式の同一キーだけを除去し、二重に容量を占有しないようにする。
    for (const key of Object.keys(entries)) {
        try { appStorage.removeItem(key); }
        catch (error) { console.warn('旧保存キーの整理エラー', error); }
    }
}

function writeClassStorage(key, value) {
    if (readRestoredData() === null) appStorage.setItem(key, value);
    else writeClassStorageBatch({ [key]: value });
}

function readPreviousClassSystem(source, read) {
    const raw = read(source + 'system');
    if (raw !== null) {
        const system = JSON.parse(raw);
        if (!Array.isArray(system?.classes) || system.classes.some(c => !c ||
            typeof c.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(c.id) || typeof c.name !== 'string')) {
            throw new Error('旧版のクラス一覧が不正です。');
        }
        return system;
    }
    if (readPreviousClassData(source, 'class_default', read) === null) return null;
    return { classes: [{ id: 'class_default', name: '新しいクラス' }], currentClassId: 'class_default' };
}

function readPreviousClassData(source, id, read) {
    const prefixes = source === OLD_REGULAR_PREFIX ? OLD_REGULAR_DATA_PREFIXES : [source];
    for (const prefix of prefixes) {
        const value = read(prefix + 'data_' + id);
        if (value !== null) return value;
    }
    return null;
}

// 旧版・試作版から先に全件を集め、正式版に一度の書き込みで反映する。
function migratePreviousClassData() {
    if (SAMPLE_MODE || [restoredDataKey, PREFIX + 'system', PREFIX + 'data_class_default']
        .some(key => appStorage.getItem(key) !== null)) return;

    const classes = [];
    const entries = Object.create(null);
    let currentClassId = '';
    for (const source of [OLD_REGULAR_PREFIX, OLD_TRIAL_PREFIX]) {
        const snapshot = source === OLD_TRIAL_PREFIX
            ? JSON.parse(appStorage.getItem(source + 'restored') ?? 'null') : null;
        if (snapshot !== null && (typeof snapshot !== 'object' || Array.isArray(snapshot))) {
            throw new Error('旧試作版の復元データが不正です。');
        }
        const read = key => snapshot && Object.hasOwn(snapshot, key) ? snapshot[key] : appStorage.getItem(key);
        const system = readPreviousClassSystem(source, read);
        if (!system) continue;

        const ids = new Map();
        for (const { id, name } of system.classes) {
            const oldData = readPreviousClassData(source, id, read);
            if (oldData !== null && typeof oldData !== 'string') throw new Error('旧版のクラスデータが不正です。');
            let newId = id;
            const existing = classes.find(entry => entry.id === id);
            if (existing) {
                if (existing.name === name && (entries[PREFIX + 'data_' + id] ?? null) === oldData) {
                    ids.set(id, id);
                    continue;
                }
                newId = id + '_trial';
                let suffix = 2;
                while (classes.some(entry => entry.id === newId)) newId = id + '_trial' + suffix++;
            }
            ids.set(id, newId);
            classes.push({ id: newId, name: existing ? name + '（試作版）' : name });
            if (oldData !== null) entries[PREFIX + 'data_' + newId] = oldData;
        }
        currentClassId ||= ids.get(system.currentClassId) || ids.values().next().value || '';
    }
    if (!classes.length) return;
    entries[PREFIX + 'system'] = JSON.stringify({ classes, currentClassId });
    writeClassStorageBatch(entries);
}

function showFormNotice(message, type = 'error') {
    const notice = document.querySelector?.('#tab-students.active #roster-alert');
    if (!notice) return showAlert(message, type);
    notice.hidden = false;
    notice.textContent = message;
    notice.className = 'alert-' + type;
}

function reportSaveFailure(error) {
    console.error('保存エラー', error);
    showFormNotice('保存できませんでした。入力内容を残しています。ブラウザの保存設定や空き容量を確認してから、もう一度お試しください。');
    return false;
}

const SAMPLE_BACKUP_URL = './meibo_sample.json';
/** クラス・バックアップとは独立した、この端末での画面表示の好み。 */
const UI_LAYOUT_STORAGE_KEY = `${PREFIX}ui_layout`;
// 指定がある新画面だけ寸法を拡張する。通常版の選択肢・読込範囲は従来どおり。
const REDESIGN_GRID = document.currentScript?.dataset?.grid === 'redesign';
const INACTIVE_SETTINGS = REDESIGN_GRID ? '使わない席' : '空席設定';
const GRID_COLUMNS = REDESIGN_GRID ? 'abcdefghij' : 'abcdefgh';
const GRID_MIN_COLS = 4, GRID_MIN_ROWS = REDESIGN_GRID ? 2 : 4, GRID_MAX_ROWS = 10;
const GRID_RANGE = `横${GRID_MIN_COLS}〜${GRID_COLUMNS.length}列、縦${GRID_MIN_ROWS}〜${GRID_MAX_ROWS}行`;
let NUM_COLS = 6, NUM_ROWS = 7, TOTAL_SEATS = 42;
let COLS_LABELS = GRID_COLUMNS.slice(0, NUM_COLS).split('');
const SHUFFLE_ALGORITHM_VERSION = 'seed-v9-two-row-history-and-placement-exemptions';
const UINT32_MAX = 0xFFFFFFFF;
/**
 * 初期解を広く生成してから、品質上位と配置が異なる候補だけを焼きなましへ進める。
 * 非ゼロ解では、短い再加熱で候補を絞り、残る違反を局所修復する。seed は探索順の
 * 手がかりであり、時間上限までの探索結果の完全再現は保証しない。
 */
const SEEDED_SEARCH_BUDGETS = Object.freeze({
    initialStarts: 20,
    eliteStarts: 3,
    diverseStarts: 3,
    initialNodesPerStart: 40000,
    annealingProposalsPerStart: 15000,
    hillProposals: 30000,
    reheatScoutProposalsPerStart: 5000,
    reheatFocusedProposalsPerStart: 15000,
    reheatFocusedEliteStarts: 2,
    reheatFocusedDiverseStarts: 1,
    reheatFocusedMaxSweeps: 2,
    targetedRepairProposals: 120000,
    yieldEveryInitialNodes: 500,
    yieldEveryProposals: 3000,
    safetyCheckInterval: 256
});
/** 結果反映・描画の余白を残し、20秒の安全上限より少し前まで探索する。 */
const SEARCH_TIME_LIMIT_MS = 20000;
const SEARCH_FINISH_MARGIN_MS = 250;
/** 第2段階: 既存の2席交換を維持しつつ、固定比率で3人循環も試行する。 */
const THREE_CYCLE_EVERY_NTH_PROPOSAL = 4;
/**
 * 2つの完全な机ペアを選び、4人を4席へ総当たりで再配置する頻度。
 * 1回につき最大23通りを評価するため、通常の2席交換・3人循環の探索量を保てる低頻度にする。
 */
const TWO_PAIR_REORGANIZE_EVERY_NTH_PROPOSAL = 64;
/** 最終微調整では局所最適を取りこぼさないよう、2ペア再配置を少し高頻度で試す。 */
const HILL_TWO_PAIR_REORGANIZE_EVERY_NTH_PROPOSAL = 24;
const TWO_PAIR_PRIORITY_SELECTION_CHANCE = 0.75;

/** 座席枠内固定レイアウト（上から順・詰め表示） */
const SEAT_LAYOUT_FIXED_META = [
    { key: 'id', label: '番号', size: 'S', align: 'R', colorDefault: 2 },
    { key: 'kana', label: 'かな', size: 'M', align: 'C', colorDefault: 2 },
    { key: 'name', label: '氏名', size: 'L', align: 'C', colorDefault: 1 },
    { key: 'attr1', label: '属性1', shortLabel: '属1', size: 'S', align: 'C', colorDefault: 2 },
    { key: 'attr2', label: '属性2', shortLabel: '属2', size: 'S', align: 'C', colorDefault: 2 }
];
/** 項目ごとのフォント（CSS の .font-* と対応） */
const SEAT_LAYOUT_FONT_KEYS = ['gothic', 'mincho', 'maru', 'kyokasho'];
const SEAT_LAYOUT_FONT_CLASS = {
    gothic: 'font-gothic',
    mincho: 'font-mincho',
    maru: 'font-maru',
    kyokasho: 'font-kyokasho'
};
const SEAT_SIZE_MAX_PX = { S: 28, M: 40, L: 100 };
/** Canvas 計測の参照フォントサイズ（線形スケールの基準）と最終フォントサイズの最小値 */
const SEAT_PROBE_FONT_PX = 100;
const SEAT_FIT_EPS_PX = 0.25;
/** 行の line-height（CSSと一致させる） */
const SEAT_ROW_LINE_HEIGHT = 1.05;
const LANDSCAPE_SCREEN_SEAT_ROW_LINE_HEIGHT = 1;
const PORTRAIT_PRINT_SEAT_ROW_LINE_HEIGHT = 1.15;
/** bold のはみ出し・サブピクセル丸めを吸収する横方向の安全マージン（px） */
const SEAT_FIT_SAFETY_PX = 1.5;
/** 氏名の基準フォントを決める参照文字列（全角5文字） */
const SEAT_NAME_PROBE_TEXT = '壱弐参肆伍';

/** 端列属性（教卓行トグルと一致） */
const EDGE_WINDOW = 'window';
const EDGE_CORRIDOR = 'corridor';
/** 既定は「廊下・窓」（両方窓は禁止のため） */
const DEFAULT_EDGE_MIN = EDGE_CORRIDOR;
const DEFAULT_EDGE_MAX = EDGE_WINDOW;

/** 新規クラス・データ未保存時のデフォルト値（公平化 0–5 行は最大5、過去座席行は8–15の最大15） */
const DEFAULT_FAIR_FB = 5;
const DEFAULT_FAIR_WIN = 5;
const DEFAULT_FAIR_COR = 5;
const DEFAULT_FAIR_PAIR = 5;
const DEFAULT_FAIR_SEAT = 15;
const DEFAULT_FAIR_SEAT_NEAR = 5;
const DEFAULT_SOFT_FRONT_BASE = 1000;
const DEFAULT_SOFT_FRONT_STEP = 50;
const DEFAULT_SOFT_BACK_BASE = 1000;
const DEFAULT_SOFT_BACK_STEP = 50;
const DEFAULT_SOFT_PAIR_BASE = 200;
const DEFAULT_SOFT_PAIR_STEP = 20;
const DEFAULT_SOFT_WINDOW_BASE = 900;
const DEFAULT_SOFT_WINDOW_STEP = 45;
const DEFAULT_SOFT_CORRIDOR_BASE = 300;
const DEFAULT_SOFT_CORRIDOR_STEP = 0;
const DEFAULT_SOFT_SEAT_BASE = 600;
const DEFAULT_SOFT_SEAT_STEP = 15;
const PAST_SEAT_NEAR_RATIO = 0.2;
const FAIRNESS_KINDS = ['fb', 'win', 'cor', 'pair', 'seat', 'seatNear'];
const FAIRNESS_CONTAINER_ID = {
    fb: 'fair-btns-fb',
    win: 'fair-btns-win',
    cor: 'fair-btns-cor',
    pair: 'fair-btns-pair',
    seat: 'fair-btns-seat',
    seatNear: 'fair-btns-seat-near'
};
const SOFT_SCORE_FIELDS = [
    'frontBase', 'frontStep',
    'backBase', 'backStep',
    'pairBase', 'pairStep',
    'windowBase', 'windowStep',
    'corridorBase', 'corridorStep',
    'seatBase', 'seatStep'
];
const COLOR_PALETTE_PRESET = [
    // 8 columns × 3 rows. Gray tones first, followed by the designated accent colors.
    '#1F2937', '#374151', '#4B5563', '#6B7280', '#D7263D', '#F46036', '#F9A03F', '#F7B32B',
    '#D4A017', '#A7C957', '#6A994E', '#386641', '#1B998B', '#0F7173', '#17BEBB', '#4EA8DE',
    '#1D6FA5', '#F26D85', '#5E60CE', '#7209B7', '#9D4EDD', '#C2255C', '#A4133C', '#BC6C25'
];
const DEFAULT_SEAT_COLORS = ['#1F2937', '#4B5563', '#D7263D', '#386641', '#0F7173', '#F26D85'];

/** 履歴の深さ depth (0=直前回, 1=前々回, 2=3回前, ...) を日本語ラベルへ */
function depthLabel(d) {
    if (d === 0) return '直前回';
    if (d === 1) return '前々回';
    return `${d + 1}回前`;
}
function depthsLabel(depthArr) {
    return [...new Set(depthArr)].sort((a, b) => a - b).map(depthLabel).join('・');
}

// --- 名簿表の編集Undo・削除モード ---
const ROSTER_UNDO_LIMIT = 50;
let rosterUndoStack = [];
let rosterCellEditState = null;
let rosterDeleteMode = false;

function getRosterTableBody() {
    return document.querySelector('#students-table tbody');
}

function getRosterEditableCell(target) {
    let element = target;
    while (element && element.nodeType !== Node.ELEMENT_NODE) element = element.parentNode;
    const td = element && typeof element.closest === 'function' ? element.closest('td[contenteditable="true"]') : null;
    const table = document.getElementById('students-table');
    return td && table && table.contains(td) ? td : null;
}

function getRosterCellLocation(td) {
    const tr = td?.parentElement;
    const tbody = tr?.parentElement;
    if (!tbody || tbody.tagName !== 'TBODY') return null;
    const rowIndex = Array.from(tbody.rows).indexOf(tr);
    const cellIndex = Array.from(tr.querySelectorAll('td[contenteditable="true"]')).indexOf(td);
    return rowIndex >= 0 && cellIndex >= 0 && cellIndex < 7 ? { rowIndex, cellIndex } : null;
}

function readRosterTableRows() {
    const keys = ['id', 'name', 'kana', 'gender', 'attr1', 'attr2', 'flags'];
    return Array.from(document.querySelectorAll('#students-table tbody tr')).map(tr => {
        const cells = tr.querySelectorAll('td[contenteditable="true"]');
        return Object.fromEntries(keys.map((key, index) => [key, cells[index]?.innerText || '']));
    });
}

function cloneRosterRows(rows) {
    return rows.map(row => ({ ...row }));
}

function rosterRowsEqual(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
}

function updateRosterUndoButton() {
    const btn = document.getElementById('btn-undo-roster');
    if (!btn) return;
    const entry = rosterUndoStack[rosterUndoStack.length - 1];
    btn.disabled = !entry;
    btn.title = entry ? `${entry.label}を元に戻す` : '元に戻せる名簿操作はありません';
}

function clearRosterUndoHistory() {
    rosterUndoStack = [];
    rosterCellEditState = null;
    updateRosterUndoButton();
}

function pushRosterUndoSnapshot(label, focus = null, rows = readRosterTableRows()) {
    const snapshotRows = cloneRosterRows(rows);
    rosterUndoStack.push({ label, rows: snapshotRows, focus });
    if (rosterUndoStack.length > ROSTER_UNDO_LIMIT) rosterUndoStack.splice(0, rosterUndoStack.length - ROSTER_UNDO_LIMIT);
    updateRosterUndoButton();
}

function updateRosterDeleteModeUi() {
    if (REDESIGN_GRID) {
        SekiRoster.setDeleteMode(getRosterTableBody(), rosterDeleteMode);
        return;
    }
    const button = document.getElementById('btn-roster-delete-mode');
    const label = rosterDeleteMode ? '行削除を無効にする' : '行削除を有効にする';
    if (button) {
        button.classList.toggle('is-active', rosterDeleteMode);
        button.setAttribute('aria-pressed', String(rosterDeleteMode));
        button.setAttribute('aria-label', label);
        button.title = label;
        const srLabel = button.querySelector('.sr-only');
        if (srLabel) srLabel.textContent = label;
    }
    document.querySelectorAll('#students-table .btn-icon-trash').forEach(btn => {
        btn.disabled = !rosterDeleteMode;
    });
}

function setRosterDeleteMode(enabled) {
    rosterDeleteMode = Boolean(enabled);
    updateRosterDeleteModeUi();
}

function toggleRosterDeleteMode() {
    setRosterDeleteMode(!rosterDeleteMode);
}

function restoreRosterRows(rows, focus = null) {
    const tbody = getRosterTableBody();
    if (!tbody) return;
    tbody.replaceChildren();
    rows.forEach(row => addRowToTable(row, { recordUndo: false }));
    updateRosterDeleteModeUi();
    if (!focus) return;
    requestAnimationFrame(() => {
        const targetRow = Math.min(focus.rowIndex, Math.max(0, tbody.rows.length - 1));
        if (tbody.rows.length > 0) {
            focusRosterEditableCell(targetRow, Math.min(focus.cellIndex, 6));
        } else {
            document.getElementById('btn-undo-roster')?.focus();
        }
    });
}

function undoRosterTableEdit() {
    const entry = rosterUndoStack.pop();
    if (!entry) return;
    rosterCellEditState = null;
    restoreRosterRows(entry.rows, entry.focus);
    updateRosterUndoButton();
}

function deleteRosterTableRow(tr) {
    if (!rosterDeleteMode || !tr?.isConnected) return;
    const tbody = getRosterTableBody();
    const rowIndex = tbody ? Array.from(tbody.rows).indexOf(tr) : -1;
    pushRosterUndoSnapshot('行削除', { rowIndex: Math.max(0, rowIndex), cellIndex: 0 });
    tr.remove();
    updateRosterDeleteModeUi();
}

function onStudentsTableFocusIn(e) {
    const td = getRosterEditableCell(e.target);
    if (!td || rosterCellEditState?.td === td) return;
    rosterCellEditState = {
        td,
        rows: readRosterTableRows(),
        focus: getRosterCellLocation(td)
    };
}

function onStudentsTableFocusOut(e) {
    const td = getRosterEditableCell(e.target);
    if (!td || rosterCellEditState?.td !== td) return;
    const editState = rosterCellEditState;
    rosterCellEditState = null;
    if (!rosterRowsEqual(editState.rows, readRosterTableRows())) {
        pushRosterUndoSnapshot('セル編集', editState.focus, editState.rows);
    }
}

/** ソフト制約テーブル内の入力（上から・左→右）。横移動は Tab のみ・縦は上下矢印 */
const SOFT_SCORE_INPUT_IDS = [
    'soft-front-base', 'soft-front-step',
    'soft-back-base', 'soft-back-step',
    'soft-pair-base', 'soft-pair-step',
    'soft-window-base', 'soft-window-step',
    'soft-corridor-base', 'soft-corridor-step',
    'soft-seat-base', 'soft-seat-step'
];

function coerceSoftIntFromInput(id, defaultVal) {
    const el = document.getElementById(id);
    if (!el) return defaultVal;
    const n = parseInt(String(el.value).trim(), 10);
    return Number.isFinite(n) && n >= 0 ? n : defaultVal;
}

function getNextSoftScoreIndex(fromIndex, delta) {
    let j = fromIndex + delta;
    const step = Math.sign(delta);
    while (j >= 0 && j < SOFT_SCORE_INPUT_IDS.length) {
        const el = document.getElementById(SOFT_SCORE_INPUT_IDS[j]);
        if (el && !el.disabled) return j;
        j += step;
    }
    return -1;
}

function onSoftScoreTableKeydown(e) {
    if (!e.target.classList || !e.target.classList.contains('soft-score-input')) return;
    const i = SOFT_SCORE_INPUT_IDS.indexOf(e.target.id);
    if (i < 0) return;
    let delta = 0;
    if (e.key === 'ArrowDown') delta = 2;
    else if (e.key === 'ArrowUp') delta = -2;
    else return;
    e.preventDefault();
    const next = getNextSoftScoreIndex(i, delta);
    if (next < 0) return;
    const nextEl = document.getElementById(SOFT_SCORE_INPUT_IDS[next]);
    nextEl.focus();
    if (typeof nextEl.select === 'function') nextEl.select();
}

function onSoftScoreTableInput(e) {
    if (!e.target.classList || !e.target.classList.contains('soft-score-input')) return;
    const cleaned = e.target.value.replace(/\D/g, '');
    if (e.target.value !== cleaned) e.target.value = cleaned;
}

function onSoftScoreTableFocusOut(e) {
    if (!e.target.classList || !e.target.classList.contains('soft-score-input')) return;
    persistSoftScoresFromInputs();
}

function selectionCaretAtStart(el) {
    const sel = window.getSelection();
    if (!sel.rangeCount) return true;
    const r = sel.getRangeAt(0);
    if (!el.contains(r.startContainer)) return true;
    const pre = document.createRange();
    pre.selectNodeContents(el);
    pre.setEnd(r.startContainer, r.startOffset);
    return pre.toString().length === 0;
}

function selectionCaretAtEnd(el) {
    const sel = window.getSelection();
    if (!sel.rangeCount) return true;
    const r = sel.getRangeAt(0);
    if (!el.contains(r.startContainer)) return true;
    const post = document.createRange();
    post.selectNodeContents(el);
    post.setStart(r.endContainer, r.endOffset);
    return post.toString().length === 0;
}

function focusRosterEditableCell(rowIndex, cellIndex) {
    const tbody = document.querySelector('#students-table tbody');
    if (!tbody || rowIndex < 0 || rowIndex >= tbody.rows.length) return;
    const tr = tbody.rows[rowIndex];
    const td = tr.querySelectorAll('td[contenteditable="true"]')[cellIndex];
    if (!td || td.contentEditable !== 'true') return;
    td.focus();
    const range = document.createRange();
    range.selectNodeContents(td);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
}

function onStudentsTableKeydown(e) {
    let n = e.target;
    while (n && n.nodeType !== Node.ELEMENT_NODE) n = n.parentNode;
    const td = n && typeof n.closest === 'function' ? n.closest('td') : null;
    if (!td || td.contentEditable !== 'true') return;
    const tr = td.parentElement;
    const tbody = tr && tr.parentElement;
    const hostTable = document.getElementById('students-table');
    if (!tbody || tbody.tagName !== 'TBODY' || !hostTable || tbody.parentElement !== hostTable) return;

    const rowIndex = Array.from(tbody.rows).indexOf(tr);
    const cellIndex = Array.from(tr.querySelectorAll('td[contenteditable="true"]')).indexOf(td);
    if (cellIndex < 0 || cellIndex > 6) return;

    const rowsLen = tbody.rows.length;

    if (e.key === 'ArrowDown') {
        if (!selectionCaretAtEnd(td)) return;
        e.preventDefault();
        if (rowIndex + 1 < rowsLen) focusRosterEditableCell(rowIndex + 1, cellIndex);
        return;
    }
    if (e.key === 'ArrowUp') {
        if (!selectionCaretAtStart(td)) return;
        e.preventDefault();
        if (rowIndex > 0) focusRosterEditableCell(rowIndex - 1, cellIndex);
        return;
    }
}

function initFormArrowNavigation() {
    const scoreTable = document.querySelector('.soft-score-table');
    if (scoreTable) {
        scoreTable.addEventListener('keydown', onSoftScoreTableKeydown, true);
        scoreTable.addEventListener('input', onSoftScoreTableInput, true);
        scoreTable.addEventListener('focusout', onSoftScoreTableFocusOut, true);
    }
    const studentsTable = document.getElementById('students-table');
    if (studentsTable) {
        studentsTable.addEventListener('keydown', onStudentsTableKeydown, true);
        studentsTable.addEventListener('focusin', onStudentsTableFocusIn, true);
        studentsTable.addEventListener('focusout', onStudentsTableFocusOut, true);
    }
    const historySelect = document.getElementById('history-select');
    if (historySelect) {
        historySelect.addEventListener('change', async () => {
            if (!await requestHistorySelectionToBoard()) {
                updateHistorySelectTitle();
                return;
            }
            syncHistoryMemoInput();
            updateDeskTitleDisplay();
            updateHistorySelectTitle();
        });
    }
    const importFile = document.getElementById('import-file');
    if (importFile) {
        importFile.addEventListener('change', onImportBackupFileChange);
    }
}

function coerceStoredNonNegInt(v, def) {
    if (v === undefined || v === null || v === '') return def;
    const n = typeof v === 'number' ? v : parseInt(String(v), 10);
    return Number.isFinite(n) && n >= 0 ? n : def;
}

function coerceEdgeAttr(v, def) {
    if (v === EDGE_WINDOW || v === EDGE_CORRIDOR) return v;
    return def;
}

function getSoftScoreValue(field) {
    if (field === 'frontBase') return softFrontBase;
    if (field === 'frontStep') return softFrontStep;
    if (field === 'backBase') return softBackBase;
    if (field === 'backStep') return softBackStep;
    if (field === 'pairBase') return softPairBase;
    if (field === 'pairStep') return softPairStep;
    if (field === 'windowBase') return softWindowBase;
    if (field === 'windowStep') return softWindowStep;
    if (field === 'corridorBase') return softCorridorBase;
    if (field === 'corridorStep') return softCorridorStep;
    if (field === 'seatBase') return softSeatBase;
    if (field === 'seatStep') return softSeatStep;
    return 0;
}
function setSoftScoreValue(field, value) {
    if (field === 'frontBase') softFrontBase = value;
    else if (field === 'frontStep') softFrontStep = value;
    else if (field === 'backBase') softBackBase = value;
    else if (field === 'backStep') softBackStep = value;
    else if (field === 'pairBase') softPairBase = value;
    else if (field === 'pairStep') softPairStep = value;
    else if (field === 'windowBase') softWindowBase = value;
    else if (field === 'windowStep') softWindowStep = value;
    else if (field === 'corridorBase') softCorridorBase = value;
    else if (field === 'corridorStep') softCorridorStep = value;
    else if (field === 'seatBase') softSeatBase = value;
    else if (field === 'seatStep') softSeatStep = value;
}
function getDefaultSoftScoreValue(field) {
    if (field === 'frontBase') return DEFAULT_SOFT_FRONT_BASE;
    if (field === 'frontStep') return DEFAULT_SOFT_FRONT_STEP;
    if (field === 'backBase') return DEFAULT_SOFT_BACK_BASE;
    if (field === 'backStep') return DEFAULT_SOFT_BACK_STEP;
    if (field === 'pairBase') return DEFAULT_SOFT_PAIR_BASE;
    if (field === 'pairStep') return DEFAULT_SOFT_PAIR_STEP;
    if (field === 'windowBase') return DEFAULT_SOFT_WINDOW_BASE;
    if (field === 'windowStep') return DEFAULT_SOFT_WINDOW_STEP;
    if (field === 'corridorBase') return DEFAULT_SOFT_CORRIDOR_BASE;
    if (field === 'corridorStep') return DEFAULT_SOFT_CORRIDOR_STEP;
    if (field === 'seatBase') return DEFAULT_SOFT_SEAT_BASE;
    if (field === 'seatStep') return DEFAULT_SOFT_SEAT_STEP;
    return 0;
}
function getSoftScoreInputId(field) {
    if (field === 'frontBase') return 'soft-front-base';
    if (field === 'frontStep') return 'soft-front-step';
    if (field === 'backBase') return 'soft-back-base';
    if (field === 'backStep') return 'soft-back-step';
    if (field === 'pairBase') return 'soft-pair-base';
    if (field === 'pairStep') return 'soft-pair-step';
    if (field === 'windowBase') return 'soft-window-base';
    if (field === 'windowStep') return 'soft-window-step';
    if (field === 'corridorBase') return 'soft-corridor-base';
    if (field === 'corridorStep') return 'soft-corridor-step';
    if (field === 'seatBase') return 'soft-seat-base';
    if (field === 'seatStep') return 'soft-seat-step';
    return '';
}
function resetSoftScoresStateToDefaults() {
    SOFT_SCORE_FIELDS.forEach(field => setSoftScoreValue(field, getDefaultSoftScoreValue(field)));
}
function exportSoftScoreSettings() {
    return {
        softFrontBase, softFrontStep, softBackBase, softBackStep,
        softPairBase, softPairStep,
        softWindowBase, softWindowStep, softCorridorBase, softCorridorStep,
        softSeatBase, softSeatStep
    };
}
function importSoftScoreSettings(data) {
    softFrontBase = coerceStoredNonNegInt(data.softFrontBase, DEFAULT_SOFT_FRONT_BASE);
    softFrontStep = coerceStoredNonNegInt(data.softFrontStep, DEFAULT_SOFT_FRONT_STEP);
    softBackBase = coerceStoredNonNegInt(data.softBackBase, DEFAULT_SOFT_BACK_BASE);
    softBackStep = coerceStoredNonNegInt(data.softBackStep, DEFAULT_SOFT_BACK_STEP);
    softPairBase = coerceStoredNonNegInt(data.softPairBase, DEFAULT_SOFT_PAIR_BASE);
    softPairStep = coerceStoredNonNegInt(data.softPairStep, DEFAULT_SOFT_PAIR_STEP);
    if (data.softWindowBase !== undefined || data.softCorridorBase !== undefined) {
        softWindowBase = coerceStoredNonNegInt(data.softWindowBase, DEFAULT_SOFT_WINDOW_BASE);
        softWindowStep = coerceStoredNonNegInt(data.softWindowStep, DEFAULT_SOFT_WINDOW_STEP);
        softCorridorBase = coerceStoredNonNegInt(data.softCorridorBase, DEFAULT_SOFT_CORRIDOR_BASE);
        softCorridorStep = coerceStoredNonNegInt(data.softCorridorStep, DEFAULT_SOFT_CORRIDOR_STEP);
    } else {
        const legacyBase = coerceStoredNonNegInt(data.softSideBase, DEFAULT_SOFT_WINDOW_BASE);
        const legacyStep = coerceStoredNonNegInt(data.softSideStep, DEFAULT_SOFT_WINDOW_STEP);
        softWindowBase = legacyBase;
        softCorridorBase = legacyBase;
        softWindowStep = legacyStep;
        softCorridorStep = legacyStep;
    }
    softSeatBase = coerceStoredNonNegInt(data.softSeatBase, DEFAULT_SOFT_SEAT_BASE);
    softSeatStep = coerceStoredNonNegInt(data.softSeatStep, DEFAULT_SOFT_SEAT_STEP);
}

function writeSoftScoresToInputs() {
    for (const field of SOFT_SCORE_FIELDS) {
        const id = getSoftScoreInputId(field);
        const v = getSoftScoreValue(field);
        const el = document.getElementById(id);
        if (el) el.value = String(v);
    }
}

function syncSoftScoresFromInputs() {
    SOFT_SCORE_FIELDS.forEach(field => {
        const id = getSoftScoreInputId(field);
        const fallback = getDefaultSoftScoreValue(field);
        setSoftScoreValue(field, coerceSoftIntFromInput(id, fallback));
    });
}

/** 入力欄の値をグローバルに取り込み保存（アラートなし）※saveCurrentClassData 先頭で同期 */
function persistSoftScoresFromInputs() {
    saveCurrentClassData();
}

/** ソフト制約スコアをビルトイン初期値に戻し、保存する */
function resetSoftScoresToDefaults() {
    resetSoftScoresStateToDefaults();
    writeSoftScoresToInputs();
    saveCurrentClassData();
    showFormNotice('優先ルールのポイント設定を初期値に戻しました。', 'success');
}

function coerceFairSeat(v) {
    const n = parseInt(String(v), 10);
    if (!Number.isFinite(n)) return DEFAULT_FAIR_SEAT;
    return Math.max(8, Math.min(15, n));
}
function coerceFairSeatNear(v) {
    const n = parseInt(String(v), 10);
    if (!Number.isFinite(n)) return DEFAULT_FAIR_SEAT_NEAR;
    return Math.max(0, Math.min(8, n));
}

function coerceFairCommon(v, fallback = 0) {
    const n = parseInt(String(v), 10);
    if (!Number.isFinite(n)) return Math.max(0, Math.min(5, fallback));
    return Math.max(0, Math.min(5, n));
}

function getFairnessValue(kind) {
    if (kind === 'fb') return fairFB;
    if (kind === 'win') return fairWin;
    if (kind === 'cor') return fairCor;
    if (kind === 'pair') return fairPair;
    if (kind === 'seat') return fairSeat;
    if (kind === 'seatNear') return fairSeatNear;
    return 0;
}
function setFairnessValue(kind, value) {
    if (kind === 'fb') fairFB = value;
    else if (kind === 'win') fairWin = value;
    else if (kind === 'cor') fairCor = value;
    else if (kind === 'pair') fairPair = value;
    else if (kind === 'seat') fairSeat = value;
    else if (kind === 'seatNear') fairSeatNear = value;
}
function getDefaultFairnessValue(kind) {
    if (kind === 'fb') return DEFAULT_FAIR_FB;
    if (kind === 'win') return DEFAULT_FAIR_WIN;
    if (kind === 'cor') return DEFAULT_FAIR_COR;
    if (kind === 'pair') return DEFAULT_FAIR_PAIR;
    if (kind === 'seat') return DEFAULT_FAIR_SEAT;
    if (kind === 'seatNear') return DEFAULT_FAIR_SEAT_NEAR;
    return 0;
}
function coerceFairnessValue(kind, value, fallback) {
    if (kind === 'seat') return coerceFairSeat(value);
    if (kind === 'seatNear') return coerceFairSeatNear(value);
    return coerceFairCommon(value, fallback);
}
function resetFairnessToDefaults() {
    FAIRNESS_KINDS.forEach(kind => setFairnessValue(kind, getDefaultFairnessValue(kind)));
}
function exportFairnessSettings() {
    return {
        fairFB: fairFB,
        fairWin: fairWin,
        fairCor: fairCor,
        fairPair: fairPair,
        fairSeat: fairSeat,
        fairSeatNear: fairSeatNear
    };
}
function importFairnessSettings(data) {
    fairFB = coerceFairCommon(coerceStoredNonNegInt(data.fairFB, DEFAULT_FAIR_FB), DEFAULT_FAIR_FB);
    if (data.fairWin !== undefined || data.fairCor !== undefined) {
        fairWin = coerceFairCommon(coerceStoredNonNegInt(data.fairWin, DEFAULT_FAIR_WIN), DEFAULT_FAIR_WIN);
        fairCor = coerceFairCommon(coerceStoredNonNegInt(data.fairCor, DEFAULT_FAIR_COR), DEFAULT_FAIR_COR);
    } else {
        const legacy = coerceFairCommon(coerceStoredNonNegInt(data.fairLR, DEFAULT_FAIR_WIN), DEFAULT_FAIR_WIN);
        fairWin = legacy;
        fairCor = legacy;
    }
    fairPair = coerceFairCommon(coerceStoredNonNegInt(data.fairPair, DEFAULT_FAIR_PAIR), DEFAULT_FAIR_PAIR);
    fairSeat = data.fairSeat !== undefined ? coerceFairSeat(data.fairSeat) : DEFAULT_FAIR_SEAT;
    fairSeatNear = data.fairSeatNear !== undefined ? coerceFairSeatNear(data.fairSeatNear) : DEFAULT_FAIR_SEAT_NEAR;
}

function updateFairnessButtonUI(kind, value) {
    const container = document.getElementById(FAIRNESS_CONTAINER_ID[kind]);
    const v = coerceFairnessValue(kind, value, 0);
    if (container) {
        container.querySelectorAll('.fairness-btn').forEach(btn => {
            btn.classList.toggle('fairness-btn-active', parseInt(btn.dataset.value, 10) === v);
            btn.setAttribute('aria-pressed', String(parseInt(btn.dataset.value, 10) === v));
        });
    }
}

function setFairnessFromButton(kind, value) {
    const v = coerceFairnessValue(kind, value, getDefaultFairnessValue(kind));
    setFairnessValue(kind, v);
    updateFairnessButtonUI(kind, v);
    saveCurrentClassData();
}

function syncFairnessButtonsFromGlobals() {
    FAIRNESS_KINDS.forEach(kind => updateFairnessButtonUI(kind, getFairnessValue(kind)));
}

function boardHasWindowEdge() {
    return edgeMin === EDGE_WINDOW || edgeMax === EDGE_WINDOW;
}

function boardHasCorridorEdge() {
    return edgeMin === EDGE_CORRIDOR || edgeMax === EDGE_CORRIDOR;
}
function normalizeEdgePair(minEdge, maxEdge) {
    let min = coerceEdgeAttr(minEdge, DEFAULT_EDGE_MIN);
    let max = coerceEdgeAttr(maxEdge, DEFAULT_EDGE_MAX);
    if (min === EDGE_WINDOW && max === EDGE_WINDOW) max = EDGE_CORRIDOR;
    return { min, max };
}
function setEdgeAttrs(minEdge, maxEdge) {
    const normalized = normalizeEdgePair(minEdge, maxEdge);
    edgeMin = normalized.min;
    edgeMax = normalized.max;
}
function applyEdgeAttrsRaw(minEdge, maxEdge) {
    edgeMin = coerceEdgeAttr(minEdge, DEFAULT_EDGE_MIN);
    edgeMax = coerceEdgeAttr(maxEdge, DEFAULT_EDGE_MAX);
}
function isBothEdgesWindow() {
    return edgeMin === EDGE_WINDOW && edgeMax === EDGE_WINDOW;
}
function syncEdgeControlsFromGlobals() {
    updateEdgeToggleButtons();
    syncEdgeDependentControls();
}
function syncClassScopedControlsFromGlobals() {
    writeSoftScoresToInputs();
    syncFairnessButtonsFromGlobals();
    syncEdgeControlsFromGlobals();
}
function exportEdgeSettings() {
    return { edgeMin: edgeMin, edgeMax: edgeMax };
}
function importEdgeSettings(data) {
    applyEdgeAttrsRaw(data.edgeMin, data.edgeMax);
}

function edgeAttrBtnLabel(e) {
    return e === EDGE_WINDOW ? '窓' : '廊下';
}

function updateEdgeToggleButtons() {
    const bMin = document.getElementById('edge-btn-min');
    const bMax = document.getElementById('edge-btn-max');
    if (bMin) bMin.textContent = edgeAttrBtnLabel(edgeMin);
    if (bMax) bMax.textContent = edgeAttrBtnLabel(edgeMax);
}

/** 盤面に存在しない端属性に対応するソフトスコア行・公平化行を無効化 */
function syncEdgeDependentControls() {
    const winAvail = boardHasWindowEdge();
    const corAvail = boardHasCorridorEdge();

    const setSoftRow = (baseId, stepId, enabled) => {
        const b = document.getElementById(baseId);
        const s = document.getElementById(stepId);
        const tr = b ? b.closest('tr') : s ? s.closest('tr') : null;
        if (b) b.disabled = !enabled;
        if (s) s.disabled = !enabled;
        if (tr) tr.classList.toggle('soft-row-disabled', !enabled);
    };
    const setFairRow = (kind, enabled) => {
        const idMap = { win: 'fair-btns-win', cor: 'fair-btns-cor' };
        const wrap = document.getElementById(idMap[kind]);
        if (wrap) {
            wrap.querySelectorAll('.fairness-btn').forEach(btn => { btn.disabled = !enabled; });
            const row = wrap.closest('.fairness-row');
            if (row) row.classList.toggle('fairness-row-disabled', !enabled);
        }
    };

    setSoftRow('soft-window-base', 'soft-window-step', winAvail);
    setSoftRow('soft-corridor-base', 'soft-corridor-step', corAvail);
    setFairRow('win', winAvail);
    setFairRow('cor', corAvail);
}

let edgeAttrShuffleProceedCallback = null;
let edgeAttrShuffleCancelCallback = null;
let edgeAttrShuffleEscListener = null;

function dismissEdgeAttrShuffleModal() {
    const modal = document.getElementById('edge-attr-warning-modal');
    if (modal) modal.style.display = 'none';
    edgeAttrShuffleProceedCallback = null;
    edgeAttrShuffleCancelCallback = null;
    if (edgeAttrShuffleEscListener) {
        document.removeEventListener('keydown', edgeAttrShuffleEscListener);
        edgeAttrShuffleEscListener = null;
    }
}

function showEdgeAttrShuffleConfirm(onProceed, onCancel) {
    hideAlert();
    const modal = document.getElementById('edge-attr-warning-modal');
    if (!modal) {
        if (onProceed) onProceed();
        return;
    }
    edgeAttrShuffleProceedCallback = onProceed;
    edgeAttrShuffleCancelCallback = onCancel;
    modal.style.display = 'flex';
    if (!edgeAttrShuffleEscListener) {
        edgeAttrShuffleEscListener = e => {
            if (e.key === 'Escape' || e.key === 'Esc') cancelEdgeAttrShuffleConfirm();
        };
        document.addEventListener('keydown', edgeAttrShuffleEscListener);
    }
}

function proceedEdgeAttrShuffleConfirm() {
    const cb = edgeAttrShuffleProceedCallback;
    dismissEdgeAttrShuffleModal();
    if (cb) cb();
}

function cancelEdgeAttrShuffleConfirm() {
    const cb = edgeAttrShuffleCancelCallback;
    dismissEdgeAttrShuffleModal();
    if (cb) cb();
}

function guardBothEdgesWindowForShuffle(onProceed) {
    if (!isBothEdgesWindow()) {
        onProceed();
        return;
    }
    showEdgeAttrShuffleConfirm(onProceed, () => {});
}

function cycleEdgeAttr(which) {
    const flip = e => (e === EDGE_WINDOW ? EDGE_CORRIDOR : EDGE_WINDOW);
    let newMin = edgeMin;
    let newMax = edgeMax;
    if (which === 'min') newMin = flip(edgeMin);
    else newMax = flip(edgeMax);
    hideAlert();
    applyEdgeAttrsRaw(newMin, newMax);
    syncEdgeControlsFromGlobals();
    saveCurrentClassData();
}

/** 履歴プルダウンで選択中の履歴メモ（教卓・印刷に併記） */
function getSelectedHistoryMemoForDesk() {
    const sel = document.getElementById('history-select');
    if (!sel || sel.value === '' || !histories[sel.value]) return '';
    return (histories[sel.value].memo || '').trim();
}

/** PDF保存候補に使えるよう、クラス名・配置名の表示値だけを安全なファイル名部分へ整える。 */
function sanitizePrintFilenamePart(value) {
    return String(value == null ? '' : value)
        .trim()
        .replace(/[\u0000-\u001F\u007F]/g, '')
        .replace(/[\\/:*?"<>|]/g, '_')
        .replace(/_+/g, '_')
        .replace(/[.\s]+$/g, '')
        .trim();
}

/** ブラウザのPDF保存ダイアログへ渡す候補名のベース（拡張子なし）。 */
function buildPrintFilenameBase() {
    const className = sanitizePrintFilenamePart(getCurrentClassName());
    const memo = sanitizePrintFilenamePart(getSelectedHistoryMemoForDesk());
    if (className && memo) return `${className}_${memo}`;
    return className || memo || 'SekiGae';
}

function preparePrintDocumentTitle() {
    if (printDocumentTitleBackup === null) printDocumentTitleBackup = document.title;
    document.title = buildPrintFilenameBase();
}

function restorePrintDocumentTitle() {
    if (printDocumentTitleBackup === null) return;
    document.title = printDocumentTitleBackup;
    printDocumentTitleBackup = null;
}

/** `[クラス名] メモ`（クラス名のみ strong / メモは通常の太さ想定で HTML） */
function buildDeskTitleInnerHtml() {
    const cls = getCurrentClassName() || '';
    const memo = getSelectedHistoryMemoForDesk();
    if (!cls && !memo) return '';
    const clsEsc = escapeHtml(cls);
    const memoEsc = escapeHtml(memo);
    if (!memoEsc) {
        return `<span class="desk-title-inner"><span class="desk-class-bracket">[</span><strong class="desk-class-name-part">${clsEsc}</strong><span class="desk-class-bracket">]</span></span>`;
    }
    if (!cls) {
        return `<span class="desk-title-inner"><span class="desk-history-memo-part">${memoEsc}</span></span>`;
    }
    return `<span class="desk-title-inner"><span class="desk-class-bracket">[</span><strong class="desk-class-name-part">${clsEsc}</strong><span class="desk-class-bracket">]</span><span class="desk-history-memo-part"> ${memoEsc}</span></span>`;
}

function measureDeskTitleWidth(px, fontFamily) {
    const cls = getCurrentClassName() || '';
    const memo = getSelectedHistoryMemoForDesk();
    const ctx = getSeatMeasureCtx();
    let w = 0;
    const bracketPart = cls ? `[${cls}]` : '';
    const memoPart = memo ? (cls ? ` ${memo}` : memo) : '';
    if (bracketPart) {
        ctx.font = `bold ${px}px ${fontFamily}`;
        w += ctx.measureText(bracketPart).width;
    }
    if (memoPart) {
        ctx.font = `${px}px ${fontFamily}`;
        w += ctx.measureText(memoPart).width;
    }
    return w;
}

function updateDeskTitleDisplay() {
    const span = document.getElementById('class-name-in-desk');
    if (!span) return;
    span.innerHTML = buildDeskTitleInnerHtml();
    scheduleFitDeskClassName();
}

/** 教卓枠内クラス名の最大フォント（px）。旧「教卓」表示と同程度の大きさに抑える */
const DESK_CLASS_TITLE_MAX_PX = 16;

function fitDeskClassName() {
    const wrap = document.getElementById('desk-class-title');
    const span = document.getElementById('class-name-in-desk');
    if (!wrap || !span) return;
    span.innerHTML = buildDeskTitleInnerHtml();
    const cls = getCurrentClassName() || '';
    const memo = getSelectedHistoryMemoForDesk();
    if (!cls && !memo) {
        span.innerHTML = '';
        span.style.fontSize = '';
        return;
    }

    const maxW = wrap.getBoundingClientRect().width - 10;
    if (maxW <= 0) return;

    const fontFamily = getComputedStyle(span).fontFamily;
    let low = 6;
    let high = DESK_CLASS_TITLE_MAX_PX;
    const fits = px => measureDeskTitleWidth(px, fontFamily) <= maxW;
    if (fits(high)) {
        span.style.fontSize = `${high}px`;
        return;
    }
    for (let i = 0; i < 28; i++) {
        const mid = (low + high) / 2;
        if (fits(mid)) low = mid;
        else high = mid;
    }
    span.style.fontSize = `${Math.max(4, low)}px`;
}

function scheduleFitDeskClassName() {
    requestAnimationFrame(() => fitDeskClassName());
}

/** Canvas.measureText 用キャンバス（ページ生存期間で使い回す） */
let _seatMeasureCanvas = null;
let _seatMeasureCtx = null;
function getSeatMeasureCtx() {
    if (!_seatMeasureCtx) {
        _seatMeasureCanvas = document.createElement('canvas');
        _seatMeasureCtx = _seatMeasureCanvas.getContext('2d');
    }
    return _seatMeasureCtx;
}

let appData = { classes: [{ id: 'class_default', name: '新しいクラス' }], currentClassId: 'class_default' };
let currentStudents = [], inactiveSeats = new Set(), seatAssignment = new Array(TOTAL_SEATS).fill(null), previewAssignment = null, histories = [];
/** 名簿タブ：全体ルール・備考の未保存検知用（load / 保存直後に同期） */
let constraintsBaselineRulesRaw = '';
let rosterBaselineForPrint = '', rosterIdentityBaselineForPrint = '';
let constraintsBaselineFlagsJson = '{}';
let isStudentView = false, isCalculating = false;
let fairFB = DEFAULT_FAIR_FB, fairWin = DEFAULT_FAIR_WIN, fairCor = DEFAULT_FAIR_COR, fairPair = DEFAULT_FAIR_PAIR, fairSeat = DEFAULT_FAIR_SEAT, fairSeatNear = DEFAULT_FAIR_SEAT_NEAR;
let softFrontBase = DEFAULT_SOFT_FRONT_BASE, softFrontStep = DEFAULT_SOFT_FRONT_STEP;
let softBackBase = DEFAULT_SOFT_BACK_BASE, softBackStep = DEFAULT_SOFT_BACK_STEP;
let softPairBase = DEFAULT_SOFT_PAIR_BASE, softPairStep = DEFAULT_SOFT_PAIR_STEP;
let softWindowBase = DEFAULT_SOFT_WINDOW_BASE, softWindowStep = DEFAULT_SOFT_WINDOW_STEP;
let softCorridorBase = DEFAULT_SOFT_CORRIDOR_BASE, softCorridorStep = DEFAULT_SOFT_CORRIDOR_STEP;
let softSeatBase = DEFAULT_SOFT_SEAT_BASE, softSeatStep = DEFAULT_SOFT_SEAT_STEP;
let edgeMin = DEFAULT_EDGE_MIN;
let edgeMax = DEFAULT_EDGE_MAX;
let exceptionMode = false, requiredExceptions = 0, targetExceptionGender = '', currentExceptions = new Set(), pendingStudents = null;
let lastShuffleLog = null;
/** seedは開発時の検証用メタデータのみ。通常操作では毎回自動生成する。 */
let lastUsedShuffleSeed = null;
/** クラスごとの候補一覧。-1は候補をプレビューしていない状態。 */
let shuffleCandidates = [];
let shuffleCandidateIndex = -1;
let lastBackupAt = '';
/** 実行中のseed情報と、プレビューを確定したとき履歴へ渡す情報。 */
let activeShuffleRun = null;
let pendingHistoryShuffleMeta = null;
let isShuffleCancelled = false;
// 市松シャッフルの「左上席」性別オフセット。0: 左上=男子, 1: 左上=女子
let checkerboardOffset = 0;
/** 印刷プレビューでの空席表示: 'hide' 非表示 | 'frame' 枠のみ（ラベルなし） */
let printInactiveMode = 'hide';
/** 印刷用紙の向き。保存データ形式へは追加せず、起動時は従来通り A4 横とする。 */
let printOrientation = 'landscape';
/** 印刷プレビュー専用の視点。null は通常画面の現在視点を引き継ぐ。保存データには含めない。 */
let printIsStudentView = null;
/** 行・列の物理的な境界ごとの印刷間隔。履歴ではなくクラス設定として保存する。 */
let printSeatGaps = normalizePrintSeatGaps();
// 例外席選択中、座席固定により反転禁止となっている席のインデックス集合
let protectedExceptionSeats = new Set();
/** バックアップ読込で選択モーダルを出すまで保持する解析済み JSON オブジェクト */
let pendingImportBackupData = null;
// Per-file metadata, not class data: preserve pre-validation rosters without changing a single ID.
const repairableBackupRows = new WeakMap();
const LEGACY_ROSTER_FILE_KEY = 'SekiGae_editable_legacy_rosters_v1';
function markExportedLegacyRoster(backup, id, value) {
    if (!value) return;
    const c = JSON.parse(value);
    if (validateTrialClassData(c, true) && !validateTrialClassData(c, false)) {
        (backup[LEGACY_ROSTER_FILE_KEY] ??= []).push(id);
    }
}
let pendingRegularRecovery = false;
/** 全データ削除モーダルとバックアップ選択モーダルの往復状態 */
let exportBackupReturnTarget = null;
let seatTrackTouchTimer = null;
let seatTouchGesture = null;
let suppressSeatClickUntil = 0;
let activeColorPaletteTarget = 0;
let mainColorPaletteRestoreTarget = null;
let printPanelOpen = false;
let printRenderGeneration = 0;
let printScreenScale = 1;
let printPaletteRestoreTarget = null;
/** 印刷ダイアログへ渡す候補名のため、一時的に置き換えたページタイトルの退避値。 */
let printDocumentTitleBackup = null;

const SEAT_LAYOUT_FONT_LABELS = { gothic: 'ゴシック', mincho: '明朝', maru: '丸ゴ', kyokasho: '教科書' };

function getShuffleCandidateContextKey() {
    return JSON.stringify({
        ...getGridDimensions(),
        students: currentStudents.map(s => [s.id, s.name, s.kana, s.gender, s.attr1, s.attr2, s.flags]),
        rules: document.getElementById('overall-rules').value,
        layout: document.getElementById('layout-rules').value,
        fairness: exportFairnessSettings(),
        scores: exportSoftScoreSettings(),
        edges: exportEdgeSettings()
    });
}

// 氏名訂正だけなら手動で承認済みの例外を維持する。必須条件を編集したときだけ候補を再検証。
let previewMandatoryRuleKey = '';
function getMandatoryRuleKey() {
    return JSON.stringify([normalizeStr(document.getElementById('overall-rules').value.trim()),
        currentStudents.map(s => [normalizeRosterId(s.id), normalizeStr(s.flags || '')])]);
}

function recordShuffleCandidate() {
    if (!previewAssignment || !pendingHistoryShuffleMeta) return;
    const candidate = normalizeShuffleCandidate({
        ...pendingHistoryShuffleMeta,
        ...getGridDimensions(),
        assignment: previewAssignment,
        inactiveSeats: Array.from(inactiveSeats),
        contextKey: getShuffleCandidateContextKey(),
        checkerboardOffset,
        exceptions: Array.from(currentExceptions)
    });
    if (!candidate) return;
    previewMandatoryRuleKey = getMandatoryRuleKey();
    shuffleCandidates.unshift(candidate);
    shuffleCandidates = shuffleCandidates.slice(0, SHUFFLE_CANDIDATE_LIMIT);
    shuffleCandidateIndex = 0;
    syncShuffleCandidateControls();
}

function updateCurrentShuffleCandidate(totalScore, confirmed = false) {
    const candidate = shuffleCandidates[shuffleCandidateIndex];
    if (!candidate || !pendingHistoryShuffleMeta) return;
    if (previewAssignment) {
        candidate.assignment = JSON.parse(JSON.stringify(previewAssignment));
        candidate.inactiveSeats = Array.from(inactiveSeats);
    }
    candidate.manuallyModified = pendingHistoryShuffleMeta.manuallyModified === true;
    if (totalScore != null) candidate.totalScore = coerceStoredTotalScore(totalScore);
    if (confirmed) candidate.confirmed = true;
}

function syncShuffleCandidateControls() {
    updateSeatSizeButton();
    const older = document.getElementById('btn-candidate-older');
    const newer = document.getElementById('btn-candidate-newer');
    const status = document.getElementById('shuffle-candidate-status');
    const busy = isCalculating || exceptionMode;
    if (older) older.disabled = busy || shuffleCandidateIndex + 1 >= shuffleCandidates.length;
    if (newer) newer.disabled = busy || shuffleCandidateIndex <= 0;
    if (status) status.textContent = shuffleCandidates.length === 0 ? '候補なし'
        : shuffleCandidateIndex < 0 ? `全${shuffleCandidates.length}件`
        : `${shuffleCandidateIndex === 0 ? '最新' : shuffleCandidateIndex + '回前'} / ${shuffleCandidates.length}件`;
}

function navigateShuffleCandidate(direction) {
    if (direction !== 1 && direction !== -1) return;
    restoreShuffleCandidate(shuffleCandidateIndex + direction);
}

async function restoreShuffleCandidate(index) {
    if (isCalculating || exceptionMode || !Number.isInteger(index)) return false;
    const candidate = shuffleCandidates[index];
    if (!candidate) return false;
    const ruleError = getRosterRuleError();
    if (ruleError) { showAlert(ruleError); return false; }
    const candidateIds = candidate.assignment.filter(Boolean).map(s => s.id);
    if (candidate.contextKey !== getShuffleCandidateContextKey()
        || candidateIds.length !== currentStudents.length
        || currentStudents.some(s => !candidateIds.includes(s.id))) {
        showAlert('名簿・ルールが変更されているため、この候補は復元できません。現在の条件でシャッフルしてください。', 'warning');
        return false;
    }
    if (previewAssignment && !pendingHistoryShuffleMeta
        && !(await appConfirm('未確定の変更を破棄し、シャッフル候補に切り替えますか？','切り替える'))) return false;
    updateCurrentShuffleCandidate();
    clearManualMoveSelection({ render: false, hideMessage: false });
    invalidateManualSwapEvalCache();
    if (!previewInactiveSeatsBackup) previewInactiveSeatsBackup = new Set(inactiveSeats);
    inactiveSeats = new Set(candidate.inactiveSeats);
    previewAssignment = JSON.parse(JSON.stringify(candidate.assignment));
    shuffleCandidateIndex = index;
    previewMandatoryRuleKey = getMandatoryRuleKey();
    pendingHistoryMemoOnCommit = null;
    pendingHistoryShuffleMeta = {
        seed: candidate.seed,
        seedSource: candidate.seedSource,
        algorithmVersion: candidate.algorithmVersion,
        isCheckerboard: candidate.isCheckerboard,
        manuallyModified: candidate.manuallyModified,
        totalScore: candidate.totalScore
    };
    checkerboardOffset = candidate.checkerboardOffset;
    currentExceptions = new Set(candidate.exceptions);
    lastShuffleLog = null; // 別の実行のログを候補のログとして表示しない。
    clearManualSwapUndoStack();
    setActionButtons(true, false);
    updateCounters();
    renderAssignments();
    syncShuffleCandidateControls();
    showAlert('候補を復元しました。内容を確認し、「座席を確定」を押してください。', 'info');
    return true;
}

function refreshBackupStatus() {
    const status = document.getElementById('backup-status');
    if (!status) return;
    // Historical lastBackupAt could refer to a different class or another browser.
    // Keep it in the old data format; only locally observed downloads support this label.
    try {
        const started = readClassStorage(PREFIX + 'export_started_' + appData.currentClassId);
        const date = started && new Date(started);
        status.textContent = date && Number.isFinite(date.getTime())
            ? 'このクラスの書き出し開始：' + date.toLocaleString('ja-JP',{year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
            : 'このクラスの書き出し：記録なし';
    } catch {
        status.textContent = 'このクラスの書き出し記録を読み込めません';
    }
}

/** 引数は開発時の比較・検証用。利用者の操作では常に新しいseedを使う。 */
function createShuffleRun(seed = createAutomaticShuffleSeed()) {
    const parsed = parseShuffleSeed(seed);
    if (!parsed.ok || !parsed.isSpecified) throw new Error('INVALID_SHUFFLE_SEED');
    lastUsedShuffleSeed = parsed.seed;
    return { seed: parsed.seed, seedSource: 'automatic', algorithmVersion: SHUFFLE_ALGORITHM_VERSION };
}

function clearPendingHistoryShuffleMeta() {
    previewMandatoryRuleKey = '';
    pendingHistoryShuffleMeta = null;
    shuffleCandidateIndex = -1;
}

function markPendingShuffleAsManuallyModified() {
    if (!pendingHistoryShuffleMeta) return;
    pendingHistoryShuffleMeta.manuallyModified = true;
    updateCurrentShuffleCandidate();
    return saveCurrentClassData();
}

function updateMainViewToggleUi() {
    const btn = document.getElementById('btn-main-view-toggle');
    if (btn) btn.textContent = isStudentView ? '生徒視点' : '教員視点';
}

function normalizeUiLayoutMode(value) {
    return value === 'portrait' ? 'portrait' : 'landscape';
}

function applyUiLayoutMode(value, shouldPersist = false) {
    const mode = normalizeUiLayoutMode(value);
    const isLandscape = mode === 'landscape';
    document.body.classList.toggle('ui-layout-landscape', isLandscape);
    document.body.classList.toggle('ui-layout-portrait', !isLandscape);
    moveMainActionControls(isLandscape);
    moveMainStatusControls(isLandscape);
    resetMainLayoutScrollPositions();

    const button = document.getElementById('btn-ui-layout-toggle');
    if (button) {
        button.textContent = `画面: ${isLandscape ? '横' : '縦'}`;
        button.setAttribute('aria-pressed', isLandscape ? 'true' : 'false');
        button.setAttribute('aria-label', isLandscape
            ? '現在は横画面レイアウトです。縦画面レイアウトへ切り替えます'
            : '現在は縦画面レイアウトです。横画面レイアウトへ切り替えます');
    }
    if (shouldPersist) {
        try { appStorage.setItem(UI_LAYOUT_STORAGE_KEY, mode); }
        catch (error) { reportSaveFailure(error); }
    }

    if (!document.body.classList.contains('print-mode')) {
        scheduleFitDeskClassName();
        autoFitText();
    }
}

/**
 * 縦画面の #tab-main と横画面の .settings-bottom は別々のスクロール領域。
 * 縦画面で末尾まで進んだ #tab-main を overflow:hidden の横画面へ持ち込むと、
 * 残った scrollTop により画面上部が切れて戻せなくなるため、切替時は先頭へ戻す。
 */
function resetMainLayoutScrollPositions() {
    const main = document.getElementById('tab-main');
    const settings = main?.querySelector('.settings-bottom');
    if (main) main.scrollTop = 0;
    if (settings) settings.scrollTop = 0;
}

function loadUiLayoutMode() {
    let stored = null;
    try { stored = appStorage.getItem(UI_LAYOUT_STORAGE_KEY);
        if (!stored && !SAMPLE_MODE) stored = appStorage.getItem(OLD_TRIAL_PREFIX + 'ui_layout') ?? appStorage.getItem('SekiGae_ui_layout'); } catch (error) {}
    applyUiLayoutMode(stored ?? (window.innerHeight > window.innerWidth ? 'portrait' : 'landscape'), false);
}

function toggleUiLayoutMode() {
    const next = document.body.classList.contains('ui-layout-landscape') ? 'portrait' : 'landscape';
    applyUiLayoutMode(next, true);
}

/** 横画面では主要操作を設定パネル上部へ移し、座席表の高さを確保する（DOMを複製しない）。 */
function moveMainActionControls(isLandscape) {
    const controls = document.getElementById('main-action-controls');
    const target = isLandscape
        ? document.getElementById('settings-action-slot')
        : document.querySelector('#tab-main .action-bar');
    if (!controls || !target || controls.parentElement === target) return;
    target.appendChild(controls);
}

/** 横画面では同じクラス選択・人数表示を設定パネル上部へ移す（DOMを複製しない）。 */
function moveMainStatusControls(isLandscape) {
    const controls = document.getElementById('main-status-controls');
    const target = isLandscape
        ? document.getElementById('settings-status-slot')
        : document.querySelector('#tab-main .action-bar-top');
    if (!controls || !target || controls.parentElement === target) return;
    if (isLandscape) target.appendChild(controls);
    else target.insertBefore(controls, target.firstChild);
}

// 盤面のDOM参照を統一し、同じquerySelector文字列の重複を減らす。
function getSeatElement(index) {
    return document.querySelector(`.seat[data-index='${index}']`);
}

function clearSeatTrackTouchTimer() {
    if (seatTrackTouchTimer) {
        clearTimeout(seatTrackTouchTimer);
        seatTrackTouchTimer = null;
    }
}

function findSeatIndexByStudentId(assignment, studentId) {
    if (!Array.isArray(assignment) || !studentId) return -1;
    for (let i = 0; i < assignment.length; i++) {
        if (assignment[i] && assignment[i].id === studentId) return i;
    }
    return -1;
}

function findPairPartnerName(assignment, studentId, dimensions = getGridDimensions()) {
    const targetIdx = findSeatIndexByStudentId(assignment, studentId);
    if (targetIdx < 0) return 'なし';
    for (let j = 0; j < assignment.length; j++) {
        if (j === targetIdx) continue;
        if (isPairInGrid(targetIdx, j, dimensions.cols)) {
            return assignment[j] && assignment[j].name ? assignment[j].name : 'なし';
        }
    }
    return 'なし';
}

function buildSeatTrackHistoryMap(studentId, list = getPairTrackHistoryList()) {
    const bySeat = new Map();
    list.forEach((h, idx) => {
        const seatIdx = findSeatIndexByStudentId(h.assignment, studentId);
        if (seatIdx < 0) return;
        const arr = bySeat.get(seatIdx) || [];
        arr.push(idx + 1); // The same filtered history list numbers both the map and the pair rows.
        bySeat.set(seatIdx, arr);
    });
    return bySeat;
}

// The marker also works for more than 26 NG peers (A ... Z, AA ...).
function seatTrackBadgeName(index) {
    let n = index + 1, badge = '';
    while (n > 0) {
        n--;
        badge = String.fromCharCode(65 + (n % 26)) + badge;
        n = Math.floor(n / 26);
    }
    return badge;
}

function buildSeatTrackModel(seatIdx) {
    const currentAssign = previewAssignment || seatAssignment;
    const displayed = currentAssign[seatIdx];
    if (!displayed) return null;
    const studentId = displayed.id;
    const rosterValid = validateRosterIdentity(currentStudents).ok;
    const rosterById = new Map(currentStudents.map(student => [normalizeRosterId(student.id), student]));
    // Use the current roster's flags, never the saved assignment/history object's old flags.
    const student = rosterValid && rosterById.get(normalizeRosterId(studentId));
    const currentRules = document.getElementById('overall-rules')?.value || '';
    const lines = currentRules.split('\n');
    const parsed = parseOverallRulesText(currentRules, rosterValid ? currentStudents : undefined);
    const personal = parsePersonalRuleConstraints(student?.flags || '');
    const placementRules = student
        ? parsed.placementRules.filter(rule => studentIdMatchesPrefix(student.id, rule.prefix)) : [];
    // Bad NG references do not prevent showing otherwise well-defined placement rules.
    const badPlacement = parsed.errors.some(message => {
        const line = Number(/^([0-9]+)行目:/.exec(message)?.[1]);
        return !line || !normalizeStr(lines[line - 1]?.trim() || '').startsWith('ng(');
    });
    const specifiedSeats = [];
    if (student && !badPlacement && placementRules.length) {
        // This is the global @ zone, not a free/available seat or a valid swap.
        // OR within one rule, AND between rules, exactly as calcAllowedSeatsForStudent.
        specifiedSeats.push(...calcAllowedSeatsForStudent({
            ...student, flags: '', appliedOverallRules: placementRules
        }, false, null, inactiveSeats));
    }
    const specifiedStatus = !student || badPlacement ? 'unknown'
        : !placementRules.length ? 'none' : specifiedSeats.length ? 'matched' : 'empty';
    const specifiedSet = new Set(specifiedSeats);

    // Show the independent personal @ range using the same rules as the shuffle.
    // An invalid NG argument alone does not make otherwise valid @ placement unknown.
    const personalPosition = personal.errors.length
        ? parsePersonalRuleConstraints(normalizeStr(student?.flags || '').replace(/ng\(([^()]*)\)/g, '')) : personal;
    const personalSpecifiedSeats = [];
    if (student && !personalPosition.errors.length && personalPosition.hasHardRule) {
        personalSpecifiedSeats.push(...calcAllowedSeatsForStudent({
            ...student, appliedOverallRules: []
        }, false, null, inactiveSeats));
    }
    const personalSpecifiedStatus = !student || personalPosition.errors.length ? 'unknown'
        : !personalPosition.hasHardRule ? 'none' : personalSpecifiedSeats.length ? 'matched' : 'empty';
    const personalSpecifiedSet = new Set(personalSpecifiedSeats);
    // Describe the effective personal conditions: concrete seats take precedence over its rows/columns.
    const personalPlacementRules = (personalSpecifiedStatus === 'matched' || personalSpecifiedStatus === 'empty')
        ? (personalPosition.seats.length
            ? [{kind:'seat', values:[...new Set(personalPosition.seats)]}]
            : [{kind:'row', values:[...new Set(personalPosition.rows)]},
                {kind:'col', values:[...new Set(personalPosition.cols)]}].filter(rule => rule.values.length))
        : [];
    const sharedSpecifiedSeats = specifiedSeats.filter(i => personalSpecifiedSet.has(i));
    const sharedSpecifiedStatus = specifiedStatus === 'none' || personalSpecifiedStatus === 'none' ? 'none'
        : specifiedStatus === 'unknown' || personalSpecifiedStatus === 'unknown' ? 'unknown'
        : sharedSpecifiedSeats.length ? 'matched' : 'empty';

    const peers = [];
    if (student) {
        const ngMap = buildNgPairsMap(currentStudents, currentRules, parsed);
        const known = [...(ngMap[student.id] || [])].sort((a,b) =>
            String(a).localeCompare(String(b), undefined, {numeric:true}));
        const positionById = new Map();
        for (let i = 0; i < Math.min(currentAssign.length, TOTAL_SEATS); i++) {
            const occupant = currentAssign[i];
            if (!occupant) continue;
            const id = normalizeRosterId(occupant.id);
            if (positionById.has(id) || inactiveSeats.has(i)) positionById.set(id, -1);
            else positionById.set(id, i);
        }
        known.forEach(id => {
            const target = rosterById.get(normalizeRosterId(id));
            if (!target) return;
            const idx = positionById.get(normalizeRosterId(id));
            const seatIndex = Number.isInteger(idx) && idx >= 0 ? idx : -1;
            const status = seatIndex >= 0 ? 'placed' : idx === undefined ? 'unassigned' : 'unknown';
            peers.push({id: target.id, name: target.name || '（氏名なし）', seatIndex, status,
                adjacent: seatIndex >= 0 && isAdjacentIncludingDiagonal(seatIdx, seatIndex)});
        });
        // Keep broken references visible without inventing a seat or matching a past student.
        const unresolved = new Map();
        const addUnresolved = id => {
            const key = normalizeRosterId(id);
            if (key && !unresolved.has(key)) unresolved.set(key, String(id));
        };
        personal.ngIds.forEach(id => {
            if (!rosterById.has(normalizeRosterId(id))) addUnresolved(id);
        });
        parsed.ngRules.forEach(targets => {
            const regexes = targets.map(ngWildcardPatternToRegex);
            for (let i = 0; i < 2; i++) {
                if (regexes[i].test(normalizeRosterId(student.id)) &&
                    !currentStudents.some(s => regexes[1-i].test(normalizeRosterId(s.id)))) {
                    addUnresolved(targets[1-i]);
                }
            }
        });
        unresolved.forEach(id => peers.push({
            id, name: '', seatIndex: -1, status: 'unknown', adjacent: false
        }));
    }
    peers.forEach((peer, i) => peer.badge = seatTrackBadgeName(i));
    const peerAt = new Map(peers.filter(peer => peer.seatIndex >= 0).map(peer => [peer.seatIndex, peer]));

    const historyList = getPairTrackHistoryList();
    const historyBySeat = buildSeatTrackHistoryMap(studentId, historyList);
    const pairRows = [{ number:0, label:'今回', partner:findPairPartnerName(currentAssign, studentId) }];
    historyList.forEach((h, idx) => {
        const present = findSeatIndexByStudentId(h.assignment, studentId) >= 0;
        pairRows.push({number:idx+1, label:`${idx+1}回前`,
            partner:present ? findPairPartnerName(h.assignment, studentId) : '記録なし'});
    });
    const cells = Array.from({length:TOTAL_SEATS}, (_, i) => ({
        index:i, label:getSeatLabel(i), history:historyBySeat.get(i) || [],
        specified:specifiedSet.has(i), personalSpecified:personalSpecifiedSet.has(i), inactive:inactiveSeats.has(i),
        current:i === seatIdx, peer:peerAt.get(i) || null
    }));
    return {
        name:student?.name || displayed.name || studentId || '（名称未設定）',
        studentId, rosterKnown:Boolean(student), flags:student?.flags || '', source:previewAssignment ? 'preview' : 'current',
        numberOrder:isNumberOrderBoard(), placementRules, specifiedStatus, specifiedSeats,
        personalPlacementRules, personalSpecifiedStatus, personalSpecifiedSeats, sharedSpecifiedStatus, sharedSpecifiedSeats,
        ruleWarning:!student || parsed.errors.length > 0 || personal.errors.length > 0 || peers.some(p => p.status === 'unknown'),
        peers, pairRows, cells
    };
}

function closeSeatTrackModal() {
    const modal = document.getElementById('seat-track-modal');
    if (modal?.open) modal.close();
}

// User data is only ever inserted as text. These details are for this dialog, not a print layer.
function seatTrackElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

function fillSeatTrackConstraints(model, root) {
    const placementStatus = {
        none:'指定なし', matched:`${model.specifiedSeats.length}席`,
        empty:'一致する有効席 0席', unknown:'指定を確認してください'
    };
    root.replaceChildren();
    const block = seatTrackElement('section','seat-track-c-block');
    const heading = seatTrackElement('h3','seat-track-c-label','全体ルールの指定');
    heading.append(seatTrackElement('span',`seat-track-zone-status zone-${model.specifiedStatus}`,placementStatus[model.specifiedStatus]));
    block.append(heading);
    if (model.placementRules.length) {
        const list = seatTrackElement('ul','seat-track-c-atlist');
        const codes = seatTrackElement('div','seat-track-rule-codes');
        model.placementRules.forEach(rule => {
            const item = seatTrackElement('li');
            const values = rule.values.map(v => rule.kind === 'seat' ? getSeatLabel(v) : rule.kind === 'row' ? v+1 : COLS_LABELS[v]);
            item.append(seatTrackElement('span','seat-track-rule-chip',
                `${{seat:'座席',row:'行',col:'列'}[rule.kind]}：${values.join('・')}`));
            codes.append(seatTrackElement('code','seat-track-rule-raw',rule.rawFlag));
            list.append(item);
        });
        const rawDetails = seatTrackElement('details','seat-track-rule-details');
        rawDetails.append(seatTrackElement('summary','','ルールの記法'), codes);
        block.append(list, rawDetails);
    }
    // Do not style these as transferable seats, because other students' conditions may restrict them.
    root.append(block);

    const individual = seatTrackElement('section','seat-track-c-block seat-track-personal');
    const individualHeading = seatTrackElement('h3','seat-track-c-label','備考欄・個人指定');
    const personalStatus = model.personalSpecifiedStatus;
    const individualStatus = {
        none:'座席指定なし', matched:`${model.personalSpecifiedSeats.length}席`,
        empty:'一致する有効席 0席', unknown:'指定を確認してください'
    };
    individualHeading.append(seatTrackElement('span',`seat-track-zone-status zone-${personalStatus}`,individualStatus[personalStatus]));
    individual.append(individualHeading);
    if (model.personalPlacementRules.length) {
        const list = seatTrackElement('ul','seat-track-c-atlist');
        model.personalPlacementRules.forEach(rule => {
            const item = seatTrackElement('li');
            const values = rule.values.map(v => rule.kind === 'seat' ? getSeatLabel(v) : rule.kind === 'row' ? v+1 : COLS_LABELS[v]);
            item.append(seatTrackElement('span','seat-track-rule-chip',
                `${{seat:'座席',row:'行',col:'列'}[rule.kind]}：${values.join('・')}`));
            list.append(item);
        });
        individual.append(list);
        const rawDetails = seatTrackElement('details','seat-track-rule-details');
        rawDetails.append(seatTrackElement('summary','','備考欄の記法'),
            seatTrackElement('p','seat-track-c-val',model.flags));
        individual.append(rawDetails);
    } else if (model.flags) {
        // Retain the original text, including NG-only or invalid/legacy input.
        individual.append(seatTrackElement('p','seat-track-c-val',model.flags));
    }
    if (model.sharedSpecifiedStatus !== 'none') {
        const text = model.sharedSpecifiedStatus === 'unknown' ? '共通範囲：不明'
            : `共通範囲：${model.sharedSpecifiedSeats.length}席${model.sharedSpecifiedStatus === 'empty' ? '（指定が重なりません）' : ''}`;
        const shared = seatTrackElement('p',`seat-track-shared zone-${model.sharedSpecifiedStatus}`);
        const marker = seatTrackElement('span','track-key track-key-specified track-key-personal track-key-both');
        marker.setAttribute('aria-hidden','true');
        shared.append(marker,seatTrackElement('span','',text));
        individual.append(shared);
    }
    root.append(individual);

    const ngBlock = seatTrackElement('section','seat-track-c-block seat-track-ng-block');
    const knownCount = model.peers.filter(peer => peer.name).length;
    const unknownCount = model.peers.length - knownCount;
    ngBlock.append(seatTrackElement('h3','seat-track-c-label',
        '離して座る相手' + (knownCount ? ' '+knownCount+'人' : '') + (unknownCount ? '（不明'+unknownCount+'件）' : '')));
    if (model.peers.length) {
        const list = seatTrackElement('ul','seat-track-c-nglist');
        if (model.peers.length > 6) {list.tabIndex = 0;list.setAttribute('aria-label','離して座る相手の一覧');}
        model.peers.forEach(peer => {
            const row = seatTrackElement('li','seat-track-peer');
            const badge = seatTrackElement('span','seat-track-peer-tag',`◆${peer.badge}`);
            const name = seatTrackElement('span','seat-track-peer-name',peer.name ? `${peer.name}（${peer.id}）` : peer.id);
            const place = seatTrackElement('span','seat-track-peer-position',
                peer.status === 'placed' ? getSeatLabel(peer.seatIndex) : peer.status === 'unassigned' ? '未配置' : '不明');
            row.append(badge,name,place);
            if (peer.adjacent) {
                row.append(seatTrackElement('small',`seat-track-peer-adjacent${model.numberOrder ? ' is-reference' : ''}`,model.numberOrder ? '隣接（参考）' : '隣接中'));
            }
            list.append(row);
        });
        ngBlock.append(list);
    } else {
        ngBlock.append(seatTrackElement('p','seat-track-c-muted',model.ruleWarning ? '確認できません' : '指定なし'));
    }
    root.append(ngBlock);

}

// Render the axes in visual order using the same mapping as the main board.
// Each cell is described by its permanent coordinate, not its visible row/column.
function fillSeatTrackGrid(model, grid) {
    const {cols, rows} = getGridDimensions();
    grid.style.setProperty('--track-cols', cols);
    grid.style.setProperty('--track-rows', rows);
    grid.replaceChildren();
    const axis = (text, cls) => {
        const e = seatTrackElement('div',`track-axis ${cls}`,text);
        e.setAttribute('aria-hidden','true');
        return e;
    };
    grid.append(axis('','track-axis-corner'));
    for (let x = 0; x < cols; x++) grid.append(axis(COLS_LABELS[isStudentView ? cols-1-x : x],'track-axis-col'));
    for (let y = 0; y < rows; y++) {
        const r = isStudentView ? y : rows-1-y;
        grid.append(axis(String(r+1),'track-axis-row'));
        for (let x = 0; x < cols; x++) {
            const c = isStudentView ? cols-1-x : x;
            const info = model.cells[r*cols+c];
            const cell = seatTrackElement('div','track-cell');
            cell.dataset.index = info.index;
            const desc = [`${info.label}席`];
            if (info.inactive) { cell.classList.add('track-cell-inactive'); desc.push('現在使わない席'); }
            if (info.specified) { cell.classList.add('track-cell-specified'); desc.push('全体ルールの指定範囲'); }
            if (info.personalSpecified) { cell.classList.add('track-cell-personal'); desc.push('個人指定の範囲'); }
            if (info.history.length) {
                cell.classList.add('track-cell-hit');
                if (info.history.length > 1) cell.classList.add('track-cell-hit-multi');
                desc.push(`履歴：${info.history.map(n=>n+'回前').join('、')}`);
                cell.append(seatTrackElement('span','track-cell-history',String(info.history[0])));
            }
            if (info.current) {
                cell.classList.add('track-cell-current');
                desc.push('今回の席');
                cell.append(seatTrackElement('span','track-cell-current-badge','今'));
            }
            if (info.peer) {
                cell.classList.add('track-cell-peer');
                const badge = seatTrackElement('span','track-cell-peer-badge',`◆${info.peer.badge}`);
                badge.setAttribute('aria-hidden','true');
                cell.append(badge);
                desc.push(`離して座る相手 ${info.peer.badge} ${info.peer.name}（${info.peer.id}）`);
                if (info.peer.adjacent) desc.push(model.numberOrder ? '隣接・番号順の参考' : '隣接中');
            }
            cell.setAttribute('role','img');
            cell.setAttribute('aria-label',desc.join('、'));
            cell.title = desc.join('、');
            grid.append(cell);
        }
    }
}

function getPreviewPointDetails() {
    if (!previewAssignment || !pendingHistoryShuffleMeta) return null;
    const context = buildManualSwapEvalContext();
    return context ? context.evaluateAssignment(previewAssignment) : null;
}

function formatStudentPointSummary(details, studentId) {
    if (!details) return '';
    const total = Number((details.studentPenaltyById || {})[studentId]) || 0;
    if (total <= 0) return '';
    const labels = { front: '前列', back: '後列', pair: '過去ペア', window: '窓側', corridor: '廊下側', seat: '過去座席' };
    const parts = Object.entries((details.studentPenaltyBreakdownById || {})[studentId] || {})
        .filter(([, pts]) => Number(pts) > 0)
        .sort((a, b) => b[1] - a[1])
        .map(([key, pts]) => `${labels[key] || key} ${formatPenaltyPoints(pts)}点`);
    return `優先ルールのポイント: ${formatPenaltyPoints(total)}点${parts.length ? `（${parts.join('、')}）` : ''}`;
}

function openSeatTrackModal(seatIdx) {
    if (document.body.classList.contains('print-mode') || document.body.classList.contains('print-preparing')) return;
    const model = buildSeatTrackModel(seatIdx);
    if (!model) {
        showAlert('この席に生徒がいません。', 'info');
        return;
    }
    const modal = document.getElementById('seat-track-modal');
    const nameEl = document.getElementById('seat-track-name');
    const constraintsEl = document.getElementById('seat-track-constraints');
    const pointsEl = document.getElementById('seat-track-points');
    const pairListEl = document.getElementById('seat-track-pairs');
    const gridEl = document.getElementById('seat-track-grid');
    const stackEl = document.getElementById('seat-track-main-stack');
    if (!modal || !nameEl || !constraintsEl || !pairListEl || !gridEl) return;

    stackEl?.classList.toggle('seat-track-stack--teacher', !isStudentView);
    stackEl?.classList.toggle('seat-track-stack--student', isStudentView);
    document.getElementById('seat-track-view').textContent = isStudentView ? '生徒視点' : '教員視点';
    nameEl.textContent = model.name;
    document.getElementById('seat-track-id').textContent = model.studentId;
    document.getElementById('seat-track-source').textContent = model.source === 'preview' ? '未確定の候補' : '現在の配置';
    const ruleMode = document.getElementById('seat-track-rule-mode');
    ruleMode.textContent = model.numberOrder ? '番号順：現在の条件は適用外（参考表示）' : '現在の配置条件';
    const warning = document.getElementById('seat-track-rule-warning');
    warning.hidden = !model.ruleWarning;
    warning.textContent = model.ruleWarning ? '確認できない条件・相手があります。' : '';
    fillSeatTrackConstraints(model, constraintsEl);

    const pointSummary = formatStudentPointSummary(getPreviewPointDetails(), model.studentId);
    if (pointsEl) {
        pointsEl.hidden = !pointSummary;
        pointsEl.textContent = pointSummary;
    }
    pairListEl.replaceChildren();
    model.pairRows.forEach(row => {
        const li = seatTrackElement('li');
        const label = seatTrackElement('span','track-pair-label',row.label);
        li.append(label,seatTrackElement('span','track-pair-name',row.partner));
        pairListEl.append(li);
    });
    fillSeatTrackGrid(model, gridEl);
    if (!modal.open) modal.showModal();
    modal.oncancel = event => { event.preventDefault(); closeSeatTrackModal(); };
    modal.onclose = () => { if (!modal.open && !document.body.classList.contains('print-mode')) getSeatElement(seatIdx)?.focus({preventScroll:true}); };
    document.getElementById('btn-seat-track-close')?.focus({preventScroll:true});
}

// タッチのみ独自の長押し操作を使う。マウスは既存の HTML5 D&D を維持する。
function cancelSeatTouchGesture() {
    clearSeatTrackTouchTimer();
    if (!seatTouchGesture) return;
    const { element, draggable, phase } = seatTouchGesture;
    element.draggable = draggable;
    element.classList.remove('seat-touch-active', 'seat-touch-held');
    if (phase !== 'pending') suppressSeatClickUntil = Date.now() + 800;
    clearDragOverStates();
    seatTouchGesture = null;
}

function handleSeatTrackTouchStart(e, seatIdx) {
    cancelSeatTouchGesture();
    if (document.body.classList.contains('print-mode') || e.touches.length !== 1) return;
    const touch = e.touches[0];
    const element = e.currentTarget;
    seatTouchGesture = {
        seatIdx, element, draggable: element.draggable, id: touch.identifier,
        x: touch.clientX, y: touch.clientY, phase: 'pending'
    };
    // タッチ由来のネイティブドラッグが長押しを奪うのを防ぐ。終了時に戻す。
    element.draggable = false;
    element.classList.add('seat-touch-active');
    seatTrackTouchTimer = setTimeout(() => {
        seatTrackTouchTimer = null;
        if (!seatTouchGesture || seatTouchGesture.phase !== 'pending') return;
        seatTouchGesture.phase = 'held';
        element.classList.add('seat-touch-held');
    }, 550);
}

function getSeatTouchTarget(x, y) {
    const seat = document.elementFromPoint(x, y)?.closest('.seat');
    if (!seat || !document.getElementById('seat-grid').contains(seat)) return null;
    return Number(seat.dataset.index);
}

function handleSeatTrackTouchMove(e) {
    const gesture = seatTouchGesture;
    if (!gesture) return;
    const touch = Array.from(e.touches).find(t => t.identifier === gesture.id);
    if (e.touches.length !== 1 || !touch) {
        cancelSeatTouchGesture();
        return;
    }
    const moved = Math.hypot(touch.clientX - gesture.x, touch.clientY - gesture.y) > 10;
    if (gesture.phase === 'pending') {
        // 長押し前に動かした指は通常のスクロールに渡す。
        if (moved) cancelSeatTouchGesture();
        return;
    }
    // touch-action は途中変更では効かないため、非 passive の touchmove で抑制。
    if (!e.cancelable) {
        cancelSeatTouchGesture();
        return;
    }
    e.preventDefault();
    if (moved) gesture.phase = 'dragging';
    if (gesture.phase !== 'dragging') return;
    clearDragOverStates();
    const target = getSeatTouchTarget(touch.clientX, touch.clientY);
    const assignment = getCurrentAssignmentForDrag();
    if (!document.body.classList.contains('print-mode') && !document.body.classList.contains('editing-inactive-seats') && !exceptionMode &&
        !inactiveSeats.has(gesture.seatIdx) && assignment[gesture.seatIdx] &&
        target !== null && target !== gesture.seatIdx &&
        ((inactiveSeats.has(target) && !assignment[target]) ||
         (!inactiveSeats.has(target) && assignment[target]))) {
        getSeatElement(target).classList.add('drag-over');
    }
}

function handleSeatTrackTouchEnd(e) {
    const gesture = seatTouchGesture;
    if (!gesture) return;
    const touch = Array.from(e.changedTouches).find(t => t.identifier === gesture.id);
    if (!touch) return;
    const { seatIdx, phase } = gesture;
    cancelSeatTouchGesture();
    if (phase === 'pending') return;
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
    if (e.touches.length || document.body.classList.contains('print-mode')) return;
    // 最後の移動イベントが省かれた場合も、大きく移動した指で履歴を開かない。
    const moved = Math.hypot(touch.clientX - gesture.x, touch.clientY - gesture.y) > 10;
    if (phase === 'held' && !moved) {
        openSeatTrackModal(seatIdx);
    } else {
        const target = getSeatTouchTarget(touch.clientX, touch.clientY);
        if (target !== null) requestSeatDrop(seatIdx, target);
    }
}

function handleSeatContextMenu(e, seatIdx) {
    e.preventDefault();
    if (seatTouchGesture || e.sourceCapabilities?.firesTouchEvents || e.pointerType === 'touch') return;
    openSeatTrackModal(seatIdx);
}

// 2本目が座席外に触れた場合や、アプリ切替による中断でも後始末する。
document.addEventListener('touchstart', e => {
    if (e.touches.length > 1) cancelSeatTouchGesture();
}, { capture: true, passive: true });
window.addEventListener('blur', cancelSeatTouchGesture);
document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancelSeatTouchGesture();
});


function setActionButtons(commitVisible, logVisible) {
    document.getElementById('history-memo-input').disabled = commitVisible;
    document.querySelector('button[onclick="saveHistoryMemo()"]').disabled = commitVisible;
    setPreviewActionButtonVisibility('btn-commit', commitVisible);
    setPreviewActionButtonVisibility('btn-cancel-preview', commitVisible);
    setPreviewActionButtonVisibility('btn-show-log', logVisible);
    syncShuffleCandidateControls();
}

/** 縦画面のプレビュー操作は、非表示中もPC・タブレットでは専用の列を保つ。 */
function setPreviewActionButtonVisibility(id, visible) {
    const button = document.getElementById(id);
    if (!button) return;
    button.classList.toggle('is-action-hidden', !visible);
    button.disabled = !visible;
    button.tabIndex = visible ? 0 : -1;
    syncPreviewActionButtonsVisibility();
}

function syncPreviewActionButtonsVisibility() {
    const group = document.querySelector('.preview-action-buttons');
    if (!group) return;
    const hasVisibleAction = Boolean(group.querySelector('.action-preview-button:not(.is-action-hidden)'));
    group.classList.toggle('is-action-group-empty', !hasVisibleAction);
    document.getElementById('main-action-controls')?.classList.toggle('has-preview-actions', hasVisibleAction);
}

function getCheckedRadioValue(name) {
    const escaped = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(name) : String(name).replace(/(["\\])/g, '\\$1');
    const el = document.querySelector(`input[name="${escaped}"]:checked`);
    return el ? el.value : '';
}

/**
 * sample.html は index.html?sample=1 へ遷移する。通常版とは別の接頭辞で保存し、
 * 毎回このバックアップを読み込むため、通常版の保存データや前回のサンプル操作を残さない。
 */
async function loadSampleBackup() {
    let response;
    try { response = await fetch(SAMPLE_BACKUP_URL, { cache: 'no-store' }); }
    catch (error) { throw new Error('通信に失敗しました。接続を確認してください。', { cause: error }); }
    if (!response.ok) throw new Error(`サンプルを取得できませんでした（HTTP ${response.status}）。`);
    let backup;
    try { backup = await response.json(); } catch (error) { throw new Error('サンプルデータの形式が正しくありません。', { cause: error }); }
    if (!backup || typeof backup !== 'object' || Array.isArray(backup)) {
        throw new Error('sample backup is not an object');
    }
    const entries = Object.entries(backup).filter(([key]) => normalizeBackupStorageKey(key));
    const systemEntry = entries.find(([key]) => normalizeBackupStorageKey(key) === PREFIX + 'system');
    const system = systemEntry && JSON.parse(systemEntry[1]);
    if (!system?.classes?.length || system.classes.some(c => !entries.some(([key, value]) => normalizeBackupStorageKey(key) === PREFIX + 'data_' + c.id && Array.isArray(JSON.parse(value).students)))) throw new Error('サンプルのクラスデータが不足しています。');
    Object.keys(appStorage).forEach(key => appStorage.removeItem(key));
    entries.forEach(([key, value]) => {
        const sampleKey = normalizeBackupStorageKey(key);
        if (!sampleKey) return;
        let sampleValue = String(value);
        // サンプルは現行の見た目を常に示す。名簿・履歴はそのまま、色と任意の色分けのみ現行既定値へそろえる。
        if (/^Sekigae(Kun|App)_v\d+_data_/.test(String(key))) {
            try {
                const classData = JSON.parse(sampleValue);
                classData.colors = Object.fromEntries(DEFAULT_SEAT_COLORS.map((color, index) => [`c${index + 1}`, color]));
                classData.genderBorderData = { active: false, boy: '3', girl: '6', style: 'solid', fill: false };
                sampleValue = JSON.stringify(classData);
            } catch (error) {
                console.warn('サンプル表示設定の更新をスキップしました。', error);
            }
        }
        appStorage.setItem(sampleKey, sampleValue);
    });
}

function showSampleWelcomeModal() {
    if (!SAMPLE_MODE) return;
    document.body.classList.add('sample-mode');
    document.title = 'SekiGae サンプル版';
    const note = document.querySelector('.local-data-note');
    if (note) note.textContent = 'サンプルの変更は、このページを開いている間だけ保持されます。再読み込みすると初期状態へ戻ります。';
    const banner = document.getElementById('sample-mode-banner');
    if (banner) banner.hidden = false;
    const modal = document.getElementById('sample-mode-modal');
    if (modal && !modal.open) modal.showModal();
}

function closeSampleWelcomeModal() {
    const modal = document.getElementById('sample-mode-modal');
    if (modal) modal.close();
}

let appViewportSyncFrame = null;
/** iPad Safari のキーボード開閉後も、アプリの高さを実表示領域へ戻す。 */
function syncAppViewportHeight() {
    const viewport = window.visualViewport;
    const height = Math.round(viewport ? viewport.height : window.innerHeight);
    if (height > 0) document.documentElement.style.setProperty('--app-viewport-height', `${height}px`);
    appViewportSyncFrame = null;
}

function scheduleAppViewportHeightSync() {
    if (appViewportSyncFrame != null) cancelAnimationFrame(appViewportSyncFrame);
    appViewportSyncFrame = requestAnimationFrame(syncAppViewportHeight);
}

function initializeApp() {
    syncAppViewportHeight();
    loadUiLayoutMode();
    initSeatLayoutTable();
    initColorPaletteUI();
    initPrintSettingsPanel();
    initGrid();
    loadAppSystemData();
    const freshClass = loadCurrentClassData();
    initTeacherFlow();
    if (!SAMPLE_MODE && freshClass && appData.classes.length === 1) {
        document.getElementById('history-tools').open = false;
        document.getElementById('layout-tools').open = false;
        switchTab('tab-students');
    }
    updateRegularRecoveryButton();
    updatePrintInactiveToggleUi();
    applyPrintOrientation();
    initFormArrowNavigation();
    window.addEventListener('resize', () => {
        scheduleAppViewportHeightSync();
        if (document.body.classList.contains('print-mode')) {
            updatePrintToolbarInset();
            updatePrintPreviewChromeLayout();
        }
        scheduleFitDeskClassName();
    });
    window.addEventListener('beforeprint', preparePrintSheet);
    window.addEventListener('afterprint', restorePrintScreenState);
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', scheduleAppViewportHeightSync);
        window.visualViewport.addEventListener('scroll', scheduleAppViewportHeightSync);
    }
    let resizeFitTimer = null;
    window.addEventListener('resize', () => {
        if (resizeFitTimer) clearTimeout(resizeFitTimer);
        resizeFitTimer = setTimeout(() => {
            if (document.body.classList.contains('print-mode')) return;
            autoFitText();
        }, 120);
    });
}

// --- 初期化 ---
window.onload = async () => {
    if (!SAMPLE_MODE) {
        try { migratePreviousClassData(); }
        catch (error) {
            console.error('旧版のデータ引き継ぎエラー', error);
            document.getElementById('tab-main').inert = true;
            document.getElementById('tab-students').inert = true;
            document.querySelector('.tab-header').inert = true;
            await appAlert('旧版のデータを引き継げませんでした。元データは保持されています。ブラウザの空き容量と保存設定を確認し、ページを再読み込みしてください。');
            return;
        }
    }
    if (SAMPLE_MODE) {
        while (true) {
        try {
            await loadSampleBackup();
            break;
        } catch (error) {
            console.error('サンプルデータの読み込みに失敗しました。', error);
            if (!(await appConfirm('サンプルを開けませんでした。\n' + error.message, '再試行'))) return;
        }
        }
    }
    initializeApp();
    if (!SAMPLE_MODE) showDeleteAllDataCompleteNotice();
    showSampleWelcomeModal();
    await offerRegularRecoveryOnStartup();
};

/** テーブル DOM 変更時はバージョンを上げる（古いキャッシュでフォント列が欠けるのを防ぐ） */
const SEAT_LAYOUT_TABLE_DOM_VERSION = '4';

function initSeatLayoutTable() {
    const tbody = document.getElementById('seat-layout-tbody');
    if (!tbody) return;
    if (tbody.dataset.domVersion !== SEAT_LAYOUT_TABLE_DOM_VERSION) {
        tbody.innerHTML = '';
        tbody.dataset.domVersion = SEAT_LAYOUT_TABLE_DOM_VERSION;
        tbody.dataset.inited = '0';
    }
    if (tbody.dataset.inited === '1') return;
    tbody.dataset.inited = '1';
    tbody.innerHTML = SEAT_LAYOUT_FIXED_META.map(meta => `
        <tr data-layout-key="${meta.key}">
            <td style="padding:6px 8px; border:1px solid #ddd;" title="${meta.label}" aria-label="${meta.label}">${meta.shortLabel || meta.label}</td>
            <td style="text-align:center;border:1px solid #ddd;"><input type="checkbox" id="sl-print-${meta.key}" aria-label="${meta.label}を印刷" checked onchange="saveAndRender()"></td>
            <td style="padding:4px;border:1px solid #ddd;">
                <select id="sl-color-${meta.key}" aria-label="${meta.label}の色番号" onchange="saveAndRender()" style="width:100%;">
                    ${[1, 2, 3, 4, 5, 6].map(n => `<option value="${n}"${n === meta.colorDefault ? ' selected' : ''}>${n}</option>`).join('')}
                </select>
            </td>
            <td style="padding:4px 6px;border:1px solid #ddd; white-space:nowrap;">
                <input type="hidden" id="sl-font-${meta.key}" value="gothic">
                <div class="seat-layout-font-btns" role="group" aria-label="${meta.label}のフォント">
                    ${SEAT_LAYOUT_FONT_KEYS.map(fk => `
                        <button type="button" class="btn btn-outline seat-layout-font-btn${fk === 'gothic' ? ' seat-layout-font-btn--active' : ''}"
                            data-font="${fk}" data-layout-key="${meta.key}" onclick="setSeatLayoutRowFont('${meta.key}','${fk}')" style="padding:2px 6px;font-size:0.72em;margin:0 2px 0 0;">${SEAT_LAYOUT_FONT_LABELS[fk]}</button>
                    `).join('')}
                </div>
            </td>
        </tr>`).join('');
}

function syncSeatLayoutFontButtons(metaKey, fontKey) {
    if (!SEAT_LAYOUT_FONT_KEYS.includes(fontKey)) fontKey = 'gothic';
    const hid = document.getElementById(`sl-font-${metaKey}`);
    if (hid) hid.value = fontKey;
    const row = document.querySelector(`#seat-layout-tbody tr[data-layout-key="${metaKey}"]`);
    if (row) {
        row.querySelectorAll('.seat-layout-font-btn').forEach(btn => {
            btn.classList.toggle('seat-layout-font-btn--active', btn.getAttribute('data-font') === fontKey);
            btn.setAttribute('aria-pressed', String(btn.getAttribute('data-font') === fontKey));
        });
    }
}

function setSeatLayoutRowFont(metaKey, fontKey) {
    if (!SEAT_LAYOUT_FONT_KEYS.includes(fontKey)) return;
    syncSeatLayoutFontButtons(metaKey, fontKey);
    saveAndRender();
}

function normalizeSeatLayoutFields(saved) {
    return SEAT_LAYOUT_FIXED_META.map(meta => {
        const prev = Array.isArray(saved) ? saved.find(x => x.key === meta.key) : null;
        let fontKey = prev && prev.fontKey && SEAT_LAYOUT_FONT_KEYS.includes(prev.fontKey) ? prev.fontKey : 'gothic';
        const parsedColor = parseInt(prev && prev.colorNum, 10);
        return {
            key: meta.key,
            screen: true,
            print: prev ? !!prev.print : true,
            colorNum: Number.isFinite(parsedColor) ? Math.min(6, Math.max(1, parsedColor)) : meta.colorDefault,
            fontKey
        };
    });
}

function collectSeatLayoutFromUI() {
    return SEAT_LAYOUT_FIXED_META.map(meta => {
        const hid = document.getElementById(`sl-font-${meta.key}`);
        let fontKey = hid && SEAT_LAYOUT_FONT_KEYS.includes(hid.value) ? hid.value : 'gothic';
        return {
            key: meta.key,
            screen: true,
            print: document.getElementById(`sl-print-${meta.key}`) ? document.getElementById(`sl-print-${meta.key}`).checked : true,
            colorNum: Math.min(6, Math.max(1, parseInt(document.getElementById(`sl-color-${meta.key}`) && document.getElementById(`sl-color-${meta.key}`).value, 10) || meta.colorDefault)),
            fontKey
        };
    });
}

function applySeatLayoutToUI(fields) {
    const norm = normalizeSeatLayoutFields(fields || null);
    norm.forEach(f => {
        const p = document.getElementById(`sl-print-${f.key}`);
        const c = document.getElementById(`sl-color-${f.key}`);
        if (p) p.checked = f.print;
        if (c) c.value = String(f.colorNum);
        syncSeatLayoutFontButtons(f.key, f.fontKey || 'gothic');
    });
}

function normalizeColorHex(value, fallback) {
    return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toUpperCase() : fallback;
}

function normalizeGenderBorderData(value) {
    const clamp = (input, fallback) => {
        const n = parseInt(input, 10);
        return Number.isFinite(n) ? String(Math.min(6, Math.max(1, n))) : String(fallback);
    };
    return {
        active: !!(value && value.active),
        boy: clamp(value && value.boy, 6),
        girl: clamp(value && value.girl, 5),
        style: value && ['solid', 'thick', 'double'].includes(value.style) ? value.style : 'solid',
        fill: !!(value && value.fill)
    };
}

function readGenderBorderDataFromMainUi() {
    return normalizeGenderBorderData({
        active: document.getElementById('btn-gender-border')?.classList.contains('btn-success'),
        boy: document.getElementById('gb-boy-color')?.value,
        girl: document.getElementById('gb-girl-color')?.value,
        style: document.getElementById('gb-style')?.value,
        fill: document.getElementById('btn-gender-fill')?.classList.contains('btn-success')
    });
}

function writeGenderBorderDataToMainUi(value) {
    const data = normalizeGenderBorderData(value);
    const boy = document.getElementById('gb-boy-color');
    const girl = document.getElementById('gb-girl-color');
    const style = document.getElementById('gb-style');
    const btn = document.getElementById('btn-gender-border');
    const fillBtn = document.getElementById('btn-gender-fill');
    const panel = document.getElementById('gender-border-settings');
    if (boy) boy.value = data.boy;
    if (girl) girl.value = data.girl;
    if (style) style.value = data.style;
    applyColorControlSurface(boy, getColorInput(Number(data.boy))?.value || DEFAULT_SEAT_COLORS[5]);
    applyColorControlSurface(girl, getColorInput(Number(data.girl))?.value || DEFAULT_SEAT_COLORS[4]);
    updateGenderBorderToggleButton(btn, data.active);
    updateGenderBorderToggleButton(fillBtn, data.fill);
    if (fillBtn) {
        fillBtn.disabled = !data.active;
        fillBtn.setAttribute('aria-disabled', String(!data.active));
    }
    // 現行UIではOFFでも設定欄を常時表示する。旧UI由来のインライン非表示だけを解除する。
    if (panel) panel.style.removeProperty('display');
}

function updateGenderBorderToggleButton(button, active) {
    if (!button) return;
    button.classList.toggle('btn-success', active);
    button.classList.toggle('btn-outline', !active);
    button.textContent = active ? 'ON' : 'OFF';
    button.setAttribute('aria-pressed', String(active));
}

function normalizeSeatAppearanceSettings(value) {
    const colors = {};
    for (let i = 1; i <= 6; i++) {
        colors[`c${i}`] = normalizeColorHex(value?.colors?.[`c${i}`], DEFAULT_SEAT_COLORS[i - 1]);
    }
    return {
        seatLayoutFields: normalizeSeatLayoutFields(value?.seatLayoutFields),
        colors,
        genderBorderData: normalizeGenderBorderData(value?.genderBorderData)
    };
}

function readSeatAppearanceSettingsFromMainUi() {
    const colors = {};
    for (let i = 1; i <= 6; i++) colors[`c${i}`] = getColorInput(i)?.value;
    return normalizeSeatAppearanceSettings({
        seatLayoutFields: collectSeatLayoutFromUI(),
        colors,
        genderBorderData: readGenderBorderDataFromMainUi()
    });
}

function applySeatColorCssVariablesAndSwatches() {
    for (let i = 1; i <= 6; i++) {
        const input = getColorInput(i);
        const color = normalizeColorHex(input?.value, DEFAULT_SEAT_COLORS[i - 1]);
        if (input) input.value = color;
        document.documentElement.style.setProperty(`--c${i}`, color);
    }
    refreshColorPaletteSwatches();
    refreshPrintColorControls();
}

function writeSeatAppearanceSettingsToMainUi(value) {
    const settings = normalizeSeatAppearanceSettings(value);
    applySeatLayoutToUI(settings.seatLayoutFields);
    for (let i = 1; i <= 6; i++) {
        const input = getColorInput(i);
        if (input) input.value = settings.colors[`c${i}`];
    }
    writeGenderBorderDataToMainUi(settings.genderBorderData);
    applySeatColorCssVariablesAndSwatches();
    return settings;
}

function commitPrintSettingsMutation(mutator) {
    const value = readSeatAppearanceSettingsFromMainUi();
    const copy = JSON.parse(JSON.stringify(value));
    mutator(copy);
    const normalized = writeSeatAppearanceSettingsToMainUi(copy);
    saveCurrentClassData();
    syncPrintSettingsPanel(normalized);
    renderAssignments();
}

function studentFieldValue(student, key) {
    if (!student) return '';
    if (key === 'id') return student.id != null ? String(student.id) : '';
    return student[key] != null ? String(student[key]) : '';
}

function buildFixedSeatContentHtml(student, cfg, forPrint) {
    const layout = cfg.seatLayoutFields || normalizeSeatLayoutFields(null);
    let rowsHtml = '';
    for (const meta of SEAT_LAYOUT_FIXED_META) {
        const rule = layout.find(r => r.key === meta.key) || { print: true, colorNum: meta.colorDefault, fontKey: 'gothic' };
        if (forPrint && !rule.print) continue;
        const rawText = studentFieldValue(student, meta.key);
        if (!String(rawText).trim()) continue;
        const safe = escapeHtml(rawText);
        const printOff = !rule.print;
        const rowClass = (!forPrint && printOff) ? ' seat-row-print-off' : '';
        const colorNum = Math.min(6, Math.max(1, rule.colorNum || meta.colorDefault));
        const fontClass = SEAT_LAYOUT_FONT_CLASS[rule.fontKey] || 'font-gothic';
        rowsHtml += `<div class="seat-fixed-row${rowClass}" data-row-key="${meta.key}" data-size="${meta.size}" data-align="${meta.align}">`
            + `<span class="seat-fixed-text ${fontClass}" style="color:var(--c${colorNum});">${safe}</span>`
            + `</div>`;
    }
    return `<div class="seat-fixed-rows-wrap">${rowsHtml}</div>`;
}

/**
 * Canvas を用いて、指定フォントで text が「幅 w・高さ h」に収まる最大 px を解析的に求める。
 * w は「コンテンツ幅（行 padding を除いた値）」を渡すこと。
 * bold の glyph はみ出し / サブピクセル丸めを吸収するため横方向に SEAT_FIT_SAFETY_PX を引いて計算する。
 */
function computeMaxFontPxByCanvas(text, w, h, fontFamily, fontWeight, lineHeight = SEAT_ROW_LINE_HEIGHT) {
    if (!text || w <= 0 || h <= 0) return SEAT_FIT_EPS_PX;
    const ctx = getSeatMeasureCtx();
    ctx.font = `${fontWeight || 'bold'} ${SEAT_PROBE_FONT_PX}px ${fontFamily}`;
    const measuredW = ctx.measureText(text).width || 1;
    const safeW = Math.max(1, w - SEAT_FIT_SAFETY_PX);
    const fontByWidth = (safeW / measuredW) * SEAT_PROBE_FONT_PX;
    const safeLineHeight = Math.max(1, Number.isFinite(lineHeight) ? lineHeight : SEAT_ROW_LINE_HEIGHT);
    const fontByHeight = h / safeLineHeight;
    return Math.max(SEAT_FIT_EPS_PX, Math.min(fontByWidth, fontByHeight));
}

/** 行のコンテンツ幅（左右 padding を除いた幅）を返す */
function getRowContentBox(row) {
    const cs = getComputedStyle(row);
    const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    return {
        w: Math.max(0, row.clientWidth - padX),
        h: Math.max(0, row.clientHeight - padY)
    };
}

/**
 * 現在のレイアウトで参照文字列が収まる最大 px を、サンプル1席の氏名行で求めて返す。
 * 全座席は同サイズなので 1 回の計測で十分。
 */
function computeGlobalNameRefPx(rowSelector, lineHeight = SEAT_ROW_LINE_HEIGHT) {
    const sample = document.querySelector(rowSelector);
    if (!sample) return null;
    const box = getRowContentBox(sample);
    if (box.w <= 0 || box.h <= 0) return null;
    const fontFamily = getComputedStyle(sample).fontFamily;
    const px = computeMaxFontPxByCanvas(SEAT_NAME_PROBE_TEXT, box.w, box.h, fontFamily, 'bold', lineHeight);
    return Math.min(px, SEAT_SIZE_MAX_PX.L);
}

function computeMainGridNameRefPx() {
    return computeGlobalNameRefPx('#seat-grid .seat-content .seat-fixed-row[data-row-key="name"]', getMainSeatRowLineHeight());
}

function computePrintGridNameRefPx() {
    return computeGlobalNameRefPx('#print-root .print-seat-content .seat-fixed-row[data-row-key="name"]');
}

function getMainSeatRowLineHeight() {
    return document.body.classList.contains('ui-layout-landscape')
        ? LANDSCAPE_SCREEN_SEAT_ROW_LINE_HEIGHT
        : SEAT_ROW_LINE_HEIGHT;
}

/** key ごとの上限 px（globalNRef ベースの比率 × 絶対上限） */
function computeRowHiPx(key, globalNRef) {
    const meta = SEAT_LAYOUT_FIXED_META.find(m => m.key === key);
    const absCap = meta ? SEAT_SIZE_MAX_PX[meta.size] : 28;
    let hiPx = absCap;
    if (globalNRef != null) {
        if (key === 'name') hiPx = Math.min(hiPx, globalNRef);
        else if (key === 'kana') hiPx = Math.min(hiPx, 0.55 * globalNRef);
        else if (key === 'id' || key === 'attr1' || key === 'attr2') hiPx = Math.min(hiPx, 0.45 * globalNRef);
    }
    return Math.max(SEAT_FIT_EPS_PX, hiPx);
}

/**
 * globalNRef は「大谷 翔平」で決めた全席共通の基準。
 * Canvas 計測で全席分を解析的に計算するため二分探索を使わない。
 * 1 席分の row サイズは外から渡してもらう（全席同レイアウト前提でサンプリング）。
 */
function fitFixedSeatRows(contentEl, globalNRef, rowSizeByKey, fontFamily, textScale = 1, lineHeight = SEAT_ROW_LINE_HEIGHT) {
    if (!contentEl) return;
    const rows = contentEl.querySelectorAll('.seat-fixed-row');
    if (!rows.length) return;

    rows.forEach(row => {
        const key = row.getAttribute('data-row-key');
        const textEl = row.querySelector('.seat-fixed-text');
        if (!textEl) return;
        const sz = getRowContentBox(row);
        if (!sz || sz.w <= 0 || sz.h <= 0) return;

        if (contentEl.classList.contains('seat-content')) {
            fitMainSeatText(textEl, row);
            return;
        }
        const hiPx = computeRowHiPx(key, globalNRef) * Math.max(SEAT_FIT_EPS_PX, Number.isFinite(textScale) ? textScale : 1);
        const text = textEl.textContent || '';
        const ff = getComputedStyle(textEl).fontFamily || fontFamily || getComputedStyle(contentEl).fontFamily;
        const naturalPx = computeMaxFontPxByCanvas(text, sz.w, sz.h, ff, 'bold', lineHeight);
        const finalPx = Math.max(SEAT_FIT_EPS_PX, Math.min(naturalPx, hiPx));
        textEl.style.fontSize = `${finalPx}px`;
        const range = document.createRange();
        range.selectNodeContents(textEl);
        const rowBox = row.getBoundingClientRect();
        let fittedPx = finalPx;
        for (let attempt = 0; attempt < 40; attempt++) {
            const glyphBox = range.getBoundingClientRect();
            if (textEl.scrollWidth <= textEl.clientWidth && glyphBox.left >= rowBox.left - 0.25 &&
                glyphBox.right <= rowBox.right + 0.25 && glyphBox.top >= rowBox.top - 0.25 &&
                glyphBox.bottom <= rowBox.bottom + 0.25) break;
            fittedPx *= 0.95;
            textEl.style.fontSize = `${fittedPx}px`;
        }
    });
}

/** 全席同レイアウト前提：1 席のみ row のコンテンツ幅・高さをサンプルして全席に使い回す */
function sampleRowSizesByKey(contentSelector) {
    const sample = document.querySelector(contentSelector);
    if (!sample) return null;
    const sizes = {};
    sample.querySelectorAll('.seat-fixed-row').forEach(row => {
        const k = row.getAttribute('data-row-key');
        if (!sizes[k]) sizes[k] = getRowContentBox(row);
    });
    return sizes;
}

// innerText は非表示タブと表示中で改行の扱いが異なる。編集セル自体を比較する。
function rosterSnapshotForPrint(withConditions = true) {
    const selector = '#students-table tbody td[contenteditable="true"]' + (withConditions ? '' : ':not(.roster-flags-cell)');
    return JSON.stringify(Array.from(document.querySelectorAll(selector), cell => cell.innerHTML));
}

function syncConstraintsBaselineFromPersisted() {
    rosterBaselineForPrint = rosterSnapshotForPrint();
    rosterIdentityBaselineForPrint = rosterSnapshotForPrint(false);
    const rulesEl = document.getElementById('overall-rules');
    constraintsBaselineRulesRaw = rulesEl ? String(rulesEl.value) : '';
    const flagsMap = {};
    currentStudents.forEach(s => {
        if (s.id) flagsMap[s.id] = s.flags || '';
    });
    constraintsBaselineFlagsJson = JSON.stringify(flagsMap);
}

function assignPlacementRulesToStudents(students, parsedRuleSet) {
    students.forEach(s => {
        s.appliedOverallRules = [];
        parsedRuleSet.placementRules.forEach(r => {
            const p = String(r.prefix || '').toLowerCase();
            if (String(s.id || '').toLowerCase().startsWith(p)) s.appliedOverallRules.push(r);
        });
        s.appliedGlobalNgRules = parsedRuleSet.ngRules;
    });
}

/**
 * 全体ルール・備考欄の指定を盤面ピンへ反映する。
 * 座席指定（複数候補を含む）を行・列指定より優先する。
 */
function getPlacementPinInfo(student, parsedRuleSet) {
    if (!student || !parsedRuleSet) return null;
    const applicableOverall = (parsedRuleSet.placementRules || []).filter(rule =>
        studentIdMatchesPrefix(student.id, rule.prefix)
    );
    const personal = parsePersonalRuleConstraints(student.flags || '');
    const hasPersonalSeat = personal.errors.length === 0 && personal.seats.length > 0;
    const hasPersonalRowCol = personal.errors.length === 0 && (personal.rows.length > 0 || personal.cols.length > 0);
    const hasOverallSeat = applicableOverall.some(rule => rule.kind === 'seat');
    const hasOverallRowCol = applicableOverall.some(rule => rule.kind === 'row' || rule.kind === 'col');
    const sourceLabel = (fromPersonal, fromOverall) => {
        if (fromPersonal && fromOverall) return '全体ルール・備考欄';
        return fromPersonal ? '備考欄' : '全体ルール';
    };
    if (hasPersonalSeat || hasOverallSeat) {
        return { kind: 'seat', source: sourceLabel(hasPersonalSeat, hasOverallSeat) };
    }
    if (hasPersonalRowCol || hasOverallRowCol) {
        return { kind: 'row-col', source: sourceLabel(hasPersonalRowCol, hasOverallRowCol) };
    }
    return null;
}

function updateOverallRulePin(seatEl, student, parsedRuleSet) {
    const pinEl = seatEl && seatEl.querySelector('.overall-rule-pin');
    if (!pinEl) return;
    const info = getPlacementPinInfo(student, parsedRuleSet);
    pinEl.hidden = !info;
    pinEl.classList.toggle('is-row-col', info && info.kind === 'row-col');
    if (!info) {
        pinEl.removeAttribute('aria-label');
        pinEl.removeAttribute('title');
        return;
    }
    const label = info.kind === 'seat' ? `${info.source}：座席指定` : `${info.source}：行・列指定`;
    pinEl.setAttribute('aria-label', label);
    pinEl.title = label;
}

/** NG隣接禁止が有効な生徒を、座席左上の磁石マークで示す。 */
function updateNgMagnet(seatEl, student, ngMap) {
    const magnetEl = seatEl && seatEl.querySelector('.ng-magnet');
    if (!magnetEl) return;
    const peers = student && ngMap ? ngMap[student.id] : null;
    magnetEl.hidden = !(peers && peers.size > 0);
}

/** 備考欄 @（…）が論理的に許す座席インデックス集合。hasHardRule が false のときは null（交差チェック対象外）。 */
function buildPersonalLogicalAllowedSeatSet(personal) {
    if (!personal.hasHardRule) return null;
    if (personal.seats.length > 0) {
        return new Set(personal.seats);
    }
    const set = new Set();
    for (let i = 0; i < TOTAL_SEATS; i++) {
        const r = Math.floor(i / NUM_COLS);
        const c = i % NUM_COLS;
        const rowOk = personal.rows.length === 0 || personal.rows.includes(r);
        const colOk = personal.cols.length === 0 || personal.cols.includes(c);
        if (rowOk && colOk) set.add(i);
    }
    return set;
}

/**
 * 該当生徒に適用される全体ルールの行・列指定のみを満たす座席の集合。行/列ルールが1件も無ければ null。
 * prefix 照合は assignPlacementRulesToStudents と同様（大小無視・前方一致）。
 */
function buildOverallRowColLogicalAllowedSeatSet(studentId, placementRules) {
    const sid = String(studentId || '').toLowerCase();
    const applicable = placementRules.filter(r => {
        if (r.kind !== 'row' && r.kind !== 'col') return false;
        const p = String(r.prefix || '').toLowerCase();
        return sid.startsWith(p);
    });
    if (applicable.length === 0) return null;
    const set = new Set();
    for (let i = 0; i < TOTAL_SEATS; i++) {
        const r = Math.floor(i / NUM_COLS);
        const c = i % NUM_COLS;
        const ok = applicable.every(rule => {
            if (rule.kind === 'row') return rule.values.includes(r);
            if (rule.kind === 'col') return rule.values.includes(c);
            return true;
        });
        if (ok) set.add(i);
    }
    return set;
}

function logicalSeatSetsDisjoint(a, b) {
    if (a.size === 0 || b.size === 0) return true;
    if (a.size < b.size) {
        for (const x of a) if (b.has(x)) return false;
    } else {
        for (const x of b) if (a.has(x)) return false;
    }
    return true;
}

/**
 * 名簿→座席表切替時：記法エラー、個別NGの相手番号、全体ルールの行/列と備考欄 @ の論理交差を検証。
 * @returns {{ ok: true } | { ok: false, html?: string }}
 */
function normalizeRosterId(id) {
    return String(id ?? '').trim().toLowerCase();
}

// Structural identity is required by every arrangement. Placement preferences are method-specific.
function validateRosterIdentity(tempStudents) {
    const ids = new Set();
    for (const [studentIndex, student] of tempStudents.entries()) {
        const id = normalizeRosterId(student.id);
        if (!id) return { ok: false, field: 'id', studentIndex, html: '番号が空欄の生徒がいます。番号を入力してください。' };
        if (ids.has(id)) return { ok: false, field: 'id', studentIndex, html: `番号「${student.id}」が重複しています。` };
        ids.add(id);
    }
    return { ok: true, ids };
}

function validateRosterSaveConstraints(tempStudents, rulesText) {
    const identity = validateRosterIdentity(tempStudents);
    if (!identity.ok) return identity;
    const { ids } = identity;
    const parsedRuleSet = parseOverallRulesText(rulesText, tempStudents);
    if (parsedRuleSet.errors.length > 0) {
        return { ok: false, field: 'overall-rules', html: `全体ルールのエラー：<br>${parsedRuleSet.errors.join('<br>')}` };
    }

    const errors = [];
    let firstErrorIndex;
    tempStudents.forEach((student, index) => {
        const personal = parsePersonalRuleConstraints(student.flags);
        const issues = personal.errors;
        personal.ngIds.forEach(targetId => {
            const id = normalizeRosterId(targetId);
            if (!ids.has(id)) issues.push(`NG(${targetId}) の番号が名簿にありません`);
            else if (normalizeRosterId(student.id) === id) issues.push(`自分自身を NG(${targetId}) に指定できません`);
        });
        if (issues.length) {
            firstErrorIndex ??= index;
            errors.push(`${student.id} ${student.name}: ${issues.join(' / ')}`);
        }
    });
    if (errors.length) return {
        ok: false, field: 'flags', studentIndex: firstErrorIndex,
        html: `備考欄の指定エラー：<br>${errors.slice(0, 5).join('<br>')}${errors.length > 5 ? '<br>…' : ''}`
    };

    const placementRules = parsedRuleSet.placementRules;
    const conflicts = [];
    for (let si = 0; si < tempStudents.length; si++) {
        const s = tempStudents[si];
        const personal = parsePersonalRuleConstraints(s.flags);
        const pSet = buildPersonalLogicalAllowedSeatSet(personal);
        const oSet = buildOverallRowColLogicalAllowedSeatSet(s.id, placementRules);
        if (pSet === null || oSet === null) continue;
        if (logicalSeatSetsDisjoint(pSet, oSet)) conflicts.push(s);
    }
    if (conflicts.length > 0) {
        const detail = conflicts.slice(0, 8).map(x => `${x.id} ${x.name}`).join('、');
        return {
            ok: false,
            field: 'flags', studentIndex: tempStudents.indexOf(conflicts[0]),
            html: `全体ルールの行・列指定と備考欄の座席指定が論理的に矛盾しています。<br>${detail}${conflicts.length > 8 ? ' ほか' : ''}`
        };
    }
    return { ok: true };
}

// 既存クラス・旧バックアップは現在の入力検証を経由していないことがある。
function getRosterRuleError(students = currentStudents) {
    const result = validateRosterSaveConstraints(students, document.getElementById('overall-rules').value);
    return result.ok ? '' : '名簿管理で修正してください。\n' + result.html.replace(/<br>/g, '\n');
}

function countActiveSeatsInRow(row) {
    let n = 0;
    for (let c = 0; c < NUM_COLS; c++) {
        if (!inactiveSeats.has(row * NUM_COLS + c)) n++;
    }
    return n;
}

function countActiveSeatsInCol(col) {
    let n = 0;
    for (let r = 0; r < NUM_ROWS; r++) {
        if (!inactiveSeats.has(r * NUM_COLS + col)) n++;
    }
    return n;
}

/** 複数行にまたがる有効席数（空席除く・重複なし） */
function countActiveSeatsInRowSet(rows) {
    const set = new Set();
    rows.forEach(row => {
        for (let c = 0; c < NUM_COLS; c++) {
            const i = row * NUM_COLS + c;
            if (!inactiveSeats.has(i)) set.add(i);
        }
    });
    return set.size;
}

/** 複数列にまたがる有効席数（空席除く・重複なし） */
function countActiveSeatsInColSet(cols) {
    const set = new Set();
    cols.forEach(col => {
        for (let r = 0; r < NUM_ROWS; r++) {
            const i = r * NUM_COLS + col;
            if (!inactiveSeats.has(i)) set.add(i);
        }
    });
    return set.size;
}

function studentIdMatchesPrefix(studentId, prefix) {
    return String(studentId || '').toLowerCase().startsWith(String(prefix || '').toLowerCase());
}

function formatSoftValidationStudentList(students, maxShow) {
    maxShow = maxShow == null ? 5 : maxShow;
    const slice = students.slice(0, maxShow);
    const names = slice.map(s => `${s.id} ${s.name}`.trim()).join('、');
    return students.length > maxShow ? `${names} ほか${students.length - maxShow}名` : names;
}

/** 全体ルール1件が占有する有効席（空席除く） */
function buildRuleZoneSeatSet(rule) {
    const set = new Set();
    for (let i = 0; i < TOTAL_SEATS; i++) {
        if (inactiveSeats.has(i)) continue;
        const r = Math.floor(i / NUM_COLS);
        const c = i % NUM_COLS;
        if (rule.kind === 'seat' && rule.values.includes(i)) set.add(i);
        else if (rule.kind === 'row' && rule.values.includes(r)) set.add(i);
        else if (rule.kind === 'col' && rule.values.includes(c)) set.add(i);
    }
    return set;
}

/**
 * 名簿保存前ソフトバリデーション（警告のみ）。ハード検証通過後に呼ぶこと。
 * @returns {{ warnings: string[] }}
 */
function checkSoftConstraintsWarning(tempStudents, rulesText) {
    const warnings = [];
    const parsedRuleSet = parseOverallRulesText(rulesText);
    const placementRules = parsedRuleSet.placementRules;
    const fullGridBounds = { currMinR: 0, currMaxR: NUM_ROWS - 1, currMinC: 0, currMaxC: NUM_COLS - 1 };

    // 1. 全体ルールの行・列定員超過（同一ルール内の複数行/列は有効席を合算）
    placementRules.forEach(rule => {
        if (rule.kind !== 'row' && rule.kind !== 'col') return;
        const matched = tempStudents.filter(s => studentIdMatchesPrefix(s.id, rule.prefix));
        if (matched.length === 0) return;
        const cap = buildRuleZoneSeatSet(rule).size;
        if (matched.length > cap) {
            warnings.push(
                `【定員超過】${rule.rawFlag}：指定領域の有効席は${cap}席ですが、対象生徒は${matched.length}名です（${formatSoftValidationStudentList(matched)}）`
            );
        }
    });

    // 2. 相乗り（全体ルール領域への prefix 外の備考侵入）
    placementRules.forEach(rule => {
        const zone = buildRuleZoneSeatSet(rule);
        if (zone.size === 0) return;
        tempStudents.forEach(s => {
            if (studentIdMatchesPrefix(s.id, rule.prefix)) return;
            const personal = parsePersonalRuleConstraints(s.flags);
            if (!personal.hasHardRule) return;
            const pSet = buildPersonalLogicalAllowedSeatSet(personal);
            if (!pSet) return;
            for (const seatIdx of pSet) {
                if (zone.has(seatIdx)) {
                    warnings.push(
                        `【相乗り】${s.id} ${s.name}：備考欄の指定が全体ルール「${rule.rawFlag}」の領域（${getSeatLabel(seatIdx)} 付近）と重なっています`
                    );
                    break;
                }
            }
        });
    });

    // 3. 同一席の奪い合い
    const seatClaimants = new Map();
    const addSeatClaim = (seatIdx, student) => {
        if (!seatClaimants.has(seatIdx)) seatClaimants.set(seatIdx, []);
        const list = seatClaimants.get(seatIdx);
        if (!list.some(x => x.id === student.id)) list.push(student);
    };
    tempStudents.forEach(s => {
        const personal = parsePersonalRuleConstraints(s.flags);
        personal.seats.forEach(seatIdx => addSeatClaim(seatIdx, s));
    });
    placementRules.forEach(rule => {
        if (rule.kind !== 'seat') return;
        tempStudents.forEach(s => {
            if (!studentIdMatchesPrefix(s.id, rule.prefix)) return;
            rule.values.forEach(seatIdx => addSeatClaim(seatIdx, s));
        });
    });
    seatClaimants.forEach((list, seatIdx) => {
        if (list.length < 2) return;
        warnings.push(
            `【席の重複】${getSeatLabel(seatIdx)}に複数の生徒が指定されています（${formatSoftValidationStudentList(list, 8)}）`
        );
    });

    // 4. 行・列の合算キャパ超過（1人1行・1人1列で最大1回）
    // 複数行/列の全体ルールはチェック1、備考の複数行/列は下記グループで合算判定
    const rowStudentIds = Array.from({ length: NUM_ROWS }, () => new Set());
    const colStudentIds = Array.from({ length: NUM_COLS }, () => new Set());
    const personalMultiRowGroups = new Map();
    const personalMultiColGroups = new Map();
    const markRow = (studentId, row) => { if (studentId) rowStudentIds[row].add(studentId); };
    const markCol = (studentId, col) => { if (studentId) colStudentIds[col].add(studentId); };
    const addPersonalMultiRowGroup = (studentId, rows) => {
        const key = [...rows].sort((a, b) => a - b).join(',');
        if (!personalMultiRowGroups.has(key)) personalMultiRowGroups.set(key, new Set());
        personalMultiRowGroups.get(key).add(studentId);
    };
    const addPersonalMultiColGroup = (studentId, cols) => {
        const key = [...cols].sort((a, b) => a - b).join(',');
        if (!personalMultiColGroups.has(key)) personalMultiColGroups.set(key, new Set());
        personalMultiColGroups.get(key).add(studentId);
    };
    tempStudents.forEach(s => {
        const sid = s.id;
        if (!sid) return;
        const personal = parsePersonalRuleConstraints(s.flags);
        if (personal.rows.length > 1) addPersonalMultiRowGroup(sid, personal.rows);
        else if (personal.rows.length === 1) markRow(sid, personal.rows[0]);
        if (personal.cols.length > 1) addPersonalMultiColGroup(sid, personal.cols);
        else if (personal.cols.length === 1) markCol(sid, personal.cols[0]);
        personal.seats.forEach(i => {
            const r = Math.floor(i / NUM_COLS);
            const c = i % NUM_COLS;
            if (personal.rows.length <= 1 || !personal.rows.includes(r)) markRow(sid, r);
            if (personal.cols.length <= 1 || !personal.cols.includes(c)) markCol(sid, c);
        });
        placementRules.forEach(rule => {
            if (!studentIdMatchesPrefix(sid, rule.prefix)) return;
            if (rule.kind === 'row') {
                if (rule.values.length > 1) return;
                rule.values.forEach(r => markRow(sid, r));
            } else if (rule.kind === 'col') {
                if (rule.values.length > 1) return;
                rule.values.forEach(c => markCol(sid, c));
            } else if (rule.kind === 'seat') {
                rule.values.forEach(i => {
                    markRow(sid, Math.floor(i / NUM_COLS));
                    markCol(sid, i % NUM_COLS);
                });
            }
        });
    });
    personalMultiRowGroups.forEach((idSet, key) => {
        const rows = key.split(',').map(Number);
        const cap = countActiveSeatsInRowSet(rows);
        const n = idSet.size;
        if (n > cap) {
            const matched = tempStudents.filter(st => idSet.has(st.id));
            const rowLabels = rows.map(r => `${r + 1}行目`).join('・');
            warnings.push(
                `【行の溢れ】備考欄で${rowLabels}を指定した生徒が${n}名いますが、指定領域の有効席は${cap}席です（${formatSoftValidationStudentList(matched)}）`
            );
        }
    });
    personalMultiColGroups.forEach((idSet, key) => {
        const cols = key.split(',').map(Number);
        const cap = countActiveSeatsInColSet(cols);
        const n = idSet.size;
        if (n > cap) {
            const matched = tempStudents.filter(st => idSet.has(st.id));
            const colLabels = cols.map(c => `${COLS_LABELS[c] || c + 1}列`).join('・');
            warnings.push(
                `【列の溢れ】備考欄で${colLabels}を指定した生徒が${n}名いますが、指定領域の有効席は${cap}席です（${formatSoftValidationStudentList(matched)}）`
            );
        }
    });
    for (let r = 0; r < NUM_ROWS; r++) {
        const cap = countActiveSeatsInRow(r);
        const n = rowStudentIds[r].size;
        if (n > cap) {
            const ids = [...rowStudentIds[r]];
            const matched = tempStudents.filter(s => ids.includes(s.id));
            warnings.push(
                `【行の溢れ】${r + 1}行目を指定した生徒が${n}名いますが、有効席は${cap}席です（${formatSoftValidationStudentList(matched)}）`
            );
        }
    }
    for (let c = 0; c < NUM_COLS; c++) {
        const cap = countActiveSeatsInCol(c);
        const n = colStudentIds[c].size;
        if (n > cap) {
            const colLabel = COLS_LABELS[c] || String(c + 1);
            const ids = [...colStudentIds[c]];
            const matched = tempStudents.filter(s => ids.includes(s.id));
            warnings.push(
                `【列の溢れ】${colLabel}列を指定した生徒が${n}名いますが、有効席は${cap}席です（${formatSoftValidationStudentList(matched)}）`
            );
        }
    }

    // 5. 固定席同士の NG + 8近傍
    const studentsClone = JSON.parse(JSON.stringify(tempStudents));
    assignPlacementRulesToStudents(studentsClone, parsedRuleSet);
    const fixed = [];
    studentsClone.forEach(s => {
        const allowed = calcAllowedSeatsForStudent(s, false, fullGridBounds);
        if (allowed.length === 1) fixed.push({ student: s, seat: allowed[0] });
    });
    if (fixed.length >= 2) {
        const ngMap = buildNgPairsMap(studentsClone, rulesText);
        for (let i = 0; i < fixed.length; i++) {
            for (let j = i + 1; j < fixed.length; j++) {
                const a = fixed[i];
                const b = fixed[j];
                if (!ngMap[a.student.id] || !ngMap[a.student.id].has(b.student.id)) continue;
                if (!isAdjacentIncludingDiagonal(a.seat, b.seat)) continue;
                warnings.push(
                    `【NG隣接×固定席】${a.student.id} ${a.student.name}（${getSeatLabel(a.seat)}）と ${b.student.id} ${b.student.name}（${getSeatLabel(b.seat)}）はNG指定かつ隣接する固定席です`
                );
            }
        }
    }

    return { warnings };
}

let softValidationProceedCallback = null;
let softValidationCancelCallback = null;
let softValidationEscListener = null;

let rosterHardValidationCloseCallback = null;
let rosterHardValidationEscListener = null;
let rosterImportModeAppendCallback = null;
let rosterImportModeReplaceCallback = null;
let rosterImportModeCancelCallback = null;
let rosterImportModeEscListener = null;

/** validateRosterSaveConstraints の html（<br>区切り）をエスケープしてモーダル本文に表示 */
function setRosterHardValidationBodyHtml(html) {
    const body = document.getElementById('roster-hard-validation-body');
    if (!body) return;
    const parts = String(html || '').split(/<br\s*\/?>/gi).map(s => s.trim()).filter(Boolean);
    if (parts.length === 0) {
        body.innerHTML = '<p class="roster-hard-validation-item">座席表に切り替えられません。</p>';
        return;
    }
    body.innerHTML = parts.map(p => `<p class="roster-hard-validation-item">${escapeHtml(p)}</p>`).join('');
}

function dismissRosterHardValidationModal() {
    const modal = document.getElementById('roster-hard-validation-modal');
    if (modal) modal.close();
    rosterHardValidationCloseCallback = null;
    if (rosterHardValidationEscListener) {
        document.removeEventListener('keydown', rosterHardValidationEscListener);
        rosterHardValidationEscListener = null;
    }
}

function closeRosterHardValidationModal() {
    const cb = rosterHardValidationCloseCallback;
    dismissRosterHardValidationModal();
    if (cb) cb();
}

function showRosterHardValidationModal(html, onClose) {
    dismissSoftValidationModal();
    const modal = document.getElementById('roster-hard-validation-modal');
    if (!modal) {
        if (onClose) onClose();
        return;
    }
    setRosterHardValidationBodyHtml(html);
    rosterHardValidationCloseCallback = onClose;
    if (!modal.open) modal.showModal();
    modal.oncancel = event => { event.preventDefault(); closeRosterHardValidationModal(); };
    if (!rosterHardValidationEscListener) {
        rosterHardValidationEscListener = e => {
            if (e.key === 'Escape' || e.key === 'Esc') closeRosterHardValidationModal();
        };
        document.addEventListener('keydown', rosterHardValidationEscListener);
    }
}

function dismissSoftValidationModal() {
    const modal = document.getElementById('soft-validation-modal');
    if (modal) modal.close();
    softValidationProceedCallback = null;
    softValidationCancelCallback = null;
    if (softValidationEscListener) {
        document.removeEventListener('keydown', softValidationEscListener);
        softValidationEscListener = null;
    }
}

function closeSoftValidationModal() {
    const cb = softValidationCancelCallback;
    dismissSoftValidationModal();
    if (cb) cb();
}

function showSoftValidationConfirm(warnings, onProceed, onCancel) {
    dismissRosterHardValidationModal();
    const listEl = document.getElementById('soft-validation-warning-list');
    const modal = document.getElementById('soft-validation-modal');
    if (!listEl || !modal) {
        if (onProceed) onProceed();
        return;
    }
    listEl.innerHTML = warnings.map(w =>
        `<p class="soft-validation-item">${escapeHtml(w)}</p>`
    ).join('');
    softValidationProceedCallback = onProceed;
    softValidationCancelCallback = onCancel;
    if (!modal.open) modal.showModal();
    modal.oncancel = event => { event.preventDefault(); cancelSoftValidationConfirm(); };
    if (!softValidationEscListener) {
        softValidationEscListener = e => {
            if (e.key === 'Escape' || e.key === 'Esc') cancelSoftValidationConfirm();
        };
        document.addEventListener('keydown', softValidationEscListener);
    }
}

function proceedSoftValidationConfirm() {
    const cb = softValidationProceedCallback;
    dismissSoftValidationModal();
    if (cb) cb();
}

function cancelSoftValidationConfirm() {
    const cb = softValidationCancelCallback;
    dismissSoftValidationModal();
    if (cb) cb();
}

function dismissRosterImportModeModal() {
    const modal = document.getElementById('roster-import-mode-modal');
    if (modal) modal.close();
    rosterImportModeAppendCallback = null;
    rosterImportModeReplaceCallback = null;
    rosterImportModeCancelCallback = null;
    if (rosterImportModeEscListener) {
        document.removeEventListener('keydown', rosterImportModeEscListener);
        rosterImportModeEscListener = null;
    }
}

function showRosterImportModeConfirm(onAppend, onReplace, onCancel) {
    const modal = document.getElementById('roster-import-mode-modal');
    if (!modal) {
        if (onReplace) onReplace();
        return;
    }
    rosterImportModeAppendCallback = onAppend;
    rosterImportModeReplaceCallback = onReplace;
    rosterImportModeCancelCallback = onCancel;
    if (!modal.open) modal.showModal();
    modal.oncancel = event => { event.preventDefault(); cancelRosterImportMode(); };
    if (!rosterImportModeEscListener) {
        rosterImportModeEscListener = e => {
            if (e.key === 'Escape' || e.key === 'Esc') cancelRosterImportMode();
        };
        document.addEventListener('keydown', rosterImportModeEscListener);
    }
}

function appendRosterImportMode() {
    const cb = rosterImportModeAppendCallback;
    dismissRosterImportModeModal();
    if (cb) cb();
}

function replaceRosterImportMode() {
    const cb = rosterImportModeReplaceCallback;
    dismissRosterImportModeModal();
    if (cb) cb();
}

function cancelRosterImportMode() {
    const cb = rosterImportModeCancelCallback;
    dismissRosterImportModeModal();
    if (cb) cb();
}

// Old rosters may contain blank IDs, or A01 and a01 as distinct people. When a
// teacher corrects those IDs, never map both occupied seats onto the same person.
function createRosterSeatRemapper(previous, next) {
    const grouped = new Map();
    for (const p of previous) {
        const k = normalizeRosterId(p.id);
        if (!grouped.has(k)) grouped.set(k, []);
        grouped.get(k).push(p);
    }
    const normalized = new Map(next.map(p => [normalizeRosterId(p.id),p]));
    const fields = p => JSON.stringify(['name','kana','gender','attr1','attr2','flags'].map(k => String(p[k] ?? '').trim()));
    const ambiguous = p => !normalizeRosterId(p.id) || grouped.get(normalizeRosterId(p.id))?.length > 1;
    const repaired = new Map(), claimed = new Set();
    const questionable = previous.filter(ambiguous);
    // Normal unique IDs retain the existing behavior and cannot be assigned to another old pupil.
    for (const p of previous) if (!ambiguous(p)) claimed.add(normalized.get(normalizeRosterId(p.id)));
    for (const exact of [true, false]) {
        for (const p of questionable) {
            if (repaired.has(p) || !String(p.name ?? '').trim()) continue;
            const same = x => fields(x) === fields(p) && (!exact || x.id === p.id);
            if (questionable.filter(x => !repaired.has(x) && same(x)).length !== 1) continue;
            const choices = next.filter(x => !claimed.has(x) && same(x));
            if (choices.length === 1) { repaired.set(p,choices[0]); claimed.add(choices[0]); }
        }
    }
    return assignment => {
        const used = new Set();
        return assignment.map(seat => {
            if (!seat) return null;
            const k = normalizeRosterId(seat.id), group = grouped.get(k);
            let person;
            if (!k || group?.length > 1) {
                let matches = (group || []).filter(p => p.id === seat.id);
                if (matches.length !== 1) matches = matches.filter(p => fields(p) === fields(seat));
                if (matches.length === 1) person = repaired.get(matches[0]);
            } else person = normalized.get(k);
            if (!person || used.has(person)) return null;
            used.add(person);
            return person;
        });
    };
}

function finishRosterCommitFromTable(tempStudents) {
    invalidateManualSwapEvalCache();
    clearManualMoveSelection({ render: false, hideMessage: false });
    const remapAssignment = createRosterSeatRemapper(currentStudents, tempStudents);
    const hadPlacement = Boolean(previewAssignment) || seatAssignment.some(Boolean);
    const assignment = remapAssignment(seatAssignment);
    // A saved rule/name edit does not change the numeric route; a roster ID change may.
    const previousIds = currentStudents.map(s => s.id).sort();
    const nextIds = tempStudents.map(s => s.id).sort();
    const sameRoster = previousIds.length === nextIds.length && previousIds.every((id,i) => id === nextIds[i]);
    const stillNumbered = sameRoster && committedNumberOrder;
    if (!saveCurrentClassData({ students: tempStudents, assignment, numberOrder: stillNumbered || undefined })) return false;
    committedNumberOrder = stillNumbered;
    currentStudents = tempStudents;
    seatAssignment = assignment;
    if (previewAssignment) {
        const wasSortPreview = previewAssignment === sortPreview;
        previewAssignment = remapAssignment(previewAssignment);
        if (wasSortPreview) sortPreview = sameRoster ? previewAssignment : null;
    }
    if (hadPlacement) refreshAssignmentNotice();
    syncConstraintsBaselineFromPersisted();
    updateCounters();
    clearRosterUndoHistory();
    setRosterDeleteMode(false);
    return true;
}

// 編集表の「未反映」は印刷ゲートと同じ比較を使う。入力中の表示更新では保存しない。
function rosterHasPendingEdits() {
    return document.getElementById('overall-rules').value !== constraintsBaselineRulesRaw
        || rosterSnapshotForPrint() !== rosterBaselineForPrint;
}

function pendingRosterInputs() {
    const pending = [];
    if (document.getElementById('import-tsv').value.trim()) pending.push('貼り付けが未反映');
    if (document.getElementById('class-name-input').value.trim() !== getCurrentClassName().trim()) pending.push('クラス名が未保存');
    return pending;
}

function updateRosterStatus({ revealRuleError = false } = {}) {
    const pending = pendingRosterInputs();
    const dirty = rosterHasPendingEdits();
    const students = buildTempStudentsFromRosterTable();
    const count = students.length;
    const hasRuleError = updateNgRuleStatus(students);
    if (hasRuleError && revealRuleError) document.getElementById('rule-details').open = true;
    const seats = TOTAL_SEATS - inactiveSeats.size;
    const status = document.getElementById('roster-status');
    const summary = ['編集表 ' + count + '名', '有効 ' + seats + '席'];
    if (count > seats) summary.push((count - seats) + '席不足');
    if (dirty) pending.push('名簿・条件が未反映');
    if (hasRuleError) pending.push('全体ルールを確認');
    const text = [summary.join('・'), pending.join(' ／ ')].filter(Boolean).join('\n');
    if (status.textContent !== text) status.textContent = text;
    status.classList.toggle('needs-attention', count > seats || pending.length > 0);
    const pasting = Boolean(document.getElementById('import-tsv').value.trim());
    document.getElementById('btn-roster-import').classList.toggle('btn-outline', !pasting && count > 0);
    document.getElementById('btn-roster-apply').disabled = pasting || (!count && !dirty && !currentStudents.length);
    document.getElementById('rules-active').textContent = hasRuleError
        ? '（要確認）'
        : document.getElementById('overall-rules').value.trim() ? '（指定あり）' : '';
}

function updateBoardStatus(hasRuleError) {
    const status = document.getElementById('board-status');
    const pending = pendingRosterInputs();
    const count = currentStudents.length;
    const missing = count - (TOTAL_SEATS - inactiveSeats.size);
    const assigned = (previewAssignment || seatAssignment).filter(Boolean).length;
    let message;
    if (hasRuleError) message = '名簿管理で全体ルールを確認してください';
    else if (pending.length) message = pending.join(' ／ ') + '。名簿管理で確認してください';
    else if (!count) message = '名簿管理で番号・氏名を取り込んでください';
    else if (missing > 0) message = missing + '席不足。座席数を増やすか、' + INACTIVE_SETTINGS + 'を見直してください';
    else if (!assigned) message = REDESIGN_GRID ? '座席を設定 → 並べ方を選ぶ → この案で確定 → 印刷プレビュー' : '席を設定 → シャッフル → 座席を確定 → 印刷プレビュー';
    else if (getAssignmentIntegrityError()) message = '配置を見直してください';
    else if (previewAssignment) message = '未確定・' + assigned + '/' + count + '名配置済み　確認して' + (REDESIGN_GRID ? '「この案で確定」' : '座席を確定');
    else message = '配置済み・' + assigned + '/' + count + '名　次は印刷プレビュー';
    if (REDESIGN_GRID) message = message.replaceAll('名簿管理', '名簿');
    if (status.textContent !== message) status.textContent = message;
    status.classList.toggle('needs-attention', hasRuleError || pending.length > 0 || missing > 0 || Boolean(previewAssignment));
}

function initTeacherFlow() {
    const roster = document.getElementById('tab-students');
    roster.addEventListener('input', event => {
        document.getElementById('roster-alert').hidden = true;
        if (!event.isComposing && !event.target.closest('.soft-score-table')) updateRosterStatus();
    });
    roster.addEventListener('compositionend', updateRosterStatus);
    new MutationObserver(updateRosterStatus).observe(getRosterTableBody(), { childList: true });
    refreshFairnessLabels();
    // 画面上部の通知や候補の凡例が高さを変えたときも、実際の席の大きさに合わせ直す。
    new ResizeObserver(() => {
        const grid = document.getElementById('seat-grid');
        if (document.body.classList.contains('ui-layout-landscape') && grid.clientWidth && grid.querySelector('.seat-content.is-fitted')) autoFitText();
    }).observe(document.getElementById('seat-grid'));
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !document.body.classList.contains('print-mode') || document.querySelector('dialog[open]')) return;
        if (!document.getElementById('ps-color-palette').hidden) closePrintColorPalette(true);
        else togglePrintMode();
    });
}

function refreshFairnessLabels() {
    document.querySelectorAll('.soft-score-input').forEach(field => {
        const row = field.closest('tr');
        const column = field.closest('td').cellIndex;
        field.setAttribute('aria-label', row.cells[0].textContent + 'の' + field.closest('table').tHead.rows[0].cells[column].textContent);
    });
    document.querySelectorAll('.fairness-btn-group').forEach(group => {
        group.setAttribute('aria-label', group.closest('.fairness-row').querySelector('.fairness-label').textContent);
    });
}

function toggleBoardZoom() {
    const board = document.getElementById('classroom');
    const zoomed = board.classList.toggle('zoomed');
    const button = document.getElementById('btn-board-zoom');
    button.textContent = zoomed ? '全体表示に戻す' : '座席を拡大';
    button.setAttribute('aria-pressed', String(zoomed));
    board.scrollTop = 0;
    autoFitText();
}

function focusRosterError(error) {
    if (error.field === 'overall-rules') {
        document.getElementById('rule-details').open = true;
        document.getElementById('overall-rules').focus();
    } else if (Number.isInteger(error.studentIndex)) {
        // 空行は保存対象から除外されるため、配列の添字をそのまま表の行番号にしない。
        const row = Array.from(getRosterTableBody().rows).filter(tr => tr.cells[0].innerText || tr.cells[1].innerText)[error.studentIndex];
        if (row) focusRosterEditableCell(row.sectionRowIndex, error.field === 'flags' ? 6 : 0);
    }
}

function switchTab(tabId, ev, navOpts) {
    navOpts = navOpts || {};
    if (exceptionMode) return;
    const applyTabSwitch = () => {
        if (tabId !== 'tab-main' && document.body.classList.contains('editing-inactive-seats')) clearManualMoveSelection();
        document.getElementById('roster-alert').hidden = true;
        document.querySelectorAll('.tab-content').forEach(el => el.classList.remove('active'));
        document.getElementById(tabId).classList.add('active');
        document.querySelectorAll('.tab-btn').forEach(button => {
            const selected = button.getAttribute('aria-controls') === tabId;
            button.classList.toggle('active', selected);
            button.setAttribute('aria-pressed', String(selected));
        });
        if (tabId === 'tab-main') {
            updateCounters();
            updateMainViewToggleUi();
            renderAssignments();
            if (navOpts.focusBoard) {
                resetMainLayoutScrollPositions();
                const target = document.getElementById('btn-seat-size');
                target.focus({ preventScroll: true });
                if (target.matches(':focus-visible')) target.scrollIntoView({ block: 'nearest' });
            }
        } else updateRosterStatus({ revealRuleError: true });
    };
    if (!navOpts.skipRosterDirtyPrompt && tabId === 'tab-main') {
        const studentsTab = document.getElementById('tab-students');
        if (studentsTab && studentsTab.classList.contains('active')) {
            // Do not re-save or revalidate unchanged legacy rules merely to revisit the board.
            // Applying new roster/rule edits still goes through the usual strict form validation.
            if (!rosterHasPendingEdits() && getRosterRuleError()) { applyTabSwitch(); return; }
            commitRosterFromTableToStoredState(ok => {
                if (ok) applyTabSwitch();
            });
            return;
        }
    }
    applyTabSwitch();
}

function updateCounters() {
    document.getElementById('counter-students').innerText = currentStudents.length;
    document.getElementById('counter-seats').innerText = TOTAL_SEATS - inactiveSeats.size;

    const boysEl = document.getElementById('counter-boys');
    const girlsEl = document.getElementById('counter-girls');
    if (!boysEl || !girlsEl) return;

    const hasAnyGender = currentStudents.some(s => s.gender === '男' || s.gender === '女');
    if (!hasAnyGender) {
        boysEl.innerText = '—';
        girlsEl.innerText = '—';
        return;
    }
    let boys = 0, girls = 0;
    currentStudents.forEach(s => {
        if (s.gender === '男') boys++;
        else if (s.gender === '女') girls++;
    });
    boysEl.innerText = boys;
    girlsEl.innerText = girls;
}

// --- クラス管理 ---
function loadAppSystemData() {
    systemReadFailed = false;
    try {
        const raw = readClassStorage(`${PREFIX}system`);
        if (raw !== null) {
            const data = JSON.parse(raw);
            if (!data || !Array.isArray(data.classes) || data.classes.some(c => !c || typeof c.id !== 'string' || !c.id || typeof c.name !== 'string')) {
                throw new Error('クラス一覧の形式が不正です。');
            }
            appData = data;
        }
    } catch (error) {
        systemReadFailed = true;
        console.error('クラス一覧読み込みエラー', error);
    }
    if(!appData || typeof appData !== 'object') appData = { classes: [], currentClassId: '' };
    if(!Array.isArray(appData.classes) || appData.classes.length === 0) {
        appData.classes = [{ id: 'class_default', name: '新しいクラス' }];
        appData.currentClassId = 'class_default';
    }
    // currentClassId が classes 内のどれにも一致しないバックアップ／旧データに対する補正
    if (!appData.classes.some(c => c && c.id === appData.currentClassId)) {
        appData.currentClassId = appData.classes[0].id;
    }
    updateClassSelects();
}

function saveAppSystemData() {
    if (systemReadFailed) return reportSaveFailure('クラス一覧の読み込みに失敗しました。');
    try { writeClassStorage(`${PREFIX}system`, JSON.stringify(appData)); }
    catch (error) { return reportSaveFailure(error); }
    updateClassSelects();
    return true;
}

function updateClassSelects() {
    const classSelects = [
        document.getElementById('class-select'),
        document.getElementById('class-select-students')
    ].filter(Boolean);

    classSelects.forEach(selectEl => {
        selectEl.innerHTML = '';
        appData.classes.forEach(c => {
            const option = document.createElement('option');
            option.value = c.id;
            option.text = c.name;
            if(c.id === appData.currentClassId) option.selected = true;
            selectEl.appendChild(option);
        });
    });

    const currentClass = appData.classes.find(c => c.id === appData.currentClassId);
    if (currentClass) document.getElementById('class-name-input').value = currentClass.name;
    updateClassNameDisplay();
}

/** 現在クラスの名前を取得（無ければ空文字） */
function getCurrentClassName() {
    const c = appData.classes.find(c => c.id === appData.currentClassId);
    return c ? (c.name || '') : '';
}

/** メイン画面（教卓枠内）のクラス名＋選択履歴メモ表示を更新 */
function updateClassNameDisplay() {
    updateDeskTitleDisplay();
}

function switchClass(selectId = 'class-select') {
    const sourceSelect = document.getElementById(selectId) || document.getElementById('class-select') || document.getElementById('class-select-students');
    if (!sourceSelect) return;
    if(sourceSelect.value === appData.currentClassId) return;
    clearManualMoveSelection({ render: false, hideMessage: false });
    const previousId = appData.currentClassId;
    if (!classReadFailed && !saveCurrentClassData()) { updateClassSelects(); return; }
    appData.currentClassId = sourceSelect.value;
    if (!saveAppSystemData()) {
        appData.currentClassId = previousId;
        updateClassSelects();
        return;
    }
    loadCurrentClassData();
}

function saveClassName() {
    const cls = appData.classes.find(c => c.id === appData.currentClassId);
    if (!cls) { showAlert("クラスが見つかりません。ページを再読み込みしてください。"); return; }
    const previousName = cls.name;
    cls.name = document.getElementById('class-name-input').value.trim() || '名称未設定';
    if (!saveAppSystemData()) { cls.name = previousName; return; }
    updateClassNameDisplay();
    updateRosterStatus();
    showFormNotice("クラス名を変更しました。", "success");
}

function createNewClass() {
    if (!classReadFailed && !saveCurrentClassData()) return;
    const previousId = appData.currentClassId;
    const newId = 'class_' + Date.now();
    appData.classes.push({ id: newId, name: '新しいクラス' });
    appData.currentClassId = newId;
    if (!saveAppSystemData()) {
        appData.classes.pop();
        appData.currentClassId = previousId;
        return;
    }
    loadCurrentClassData();
}

/** クラス単位の設定（全体ルール・公平化）を UI ごとデフォルトに戻す */
function resetClassScopedSettingsUI() {
    const rulesEl = document.getElementById('overall-rules');
    if (rulesEl) rulesEl.value = '';
    resetFairnessToDefaults();
    softFrontBase = DEFAULT_SOFT_FRONT_BASE; softFrontStep = DEFAULT_SOFT_FRONT_STEP;
    softBackBase = DEFAULT_SOFT_BACK_BASE; softBackStep = DEFAULT_SOFT_BACK_STEP;
    softPairBase = DEFAULT_SOFT_PAIR_BASE; softPairStep = DEFAULT_SOFT_PAIR_STEP;
    softWindowBase = DEFAULT_SOFT_WINDOW_BASE; softWindowStep = DEFAULT_SOFT_WINDOW_STEP;
    softCorridorBase = DEFAULT_SOFT_CORRIDOR_BASE; softCorridorStep = DEFAULT_SOFT_CORRIDOR_STEP;
    softSeatBase = DEFAULT_SOFT_SEAT_BASE; softSeatStep = DEFAULT_SOFT_SEAT_STEP;
    setEdgeAttrs(DEFAULT_EDGE_MIN, DEFAULT_EDGE_MAX);
    syncClassScopedControlsFromGlobals();
    DEFAULT_SEAT_COLORS.forEach((color, idx) => {
        const input = document.getElementById(`color-${idx + 1}`);
        if (input) input.value = color;
    });
    writeGenderBorderDataToMainUi(null);
}

async function deleteCurrentClass() {
    if(appData.classes.length <= 1) return await appAlert("最後のクラスは削除できません。");
    if(await appConfirm(`本当に「${document.getElementById('class-name-input').value}」を削除しますか？\n履歴もすべて消去されます。`,'クラスを削除')) {
        const classes = appData.classes.filter(c => c.id !== appData.currentClassId);
        const next = { classes, currentClassId: classes[0].id };
        if (systemReadFailed) return reportSaveFailure('クラス一覧の読み込みに失敗しました。');
        const key = PREFIX + 'data_' + appData.currentClassId;
        try {
            const entries = { [PREFIX + 'system']: JSON.stringify(next), [key]: null };
            forgetLocalClassReceipts(entries,[appData.currentClassId]);
            writeClassStorageBatch(entries);
        }
        catch (error) { return reportSaveFailure(error); }
        appData = next;
        updateClassSelects();
        loadCurrentClassData();
    }
}

// --- グリッド初期化 ---
function focusBoardSeat(seat) {
    const previous = document.querySelector('#seat-grid .seat[tabindex="0"]');
    if (previous) previous.tabIndex = -1;
    seat.tabIndex = 0;
}

function onBoardSeatKey(event, index) {
    if (document.body.classList.contains('print-mode')) return;
    const key = event.key;
    const dr = (key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0) * (isStudentView ? 1 : -1);
    const dc = (key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0) * (isStudentView ? -1 : 1);
    if (dr || dc) {
        event.preventDefault();
        const row = Math.floor(index / NUM_COLS) + dr;
        const col = index % NUM_COLS + dc;
        if (row >= 0 && row < NUM_ROWS && col >= 0 && col < NUM_COLS) getSeatElement(row * NUM_COLS + col)?.focus();
    } else if (key === 'Enter' || key === ' ') {
        event.preventDefault();
        const assignment = getCurrentAssignmentForDrag();
        if (document.body.classList.contains('editing-inactive-seats')) {
            handleSeatClick(index);
        } else if (!exceptionMode && manualMoveSourceIdx !== null && manualMoveSourceIdx !== index && assignment[index]) {
            requestSeatDrop(manualMoveSourceIdx, index);
        } else if (!exceptionMode && manualMoveSourceIdx === null && assignment[index] && !inactiveSeats.has(index)) {
            startManualMoveSelection(index, true);
        } else handleSeatClick(index);
    } else if ((key === 'ContextMenu' || (key === 'F10' && event.shiftKey)) && !exceptionMode) {
        event.preventDefault();
        openSeatTrackModal(index);
    }
}

function initGrid() {
    cancelSeatTouchGesture();
    const grid = document.getElementById('seat-grid'); grid.innerHTML = '';
    for (let i = 0; i < TOTAL_SEATS; i++) {
        const seat = document.createElement('div');
        seat.className = 'seat'; seat.dataset.index = i; seat.onclick = () => handleSeatClick(i);
        seat.setAttribute('role', 'button');
        seat.setAttribute('aria-label', getSeatLabel(i));
        seat.setAttribute('aria-keyshortcuts', 'Enter Space Shift+F10');
        seat.tabIndex = i === 0 ? 0 : -1;
        seat.addEventListener('focus', () => focusBoardSeat(seat));
        seat.addEventListener('keydown', event => onBoardSeatKey(event, i));
        seat.draggable = true; seat.ondragstart = (e) => dragStart(e, i); seat.ondragover = (e) => dragOver(e);
        seat.ondragleave = (e) => dragLeave(e, i); seat.ondragend = () => dragEnd(); seat.ondrop = (e) => drop(e, i);
        seat.oncontextmenu = (e) => handleSeatContextMenu(e, i);
        seat.addEventListener('touchstart', (e) => handleSeatTrackTouchStart(e, i), { passive: true });
        seat.addEventListener('touchend', handleSeatTrackTouchEnd, { passive: false });
        seat.addEventListener('touchcancel', cancelSeatTouchGesture, { passive: true });
        seat.addEventListener('touchmove', handleSeatTrackTouchMove, { passive: false });

        const label = document.createElement('div'); label.className = 'seat-label'; label.innerText = getSeatLabel(i);
        const content = document.createElement('div'); content.className = 'seat-content'; content.id = `seat-content-${i}`;
        const markers = document.createElement('div');
        markers.className = 'seat-corner-markers';
        const magnet = document.createElement('span');
        magnet.className = 'ng-magnet';
        magnet.hidden = true;
        magnet.setAttribute('role', 'img');
        magnet.setAttribute('aria-label', 'NG隣接禁止あり');
        magnet.title = 'NG隣接禁止あり';
        magnet.textContent = '🧲';
        const pin = document.createElement('span');
        pin.className = 'overall-rule-pin';
        pin.hidden = true;
        pin.setAttribute('role', 'img');
        pin.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.25C8.15 2.25 5 5.2 5 8.85c0 4.72 7 12.9 7 12.9s7-8.18 7-12.9c0-3.65-3.15-6.6-7-6.6Zm0 9.1a2.55 2.55 0 1 1 0-5.1 2.55 2.55 0 0 1 0 5.1Z"/></svg>';
        markers.appendChild(magnet);
        markers.appendChild(pin);
        seat.appendChild(label); seat.appendChild(content); seat.appendChild(markers); grid.appendChild(seat);
    }
}

function toggleView() {
    isStudentView = !isStudentView;
    document.getElementById('classroom').classList.toggle('student-view');
    updateMainViewToggleUi();
    renderAssignments();
    scheduleFitDeskClassName();
}

function normalizePrintSeatGaps(value, cols = NUM_COLS, rows = NUM_ROWS) {
    const normalize = (axis, count) => Array.from({ length: count }, (_, index) => {
        const multiplier = Array.isArray(value?.[axis]) ? value[axis][index] : 1;
        if (multiplier === 1.5 || multiplier === 2 || multiplier === 3) return 3;
        return multiplier === 5 ? 5 : 1;
    });
    return { columns: normalize('columns', cols - 1), rows: normalize('rows', rows - 1) };
}

function getVisiblePrintGaps(bounds = getGridBoundaries()) {
    return {
        columns: printSeatGaps.columns.slice(bounds.currMinC, bounds.currMaxC),
        rows: printSeatGaps.rows.slice(bounds.currMinR, bounds.currMaxR)
    };
}

function cyclePrintGap(axis, index) {
    if ((axis !== 'columns' && axis !== 'rows') || !Number.isInteger(index)
        || index < 0 || index >= printSeatGaps[axis].length) return;
    const current = printSeatGaps[axis][index];
    printSeatGaps[axis][index] = current === 1 ? 3 : current === 3 ? 5 : 1;
    saveCurrentClassData();
    updateGridRowsVisibility();
    autoFitText();
    renderPrintLayout({ axis, index });
}

function buildPrintGridTracks(gaps) {
    return ['minmax(0, 1fr)', ...gaps.flatMap(multiplier => [`${multiplier}mm`, 'minmax(0, 1fr)'])].join(' ');
}

function renderPrintGapControls(bounds) {
    const controls = document.querySelector('#print-root .print-gap-controls');
    if (!controls) return;
    for (const axis of ['columns', 'rows']) {
        const start = axis === 'columns' ? bounds.currMinC : bounds.currMinR;
        const end = axis === 'columns' ? bounds.currMaxC : bounds.currMaxR;
        for (let index = start; index < end; index++) {
            const multiplier = printSeatGaps[axis][index];
            const next = multiplier === 1 ? 3 : multiplier === 3 ? 5 : 1;
            const unit = axis === 'columns' ? '列' : '行';
            const label = `教卓から見て${axis === 'columns' ? '左から' : '手前から'}${index + 1}${unit}目と${index + 2}${unit}目の間隔：${multiplier}倍。押すと${next}倍`;
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'print-gap-button';
            button.dataset.axis = axis;
            button.dataset.index = String(index);
            button.dataset.multiplier = String(multiplier);
            button.title = label;
            button.setAttribute('aria-label', label);
            button.setAttribute('aria-pressed', String(multiplier > 1));
            const halfWidth = multiplier === 1 ? 2 : multiplier === 3 ? 5 : 8;
            button.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 1 L${10 + halfWidth} 19 L${10 - halfWidth} 19 Z" fill="currentColor"/></svg>`;
            button.onclick = () => cyclePrintGap(axis, index);
            controls.appendChild(button);
        }
    }
}

function positionPrintGapControls() {
    const shell = document.querySelector('#print-root .print-page-shell');
    const page = document.querySelector('#print-root .print-page');
    const grid = document.getElementById('print-seat-grid');
    const controls = document.querySelector('#print-root .print-gap-controls');
    if (!shell || !page || !grid || !controls) return;
    const shellRect = shell.getBoundingClientRect();
    const pageRect = page.getBoundingClientRect();
    const gridRect = grid.getBoundingClientRect();
    const bounds = getGridBoundaries();
    const gaps = getVisiblePrintGaps(bounds);
    const studentView = getPrintStudentView();
    const gapPx = 96 / 25.4 * printScreenScale;
    for (const axis of ['columns', 'rows']) {
        const isColumn = axis === 'columns';
        const cellSize = ((isColumn ? gridRect.width : gridRect.height)
            - gaps[axis].reduce((sum, value) => sum + value, 0) * gapPx) / (gaps[axis].length + 1);
        // 隣接する境界の実際の中心間距離に基づき、操作領域の間に6pxを残す。
        const minCenterDistance = gaps[axis].slice(1).reduce((min, gap, index) =>
            Math.min(min, cellSize + (gaps[axis][index] + gap) * gapPx / 2), Infinity);
        const size = Math.min(24, Math.max(1, minCenterDistance - 6));
        let offset = 0;
        controls.querySelectorAll(`[data-axis="${axis}"]`).forEach((button, index) => {
            const gap = gaps[axis][index] * gapPx;
            offset += cellSize + gap / 2;
            const x = isColumn
                ? (studentView ? gridRect.right - offset : gridRect.left + offset)
                : (studentView ? pageRect.right + 14 : pageRect.left - 14);
            const y = isColumn
                ? (studentView ? pageRect.top - 14 : pageRect.bottom + 14)
                : (studentView ? gridRect.top + offset : gridRect.bottom - offset);
            button.style.left = `${x - shellRect.left}px`;
            button.style.top = `${y - shellRect.top}px`;
            button.style.width = `${isColumn ? size : 24}px`;
            button.style.height = `${isColumn ? 24 : size}px`;
            offset += gap / 2;
        });
    }
    controls.style.visibility = 'visible';
}

function updatePrintToolbarInset() {
    const overlay = document.getElementById('print-overlay');
    if (!overlay || overlay.style.display === 'none') {
        document.documentElement.style.removeProperty('--print-toolbar-h');
        return;
    }
    const h = Math.ceil(overlay.getBoundingClientRect().height);
    document.documentElement.style.setProperty('--print-toolbar-h', `${h}px`);
}

function resetPrintScreenScale() {
    const page = document.querySelector('#print-root .print-page');
    const shell = document.querySelector('#print-root .print-page-shell');
    if (page) { page.style.transform = 'none'; page.style.transformOrigin = ''; }
    if (shell) { shell.style.width = ''; shell.style.height = ''; }
    printScreenScale = 1;
}

function updatePrintPreviewChromeLayout() {
    if (!document.body.classList.contains('print-mode')) return;
    const panel = document.getElementById('print-settings-panel');
    const root = document.getElementById('print-root');
    const page = document.querySelector('#print-root .print-page');
    if (!root || !page) return;
    resetPrintScreenScale();
    updatePrintToolbarInset();
    // CSS mm の実測値を基本にしつつ、ブラウザのプレビュー縮小が先行する環境では
    // A4 の通常 CSS px 幅を下限にする。side 判定だけは「自然A4を置けるか」で行う。
    const nominalA4Width = printOrientation === 'portrait' ? (190 * 96 / 25.4) : (277 * 96 / 25.4);
    const naturalWidth = Math.max(page.offsetWidth, nominalA4Width);
    const previewWidthIfSide = window.innerWidth - 340 - 16 - 32 - 28;
    const candidateScale = naturalWidth > 0 ? previewWidthIfSide / naturalWidth : 0;
    const side = Boolean(panel && !panel.hidden && window.matchMedia('(orientation: landscape)').matches && window.innerHeight >= 600 && candidateScale >= 0.78);
    document.body.classList.toggle('print-settings-side', side);
    document.body.classList.toggle('print-settings-docked', !side);
    requestAnimationFrame(() => applyPrintScreenScale());
}

function applyPrintScreenScale() {
    if (!document.body.classList.contains('print-mode')) return;
    const page = document.querySelector('#print-root .print-page');
    const shell = document.querySelector('#print-root .print-page-shell');
    const root = document.getElementById('print-root');
    if (!page || !shell || !root) return;
    resetPrintScreenScale();
    const naturalWidth = page.offsetWidth;
    const naturalHeight = page.offsetHeight;
    const availableWidth = Math.max(1, root.clientWidth - 28);
    const scale = Math.min(1, availableWidth / naturalWidth);
    page.style.transformOrigin = 'top left';
    page.style.transform = `scale(${scale})`;
    shell.style.width = `${naturalWidth * scale}px`;
    shell.style.height = `${naturalHeight * scale}px`;
    printScreenScale = scale;
    positionPrintGapControls();
}

function restorePrintScreenState() {
    restorePrintDocumentTitle();
    document.body.classList.remove('print-sheet-ready');
    if (!document.body.classList.contains('print-mode')) {
        document.getElementById('print-root').replaceChildren();
        return;
    }
    requestAnimationFrame(() => {
        updatePrintToolbarInset();
        updatePrintPreviewChromeLayout();
    });
}

function updatePrintInactiveToggleUi() {
    const btn = document.getElementById('btn-print-inactive-toggle');
    if (!btn) return;
    const isFrame = printInactiveMode === 'frame';
    btn.textContent = isFrame ? '空席 枠' : '空席 隠す';
    btn.setAttribute('aria-label', isFrame ? '空席を枠で表示中。非表示へ切り替えます' : '空席を非表示中。枠表示へ切り替えます');
    btn.classList.toggle('btn-success', isFrame);
    btn.classList.toggle('btn-outline', !isFrame);
}

function getPrintStudentView() {
    return printIsStudentView === null ? isStudentView : printIsStudentView;
}

function updatePrintViewToggleUi() {
    const btn = document.getElementById('btn-print-view-toggle');
    if (!btn) return;
    const isPrintStudentView = getPrintStudentView();
    btn.textContent = isPrintStudentView ? '生徒視点' : '教員視点';
    btn.setAttribute('aria-pressed', isPrintStudentView ? 'true' : 'false');
    btn.setAttribute('aria-label', isPrintStudentView
        ? '現在は生徒視点です。教員視点へ切り替えます'
        : '現在は教員視点です。生徒視点へ切り替えます');
}

function normalizePrintOrientation(value) {
    return value === 'portrait' ? 'portrait' : 'landscape';
}

/**
 * 印刷プレビューとブラウザ印刷の A4 向きを同期する。
 * @page は要素のクラスで切り替えられないため、印刷専用 style の規則だけを更新する。
 */
function applyPrintOrientation() {
    printOrientation = normalizePrintOrientation(printOrientation);
    const isPortrait = printOrientation === 'portrait';
    document.body.classList.toggle('print-orientation-portrait', isPortrait);
    document.body.classList.toggle('print-orientation-landscape', !isPortrait);

    document.querySelectorAll('input[name="print-orientation"]').forEach(input => {
        input.checked = input.value === printOrientation;
    });

    const title = document.getElementById('print-preview-title');
    if (title) title.textContent = '印刷プレビュー';

    const pageStyle = document.getElementById('print-page-orientation-style');
    if (pageStyle) {
        pageStyle.textContent = `@page { size: A4 ${printOrientation}; margin: 10mm; }`;
    }
}

function setPrintOrientation(value) {
    const nextOrientation = normalizePrintOrientation(value);
    if (printOrientation === nextOrientation) {
        applyPrintOrientation();
        return;
    }
    printOrientation = nextOrientation;
    resetPrintScreenScale();
    applyPrintOrientation();
    if (document.body.classList.contains('print-mode')) {
        renderPrintLayout();
    }
}

function togglePrintInactiveDisplay() {
    printInactiveMode = printInactiveMode === 'frame' ? 'hide' : 'frame';
    updatePrintInactiveToggleUi();
    if (document.body.classList.contains('print-mode')) {
        renderPrintLayout();
    }
    saveCurrentClassData();
}

function togglePrintView() {
    if (!document.body.classList.contains('print-mode')) return;
    printIsStudentView = !getPrintStudentView();
    updatePrintViewToggleUi();
    renderPrintLayout();
}

// 印刷だけで名簿を上書きしたり、未反映の変更を無視して旧名簿を出力したりしない。
function getPrintError() {
    if (document.getElementById('import-tsv').value.trim()) {
        return '「名簿」で「名簿の内容を確認」→「名簿を反映して座席表へ」と進んでください。貼り付けをやめるときは「クリア」を押してください。';
    }
    if (document.getElementById('class-name-input').value.trim() !== getCurrentClassName().trim()) {
        return '「名簿管理」でクラス名を保存してから印刷してください。';
    }
    const numbered = isNumberOrderBoard();
    const rules = document.getElementById('overall-rules').value;
    if (numbered ? rosterSnapshotForPrint(false) !== rosterIdentityBaselineForPrint : rosterHasPendingEdits()) {
        return '名簿または全体ルールに未反映の変更があります。「座席表・設定」に切り替えて変更を確認・保存してから印刷してください。';
    }
    const error = getAssignmentIntegrityError();
    if (error) return error;
    if (!numbered && !validateRosterSaveConstraints(currentStudents, rules.trim()).ok) {
        return '「名簿管理」で入力を見直し、「座席表・設定」に切り替えて確認してから印刷してください。';
    }
    // 古い履歴に同じ番号の別人や旧氏名がある場合、印刷側だけで名簿を置き換えない。
    const roster = new Map(currentStudents.map(student => [normalizeRosterId(student.id), student]));
    const fields = ['id', 'name', 'kana', 'attr1', 'attr2', 'gender'];
    for (const seat of previewAssignment || seatAssignment) {
        if (!seat) continue;
        const student = roster.get(normalizeRosterId(seat.id));
        if (fields.some(key => studentFieldValue(seat, key) !== studentFieldValue(student, key))) {
            return '座席表の氏名や属性が現在の名簿と異なります。「名簿管理」で確認し、「座席表・設定」に戻って名簿を反映してから印刷してください。';
        }
    }
    return '';
}

function togglePrintMode() {
    if (!document.body.classList.contains('print-mode')) {
        const error = getPrintError();
        if (error) return appAlert(error);
        clearManualMoveSelection({ render: false, hideMessage: false });
    }
    document.body.classList.toggle('print-mode');
    const isPrintMode = document.body.classList.contains('print-mode');
    document.getElementById('print-overlay').style.display = isPrintMode ? 'block' : 'none';
    if (isPrintMode) {
        printIsStudentView = isStudentView;
        togglePrintSettingsPanel(true);
        applyPrintOrientation();
        updatePrintInactiveToggleUi();
        updatePrintViewToggleUi();
        syncPrintSettingsPanel(readSeatAppearanceSettingsFromMainUi());
        renderPrintLayout();
    } else {
        printIsStudentView = null;
        printRenderGeneration++;
        resetPrintScreenScale();
        document.body.classList.remove('print-settings-side', 'print-settings-docked', 'print-settings-closed', 'print-sheet-ready');
        document.documentElement.style.removeProperty('--print-toolbar-h');
        const printRoot = document.getElementById('print-root');
        if (printRoot) printRoot.innerHTML = '';
    }
    // 印刷開始時は上で print DOM を一度だけ作成済み。通常画面の再描画は終了時だけ行う。
    if (!isPrintMode) {
        renderAssignments();
        document.getElementById('btn-open-print').focus();
    }
}

function getRenderConfig() {
    const appearance = readSeatAppearanceSettingsFromMainUi();
    const gender = appearance.genderBorderData;
    return {
        seatLayoutFields: appearance.seatLayoutFields,
        currentData: previewAssignment || seatAssignment,
        isGbActive: gender.active,
        gbBoy: gender.boy,
        gbGirl: gender.girl,
        gbStyleVal: gender.style,
        gbFill: gender.fill,
        colors: appearance.colors
    };
}

function mixHexWithWhite(color, colorRatio = 0.08) {
    const hex = normalizeColorHex(color, '#FFFFFF');
    const ratio = Math.min(1, Math.max(0, Number(colorRatio) || 0));
    const mixed = [1, 3, 5].map(index => {
        const channel = parseInt(hex.slice(index, index + 2), 16);
        return Math.round(channel * ratio + 255 * (1 - ratio)).toString(16).padStart(2, '0');
    });
    return `#${mixed.join('')}`.toUpperCase();
}

function getGenderBorderStyle(student, cfg, forPrint) {
    if (!cfg.isGbActive || !student || !student.gender) return null;
    const colorNumber = student.gender === '男' ? cfg.gbBoy : student.gender === '女' ? cfg.gbGirl : '';
    const borderColor = colorNumber ? `var(--c${colorNumber})` : '';
    if (!borderColor) return null;

    const style = {};
    if (cfg.gbFill) style.backgroundColor = mixHexWithWhite(cfg.colors?.[`c${colorNumber}`], 0.08);

    if (forPrint) {
        if (cfg.gbStyleVal === 'double') style.border = `3px double ${borderColor}`;
        else if (cfg.gbStyleVal === 'thick') style.border = `2px solid ${borderColor}`;
        else style.border = `1.2px solid ${borderColor}`;
        return style;
    }

    let gbBorderWidth = '2px';
    let gbBorderStyle = 'solid';
    if (cfg.gbStyleVal === 'thick') gbBorderWidth = '4px';
    if (cfg.gbStyleVal === 'double') { gbBorderWidth = '4px'; gbBorderStyle = 'double'; }
    style.border = `${gbBorderWidth} ${gbBorderStyle} ${borderColor}`;
    return style;
}

function buildSeatContentHtml(student, cfg, forPrint = false) {
    return buildFixedSeatContentHtml(student, cfg, forPrint);
}

function renderPrintLayout(focusGap = null) {
    const printRoot = document.getElementById('print-root');
    if (!printRoot) return;
    const generation = ++printRenderGeneration;
    resetPrintScreenScale();
    const cfg = getRenderConfig();
    const bounds = getGridBoundaries();
    const visibleCols = Math.max(1, bounds.currMaxC - bounds.currMinC + 1);
    const visibleRows = Math.max(1, bounds.currMaxR - bounds.currMinR + 1);

    printRoot.classList.toggle('student-view', getPrintStudentView());
    const printDeskHtml = buildDeskTitleInnerHtml();
    printRoot.innerHTML = `
        <div class="print-page-shell">
            <div class="print-page">
                <div class="print-classroom">
                    <div class="print-desk-row">
                        <div class="print-desk print-desk-class"><span class="print-class-name-in-desk" id="print-class-name-in-desk">${printDeskHtml}</span></div>
                    </div>
                    <div id="print-seat-grid" class="print-seat-grid"></div>
                </div>
            </div>
            <div class="print-gap-controls no-print" role="group" aria-label="座席間隔の調整"></div>
        </div>
    `;
    const grid = document.getElementById('print-seat-grid');
    const gaps = getVisiblePrintGaps(bounds);
    grid.style.gridTemplateColumns = buildPrintGridTracks(gaps.columns);
    grid.style.gridTemplateRows = buildPrintGridTracks(gaps.rows);
    renderPrintGapControls(bounds);

    const showInactiveFrames = printInactiveMode === 'frame';

    for (let i = 0; i < TOTAL_SEATS; i++) {
        const isInactive = inactiveSeats.has(i);
        if (isInactive && !showInactiveFrames) continue;
        const row = Math.floor(i / NUM_COLS);
        const col = i % NUM_COLS;
        const isInsideBounds = row >= bounds.currMinR && row <= bounds.currMaxR && col >= bounds.currMinC && col <= bounds.currMaxC;
        if (!isInsideBounds) continue;

        const seatEl = document.createElement('div');
        seatEl.className = 'print-seat';
        seatEl.style.gridColumn = String((col - bounds.currMinC) * 2 + 1);
        seatEl.style.gridRow = String((row - bounds.currMinR) * 2 + 1);

        if (isInactive) {
            seatEl.classList.add('print-seat-inactive');
            grid.appendChild(seatEl);
            continue;
        }

        const student = cfg.currentData[i];
        if (student) {
            const borderStyle = getGenderBorderStyle(student, cfg, true);
            if (borderStyle && borderStyle.border) seatEl.style.border = borderStyle.border;
            if (borderStyle && borderStyle.backgroundColor) seatEl.style.backgroundColor = borderStyle.backgroundColor;
            seatEl.innerHTML = `<div class="print-seat-content">${buildSeatContentHtml(student, cfg, true)}</div>`;
        } else {
            seatEl.innerHTML = `<div class="print-seat-label">${getSeatLabel(i)}</div>`;
        }
        grid.appendChild(seatEl);
    }
    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            if (generation !== printRenderGeneration || !document.body.classList.contains('print-mode')) return;
            fitPrintSheet(grid, visibleRows, visibleCols);
            updatePrintAdvice();
            updatePrintToolbarInset();
            updatePrintPreviewChromeLayout();
            if (focusGap) requestAnimationFrame(() => {
                if (generation !== printRenderGeneration) return;
                printRoot.querySelector(`.print-gap-button[data-axis="${focusGap.axis}"][data-index="${focusGap.index}"]`)?.focus({ preventScroll: true });
            });
        });
    });
}

// 画面の縮小率ではなく、A4実寸でフィットした文字の最小サイズを目安として示す。
function updatePrintAdvice() {
    const notice = document.getElementById('print-advice');
    const sizes = Array.from(document.querySelectorAll('#print-root .seat-fixed-text'), text => parseFloat(text.style.fontSize) * 72 / 96);
    const min = Math.min(...sizes);
    const messages = [];
    if (previewAssignment) messages.push('印刷しても確定履歴には入りません');
    if (!sizes.length) messages.push('表示する項目がないため、座席は枠だけを印刷します');
    else if (min < 8) {
        const suggestion = printOrientation === 'portrait' ? 'A4横にするか、印刷項目を減らしてみてください' : '印刷項目や通路の幅を見直してください';
        messages.push('最小文字 約' + min.toFixed(1) + 'pt。' + suggestion);
    }
    notice.hidden = messages.length === 0;
    notice.textContent = messages.join(' ／ ');
}

function fitPrintSheet(grid, rows, cols) {
    // 直前のresizeが予約した表示縮小を解除し、紙面の実寸で計測する。
    resetPrintScreenScale();
    fitPrintDeskClassName();
    fitPrintGridLayout(grid, rows, cols);
    fitAllPrintSeatsSync();
}

function fitPrintDeskClassName() {
    const wrap = document.querySelector('#print-root .print-desk-class');
    const span = document.getElementById('print-class-name-in-desk');
    if (!wrap || !span) return;
    span.innerHTML = buildDeskTitleInnerHtml();
    const cls = getCurrentClassName() || '';
    const memo = getSelectedHistoryMemoForDesk();
    if (!cls && !memo) {
        span.innerHTML = '';
        span.style.fontSize = '';
        return;
    }
    const maxW = wrap.getBoundingClientRect().width - 6;
    if (maxW <= 0) return;
    const fontFamily = getComputedStyle(span).fontFamily;
    let low = 5;
    let high = 15;
    const fits = px => measureDeskTitleWidth(px, fontFamily) <= maxW;
    if (fits(high)) {
        span.style.fontSize = `${high}px`;
        return;
    }
    for (let i = 0; i < 24; i++) {
        const mid = (low + high) / 2;
        if (fits(mid)) low = mid;
        else high = mid;
    }
    span.style.fontSize = `${Math.max(4, low)}px`;
}

function getLandscapeSeatHeightRatio(rows) {
    return rows >= 7 ? 0.62 : rows >= 6 ? 0.68 : 0.75;
}

function fitPrintGridLayout(grid, rows, cols) {
    if (!grid || rows <= 0 || cols <= 0) return;
    const classroom = grid.closest('.print-classroom');
    const desk = classroom ? classroom.querySelector('.print-desk') : null;
    if (!classroom || !desk) return;

    const gaps = getVisiblePrintGaps();
    const baseGapPx = 96 / 25.4;
    const gapWidth = gaps.columns.reduce((sum, value) => sum + value, 0) * baseGapPx;
    const gapHeight = gaps.rows.reduce((sum, value) => sum + value, 0) * baseGapPx;
    const classroomRect = classroom.getBoundingClientRect();
    const deskRect = desk.getBoundingClientRect();
    const classStyle = window.getComputedStyle(classroom);
    const classroomGap = parseFloat(classStyle.rowGap);
    const deskGap = Number.isFinite(classroomGap) ? classroomGap : baseGapPx;
    const availableW = Math.max(50, classroomRect.width - (parseFloat(classStyle.paddingLeft) || 0) - (parseFloat(classStyle.paddingRight) || 0));
    const availableH = Math.max(50, classroomRect.height - deskRect.height - (parseFloat(classStyle.paddingTop) || 0) - (parseFloat(classStyle.paddingBottom) || 0) - deskGap);

    if (printOrientation === 'portrait') {
        // A4縦は6列を基準に座席を幅:高さ=10:9とし、枠内の上下余白と
        // 読みやすい行間に縦方向の余裕を配分する。幅だけでなく、教卓・余白を
        // 除いた高さも上限にするため、下側が印刷領域からはみ出さない。
        const fixedCols = NUM_COLS;
        const portraitSeatHeightRatio = 0.9;
        const standardCellW = (availableW - (fixedCols - 1) * baseGapPx) / fixedCols;
        const maxCellWByWidth = Math.min(standardCellW, (availableW - gapWidth) / cols);
        const maxCellHByHeight = (availableH - gapHeight) / rows;
        const cellW = Math.max(1, Math.min(maxCellWByWidth, maxCellHByHeight / portraitSeatHeightRatio));
        const cellH = cellW * portraitSeatHeightRatio;
        grid.style.width = `${cols * cellW + gapWidth}px`;
        grid.style.height = `${rows * cellH + gapHeight}px`;
        return;
    }

    // A4横は従来の比率を保ち、教卓の高さを差し引いた領域へ収める。
    const maxCellWByWidth = (availableW - gapWidth) / cols;
    const seatHeightRatio = getLandscapeSeatHeightRatio(rows);
    let low = 1;
    let high = Math.max(1, maxCellWByWidth);
    for (let i = 0; i < 24; i++) {
        const mid = (low + high) / 2;
        const gridH = rows * (mid * seatHeightRatio) + gapHeight;
        if (gridH <= availableH) low = mid;
        else high = mid;
    }

    const cellW = Math.max(1, Math.min(low, maxCellWByWidth));
    const cellH = cellW * seatHeightRatio;
    const gridW = cols * cellW + gapWidth;
    const gridH = rows * cellH + gapHeight;

    grid.style.width = `${gridW}px`;
    grid.style.height = `${gridH}px`;
}

function autoFitPrintText() {
    document.querySelectorAll('.print-seat-content').forEach(el => el.classList.remove('is-fitted'));
    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            fitAllPrintSeatsSync();
        });
    });
}

/** 同期フィット（印刷ボタン押下時など、即座に確定したいケース用） */
function fitAllPrintSeatsSync() {
    const nRef = computePrintGridNameRefPx();
    const rowSizes = sampleRowSizesByKey('#print-root .print-seat-content');
    const sample = document.querySelector('#print-root .print-seat-content');
    const fontFamily = sample ? getComputedStyle(sample).fontFamily : null;
    const lineHeight = printOrientation === 'portrait'
        ? PORTRAIT_PRINT_SEAT_ROW_LINE_HEIGHT
        : SEAT_ROW_LINE_HEIGHT;
    document.querySelectorAll('.print-seat-content').forEach(el => {
        fitFixedSeatRows(el, nRef, rowSizes, fontFamily, 1, lineHeight);
        el.classList.add('is-fitted');
    });
}

// ブラウザの直接印刷も同じ専用紙面を使う。検証・同期フィット完了までは案内だけを印刷。
function preparePrintSheet() {
    const body = document.body;
    body.classList.remove('print-sheet-ready');
    const error = getPrintError();
    if (error) {
        restorePrintDocumentTitle();
        return error;
    }
    body.classList.add('print-preparing');
    try {
        applyPrintOrientation();
        if (!body.classList.contains('print-mode')) renderPrintLayout();
        const bounds = getGridBoundaries();
        fitPrintSheet(document.getElementById('print-seat-grid'),
            bounds.currMaxR - bounds.currMinR + 1, bounds.currMaxC - bounds.currMinC + 1);
        body.classList.add('print-sheet-ready');
        return '';
    } finally {
        body.classList.remove('print-preparing');
    }
}

function executePrint() {
    const error = preparePrintSheet();
    if (error) return appAlert(error);
    preparePrintDocumentTitle();
    try {
        window.print();
    } catch (error) {
        restorePrintScreenState();
        throw error;
    }
}

function updateGridRowsVisibility() {
    const grid = document.getElementById('seat-grid');
    const bounds = getGridBoundaries();
    const visibleCols = Math.max(1, bounds.currMaxC - bounds.currMinC + 1);
    const visibleRows = Math.max(1, bounds.currMaxR - bounds.currMinR + 1);

    const gaps = getVisiblePrintGaps(bounds);
    const tracks = values => ['minmax(0, 1fr)', ...values.flatMap(n => [`${n * 4}px`, 'minmax(0, 1fr)'])].join(' ');
    grid.style.gap = '0';
    grid.style.gridTemplateColumns = tracks(gaps.columns);
    grid.style.gridTemplateRows = tracks(gaps.rows);
    // 全体表示でも、拡大ブラウザや低いウィンドウでは行を潰さずスクロールに切り替える。
    grid.style.setProperty('--visible-rows', visibleRows);
    grid.style.setProperty('--row-gaps', gaps.rows.reduce((sum, n) => sum + n * 4, 0) + 'px');
    for (let i = 0; i < TOTAL_SEATS; i++) {
        const seatEl = getSeatElement(i);
        const row = Math.floor(i / NUM_COLS);
        const col = i % NUM_COLS;
        const isInsideBounds = row >= bounds.currMinR && row <= bounds.currMaxR && col >= bounds.currMinC && col <= bounds.currMaxC;

        if (!isInsideBounds) {
            seatEl.style.display = 'none';
            continue;
        }

        seatEl.style.display = 'flex';
        seatEl.style.gridColumn = String((col - bounds.currMinC) * 2 + 1);
        seatEl.style.gridRow = String((row - bounds.currMinR) * 2 + 1);
    }
}

// --- UI連携関連 ---
function toggleGenderBorder() {
    const data = readGenderBorderDataFromMainUi();
    data.active = !data.active;
    writeGenderBorderDataToMainUi(data);
    syncPrintSettingsPanel(readSeatAppearanceSettingsFromMainUi());
    saveAndRender();
}

function toggleGenderFill() {
    const data = readGenderBorderDataFromMainUi();
    if (!data.active) return;
    data.fill = !data.fill;
    writeGenderBorderDataToMainUi(data);
    syncPrintSettingsPanel(readSeatAppearanceSettingsFromMainUi());
    saveAndRender();
}

function saveAndRender() {
    writeSeatAppearanceSettingsToMainUi(readSeatAppearanceSettingsFromMainUi());
    saveCurrentClassData();
    syncPrintSettingsPanel(readSeatAppearanceSettingsFromMainUi());
    if (currentStudents.length > 0) renderAssignments();
}

function getColorInput(index) {
    return document.getElementById(`color-${index}`);
}

function getColorPalettePanel() {
    return document.getElementById('color-palette-panel');
}

function refreshColorPaletteSwatches() {
    for (let i = 1; i <= 6; i++) {
        const swatch = document.getElementById(`color-swatch-${i}`);
        const input = getColorInput(i);
        if (!swatch || !input) continue;
        applyColorControlSurface(swatch, input.value);
        swatch.title = `${i}: ${input.value.toUpperCase()}`;
        swatch.setAttribute('aria-label', `色${i}のパレットを開く（現在 ${input.value.toUpperCase()}）`);
    }
}

function closeColorPalette(returnFocus = false) {
    const panel = getColorPalettePanel();
    if (!panel) return;
    if (panel.popover) panel.hidePopover();
    panel.style.display = 'none';
    panel.innerHTML = '';
    panel.style.width = '';
    panel.style.left = '';
    panel.style.top = '';
    activeColorPaletteTarget = 0;
    mainColorPaletteRestoreTarget?.setAttribute('aria-expanded', 'false');
    if (returnFocus) mainColorPaletteRestoreTarget?.focus();
    mainColorPaletteRestoreTarget = null;
}

function applyColorToIndex(index, colorHex) {
    const input = getColorInput(index);
    if (!input) return;
    input.value = colorHex;
    updateColors();
    closeColorPalette();
}

function openColorPalette(index) {
    const panel = getColorPalettePanel();
    const anchor = document.getElementById(`color-swatch-${index}`);
    if (!panel || !anchor) return;
    if (activeColorPaletteTarget === index && panel.style.display === 'block') {
        closeColorPalette();
        return;
    }
    activeColorPaletteTarget = index;
    mainColorPaletteRestoreTarget = anchor;
    panel.setAttribute('role', 'dialog');
    panel.classList.remove('editing-color');
    panel.setAttribute('aria-label', `色${index}を選択`);
    panel.innerHTML = `<div class="main-color-palette-grid">${COLOR_PALETTE_PRESET.map(color => `<button type="button" class="color-palette-chip" data-color="${color}" style="background:${color}" aria-label="${color.toUpperCase()}"></button>`).join('')}</div><div class="main-color-palette-footer"><output>${getColorInput(index)?.value.toUpperCase() || ''}</output><button type="button" class="btn btn-outline color-palette-other">その他</button></div>`;
    panel.style.display = 'block';
    positionColorPalette(panel, anchor);
    anchor.setAttribute('aria-expanded', 'true');
    panel.querySelectorAll('.color-palette-chip').forEach(btn => {
        btn.addEventListener('click', () => applyColorToIndex(index, btn.dataset.color));
    });
    panel.querySelector('.color-palette-other')?.addEventListener('click', () => editPaletteColor(panel, anchor, index, color => applyColorToIndex(index, color)));
    panel.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); closeColorPalette(true); } }, { once: true });
    const selected = [...panel.querySelectorAll('.color-palette-chip')].find(button => button.dataset.color.toUpperCase() === getColorInput(index)?.value.toUpperCase());
    (selected || panel.querySelector('.color-palette-chip'))?.focus();
}

function positionColorPalette(panel, anchor) {
    if (!panel || !anchor) return;
    const margin = 8;
    const gap = 8;
    const anchorRect = anchor.getBoundingClientRect();
    // The scrollable settings card can clip a viewport-sized fixed popup on iPad.
    // Fit the six swatches' row and escape the scrolling ancestors when supported.
    const row = REDESIGN_GRID ? anchor.parentElement.getBoundingClientRect() : null;
    if (row && panel.showPopover && !panel.matches(':popover-open')) {
        panel.popover = 'manual';
        panel.showPopover();
    }
    const width = Math.min(360, window.innerWidth - margin * 2, row?.width ?? Infinity);
    const right = Math.min(window.innerWidth - margin, row?.right ?? Infinity);
    const left = Math.max(margin, Math.min(anchorRect.left, right - width));
    panel.style.width = width + 'px';
    panel.style.left = left + 'px';
    panel.style.top = margin + 'px';
    const height = panel.getBoundingClientRect().height;
    const below = anchorRect.bottom + gap;
    const above = anchorRect.top - height - gap;
    const limit = window.innerHeight - height - margin;
    panel.style.top = Math.max(margin, below <= limit ? below : Math.min(above, limit)) + 'px';
}

function createColorHoneycomb(current, select) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 262 276');
    svg.setAttribute('role', 'group');
    svg.setAttribute('aria-label', '色とグレーの濃淡');
    const cells = [];
    function add(x, y, rgb) {
        const color = '#' + rgb.map(n => Math.round(n).toString(16).padStart(2, '0')).join('');
        const cell = document.createElementNS(ns, 'path');
        cell.setAttribute('d', 'M0 -10.9 L9.45 -5.45 V5.45 L0 10.9 L-9.45 5.45 V-5.45 Z');
        cell.setAttribute('transform', `translate(${x} ${y})`);
        cell.setAttribute('fill', color);
        cell.setAttribute('role', 'button');
        cell.setAttribute('aria-label', color.toUpperCase());
        cell.setAttribute('tabindex', '-1');
        cell.onclick = () => select(color);
        svg.append(cell);
        cells.push({cell, x, y, color});
    }
    // Axial hex coordinates. Hue follows the angle, with white at the center
    // and two darker rings beyond the saturated colors.
    for (let r = -6; r <= 6; r++) {
        for (let q = Math.max(-6, -6-r); q <= Math.min(6, 6-r); q++) {
            const x = q + r/2, y = r*Math.sqrt(3)/2;
            const ring = Math.max(Math.abs(q), Math.abs(r), Math.abs(q+r));
            const hue = (300 + Math.atan2(y,x)*180/Math.PI)/60;
            const value = [1,1,1,1,1,0.76,0.49][ring];
            const rgb = [5,3,1].map(offset => {
                const k = (hue + offset) % 6;
                return 255 * value * (1 - Math.min(1,ring/4) * Math.max(0,Math.min(k,4-k,1)));
            });
            add(131 + x*20, 116 + y*20, rgb);
        }
    }
    for (let i = 0; i < 15; i++) add(61+i*10, 246+(i%2)*17.32, Array(3).fill(255*(14-i)/14));
    svg.onkeydown = event => {
        const here = cells.find(c => c.cell === event.target);
        if (!here) return;
        const direction = {ArrowLeft:[-1,0], ArrowRight:[1,0], ArrowUp:[0,-1], ArrowDown:[0,1]}[event.key];
        if (direction) {
            event.preventDefault();
            const [dx,dy] = direction;
            const distance = c => Math.hypot(c.x-here.x-20*dx,c.y-here.y-20*dy);
            const next = cells.filter(c => (c.x-here.x)*dx + (c.y-here.y)*dy > 1)
                .sort((a,b) => distance(a)-distance(b))[0];
            if (next) next.cell.focus();
        } else if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.stopPropagation();
            select(here.color);
        }
    };
    function mark(color) {
        const active = cells.find(c => c.color === color);
        for (const c of cells) {
            c.cell.setAttribute('aria-pressed', String(c === active));
            c.cell.setAttribute('tabindex', c === (active || cells[63]) ? '0' : '-1');
        }
    }
    mark(current);
    return {svg, mark};
}

function editPaletteColor(panel, anchor, index, apply) {
    if (!REDESIGN_GRID) {
        if (panel.id === 'ps-color-palette') closePrintColorPalette();
        openNativeColorPicker(index);
        return;
    }
    const editor = document.createElement('div');
    editor.className = 'custom-color-editor';
    editor.innerHTML = `<div><input type="color" aria-label="端末の色選択"><strong></strong></div>
        ${['赤','緑','青'].map(label => `<label>${label}<input type="range" min="0" max="255"><output></output></label>`).join('')}
        <div><button type="button" class="btn btn-outline">戻る</button><button type="button" class="btn btn-primary">適用</button></div>`;
    const preview = editor.querySelector('input[type=color]');
    const sliders = [...editor.querySelectorAll('input[type=range]')];
    const [back, confirm] = editor.querySelectorAll('button');
    preview.value = getColorInput(index).value;
    const palette = createColorHoneycomb(preview.value, color => {
        preview.value = color;
        renderColor();
    });
    editor.prepend(palette.svg);
    function renderColor() {
        palette.mark(preview.value);
        editor.querySelector('strong').textContent = preview.value.toUpperCase();
        sliders.forEach((slider, i) => {
            slider.value = parseInt(preview.value.slice(1+i*2,3+i*2),16);
            slider.nextElementSibling.value = slider.value;
        });
    }
    renderColor();
    preview.oninput = renderColor;
    sliders.forEach(slider => slider.oninput = () => {
        preview.value = '#' + sliders.map(s => Number(s.value).toString(16).padStart(2,'0')).join('');
        renderColor();
    });
    panel.classList.add('editing-color');
    panel.append(editor);
    positionColorPalette(panel, anchor);
    palette.svg.querySelector('[tabindex="0"]').focus({preventScroll:true});
    back.onclick = event => {
        event.stopPropagation();
        editor.remove();
        panel.classList.remove('editing-color');
        positionColorPalette(panel, anchor);
        panel.querySelector('.color-palette-other').focus({preventScroll:true});
    };
    confirm.onclick = () => apply(preview.value);
}

function openNativeColorPicker(index) {
    const input = getColorInput(index);
    if (!input) return;
    closeColorPalette();
    if (typeof input.showPicker === 'function') input.showPicker();
    else input.click();
}

function initColorPaletteUI() {
    refreshColorPaletteSwatches();
    document.addEventListener('click', (e) => {
        const panel = getColorPalettePanel();
        if (!panel || panel.style.display === 'none') return;
        const target = e.target;
        if (!(target instanceof Element)) return;
        if (target.closest('.main-color-token') || target.closest('.main-color-palette')) return;
        closeColorPalette();
    });
    window.addEventListener('resize', () => closeColorPalette());
}

function updateColors() {
    writeSeatAppearanceSettingsToMainUi(readSeatAppearanceSettingsFromMainUi());
    syncPrintSettingsPanel(readSeatAppearanceSettingsFromMainUi());
    saveAndRender();
}

function createPrintColorControls() {
    return `<section id="ps-color-controls" class="print-color-controls" aria-labelledby="ps-color-heading"><h3 id="ps-color-heading">色設定</h3><div class="print-color-token-list" role="group" aria-label="色1から色6">${[1,2,3,4,5,6].map(i => `<button type="button" id="ps-color-swatch-${i}" class="ps-color-token" data-color-index="${i}" aria-label="色${i}のパレットを開く" aria-expanded="false"><span class="print-color-token-number">${i}</span></button>`).join('')}</div><div id="ps-color-palette" class="print-color-palette" hidden></div></section>`;
}

function createPrintLayoutTable(metas) {
    return `<div class="print-layout-table-wrap"><table class="print-layout-table"><colgroup><col class="ps-col-item"><col class="ps-col-print"><col class="ps-col-color"><col class="ps-col-font"></colgroup><thead><tr><th>項目</th><th>印刷</th><th>色</th><th>フォント</th></tr></thead><tbody>${metas.map(meta => `<tr class="ps-layout-row" data-layout-key="${meta.key}"><th scope="row" title="${meta.label}" aria-label="${meta.label}">${REDESIGN_GRID ? meta.label : meta.shortLabel || meta.label}</th><td><label class="ps-checkbox-target"><input type="checkbox" id="ps-print-${meta.key}" data-layout-key="${meta.key}" data-layout-property="print" aria-label="${meta.label}を印刷"></label></td><td><label class="ps-color-field"><select id="ps-color-${meta.key}" data-layout-key="${meta.key}" data-layout-property="colorNum" aria-label="${meta.label}の色番号">${[1,2,3,4,5,6].map(n => `<option value="${n}">${n}</option>`).join('')}</select></label></td><td><select id="ps-font-${meta.key}" class="ps-font-select" data-layout-key="${meta.key}" data-layout-property="fontKey" aria-label="${meta.label}のフォント">${SEAT_LAYOUT_FONT_KEYS.map(fontKey => `<option value="${fontKey}">${SEAT_LAYOUT_FONT_LABELS[fontKey]}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table></div>`;
}

function initPrintSettingsPanel() {
    const layout = document.getElementById('ps-panel-layout');
    const colors = document.getElementById('ps-panel-colors');
    const gender = document.getElementById('ps-panel-gender');
    if (!layout || !colors || !gender || layout.dataset.inited === '1') return;
    layout.dataset.inited = '1';
    const fixedGroups = [
        ['id', 'kana', 'name'],
        ['attr1', 'attr2']
    ].map(keys => keys.map(key => SEAT_LAYOUT_FIXED_META.find(meta => meta.key === key)).filter(Boolean));
    layout.innerHTML = `<div class="print-layout-groups">${fixedGroups.map(metas => `<div class="print-layout-group">${createPrintLayoutTable(metas)}</div>`).join('')}</div>`;
    colors.innerHTML = createPrintColorControls();
    gender.innerHTML = `<div class="print-gender-settings"><div class="print-gender-active"><span>${REDESIGN_GRID ? '性別で色分け' : '色分け'}</span><button id="ps-gb-active" aria-label="性別で色分け" class="btn btn-outline print-gender-toggle" type="button" aria-pressed="false">OFF</button><span>塗り</span><button id="ps-gb-fill" aria-label="性別で塗り分け" class="btn btn-outline print-gender-toggle" type="button" aria-pressed="false" disabled>OFF</button></div><div class="print-gender-controls"><label class="print-gender-field"><span>男</span><span class="print-gender-select"><select id="ps-gb-boy" data-gender-property="boy" aria-label="男子の枠線色">${[1,2,3,4,5,6].map(n => `<option value="${n}">${n}</option>`).join('')}</select></span></label><label class="print-gender-field"><span>女</span><span class="print-gender-select"><select id="ps-gb-girl" data-gender-property="girl" aria-label="女子の枠線色">${[1,2,3,4,5,6].map(n => `<option value="${n}">${n}</option>`).join('')}</select></span></label><label class="print-gender-field print-gender-style"><span>線</span><select id="ps-gb-style" data-gender-property="style" aria-label="色分けの線種"><option value="solid">通常</option><option value="thick">太線</option><option value="double">二重線</option></select></label></div></div>`;
    layout.querySelectorAll('[data-layout-property]').forEach(control => control.addEventListener('change', () => {
        const value = control.dataset.layoutProperty === 'print' ? control.checked : control.value;
        setPrintLayoutField(control.dataset.layoutKey, control.dataset.layoutProperty, value);
    }));
    gender.querySelectorAll('[data-gender-property]').forEach(control => control.addEventListener('change', () => {
        setPrintGenderBorder(control.dataset.genderProperty, control.value);
    }));
    gender.querySelector('#ps-gb-active')?.addEventListener('click', () => {
        const active = readSeatAppearanceSettingsFromMainUi().genderBorderData.active;
        setPrintGenderBorder('active', !active);
    });
    gender.querySelector('#ps-gb-fill')?.addEventListener('click', () => {
        const gb = readSeatAppearanceSettingsFromMainUi().genderBorderData;
        if (gb.active) setPrintGenderBorder('fill', !gb.fill);
    });
    const colorControls = document.getElementById('ps-color-controls');
    colorControls?.addEventListener('click', event => {
        if (!(event.target instanceof Element)) return;
        const button = event.target.closest('.ps-color-token');
        if (!button) return;
        event.stopPropagation();
        openPrintColorPalette(Number(button.dataset.colorIndex), button);
    });
    document.addEventListener('click', event => {
        const palette = document.querySelector('.print-color-palette:not([hidden])');
        if (!palette || !(event.target instanceof Element)) return;
        if (!event.target.closest('.print-color-palette, .ps-color-token')) closePrintColorPalette();
    });
    window.addEventListener('resize', () => closePrintColorPalette());
    syncPrintSettingsPanel(readSeatAppearanceSettingsFromMainUi());
}

function getColorControlForegroundColor(color) {
    const hex = normalizeColorHex(color, '#FFFFFF');
    const toLinear = channel => {
        const normalized = parseInt(channel, 16) / 255;
        return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    };
    const luminance = 0.2126 * toLinear(hex.slice(1, 3)) + 0.7152 * toLinear(hex.slice(3, 5)) + 0.0722 * toLinear(hex.slice(5, 7));
    // Keep numbers legible on mid-tone swatches as well as on pale ones.
    if (REDESIGN_GRID) return luminance > 0.179 ? '#000000' : '#FFFFFF';
    return luminance > 0.42 ? '#1F2937' : '#FFFFFF';
}

function applyColorControlSurface(control, color) {
    if (!control) return;
    control.style.setProperty('--ps-control-color', color);
    control.style.setProperty('--ps-control-foreground', getColorControlForegroundColor(color));
}

function syncPrintSettingsPanel(value = readSeatAppearanceSettingsFromMainUi()) {
    const settings = normalizeSeatAppearanceSettings(value);
    settings.seatLayoutFields.forEach(field => {
        if (REDESIGN_GRID) applyColorControlSurface(document.getElementById('sl-color-' + field.key), settings.colors['c' + field.colorNum]);
        const printInput = document.getElementById(`ps-print-${field.key}`);
        const colorInput = document.getElementById(`ps-color-${field.key}`);
        if (printInput) printInput.checked = field.print;
        if (colorInput) {
            colorInput.value = String(field.colorNum);
            applyColorControlSurface(colorInput, settings.colors[`c${field.colorNum}`]);
        }
        const fontInput = document.getElementById(`ps-font-${field.key}`);
        if (fontInput) fontInput.value = field.fontKey;
    });
    for (let i = 1; i <= 6; i++) {
        const color = settings.colors[`c${i}`];
        const token = document.getElementById(`ps-color-swatch-${i}`);
        if (token) {
            applyColorControlSurface(token, color);
            token.title = color;
            token.setAttribute('aria-label', `色${i}のパレットを開く（現在 ${color.toUpperCase()}）`);
        }
    }
    const gb = settings.genderBorderData;
    const active = document.getElementById('ps-gb-active');
    const boy = document.getElementById('ps-gb-boy');
    const girl = document.getElementById('ps-gb-girl');
    const style = document.getElementById('ps-gb-style');
    const fill = document.getElementById('ps-gb-fill');
    updateGenderBorderToggleButton(active, gb.active);
    if (boy) {
        boy.value = gb.boy;
        applyColorControlSurface(boy, settings.colors[`c${gb.boy}`]);
    }
    if (girl) {
        girl.value = gb.girl;
        applyColorControlSurface(girl, settings.colors[`c${gb.girl}`]);
    }
    if (style) style.value = gb.style;
    updateGenderBorderToggleButton(fill, gb.fill);
    if (fill) {
        fill.disabled = !gb.active;
        fill.setAttribute('aria-disabled', String(!gb.active));
    }
}

function refreshPrintColorControls() {
    if (!document.getElementById('print-settings-panel')) return;
    syncPrintSettingsPanel(readSeatAppearanceSettingsFromMainUi());
}

function setPrintLayoutField(key, property, rawValue) {
    commitPrintSettingsMutation(settings => {
        const field = settings.seatLayoutFields.find(item => item.key === key);
        if (field) field[property] = rawValue;
    });
}

function setPrintGenderBorder(property, rawValue) {
    if (property === 'fill' && !readSeatAppearanceSettingsFromMainUi().genderBorderData.active) return;
    commitPrintSettingsMutation(settings => { settings.genderBorderData[property] = rawValue; });
}

function togglePrintSettingsPanel(forceOpen) {
    const panel = document.getElementById('print-settings-panel');
    const toggle = document.getElementById('btn-print-settings-toggle');
    if (!panel || !toggle) return;
    const open = typeof forceOpen === 'boolean' ? forceOpen : panel.hidden;
    const focusWasInside = panel.contains(document.activeElement);
    panel.hidden = !open;
    printPanelOpen = open;
    document.body.classList.toggle('print-settings-closed', !open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-pressed', String(open));
    toggle.classList.toggle('btn-success', open);
    toggle.classList.toggle('btn-outline', !open);
    if (!open && focusWasInside) toggle.focus();
    if (open && !focusWasInside) document.getElementById('ps-print-id')?.focus();
    updatePrintPreviewChromeLayout();
}

function openPrintColorPalette(index, anchor) {
    const palette = document.getElementById('ps-color-palette');
    if (!palette) return;
    if (!palette.hidden && palette.dataset.index === String(index)) { closePrintColorPalette(); return; }
    printPaletteRestoreTarget = anchor;
    palette.dataset.index = String(index);
    palette.setAttribute('role', 'dialog');
    palette.classList.remove('editing-color');
    palette.setAttribute('aria-label', `色${index}を選択`);
    palette.innerHTML = `<div class="print-color-palette-grid">${COLOR_PALETTE_PRESET.map(color => `<button type="button" class="color-palette-chip" data-color="${color}" style="background:${color}" aria-label="${color.toUpperCase()}"></button>`).join('')}</div><div class="print-color-palette-footer"><output>${getColorInput(index)?.value.toUpperCase() || ''}</output><button type="button" class="btn btn-outline color-palette-other" data-color-index="${index}">その他</button></div>`;
    palette.hidden = false;
    positionColorPalette(palette, anchor);
    anchor?.setAttribute('aria-expanded', 'true');
    palette.querySelectorAll('.color-palette-chip').forEach(button => button.addEventListener('click', () => {
        const color = button.dataset.color;
        commitPrintSettingsMutation(settings => { settings.colors[`c${index}`] = color; });
        closePrintColorPalette();
    }));
    palette.querySelector('.color-palette-other')?.addEventListener('click', () => {
        editPaletteColor(palette, anchor, index, color => {
            commitPrintSettingsMutation(settings => { settings.colors[`c${index}`] = color; });
            closePrintColorPalette();
        });
    });
    palette.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); closePrintColorPalette(true); } }, { once: true });
    const selected = [...palette.querySelectorAll('.color-palette-chip')].find(button => button.dataset.color.toUpperCase() === getColorInput(index)?.value.toUpperCase());
    (selected || palette.querySelector('.color-palette-chip'))?.focus();
}

function closePrintColorPalette(returnFocus = false) {
    document.querySelectorAll('.print-color-palette:not([hidden])').forEach(palette => {
        if (palette.popover) palette.hidePopover();
        palette.hidden = true;
        palette.innerHTML = '';
        palette.style.width = '';
        palette.style.left = '';
        palette.style.top = '';
        delete palette.dataset.index;
    });
    printPaletteRestoreTarget?.setAttribute('aria-expanded', 'false');
    if (returnFocus) printPaletteRestoreTarget?.focus();
    printPaletteRestoreTarget = null;
}

async function resetPlacement() {
    if (!(await appConfirm('現在の配置を空にします。未確定の配置がある場合は破棄されます。よろしいですか？','配置をクリア'))) return;
    clearManualMoveSelection({ render: false, hideMessage: false });
    if (previewAssignment) {
        previewAssignment = null;
        pendingHistoryMemoOnCommit = null;
        clearPendingHistoryShuffleMeta();
        if (previewInactiveSeatsBackup) {
            inactiveSeats = previewInactiveSeatsBackup;
            previewInactiveSeatsBackup = null;
            updateCounters();
        }
        setActionButtons(false, false);
    }
    clearManualSwapUndoStack();
    seatAssignment = new Array(TOTAL_SEATS).fill(null);
    committedNumberOrder = false;
    renderAssignments(); showAlert("配置をクリアしました。（空席設定は保持されています）", "info");
}

// --- 名簿管理 ---
function addRowToTable(data = {id:'', name:'', kana:'', gender:'', attr1:'', attr2:'', flags:''}, options = {}) {
    const { recordUndo = true } = options;
    if (recordUndo) pushRosterUndoSnapshot('行追加');
    const tbody = document.querySelector('#students-table tbody'); const tr = document.createElement('tr');
    const editableCells = {};
    ['id', 'name', 'kana', 'gender', 'attr1', 'attr2', 'flags'].forEach(k => {
        const td = document.createElement('td');
        td.contentEditable = "true";
        td.innerText = data[k] || '';
        if (k === 'flags') {
            td.classList.add('roster-flags-cell');
            td.addEventListener('input', () => validateFlagsCell(td));
            td.addEventListener('blur', () => validateFlagsCell(td));
        }
        editableCells[k] = td;
        tr.appendChild(td);
    });
    const opTd = document.createElement('td');
    opTd.className = 'col-actions';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-icon-trash';
    btn.setAttribute('aria-label', 'この行を削除');
    btn.title = '削除';
    btn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>';
    btn.disabled = !rosterDeleteMode;
    btn.onclick = REDESIGN_GRID ? () => SekiRoster.confirmRemove(tr, btn) : () => deleteRosterTableRow(tr);
    opTd.appendChild(btn);
    if (REDESIGN_GRID && rosterDeleteMode) tr.insertBefore(opTd, editableCells.kana);
    else tr.appendChild(opTd);
    tbody.appendChild(tr);
    if (REDESIGN_GRID) SekiRoster.labelRow(tr);
    validateFlagsCell(editableCells.flags);
}

function validateFlagsCell(td) {
    if (!td) return true;
    const raw = td.innerText || '';
    const normalizedFlags = raw.replace(/ /g, '').trim();
    if (!normalizedFlags) {
        td.classList.remove('input-error');
        td.removeAttribute('title');
        return true;
    }
    const parsed = parsePersonalRuleConstraints(normalizedFlags);
    if (parsed.errors.length > 0) {
        td.classList.add('input-error');
        td.title = parsed.errors.join(' / ');
        return false;
    }
    td.classList.remove('input-error');
    td.removeAttribute('title');
    return true;
}

function parseRosterTsvRows(text) {
    return text.split('\n').map(line => {
        const columns = line.split('\t').map(x => x.trim());
        return {
            id: columns[0], name: columns[1], kana: columns[2],
            gender: normalizeGender(columns[3]),
            attr1: columns[4], attr2: columns[5], flags: columns[6]
        };
    });
}

function applyParsedRosterRows(rows, mode) {
    const tbody = document.querySelector('#students-table tbody');
    if (!tbody) return;
    pushRosterUndoSnapshot(mode === 'replace' ? 'TSV置換' : 'TSV追記');
    if (mode === 'replace') tbody.innerHTML = '';
    rows.forEach(row => addRowToTable(row, { recordUndo: false }));
    const ta = document.getElementById('import-tsv');
    if (ta) ta.value = '';
    updateRosterStatus();
    document.getElementById('btn-roster-apply').focus();
}

function applyTSVToTable(previewText) {
    const ta = document.getElementById('import-tsv');
    const text = previewText ?? (ta ? ta.value.trim() : '');
    if (!text) { ta?.focus(); return; }
    const rows = parseRosterTsvRows(text);
    const tbody = document.querySelector('#students-table tbody');
    const hasExistingRows = !!(tbody && tbody.querySelector('tr'));
    if (!hasExistingRows) {
        applyParsedRosterRows(rows, 'replace');
        return;
    }
    showRosterImportModeConfirm(
        () => applyParsedRosterRows(rows, 'append'),
        () => applyParsedRosterRows(rows, 'replace'),
        () => {}
    );
}

/** 名簿テーブル tbody から生徒配列を組み立てる */
function buildTempStudentsFromRosterTable() {
    const tempStudents = [];
    document.querySelectorAll('#students-table tbody tr').forEach(tr => {
        const tds = tr.querySelectorAll('td[contenteditable="true"]');
        const normalizedGender = normalizeGender(tds[3].innerText);
        if (tds[0].innerText || tds[1].innerText) {
            tempStudents.push({
                id: tds[0].innerText.trim(), name: tds[1].innerText.trim(), kana: tds[2].innerText.trim(),
                gender: normalizedGender, attr1: tds[4].innerText.trim(), attr2: tds[5].innerText.trim(), flags: tds[6].innerText.replace(/ /g, '')
            });
        }
    });
    return tempStudents;
}

/**
 * 名簿テーブル・全体ルールを検証し、問題なければ currentStudents と appStorage に反映。
 * ハードNG時は確認モーダル（OKのみ）。ソフト警告時は確認モーダル（done 必須）。
 * @param {(ok: boolean) => void} [done] 非同期完了時（タブ切替の続行など）
 * @returns {boolean} done 未指定時のみ。警告待ちのときは false。
 */
function commitRosterFromTableToStoredState(done) {
    const tempStudents = buildTempStudentsFromRosterTable();
    const rulesText = document.getElementById('overall-rules')?.value || '';
    const v = validateRosterSaveConstraints(tempStudents, rulesText);
    if (!v.ok) {
        showRosterHardValidationModal(v.html, () => { focusRosterError(v); if (done) done(false); });
        return false;
    }
    const soft = checkSoftConstraintsWarning(tempStudents, rulesText);
    if (soft.warnings.length === 0) {
        const saved = finishRosterCommitFromTable(tempStudents);
        if (done) done(saved);
        return saved;
    }
    const onProceed = () => {
        const saved = finishRosterCommitFromTable(tempStudents);
        if (done) done(saved);
    };
    const onCancel = () => { if (done) done(false); };
    if (done) {
        showSoftValidationConfirm(soft.warnings, onProceed, onCancel);
        return false;
    }
    showSoftValidationConfirm(soft.warnings, onProceed, onCancel);
    return false;
}

// --- 座席クリック・例外選択 ---
// 生徒を移動する操作と、使わない席の設定は排他的にする。
function toggleInactiveSeatEdit() {
    if (isCalculating || exceptionMode || document.body.classList.contains('print-mode')) return;
    if (document.body.classList.contains('editing-inactive-seats')) {
        clearManualMoveSelection();
        return;
    }
    clearManualMoveSelection({ render: false });
    document.body.classList.add('editing-inactive-seats');
    document.getElementById('btn-edit-inactive').setAttribute('aria-pressed', 'true');
    manualMoveEscListener = event => {
        if (event.key === 'Escape' && !document.querySelector('dialog[open]')) clearManualMoveSelection();
    };
    document.addEventListener('keydown', manualMoveEscListener);
    renderAssignments();
    showAlert('生徒のいない席を押すと、有効・無効が切り替わります。「空席設定」をもう一度押すと終了します。', 'info');
}

function handleSeatClick(index) {
    if (Date.now() < suppressSeatClickUntil) return;
    if (document.body.classList.contains('print-mode')) return;
    if (exceptionMode) {
        if (inactiveSeats.has(index)) return;
        const seatEl = getSeatElement(index);
        if (currentExceptions.has(index)) {
            currentExceptions.delete(index);
            seatEl.className = `seat ${getDefaultSeatGender(index) === '男' ? 'gender-boy' : 'gender-girl'}`;
            // 解除後は元の保護状態を復元
            if (protectedExceptionSeats.has(index)) seatEl.classList.add('protected-exception');
        } else {
            if (getDefaultSeatGender(index) !== targetExceptionGender) {
                // 座席固定で保護されている席は反転禁止
                if (protectedExceptionSeats.has(index)) {
                    flashProtectedSeat(seatEl);
                    return;
                }
                currentExceptions.add(index);
                seatEl.className = `seat ${targetExceptionGender === '男' ? 'gender-boy' : 'gender-girl'}`;
            }
        }
        updateExceptionMessage(); return;
    }

    if (isCalculating || !Number.isInteger(index) || index < 0 || index >= TOTAL_SEATS) return;
    const currentAssignment = getCurrentAssignmentForDrag();
    const editing = document.body.classList.contains('editing-inactive-seats');
    const selectedSource = manualMoveSourceIdx;
    if (selectedSource !== null) {
        const selectedStudent = currentAssignment[selectedSource];
        if (!selectedStudent || inactiveSeats.has(selectedSource)) {
            clearManualMoveSelection({ render: false, hideMessage: false });
        } else if (index === selectedSource) {
            clearManualMoveSelection();
            return;
        } else if (inactiveSeats.has(index)) {
            requestManualRelocation(selectedSource, index);
            return;
        } else if (currentAssignment[index]) {
            startManualMoveSelection(index);
            return;
        } else {
            return;
        }
    }

    if (currentAssignment[index] && !inactiveSeats.has(index)) {
        if (editing) return showAlert('生徒がいる席は無効にできません。空席設定を終了して、先に生徒を移動してください。', 'info');
        if (inactiveSeats.size > 0) startManualMoveSelection(index);
        else showAlert('入れ替えるときは、相手の席までドラッグしてください。', 'info');
        return;
    }
    // 旧データで生徒が無効席に残っていた場合、空席設定で席を有効に戻せる。
    if (currentAssignment[index] && !editing) return showAlert(getAssignmentIntegrityError());
    // 配置前だけは、従来どおり空の盤面を直接タップして準備できる。
    if (!editing && currentAssignment.some(Boolean)) {
        return showAlert('使わない席を変更するには「空席設定」を押してください。', 'info');
    }

    if (previewAssignment && !previewInactiveSeatsBackup) previewInactiveSeatsBackup = new Set(inactiveSeats);
    if (inactiveSeats.has(index)) inactiveSeats.delete(index);
    else inactiveSeats.add(index);
    if (previewAssignment) sortPreview = null;
    else committedNumberOrder = false;
    invalidateManualSwapEvalCache();
    const saved = pendingHistoryShuffleMeta ? markPendingShuffleAsManuallyModified() : saveCurrentClassData();
    updateCounters();
    renderAssignments();
    if (saved) {
        const state = inactiveSeats.has(index) ? '無効' : '有効';
        showAlert(`${getSeatLabel(index)}席を${state}にしました。現在の有効座席は${TOTAL_SEATS - inactiveSeats.size}席です。`, 'info');
    }
}

function getSeatLabel(index) { return `${COLS_LABELS[index % NUM_COLS]}${Math.floor(index / NUM_COLS) + 1}`; }
function getIndexFromLabel(label) {
    label = label.toLowerCase();
    const cIdx = COLS_LABELS.indexOf(label.charAt(0)), r = parseInt(label.substring(1));
    return (!/^[a-z](?:[1-9]|10)$/.test(label) || cIdx === -1 || r < 1 || r > NUM_ROWS) ? -1 : (r - 1) * NUM_COLS + cIdx;
}
function isPair(i, j) { return Math.floor(i / NUM_COLS) === Math.floor(j / NUM_COLS) && Math.floor((i % NUM_COLS) / 2) === Math.floor((j % NUM_COLS) / 2); }
function isOrthogonallyAdjacent(i, j) {
    const r1 = Math.floor(i / NUM_COLS), c1 = i % NUM_COLS;
    const r2 = Math.floor(j / NUM_COLS), c2 = j % NUM_COLS;
    return Math.abs(r1 - r2) + Math.abs(c1 - c2) === 1;
}
function isAdjacentIncludingDiagonal(i, j) {
    if (i === j) return false;
    const r1 = Math.floor(i / NUM_COLS), c1 = i % NUM_COLS;
    const r2 = Math.floor(j / NUM_COLS), c2 = j % NUM_COLS;
    return Math.abs(r1 - r2) <= 1 && Math.abs(c1 - c2) <= 1;
}
function getDefaultSeatGender(idx) { return (Math.floor(idx / NUM_COLS) + (idx % NUM_COLS) + checkerboardOffset) % 2 === 0 ? '男' : '女'; }

function parsePlacementItems(rawItems) {
    const items = rawItems.split(',').map(x => x.trim()).filter(Boolean);
    if (items.length === 0) return null;
    const allSeat = items.every(x => getIndexFromLabel(x) >= 0);
    const allCol = items.every(x => COLS_LABELS.includes(x));
    const allRow = items.every(x => /^(?:[1-9]|10)$/.test(x) && Number(x) <= NUM_ROWS);
    if (allSeat) return { kind: 'seat', values: items.map(getIndexFromLabel).filter(i => i !== -1) };
    if (allCol) return { kind: 'col', values: items.map(x => COLS_LABELS.indexOf(x)).filter(i => i !== -1) };
    if (allRow) return { kind: 'row', values: items.map(x => parseInt(x, 10) - 1).filter(r => r >= 0 && r < NUM_ROWS) };
    return null;
}

function parsePersonalRuleConstraints(flagsText) {
    const parsed = { seats: [], cols: [], rows: [], ngIds: [], hasHardRule: false, errors: [] };
    if (!flagsText) return parsed;
    const normalized = normalizeStr(flagsText);

    let match;
    const atRegex = /@\(([^)]+)\)/g;
    while ((match = atRegex.exec(normalized)) !== null) {
        const placement = parsePlacementItems(match[1]);
        if (!placement) {
            parsed.errors.push(`無効な備考欄記法: @(${match[1]})`);
            continue;
        }
        parsed.hasHardRule = true;
        if (placement.kind === 'seat') parsed.seats.push(...placement.values);
        if (placement.kind === 'col') parsed.cols.push(...placement.values);
        if (placement.kind === 'row') parsed.rows.push(...placement.values);
    }

    const ngRegex = /ng\(([^()]*)\)/g;
    while ((match = ngRegex.exec(normalized)) !== null) {
        const targetId = match[1].trim();
        if (!targetId || /[\s,]/.test(targetId)) {
            parsed.errors.push(`無効な備考欄記法: NG(${match[1]})`);
            continue;
        }
        parsed.ngIds.push(targetId);
    }

    const stripped = normalized
        .replace(/@\(([^)]+)\)/g, '')
        .replace(/ng\(([^()]*)\)/g, '')
        .replace(/[\s,;\/]+/g, '');
    if (stripped.length > 0) parsed.errors.push(`無効な備考欄記法: ${flagsText}`);
    return parsed;
}

function parseOverallRulesText(rulesText, students) {
    const placementRules = [];
    const ngRules = [];
    const errors = [];
    const ngPairsMap = students && Object.fromEntries(students.map(s => [s.id, new Set()]));
    if (!rulesText) return { placementRules, ngRules, errors, ngPairsMap };
    rulesText.split('\n').forEach((rawLine, idx) => {
        const line = normalizeStr(rawLine.trim());
        if (!line) return;
        let match = line.match(/^@([A-Za-z0-9]+)\(([^)]+)\)$/);
        if (match) {
            const placement = parsePlacementItems(match[2]);
            if (!placement) {
                errors.push(`${idx + 1}行目: @${match[1]}(${match[2]}) の指定が不正です`);
            } else {
                placementRules.push({ prefix: match[1], kind: placement.kind, values: placement.values, rawFlag: line });
            }
            return;
        }
        match = line.match(/^ng\(([^()]*)\)$/);
        if (match) {
            const targets = match[1].split(',').map(id => id.trim());
            if (targets.length !== 2 || targets.some(id => !id)) {
                const example = targets.length > 2
                    ? '3人全員を互いに離す例：NG(01,02)、NG(01,03)、NG(02,03) を別々の行に書きます。'
                    : '例：NG(01,02)';
                errors.push(`${idx + 1}行目: NGは1行に2つの番号またはグループを指定してください。${example}`);
                return;
            }
            ngRules.push(targets);
            if (students) {
                const error = addGlobalNgPairs(ngPairsMap, students, targets);
                if (error) errors.push(`${idx + 1}行目: ${error}`);
            }
            return;
        }
        errors.push(`${idx + 1}行目: 記法エラー (${rawLine.trim()})`);
    });
    return { placementRules, ngRules, errors, ngPairsMap };
}

// 名簿編集時の表示・保存時の検証・配置時の判定で同じ双方向の組を使う。
function updateNgRuleStatus(students) {
    const field = document.getElementById('overall-rules');
    const status = document.getElementById('ng-rule-status');
    if (!field || !status) return;
    const parsed = parseOverallRulesText(field.value, students);
    let message = parsed.errors[0] || '';
    let valid = false;
    if (!message && parsed.ngRules.length) {
        const ids = new Set(students.map(s => normalizeRosterId(s.id)));
        if (ids.has('') || ids.size !== students.length) {
            message = '全体NGの集計には、名簿の番号の空欄・重複を直してください。';
        } else {
            const matched = Object.values(parsed.ngPairsMap).filter(peers => peers.size);
            const pairs = matched.reduce((sum, peers) => sum + peers.size, 0) / 2;
            valid = true;
            message = `全体NGの適用：${matched.length}名・${pairs}組`;
        }
    }
    const hasError = parsed.errors.length > 0;
    field.setAttribute('aria-invalid', String(hasError));
    status.style.color = valid ? '#205c44' : '#a32a20';
    if (status.textContent !== message) status.textContent = message;
    status.hidden = !message;
    return hasError;
}

// --- 整列アルゴリズム ---
function openSortModal() {
    hideAlert();
    if (!validateForSort()) return;
    document.getElementById('sort-modal-overlay').style.display = 'flex'; updateSortHighlight();
}

function closeSortModal() {
    document.getElementById('sort-modal-overlay').style.display = 'none';
    document.querySelectorAll('.seat').forEach(el => el.classList.remove('start-highlight'));
}

function updateSortHighlight() {
    document.querySelectorAll('.seat').forEach(el => el.classList.remove('start-highlight'));
    const startPos = getCheckedRadioValue('sort-start');
    const targetIdx = startPos === 'left' ? 0 : NUM_COLS - 1;
    const seat = getSeatElement(targetIdx);
    if (seat) seat.classList.add('start-highlight');
}

function getNumberOrderInputError() {
    // Before the first roster render there is no editing baseline (e.g. initial setup).
    if (rosterIdentityBaselineForPrint && (pendingRosterInputs().length || rosterSnapshotForPrint(false) !== rosterIdentityBaselineForPrint)) {
        return '「名簿」で未保存の入力を確認してください。';
    }
    if (!currentStudents.length) return '名簿が空です。名簿から入力してください。';
    const identity = validateRosterIdentity(currentStudents);
    if (!identity.ok) return identity.html;
    if ([...inactiveSeats].some(i => !Number.isInteger(i) || i < 0 || i >= TOTAL_SEATS)) return '座席数と使わない席の範囲を確認してください。';
    const activeCount = TOTAL_SEATS - inactiveSeats.size;
    return currentStudents.length > activeCount ? `生徒数（${currentStudents.length}）が有効座席（${activeCount}）を上回っています。` : '';
}

function validateForSort() {
    const error = getNumberOrderInputError();
    if (error) { showAlert(error); return false; }
    return true;
}

let sortPreview = null, committedNumberOrder = false;
function isNumberOrderBoard() {
    return previewAssignment ? previewAssignment === sortPreview && !pendingHistoryShuffleMeta : committedNumberOrder;
}

// Recheck stale SHUFFLE candidates against current placement conditions. Number order never calls this.
function validatePlacementRulesForAssignment(assignment) {
    const rules = document.getElementById('overall-rules').value.trim();
    if (getRosterRuleError()) return false;
    const parsed = parseOverallRulesText(rules);
    const students = currentStudents.map(student => ({ ...student }));
    assignPlacementRulesToStudents(students, parsed);
    if (!prepareStudentSeatConstraintsSilent(students, false, getGridBoundaries())) return false;
    const ng = buildNgPairsMap(students, rules);
    const adjacent = buildAdjacentIncludingDiagonalMap();
    return createAssignmentHardValidator(students, (seats, student, index) =>
        student.allowedSeats.includes(index) && adjacent[index].every(i =>
            !seats[i] || !ng[student.id].has(seats[i].id)))(assignment);
}

// Compute the physical sweep before excluding unused seats: empty lanes still count for S parity.
function numberOrderRoute(colsCount, rowsCount, disabled, startPos, dir, pattern) {
    const scanOrder = [];
    if (dir === 'side') {
        for (let r = 0; r < rowsCount; r++) {
            let cols = []; for (let c = 0; c < colsCount; c++) cols.push(c);
            let fromLeft = (startPos === 'left');
            if (pattern === 's' && r % 2 !== 0) fromLeft = !fromLeft;
            if (!fromLeft) cols.reverse();
            cols.forEach(c => scanOrder.push(r * colsCount + c));
        }
    } else {
        let colsToScan = []; for (let c = 0; c < colsCount; c++) colsToScan.push(c);
        if (startPos === 'right') colsToScan.reverse();
        colsToScan.forEach((c, index) => {
            let rows = []; for (let r = 0; r < rowsCount; r++) rows.push(r);
            if (pattern === 's' && index % 2 !== 0) rows.reverse();
            rows.forEach(r => scanOrder.push(r * colsCount + c));
        });
    }

    return scanOrder.filter(idx => !disabled.has(idx));
}

function executeSort() {
    closeSortModal(); hideAlert();
    if (!validateForSort()) return;
    clearManualMoveSelection({ render: false, hideMessage: false });
    const startPos = getCheckedRadioValue('sort-start');
    const dir = getCheckedRadioValue('sort-dir');
    const pattern = getCheckedRadioValue('sort-pattern');

    const validScanOrder = numberOrderRoute(NUM_COLS, NUM_ROWS, inactiveSeats, startPos, dir, pattern);
    const sortedStudents = [...currentStudents].sort((a, b) => a.id.localeCompare(b.id, undefined, {numeric: true}));
    const tempAssign = new Array(TOTAL_SEATS).fill(null);
    for (let i = 0; i < sortedStudents.length; i++) tempAssign[validScanOrder[i]] = sortedStudents[i];

    const error = getAssignmentIntegrityError(tempAssign);
    if (error) return showAlert(error);
    previewAssignment = tempAssign;
    sortPreview = tempAssign;
    clearPendingHistoryShuffleMeta();
    setActionButtons(true, false);
    showAlert(`整列が完了しました。プレビューを確認し、「座席を確定」を押してください。`, "success");
    renderAssignments();
}

// --- 制約計算関連 ---
function getGridBoundaries() {
    if (!document.body.classList.contains('print-mode') && !document.body.classList.contains('print-preparing')) {
        return { currMinR: 0, currMaxR: NUM_ROWS - 1, currMinC: 0, currMaxC: NUM_COLS - 1 };
    }

    const includeInactiveInPrint = printInactiveMode === 'frame';
    let currMinR = NUM_ROWS - 1, currMaxR = 0, currMinC = NUM_COLS - 1, currMaxC = 0;
    let hasActiveSeat = false;
    for(let i=0; i<TOTAL_SEATS; i++) {
        if (inactiveSeats.has(i) && !includeInactiveInPrint) continue;
        hasActiveSeat = true;
        let r = Math.floor(i/NUM_COLS), c = i%NUM_COLS;
        if(r < currMinR) currMinR = r; if(r > currMaxR) currMaxR = r;
        if(c < currMinC) currMinC = c; if(c > currMaxC) currMaxC = c;
    }
    if (!hasActiveSeat) return { currMinR: 0, currMaxR: 0, currMinC: 0, currMaxC: 0 };
    return { currMinR, currMaxR, currMinC, currMaxC };
}

/**
 * 指定により自由に選べない優先ルールを、評価項目ごとに除外する。
 * 前後・窓・廊下は個別と全体で同じ扱いにする。NGだけなら免除しない。
 */
function getStudentFairnessExemptions(student) {
    const personal = parsePersonalRuleConstraints(student.flags || '');
    const overallRules = student.appliedOverallRules || [];
    const hasOverallPlacement = overallRules.some(rule =>
        rule.kind === 'seat' || rule.kind === 'row' || rule.kind === 'col'
    );
    const hasSeatPlacement = personal.seats.length > 0 || overallRules.some(rule => rule.kind === 'seat');
    return {
        frontBack: personal.hasHardRule || hasOverallPlacement,
        pastSeat: hasSeatPlacement,
        edge: personal.hasHardRule || hasOverallPlacement
    };
}

function calcAllowedSeatsForStudent(s, isCheckerboard, bounds, inactiveSet = inactiveSeats) {
    const personal = parsePersonalRuleConstraints(s.flags);
    const specificSeatsP = personal.seats;
    const reqColsP = personal.cols;
    const reqRowsP = personal.rows;
    const hasFixedP = personal.hasHardRule;

    let cands = [];
    for(let i=0; i<TOTAL_SEATS; i++) {
        if(inactiveSet.has(i)) continue;
        let r = Math.floor(i/NUM_COLS), c = i % NUM_COLS;
        let valid = true;

        if(hasFixedP) {
            let pValid = false;
            if(specificSeatsP.length > 0) { if(specificSeatsP.includes(i)) pValid = true; }
            else {
                let rowValid = reqRowsP.length === 0 || reqRowsP.includes(r);
                let colValid = reqColsP.length === 0 || reqColsP.includes(c);
                if (rowValid && colValid) pValid = true;
            }
            if(!pValid) valid = false;
        }
        if(valid && s.appliedOverallRules && s.appliedOverallRules.length > 0) {
            const overallValid = s.appliedOverallRules.every(rule => {
                if (rule.kind === 'row') return rule.values.includes(r);
                if (rule.kind === 'col') return rule.values.includes(c);
                if (rule.kind === 'seat') return rule.values.includes(i);
                return true;
            });
            if (!overallValid) valid = false;
        }
        if(isCheckerboard && s.gender && valid) {
            let expGender = getDefaultSeatGender(i);
            if(currentExceptions.has(i)) expGender = expGender === '男' ? '女' : '男';
            if(s.gender !== expGender) valid = false;
        }
        if(valid) cands.push(i);
    }
    return cands;
}

function yieldToBrowser() { return new Promise(resolve => setTimeout(resolve, 0)); }
function hasSearchTimeRemaining(safetyContext) {
    const now = performance.now();
    return now < safetyContext.searchEndDeadline && now < safetyContext.totalEndDeadline;
}

function shuffleArray(arr, random) {
    const clone = [...arr];
    for (let i = clone.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [clone[i], clone[j]] = [clone[j], clone[i]];
    }
    return clone;
}

function buildAdjacentIncludingDiagonalMap() {
    return Array.from({ length: TOTAL_SEATS }, (_, idx) => {
        const neighbors = [];
        for (let j = 0; j < TOTAL_SEATS; j++) if (isAdjacentIncludingDiagonal(idx, j)) neighbors.push(j);
        return neighbors;
    });
}
// 各列の有効な端とその隣の行。途中の無効席を飛ばして3行目までは広げない。
function endRowDepth(rows) { return rows < 4 ? 1 : 2; }
function inEndRows(row, end, direction, rows, opposite) {
    // 2・3行は前後を重複させない。列内に有効席が1つしかない場合は中立。
    if (endRowDepth(rows) === 1) return end !== opposite && row === end;
    return end >= 0 && (row === end || row === end + direction);
}

function buildPastConstraintMaps(students, historyList) {
    const maps = {
        pastPairsMap: {},
        pastSeatsMap: {},
        pastFront: {},
        pastBack: {},
        pastWindow: {},
        pastCorridor: {}
    };
    students.forEach(student => {
        maps.pastPairsMap[student.id] = [];
        maps.pastSeatsMap[student.id] = [];
        maps.pastFront[student.id] = [];
        maps.pastBack[student.id] = [];
        maps.pastWindow[student.id] = [];
        maps.pastCorridor[student.id] = [];
    });

    const ids = new Map(students.map(student => [normalizeRosterId(student.id), student.id]));
    historyList.forEach((history, depth) => {
        const {cols, rows} = getHistoryDimensions(history);
        const total = cols * rows;
        const historyEdgeMin = history.edgeMin ?? edgeMin;
        const historyEdgeMax = history.edgeMax ?? edgeMax;
        const historyMinRowByCol = Array(cols).fill(rows);
        const historyMaxRowByCol = Array(cols).fill(-1);
        const historyInactive = getInactiveSetForHistoryEntry(history);
        const historyMinCol = 0, historyMaxCol = cols - 1;
        for (let i = 0; i < total; i++) {
            if (!historyInactive.has(i)) {
                const row = Math.floor(i / cols);
                const col = i % cols;
                if (row < historyMinRowByCol[col]) historyMinRowByCol[col] = row;
                if (row > historyMaxRowByCol[col]) historyMaxRowByCol[col] = row;
            }
        }
        const singleHistCol = historyMinCol === historyMaxCol;
        for (let i = 0; i < total; i++) {
            if (historyInactive.has(i) || !history.assignment[i]) continue;
            const studentId = ids.get(normalizeRosterId(history.assignment[i].id));
            // 現在の名簿に存在しない過去の生徒は無視する（名簿変更後の旧履歴に対する防御）
            if (studentId == null) continue;
            if (sameGridDimensions(history)) maps.pastSeatsMap[studentId].push({ seatIdx: i, depth: depth });
            const row = Math.floor(i / cols);
            const col = i % cols;
            if (inEndRows(row, historyMinRowByCol[col], 1, rows, historyMaxRowByCol[col])) maps.pastFront[studentId].push(depth);
            if (inEndRows(row, historyMaxRowByCol[col], -1, rows, historyMinRowByCol[col])) maps.pastBack[studentId].push(depth);
            if (col === historyMinCol) {
                if (historyEdgeMin === EDGE_WINDOW) maps.pastWindow[studentId].push(depth);
                else maps.pastCorridor[studentId].push(depth);
            }
            if (!singleHistCol && col === historyMaxCol) {
                if (historyEdgeMax === EDGE_WINDOW) maps.pastWindow[studentId].push(depth);
                else maps.pastCorridor[studentId].push(depth);
            }
            for (let j = i + 1; j < total; j++) {
                if (history.assignment[j] && isPairInGrid(i, j, cols) && !historyInactive.has(j)) {
                    const partnerId = ids.get(normalizeRosterId(history.assignment[j].id));
                    if (partnerId == null || partnerId === studentId) continue;
                    maps.pastPairsMap[studentId].push({ partnerId: partnerId, depth: depth });
                    maps.pastPairsMap[partnerId].push({ partnerId: studentId, depth: depth });
                }
            }
        }
    });
    return maps;
}
/** NG 全体ルールの片側パターン（* のみワイルドカード）を RegExp にする。英字の大文字小文字は無視。 */
function ngWildcardPatternToRegex(pattern) {
    const raw = String(pattern || '');
    const segments = raw.split('*');
    const escaped = segments.map(seg => seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return new RegExp(`^${escaped.join('.*')}$`, 'i');
}

function addGlobalNgPairs(map, students, targets) {
    const matches = targets.map(pattern => {
        const regex = ngWildcardPatternToRegex(pattern);
        return students.filter(s => regex.test(normalizeRosterId(s.id)));
    });
    const missing = matches.findIndex(group => !group.length);
    if (missing >= 0) {
        const target = targets[missing];
        return target.includes('*') ? `「${target}」に一致する生徒は0名です。` : `番号「${target}」が名簿にありません。`;
    }
    let hasPair = false;
    for (const a of matches[0]) {
        for (const b of matches[1]) {
            if (normalizeRosterId(a.id) === normalizeRosterId(b.id)) continue;
            map[a.id].add(b.id);
            map[b.id].add(a.id);
            hasPair = true;
        }
    }
    return hasPair ? '' : '同じ生徒同士のため対象は0組です。異なる相手を指定してください。';
}

function buildNgPairsMap(students, rulesText, parsed = parseOverallRulesText(rulesText, students)) {
    const { ngPairsMap: map } = parsed;
    const byId = new Map(students.map(s => [normalizeRosterId(s.id), s.id]));
    students.forEach(student => {
        const personal = parsePersonalRuleConstraints(student.flags || '');
        personal.ngIds.forEach(targetId => {
            const target = byId.get(normalizeRosterId(targetId));
            if (target == null || target === student.id) return;
            map[student.id].add(target);
            map[target].add(student.id);
        });
    });
    return map;
}
function collectActiveSeats(inactiveSet = inactiveSeats) {
    const seats = [];
    for (let i = 0; i < TOTAL_SEATS; i++) if (!inactiveSet.has(i)) seats.push(i);
    return seats;
}
function prepareStudentSeatConstraints(students, checkerboard, gridBounds) {
    for (const student of students) {
        const allowedSeats = calcAllowedSeatsForStudent(student, checkerboard, gridBounds);
        if (allowedSeats.length === 0) {
            hideProgressModal();
            isCalculating = false;
            showAlert(`【競合エラー】例外席の指定などにより、${student.name}さんが座れる席が0件になりました。`);
            return false;
        }
        student.allowedSeats = allowedSeats;
        student.fairnessExemptions = getStudentFairnessExemptions(student);
        student.hasFixed = allowedSeats.length <= 1;
    }
    return true;
}
function createPlacementGuards(students, checkerboard, gridBounds, context) {
    const ready = prepareStudentSeatConstraints(students, checkerboard, gridBounds);
    if (!ready) return null;
    return {
        canPlaceAt: (assignment, student, seatIdx) => {
            if (!student.allowedSeats.includes(seatIdx)) return false;
            for (const nIdx of context.adjacentNeighbors[seatIdx]) {
                const other = assignment[nIdx];
                if (!other) continue;
                if (context.ngPairsMap[student.id].has(other.id)) return false;
            }
            return true;
        }
    };
}
function buildPlacementContext(students, rulesText) {
    return {
        ngPairsMap: buildNgPairsMap(students, rulesText),
        adjacentNeighbors: buildAdjacentIncludingDiagonalMap()
    };
}
/**
 * 探索で候補配置を採用する直前の完全性検証。
 * allowedSeats は備考・全体ルール・固定席・市松・空席を、canPlaceAt はNG隣接を既に判定する。
 */
function createAssignmentHardValidator(students, canPlaceAt, inactiveSet = inactiveSeats) {
    const expectedById = new Map(students.map(student => [student.id, student]));
    return assignment => {
        if (!Array.isArray(assignment) || assignment.length !== TOTAL_SEATS) return false;
        const foundIds = new Set();
        for (let seatIdx = 0; seatIdx < TOTAL_SEATS; seatIdx++) {
            const student = assignment[seatIdx];
            if (inactiveSet.has(seatIdx)) {
                if (student) return false;
                continue;
            }
            if (!student) continue;
            const preparedStudent = expectedById.get(student.id);
            if (!preparedStudent || foundIds.has(student.id)) return false;
            if (!canPlaceAt(assignment, preparedStudent, seatIdx)) return false;
            foundIds.add(student.id);
        }
        if (foundIds.size !== expectedById.size) return false;
        for (const studentId of expectedById.keys()) if (!foundIds.has(studentId)) return false;
        return true;
    };
}

function createSwapValidators(isCheckerboard, canPlaceAt, students, inactiveSet = inactiveSeats) {
    const isAssignmentHardValid = createAssignmentHardValidator(students, canPlaceAt, inactiveSet);
    const isSwapHardValid = (arr, idx1, idx2, s1, s2) => isAssignmentHardValid(arr);
    const canSwapByCheckerboardRule = (s1, s2) => {
        if (!isCheckerboard) return true;
        if (!s1 || !s2) return true;
        if (!s1.gender || !s2.gender) return true;
        return s1.gender === s2.gender;
    };
    return { isAssignmentHardValid, isSwapHardValid, canSwapByCheckerboardRule };
}
function abortShuffleWithMessage(message = "シャッフルを中止しました。", type = "info") {
    hideProgressModal();
    isCalculating = false;
    isShuffleCancelled = false;
    activeShuffleRun = null;
    return showAlert(message, type);
}
function handleShuffleUnexpectedError(error) {
    console.error(error);
    hideProgressModal();
    showAlert("予期せぬエラーが発生しました。設定を見直すかリロードしてください。");
    cancelExceptionMode();
    isCalculating = false;
    isShuffleCancelled = false;
    activeShuffleRun = null;
}
function finalizeShuffleSuccess(bestAssign, finalScore, scoringStatus = 'unknown') {
    previewAssignment = bestAssign;
    clearManualSwapUndoStack();
    if (activeShuffleRun) {
        const shuffleRunMeta = {
            seed: activeShuffleRun.seed,
            seedSource: activeShuffleRun.seedSource,
            algorithmVersion: activeShuffleRun.algorithmVersion,
            isCheckerboard: activeShuffleRun.isCheckerboard === true,
            manuallyModified: false,
            totalScore: coerceStoredTotalScore(finalScore)
        };
        pendingHistoryShuffleMeta = { ...shuffleRunMeta };
        recordShuffleCandidate();
        // 未確定の配置も再読み込み・バックアップ後に復元できるよう保存する。
        saveCurrentClassData();
    }
    activeShuffleRun = null;
    syncShuffleCandidateControls();
    setActionButtons(true, true);
    const hint = scoringStatus === 'scored' && finalScore > 0
        ? '金枠は優先ルールの重複です。'
        : '';
    const lead = scoringStatus === 'unchecked' ? '採点を照合できず、改善探索前の候補を表示。' : '候補を作成。';
    showAlert(lead + hint + '「座席を確定」で採用。',
        hint || scoringStatus === 'unchecked' ? 'warning' : 'success');
    isCalculating = false;
    isShuffleCancelled = false;
    renderAssignments();
}
function buildScoreContext(bounds, pastMaps, inactiveSet = inactiveSeats) {
    const currMinRByCol = Array(NUM_COLS).fill(-1);
    const currMaxRByCol = Array(NUM_COLS).fill(-1);
    for (let c = 0; c < NUM_COLS; c++) {
        let minR = NUM_ROWS;
        let maxR = -1;
        for (let r = 0; r < NUM_ROWS; r++) {
            const idx = r * NUM_COLS + c;
            if (inactiveSet.has(idx)) continue;
            if (r < minR) minR = r;
            if (r > maxR) maxR = r;
        }
        if (minR <= maxR) {
            currMinRByCol[c] = minR;
            currMaxRByCol[c] = maxR;
        }
    }
    return {
        bounds,
        currMinRByCol,
        currMaxRByCol,
        pastPairsMap: pastMaps.pastPairsMap,
        pastSeatsMap: pastMaps.pastSeatsMap,
        pastFront: pastMaps.pastFront,
        pastBack: pastMaps.pastBack,
        pastWindow: pastMaps.pastWindow,
        pastCorridor: pastMaps.pastCorridor,
        edgeMin, edgeMax,
        fairFB, fairWin, fairCor, fairPair, fairSeat, fairSeatNear,
        softFrontBase, softFrontStep, softBackBase, softBackStep,
        softPairBase, softPairStep,
        softWindowBase, softWindowStep, softCorridorBase, softCorridorStep,
        softSeatBase, softSeatStep
    };
}
function buildShuffleExecutionContext(tempStudents, isCheckerboard, timelineContext, randomStreams) {
    const bounds = getGridBoundaries();
    const pastMaps = buildPastConstraintMaps(tempStudents, histories);
    const scoreContext = buildScoreContext(bounds, pastMaps);
    const placementContext = buildPlacementContext(tempStudents, document.getElementById('overall-rules').value.trim());
    const placementGuards = createPlacementGuards(tempStudents, isCheckerboard, bounds, placementContext);
    if (!placementGuards) return null;
    const canPlaceAt = placementGuards.canPlaceAt;
    const swapValidators = createSwapValidators(isCheckerboard, canPlaceAt, tempStudents);
    const evaluateAssignment = (assignment) => analyzeSoftConstraintsWithContext(assignment, scoreContext);
    const hasWindowEdge = boardHasWindowEdge();
    const hasCorridorEdge = boardHasCorridorEdge();
    const activeSeats = collectActiveSeats();
    const backtrackingContext = {
        activeSeats,
        tempStudents,
        canPlaceAt,
        random: randomStreams.initial,
        safetyContext: timelineContext
    };
    const annealingContext = {
        random: randomStreams.annealing,
        threeCycleRandom: randomStreams.threeCycleAnnealing,
        twoPairRandom: randomStreams.twoPairAnnealing,
        safetyContext: timelineContext,
        evaluateAssignment,
        isSwapHardValid: swapValidators.isSwapHardValid,
        isAssignmentHardValid: swapValidators.isAssignmentHardValid,
        canSwapByCheckerboardRule: swapValidators.canSwapByCheckerboardRule,
        showProgress: (opts, timelineContext, details) => showProgressModal(opts, timelineContext, details),
        formatProgressDetails: (details) => formatConstraintProgressHtml(details, hasWindowEdge, hasCorridorEdge)
    };
    return { evaluateAssignment, swapValidators, backtrackingContext, annealingContext, hasWindowEdge, hasCorridorEdge };
}
function collectSwappableIndices(assignment) {
    const indices = [];
    for (let i = 0; i < TOTAL_SEATS; i++) {
        if (!inactiveSeats.has(i) && (!assignment[i] || !assignment[i].hasFixed)) indices.push(i);
    }
    return indices;
}

/** 3人循環は空席を含めず、可動な生徒がいる3席だけを候補にする。 */
function collectThreeCycleEligibleIndices(assignment) {
    return collectSwappableIndices(assignment).filter(idx => Boolean(assignment[idx]));
}

function chooseThreeDistinctIndices(indices, random) {
    if (indices.length < 3) return null;
    const firstPos = Math.floor(random() * indices.length);
    let secondPos = Math.floor(random() * (indices.length - 1));
    if (secondPos >= firstPos) secondPos++;
    const lowPos = Math.min(firstPos, secondPos);
    const highPos = Math.max(firstPos, secondPos);
    let thirdPos = Math.floor(random() * (indices.length - 2));
    if (thirdPos >= lowPos) thirdPos++;
    if (thirdPos >= highPos) thirdPos++;
    return [indices[firstPos], indices[secondPos], indices[thirdPos]];
}

/** A←C, B←A, C←B の向きで3人を循環する。元の配列は変更しない。 */
function createThreeCycleCandidate(assignment, idxA, idxB, idxC) {
    const candidate = assignment.slice();
    const studentA = candidate[idxA];
    const studentB = candidate[idxB];
    const studentC = candidate[idxC];
    if (!studentA || !studentB || !studentC) return null;
    candidate[idxA] = studentC;
    candidate[idxB] = studentA;
    candidate[idxC] = studentB;
    return candidate;
}

function createTwoSwapCandidate(assignment, idxA, idxB) {
    const candidate = assignment.slice();
    const temp = candidate[idxA];
    candidate[idxA] = candidate[idxB];
    candidate[idxB] = temp;
    return candidate;
}

/** 机として使える完全な2人ペアだけを返す。空席・固定席を含む机は対象外。 */
function collectMovableCompletePairSeatGroups(assignment) {
    const pairs = [];
    for (let leftSeat = 0; leftSeat < TOTAL_SEATS; leftSeat++) {
        const rightSeat = getPairSeatIndex(leftSeat);
        if (rightSeat <= leftSeat) continue;
        const left = assignment[leftSeat], right = assignment[rightSeat];
        if (!left || !right || left.hasFixed || right.hasFixed) continue;
        pairs.push([leftSeat, rightSeat]);
    }
    return pairs;
}

function chooseTwoDistinctItems(items, random) {
    if (items.length < 2) return null;
    const firstPos = Math.floor(random() * items.length);
    let secondPos = Math.floor(random() * (items.length - 1));
    if (secondPos >= firstPos) secondPos++;
    return [items[firstPos], items[secondPos]];
}

function getPairReorganizationPriority(assignment, pairSeats, details) {
    const byId = details && details.studentPenaltyById ? details.studentPenaltyById : {};
    return pairSeats.reduce((sum, seatIdx) => sum + (Number(byId[assignment[seatIdx].id]) || 0), 0);
}

/**
 * 個人負担の大きい机を優先しつつ、一定割合でランダムな2机も選ぶ。
 * 常に同じ机だけを選ぶ偏りを避けながら、過去ペア重複などの解消を速める。
 */
function chooseTwoPairGroupsForReorganization(assignment, details, random) {
    const groups = collectMovableCompletePairSeatGroups(assignment);
    if (groups.length < 2) return null;
    if (random() >= TWO_PAIR_PRIORITY_SELECTION_CHANCE) return chooseTwoDistinctItems(groups, random);

    const ranked = groups
        .map(group => ({ group, priority: getPairReorganizationPriority(assignment, group, details) }))
        .sort((a, b) => b.priority - a.priority);
    const highestPriority = ranked[0].priority;
    if (highestPriority <= 0) return chooseTwoDistinctItems(groups, random);

    const focusCount = Math.min(ranked.length, Math.max(2, Math.ceil(ranked.length / 3)));
    const first = ranked[Math.floor(random() * focusCount)].group;
    const remaining = ranked.filter(item => item.group !== first);
    const partnerPool = remaining.slice(0, Math.min(remaining.length, Math.max(1, focusCount)));
    const second = partnerPool[Math.floor(random() * partnerPool.length)].group;
    return [first, second];
}

function sameStudentOrder(left, right) {
    return left.every((student, idx) => student === right[idx]);
}

/**
 * 2机4席へ4人を全配置する。丸ごと交換、相手の組み替え、各机の左右反転をすべて含む。
 * 現在配置を除く23候補を返す。候補はコピーなので呼び出し側で安全に検証できる。
 */
function createTwoPairReorganizationCandidates(assignment, firstPairSeats, secondPairSeats) {
    const targetSeats = [...firstPairSeats, ...secondPairSeats];
    const students = targetSeats.map(seatIdx => assignment[seatIdx]);
    if (students.some(student => !student)) return [];
    const candidates = [];
    const build = (prefix, remaining) => {
        if (remaining.length === 0) {
            if (sameStudentOrder(prefix, students)) return;
            const candidate = assignment.slice();
            targetSeats.forEach((seatIdx, index) => { candidate[seatIdx] = prefix[index]; });
            candidates.push(candidate);
            return;
        }
        for (let index = 0; index < remaining.length; index++) {
            const next = remaining[index];
            build([...prefix, next], [...remaining.slice(0, index), ...remaining.slice(index + 1)]);
        }
    };
    build([], students);
    return candidates;
}

function selectBestHardValidCandidate(candidates, isAssignmentHardValid, evaluateAssignment, baselineDetails) {
    let bestCandidate = null;
    let bestDetails = null;
    let hardValidCount = 0;
    for (const candidate of candidates) {
        if (!isAssignmentHardValid(candidate)) continue;
        hardValidCount++;
        const details = evaluateAssignment(candidate);
        if (bestDetails === null || compareSoftConstraintEvaluations(details, bestDetails) < 0) {
            bestCandidate = candidate;
            bestDetails = details;
        }
    }
    return { candidate: bestCandidate, details: bestDetails || baselineDetails, hardValidCount };
}
function weightedSoftScore(depth, base, stepPerDepth) {
    return Math.max(0, base - stepPerDepth * depth);
}
function createSoftConstraintDetails() {
    return {
        frontDupRows: [], backDupRows: [], windowDupRows: [], corridorDupRows: [], pastPairStrs: [], pastSeatStrs: [], pastSeatRows: [],
        scoreFront: 0, scorePair: 0, scoreBack: 0, scoreWindow: 0, scoreCorridor: 0, scoreSeat: 0,
        studentPenaltyById: Object.create(null), studentPenaltyBreakdownById: Object.create(null), maxIndividualPenalty: 0, penalizedStudentCount: 0
    };
}
function addDupRow(details, key, studentId, pts, scored, displayText) {
    details[key].push({ studentId: studentId, sortScore: pts, scored: scored, displayText: displayText });
}
/** 個人に帰属する不利益。机ペアのような共有違反は呼び出し側で分配する。 */
function addStudentPenalty(details, studentId, pts, category) {
    if (!studentId || !Number.isFinite(pts) || pts <= 0) return;
    const previous = details.studentPenaltyById[studentId] || 0;
    const next = previous + pts;
    details.studentPenaltyById[studentId] = next;
    if (previous === 0) details.penalizedStudentCount++;
    if (next > details.maxIndividualPenalty) details.maxIndividualPenalty = next;
    if (category) {
        const breakdown = details.studentPenaltyBreakdownById[studentId] || (details.studentPenaltyBreakdownById[studentId] = Object.create(null));
        breakdown[category] = (breakdown[category] || 0) + pts;
    }
}
function getSortedIndividualPenaltyVector(details) {
    if (details._individualPenaltyVector) return details._individualPenaltyVector;
    const vector = Object.values(details.studentPenaltyById || {})
        .filter(pts => pts > 0)
        .sort((a, b) => b - a);
    // 評価中の一時キャッシュ。ログや保存データには含めない。
    Object.defineProperty(details, '_individualPenaltyVector', { value: vector, enumerable: false });
    return vector;
}
/**
 * ソフト制約の公平性比較。負の値なら left の方が良い。
 * 1) 最大個人負担 2) 個人負担の降順分布 3) 全体合計 の辞書式順で比較する。
 */
function compareSoftConstraintEvaluations(left, right) {
    const leftMax = Number(left.maxIndividualPenalty) || 0;
    const rightMax = Number(right.maxIndividualPenalty) || 0;
    if (leftMax !== rightMax) return leftMax - rightMax;
    if (leftMax === 0) return 0;

    const leftVector = getSortedIndividualPenaltyVector(left);
    const rightVector = getSortedIndividualPenaltyVector(right);
    const vectorLength = Math.max(leftVector.length, rightVector.length);
    for (let i = 0; i < vectorLength; i++) {
        const leftValue = leftVector[i] || 0;
        const rightValue = rightVector[i] || 0;
        if (leftValue !== rightValue) return leftValue - rightValue;
    }

    return (Number(left.totalScore) || 0) - (Number(right.totalScore) || 0);
}

function formatPenaltyPoints(value) {
    const num = Number(value) || 0;
    return Number.isInteger(num) ? String(num) : String(Math.round(num * 10) / 10);
}
function describeFairnessEvaluation(details) {
    return `最大個人ポイント ${formatPenaltyPoints(details.maxIndividualPenalty)}点 ／ ポイントがある生徒 ${Number(details.penalizedStudentCount) || 0}人 ／ 総合 ${formatPenaltyPoints(details.totalScore)}点`;
}
function buildIndividualPenaltyRows(assignment, details) {
    const byId = details.studentPenaltyById || {};
    return assignment
        .filter(Boolean)
        .map(student => ({
            studentId: student.id,
            sortScore: byId[student.id] || 0,
            scored: (byId[student.id] || 0) > 0,
            displayText: `[${student.id} ${student.name}] ポイント合計 +${formatPenaltyPoints(byId[student.id] || 0)}点`
        }))
        .filter(row => row.scored)
        .sort((a, b) => b.sortScore - a.sortScore || String(a.studentId).localeCompare(String(b.studentId), undefined, { numeric: true }));
}
function buildSoftRuleHints(context) {
    return {
        front: `基準${context.softFrontBase}点・1段階ごとに${context.softFrontStep}点減算`,
        back: `基準${context.softBackBase}点・1段階ごとに${context.softBackStep}点減算`,
        pair: `基準${context.softPairBase}点・1段階ごとに${context.softPairStep}点減算`,
        window: `基準${context.softWindowBase}点・1段階ごとに${context.softWindowStep}点減算`,
        corridor: `基準${context.softCorridorBase}点・1段階ごとに${context.softCorridorStep}点減算`,
        seat: `同じ座席: 基準${context.softSeatBase}点・1段階ごとに${context.softSeatStep}点減算（直近${context.fairSeat}段階の履歴・最大15） / 近傍8マス: 同点の20%（上限${context.fairSeatNear}回）`
    };
}
function analyzeSoftConstraintsWithContext(assignment, context) {
    const details = createSoftConstraintDetails();
    const totalScoreRef = { value: 0 };
    const checkedPairs = new Set();
    const b = context.bounds;
    const singleColBounds = b.currMinC === b.currMaxC;

    const applyEdgePenalty = (stu, pastArr, base, step, fairLim, dupRowsKey, scoreKey, labelJa) => {
        pastArr[stu.id].filter(d => fairLim > 0 && d < fairLim).forEach(d => {
            const pts = weightedSoftScore(d, base, step);
            if (pts <= 0) return;
            const scored = fairLim > 0 && d < fairLim;
            if (scored) {
                totalScoreRef.value += pts;
                details[scoreKey] += pts;
                addStudentPenalty(details, stu.id, pts, scoreKey === 'scoreWindow' ? 'window' : 'corridor');
            }
            const dl = depthLabel(d);
            const displayText = scored
                ? `[${stu.id} ${stu.name}] ${labelJa}（${dl} +${pts}点）`
                : `[${stu.id} ${stu.name}] ${labelJa}（${dl}・スコア対象外）`;
            addDupRow(details, dupRowsKey, stu.id, pts, scored, displayText);
        });
    };

    const applyFrontPenalty = (student, scoreAllowed = true) => {
        context.pastFront[student.id].filter(d => context.fairFB > 0 && d < context.fairFB).forEach(d => {
            const pts = weightedSoftScore(d, context.softFrontBase, context.softFrontStep);
            if (pts <= 0) return;
            const scored = scoreAllowed && context.fairFB > 0 && d < context.fairFB;
            if (scored) {
                totalScoreRef.value += pts;
                details.scoreFront += pts;
                addStudentPenalty(details, student.id, pts, 'front');
            }
            const dl = depthLabel(d);
            const displayText = scored
                ? `[${student.id} ${student.name}] 前列側（${dl} +${pts}点）`
                : `[${student.id} ${student.name}] 前列側（${dl}・指定のため参考、集計対象外）`;
            addDupRow(details, 'frontDupRows', student.id, pts, scored, displayText);
        });
    };

    const applyBackPenalty = (student, scoreAllowed = true) => {
        context.pastBack[student.id].filter(d => context.fairFB > 0 && d < context.fairFB).forEach(d => {
            const pts = weightedSoftScore(d, context.softBackBase, context.softBackStep);
            if (pts <= 0) return;
            const scored = scoreAllowed && context.fairFB > 0 && d < context.fairFB;
            if (scored) {
                totalScoreRef.value += pts;
                details.scoreBack += pts;
                addStudentPenalty(details, student.id, pts, 'back');
            }
            const dl = depthLabel(d);
            const displayText = scored
                ? `[${student.id} ${student.name}] 後列側（${dl} +${pts}点）`
                : `[${student.id} ${student.name}] 後列側（${dl}・指定のため参考、集計対象外）`;
            addDupRow(details, 'backDupRows', student.id, pts, scored, displayText);
        });
    };

    const applySeatPenalty = (student, seatIndex, scoreAllowed = true) => {
        context.pastSeatsMap[student.id].filter(h => h.depth < context.fairSeat).forEach(h => {
            const basePts = weightedSoftScore(h.depth, context.softSeatBase, context.softSeatStep);
            if (basePts <= 0) return;
            if (h.seatIdx === seatIndex) {
                const scored = scoreAllowed;
                const displayText = scored
                    ? `[${student.id} ${student.name}] 同じ座席（${depthLabel(h.depth)} +${basePts}点）`
                    : `[${student.id} ${student.name}] 同じ座席（${depthLabel(h.depth)}・座席指定のため参考、集計対象外）`;
                if (scored) {
                    totalScoreRef.value += basePts;
                    details.scoreSeat += basePts;
                    addStudentPenalty(details, student.id, basePts, 'seat');
                    details.pastSeatStrs.push(displayText);
                }
                addDupRow(details, 'pastSeatRows', student.id, basePts, scored, displayText);
                return;
            }
            if (h.depth >= context.fairSeatNear) return;
            if (!isAdjacentIncludingDiagonal(seatIndex, h.seatIdx)) return;
            const nearPts = Math.round(basePts * PAST_SEAT_NEAR_RATIO);
            if (nearPts <= 0) return;
            const scored = scoreAllowed;
            const displayText = scored
                ? `[${student.id} ${student.name}] 過去座席の近傍8マス（${depthLabel(h.depth)} +${nearPts}点）`
                : `[${student.id} ${student.name}] 過去座席の近傍8マス（${depthLabel(h.depth)}・座席指定のため参考、集計対象外）`;
            if (scored) {
                totalScoreRef.value += nearPts;
                details.scoreSeat += nearPts;
                addStudentPenalty(details, student.id, nearPts, 'seat');
                details.pastSeatStrs.push(displayText);
            }
            addDupRow(details, 'pastSeatRows', student.id, nearPts, scored, displayText);
        });
    };

    const applyPairPenalty = (student, partner) => {
        context.pastPairsMap[student.id].filter(h => h.partnerId === partner.id).forEach(h => {
            if (context.fairPair <= 0 || h.depth >= context.fairPair) return;
            const pts = weightedSoftScore(h.depth, context.softPairBase, context.softPairStep);
            if (pts <= 0) return;
            totalScoreRef.value += pts;
            details.scorePair += pts;
            // 机ペア重複は二人に等しく帰属させ、個人負担の合計は従来の全体スコアと一致させる。
            addStudentPenalty(details, student.id, pts / 2, 'pair');
            addStudentPenalty(details, partner.id, pts / 2, 'pair');
            details.pastPairStrs.push(`該当ペア：[${student.id} ${student.name}] ＆ [${partner.id} ${partner.name}]（${depthLabel(h.depth)} +${pts}点）`);
        });
    };

    for (let i = 0; i < TOTAL_SEATS; i++) {
        if (!assignment[i]) continue;
        const student = assignment[i], row = Math.floor(i / NUM_COLS), col = i % NUM_COLS;

        const exemptions = student.fairnessExemptions || getStudentFairnessExemptions(student);
        const colMinR = context.currMinRByCol[col];
        const colMaxR = context.currMaxRByCol[col];
        if (inEndRows(row, colMinR, 1, NUM_ROWS, colMaxR)) applyFrontPenalty(student, !exemptions.frontBack);
        if (inEndRows(row, colMaxR, -1, NUM_ROWS, colMinR)) applyBackPenalty(student, !exemptions.frontBack);
        if (!exemptions.edge) {
            if (col === b.currMinC) {
                if (context.edgeMin === EDGE_WINDOW) {
                    applyEdgePenalty(student, context.pastWindow, context.softWindowBase, context.softWindowStep, context.fairWin, 'windowDupRows', 'scoreWindow', '窓側');
                } else {
                    applyEdgePenalty(student, context.pastCorridor, context.softCorridorBase, context.softCorridorStep, context.fairCor, 'corridorDupRows', 'scoreCorridor', '廊下側');
                }
            }
            if (!singleColBounds && col === b.currMaxC) {
                if (context.edgeMax === EDGE_WINDOW) {
                    applyEdgePenalty(student, context.pastWindow, context.softWindowBase, context.softWindowStep, context.fairWin, 'windowDupRows', 'scoreWindow', '窓側');
                } else {
                    applyEdgePenalty(student, context.pastCorridor, context.softCorridorBase, context.softCorridorStep, context.fairCor, 'corridorDupRows', 'scoreCorridor', '廊下側');
                }
            }
        }
        applySeatPenalty(student, i, !exemptions.pastSeat);

        const pairIdx = getPairSeatIndex(i);
        if (pairIdx >= 0 && pairIdx < TOTAL_SEATS && assignment[pairIdx]) {
            const partner = assignment[pairIdx];
            const pairKey = student.id < partner.id ? student.id + '_' + partner.id : partner.id + '_' + student.id;
            if (!checkedPairs.has(pairKey)) {
                checkedPairs.add(pairKey);
                applyPairPenalty(student, partner);
            }
        }
    }

    details.totalScore = totalScoreRef.value;
    details.ruleHints = buildSoftRuleHints(context);
    return details;
}
function formatConstraintProgressHtml(details, hasWindowEdge, hasCorridorEdge) {
    const rows = [
        ['最大個人ポイント', formatPenaltyPoints(details.maxIndividualPenalty)],
        ['ポイントがある生徒', details.penalizedStudentCount || 0],
        ['前列', details.scoreFront],
        ['後列', details.scoreBack],
        ['過去ペア', details.scorePair]
    ];
    if (hasWindowEdge) rows.push(['窓側', details.scoreWindow]);
    if (hasCorridorEdge) rows.push(['廊下側', details.scoreCorridor]);
    rows.push(['過去座席', details.scoreSeat]);
    let html = '<div class="progress-constraint-rows">';
    for (const [label, n] of rows) {
        const num = Number(n) || 0;
        const resolved = num === 0;
        html += `<div class="progress-constraint-row${resolved ? ' resolved' : ''}">`;
        html += `<span class="progress-con-mark">${resolved ? '✓' : ''}</span>`;
        html += `<span class="progress-con-label">${label}</span>`;
        html += `<span class="progress-con-num">${escapeHtml(String(n))}</span>`;
        html += '</div>';
    }
    html += '</div>';
    return html;
}
/** attemptIndex ごとに生徒の試行順を変え、複数の初期解に差を付ける */
async function buildInitialByBacktracking(attemptIndex, context) {
    const assignment = new Array(TOTAL_SEATS).fill(null);
    const availableSeats = new Set(context.activeSeats);
    let seedList = shuffleArray([...context.tempStudents], context.random);
    for (let r = 0; r < attemptIndex; r++) seedList = shuffleArray(seedList, context.random);
    const unassigned = seedList;
    let nodeCount = 0;
    let stopReason = null;

    async function dfs() {
        if (isShuffleCancelled) { stopReason = 'cancelled'; return false; }
        if (!hasSearchTimeRemaining(context.safetyContext)) { stopReason = 'time'; return false; }
        nodeCount++;
        if (nodeCount > SEEDED_SEARCH_BUDGETS.initialNodesPerStart) { stopReason = 'nodes'; return false; }
        if (nodeCount % SEEDED_SEARCH_BUDGETS.yieldEveryInitialNodes === 0) {
            showProgressModal("初期解を構築中...", context.safetyContext);
            await yieldToBrowser();
        }
        if (unassigned.length === 0) return true;

        let bestIdx = -1;
        let bestDomain = null;
        for (let i = 0; i < unassigned.length; i++) {
            const s = unassigned[i];
            const domain = [];
            for (const seat of s.allowedSeats) {
                if (!availableSeats.has(seat)) continue;
                if (context.canPlaceAt(assignment, s, seat)) domain.push(seat);
            }
            if (bestDomain === null || domain.length < bestDomain.length) {
                bestIdx = i;
                bestDomain = domain;
                if (bestDomain.length <= 1) break;
            }
        }

        if (!bestDomain || bestDomain.length === 0) return false;
        const selected = unassigned.splice(bestIdx, 1)[0];
        const seatsToTry = shuffleArray(bestDomain, context.random);

        for (const seatIdx of seatsToTry) {
            assignment[seatIdx] = selected;
            availableSeats.delete(seatIdx);

            let forwardOK = true;
            for (const s of unassigned) {
                let hasCandidate = false;
                for (const seat of s.allowedSeats) {
                    if (!availableSeats.has(seat)) continue;
                    if (context.canPlaceAt(assignment, s, seat)) { hasCandidate = true; break; }
                }
                if (!hasCandidate) { forwardOK = false; break; }
            }

            if (forwardOK && await dfs()) return true;

            assignment[seatIdx] = null;
            availableSeats.add(seatIdx);
            if (stopReason) break;
        }

        unassigned.splice(bestIdx, 0, selected);
        return false;
    }

    const ok = await dfs();
    return { assignment: ok ? assignment : null, stopReason: ok ? null : stopReason || 'impossible' };
}
async function runPhaseAInitialSolutions(maxStarts, timelineContext, backtrackingContext) {
    const initialSolutions = [];
    let stopReason = null;
    for (let attempt = 0; attempt < maxStarts; attempt++) {
        if (isShuffleCancelled) return null;
        if (!hasSearchTimeRemaining(timelineContext)) { stopReason = 'time'; break; }
        showProgressModal(`初期解を構築中 (${attempt + 1}/${maxStarts})...`, timelineContext);
        await yieldToBrowser();
        const result = await buildInitialByBacktracking(attempt, backtrackingContext);
        if (result.assignment) initialSolutions.push(result.assignment);
        else {
            stopReason = result.stopReason;
            if (stopReason === 'cancelled') return null;
            if (stopReason !== 'nodes') break;
        }
    }
    return { initialSolutions, stopReason };
}

/** 同じ生徒が同じ席にいる数ではなく、席の割り当てが異なる数を返す。大きいほど多様。 */
function getAssignmentSeatDifference(left, right) {
    let difference = 0;
    for (let seatIdx = 0; seatIdx < TOTAL_SEATS; seatIdx++) {
        const leftId = left[seatIdx] ? left[seatIdx].id : null;
        const rightId = right[seatIdx] ? right[seatIdx].id : null;
        if (leftId !== rightId) difference++;
    }
    return difference;
}

/**
 * 初期解プールから、品質上位を残しつつ、それらから最も離れた配置を貪欲に追加する。
 * 多様候補は「選ばれた候補のどれとも十分に違う」ことを優先し、同率なら品質で決める。
 */
function selectDiverseSearchEntries(entries, eliteCountLimit, diverseCountLimit) {
    const ranked = entries
        .map((entry, originalIndex) => Object.assign({}, entry, { originalIndex }))
        .sort((left, right) => compareSoftConstraintEvaluations(left.details, right.details) || left.originalIndex - right.originalIndex);
    const eliteCount = Math.min(eliteCountLimit, ranked.length);
    const selected = ranked.slice(0, eliteCount);
    const remaining = ranked.slice(eliteCount);
    const targetCount = Math.min(ranked.length, eliteCountLimit + diverseCountLimit);

    while (selected.length < targetCount && remaining.length > 0) {
        let bestRemainingIndex = 0;
        let greatestNearestDifference = -1;
        for (let index = 0; index < remaining.length; index++) {
            const candidate = remaining[index];
            const nearestDifference = Math.min(...selected.map(chosen => getAssignmentSeatDifference(candidate.assignment, chosen.assignment)));
            const currentBest = remaining[bestRemainingIndex];
            const isMoreDiverse = nearestDifference > greatestNearestDifference;
            const isSameDiversityButHigherQuality = nearestDifference === greatestNearestDifference
                && compareSoftConstraintEvaluations(candidate.details, currentBest.details) < 0;
            if (isMoreDiverse || isSameDiversityButHigherQuality) {
                bestRemainingIndex = index;
                greatestNearestDifference = nearestDifference;
            }
        }
        selected.push(remaining.splice(bestRemainingIndex, 1)[0]);
    }

    return {
        entries: selected,
        eliteCount,
        diverseCount: selected.length - eliteCount
    };
}

function selectInitialSolutionsForAnnealing(initialSolutions, evaluateAssignment) {
    return selectDiverseSearchEntries(
        initialSolutions.map(assignment => ({ assignment, details: evaluateAssignment(assignment) })),
        SEEDED_SEARCH_BUDGETS.eliteStarts,
        SEEDED_SEARCH_BUDGETS.diverseStarts
    );
}
/**
 * 1本の初期解に対し、1ラウンド分の焼きなましを実行する。
 * 温度は合計ペナルティの悪化量に対して減衰させ、最良解の採用だけは公平性順序で行う。
 */
async function runPhaseBSimulatedAnnealing(initialAssign, runIdx, runTotal, context, proposalBudget = SEEDED_SEARCH_BUDGETS.annealingProposalsPerStart) {
    let currentAssign = [...initialAssign];
    const initialDetails = context.evaluateAssignment(currentAssign);
    let currentScore = initialDetails.totalScore;
    let currentDetails = initialDetails;
    let bestDetails = initialDetails;
    let finalScore = bestDetails.totalScore;
    let bestAssign = [...currentAssign];
    const swappableIndicesLocal = collectSwappableIndices(currentAssign);

    let swapTrials = 0, swapImprovements = 0, acceptedWorse = 0, loopCount = 0;
    let threeCycleTrials = 0, threeCycleImprovements = 0, threeCycleAcceptedWorse = 0;
    let twoPairTrials = 0, twoPairCandidates = 0, twoPairImprovements = 0, twoPairAcceptedWorse = 0;

    for (let proposalIndex = 0; proposalIndex < proposalBudget && currentScore > 0 && hasSearchTimeRemaining(context.safetyContext); proposalIndex++) {
        if (isShuffleCancelled) return null;
        if (swappableIndicesLocal.length < 2) break;
        let candidate;
        let candidateDetails;
        let isThreeCycle = false;
        let isTwoPairReorganization = false;

        const useTwoPairReorganization = (proposalIndex + 1) % TWO_PAIR_REORGANIZE_EVERY_NTH_PROPOSAL === 0;
        const useThreeCycle = !useTwoPairReorganization && (proposalIndex + 1) % THREE_CYCLE_EVERY_NTH_PROPOSAL === 0;
        if (useTwoPairReorganization) {
            const chosenGroups = chooseTwoPairGroupsForReorganization(currentAssign, currentDetails, context.twoPairRandom);
            if (!chosenGroups) continue;
            const candidates = createTwoPairReorganizationCandidates(currentAssign, ...chosenGroups);
            const selected = selectBestHardValidCandidate(candidates, context.isAssignmentHardValid, context.evaluateAssignment, currentDetails);
            twoPairTrials++;
            twoPairCandidates += selected.hardValidCount;
            if (!selected.candidate) continue;
            candidate = selected.candidate;
            candidateDetails = selected.details;
            isTwoPairReorganization = true;
        } else if (useThreeCycle) {
            const eligibleIndices = collectThreeCycleEligibleIndices(currentAssign);
            const chosenIndices = chooseThreeDistinctIndices(eligibleIndices, context.threeCycleRandom);
            if (!chosenIndices) continue;
            const [idxA, idxB, idxC] = chosenIndices;
            candidate = createThreeCycleCandidate(currentAssign, idxA, idxB, idxC);
            if (!candidate) continue;
            threeCycleTrials++;
            isThreeCycle = true;
        } else {
            let r1 = Math.floor(context.random() * swappableIndicesLocal.length);
            let r2 = Math.floor(context.random() * swappableIndicesLocal.length);
            if (r1 === r2) continue;
            const idx1 = swappableIndicesLocal[r1], idx2 = swappableIndicesLocal[r2];
            const s1 = currentAssign[idx1], s2 = currentAssign[idx2];
            if (!context.canSwapByCheckerboardRule(s1, s2)) continue;
            candidate = createTwoSwapCandidate(currentAssign, idx1, idx2);
            swapTrials++;
        }

        // 2席交換・3人循環とも、採用前に配置全体の絶対制約と生徒の完全性を検証する。
        if (!isTwoPairReorganization && !context.isAssignmentHardValid(candidate)) continue;

        if (!candidateDetails) candidateDetails = context.evaluateAssignment(candidate);
        const candidateScore = candidateDetails.totalScore;
        const elapsedRatio = (proposalIndex + 1) / proposalBudget;
        const t0 = 1800, t1 = 1;
        const temperature = Math.max(t1, t0 * Math.pow(t1 / t0, elapsedRatio));
        const scoreDelta = candidateScore - currentScore;
        const acceptWorse = scoreDelta > 0 && context.random() < Math.exp(-scoreDelta / temperature);

        if (scoreDelta <= 0 || acceptWorse) {
            currentAssign = candidate;
            currentScore = candidateScore;
            currentDetails = candidateDetails;
            if (scoreDelta > 0) {
                if (isTwoPairReorganization) twoPairAcceptedWorse++;
                else if (isThreeCycle) threeCycleAcceptedWorse++;
                else acceptedWorse++;
            }
        }

        // 移動は合計点の地形を使い、最良解の保存だけは個人負担の公平性で選ぶ。
        if (compareSoftConstraintEvaluations(candidateDetails, bestDetails) < 0) {
            bestDetails = candidateDetails;
            finalScore = bestDetails.totalScore;
            bestAssign = [...candidate];
            if (isTwoPairReorganization) twoPairImprovements++;
            else if (isThreeCycle) threeCycleImprovements++;
            else swapImprovements++;
        }

        loopCount++;
        if (loopCount % SEEDED_SEARCH_BUDGETS.yieldEveryProposals === 0) {
            context.showProgress({
                phase: `${context.phaseName || '焼きなまし'} ${runIdx + 1}/${runTotal}`,
                trials: swapTrials,
                score: finalScore
            }, context.safetyContext, context.formatProgressDetails(bestDetails));
            await yieldToBrowser();
        }
    }

    return {
        bestAssign,
        bestDetails,
        finalScore,
        swapTrials,
        swapImprovements,
        acceptedWorse,
        threeCycleTrials,
        threeCycleImprovements,
        threeCycleAcceptedWorse,
        twoPairTrials,
        twoPairCandidates,
        twoPairImprovements,
        twoPairAcceptedWorse
    };
}
async function runPhaseBMultiStart(initialSolutions, annealingContext) {
    let swapTrials = 0, swapImprovements = 0, acceptedWorse = 0;
    let threeCycleTrials = 0, threeCycleImprovements = 0, threeCycleAcceptedWorse = 0;
    let twoPairTrials = 0, twoPairCandidates = 0, twoPairImprovements = 0, twoPairAcceptedWorse = 0;
    const saResults = [];
    const k = initialSolutions.length;
    for (let i = 0; i < k; i++) {
        if (isShuffleCancelled) return null;
        await yieldToBrowser();
        if (!hasSearchTimeRemaining(annealingContext.safetyContext)) break;
        const res = await runPhaseBSimulatedAnnealing(initialSolutions[i], i, k, annealingContext);
        if (!res) return null;
        saResults.push(res);
        swapTrials += res.swapTrials;
        swapImprovements += res.swapImprovements;
        acceptedWorse += res.acceptedWorse;
        threeCycleTrials += res.threeCycleTrials;
        threeCycleImprovements += res.threeCycleImprovements;
        threeCycleAcceptedWorse += res.threeCycleAcceptedWorse;
        twoPairTrials += res.twoPairTrials;
        twoPairCandidates += res.twoPairCandidates;
        twoPairImprovements += res.twoPairImprovements;
        twoPairAcceptedWorse += res.twoPairAcceptedWorse;
    }
    return { saResults, swapTrials, swapImprovements, acceptedWorse, threeCycleTrials, threeCycleImprovements, threeCycleAcceptedWorse, twoPairTrials, twoPairCandidates, twoPairImprovements, twoPairAcceptedWorse, k };
}
async function runPhaseCHillClimb(bestAssign, bestDetails, safetyContext, random, threeCycleRandom, twoPairRandom, evaluateAssignment, swapValidators, hasWindowEdge, hasCorridorEdge) {
    let finalScore = bestDetails.totalScore;
    const swappableIndices = collectSwappableIndices(bestAssign);
    let hillLoop = 0;
    let swapTrials = 0, swapImprovements = 0, threeCycleTrials = 0, threeCycleImprovements = 0;
    let twoPairTrials = 0, twoPairCandidates = 0, twoPairImprovements = 0;
    for (let proposalIndex = 0; proposalIndex < SEEDED_SEARCH_BUDGETS.hillProposals && finalScore > 0 && hasSearchTimeRemaining(safetyContext); proposalIndex++) {
        if (isShuffleCancelled) return null;
        if (swappableIndices.length < 2) break;
        let candidate;
        let candidateDetails;
        let isThreeCycle = false;
        let isTwoPairReorganization = false;
        const useTwoPairReorganization = (proposalIndex + 1) % HILL_TWO_PAIR_REORGANIZE_EVERY_NTH_PROPOSAL === 0;
        const useThreeCycle = !useTwoPairReorganization && (proposalIndex + 1) % THREE_CYCLE_EVERY_NTH_PROPOSAL === 0;
        if (useTwoPairReorganization) {
            const chosenGroups = chooseTwoPairGroupsForReorganization(bestAssign, bestDetails, twoPairRandom);
            if (!chosenGroups) continue;
            const candidates = createTwoPairReorganizationCandidates(bestAssign, ...chosenGroups);
            const selected = selectBestHardValidCandidate(candidates, swapValidators.isAssignmentHardValid, evaluateAssignment, bestDetails);
            twoPairTrials++;
            twoPairCandidates += selected.hardValidCount;
            if (!selected.candidate) continue;
            candidate = selected.candidate;
            candidateDetails = selected.details;
            isTwoPairReorganization = true;
        } else if (useThreeCycle) {
            const chosenIndices = chooseThreeDistinctIndices(collectThreeCycleEligibleIndices(bestAssign), threeCycleRandom);
            if (!chosenIndices) continue;
            candidate = createThreeCycleCandidate(bestAssign, ...chosenIndices);
            if (!candidate) continue;
            threeCycleTrials++;
            isThreeCycle = true;
        } else {
            let r1 = Math.floor(random() * swappableIndices.length), r2 = Math.floor(random() * swappableIndices.length);
            if (r1 === r2) continue;
            const idx1 = swappableIndices[r1], idx2 = swappableIndices[r2];
            const s1 = bestAssign[idx1], s2 = bestAssign[idx2];
            if (!swapValidators.canSwapByCheckerboardRule(s1, s2)) continue;
            candidate = createTwoSwapCandidate(bestAssign, idx1, idx2);
            swapTrials++;
        }
        // ヒルクライムでも候補の採用前に、全絶対制約と重複・漏れを検証する。
        if (!isTwoPairReorganization && !swapValidators.isAssignmentHardValid(candidate)) continue;
        if (!candidateDetails) candidateDetails = evaluateAssignment(candidate);
        if (compareSoftConstraintEvaluations(candidateDetails, bestDetails) < 0) {
            bestAssign = candidate;
            bestDetails = candidateDetails;
            finalScore = bestDetails.totalScore;
            if (isTwoPairReorganization) twoPairImprovements++;
            else if (isThreeCycle) threeCycleImprovements++;
            else swapImprovements++;
        }
        hillLoop++;
        if (hillLoop % SEEDED_SEARCH_BUDGETS.yieldEveryProposals === 0) {
            showProgressModal({ phase: '最終微調整中', score: finalScore }, safetyContext, formatConstraintProgressHtml(bestDetails, hasWindowEdge, hasCorridorEdge));
            await yieldToBrowser();
        }
    }
    return { bestAssign, bestDetails, finalScore, swapTrials, swapImprovements, threeCycleTrials, threeCycleImprovements, twoPairTrials, twoPairCandidates, twoPairImprovements };
}
/** 非ゼロ解だけに行う再加熱。6経路を短く見極めてから、上位2＋多様1へ集中する。 */
async function runPhaseDTimePriorityReheats(bestAssign, bestDetails, reheatStartAssignments, annealingContext) {
    let reheats = 0;
    let swapTrials = 0, swapImprovements = 0, acceptedWorse = 0;
    let threeCycleTrials = 0, threeCycleImprovements = 0, threeCycleAcceptedWorse = 0;
    let twoPairTrials = 0, twoPairCandidates = 0, twoPairImprovements = 0, twoPairAcceptedWorse = 0;
    const scoutContext = Object.assign({}, annealingContext, { phaseName: '再加熱候補を評価中' });
    const focusedContext = Object.assign({}, annealingContext, { phaseName: '再加熱を絞込中' });
    const restartAssignments = reheatStartAssignments.map(assignment => [...assignment]);
    if (restartAssignments.length === 0) restartAssignments.push([...bestAssign]);

    const addResultStats = result => {
        swapTrials += result.swapTrials;
        swapImprovements += result.swapImprovements;
        acceptedWorse += result.acceptedWorse;
        threeCycleTrials += result.threeCycleTrials;
        threeCycleImprovements += result.threeCycleImprovements;
        threeCycleAcceptedWorse += result.threeCycleAcceptedWorse;
        twoPairTrials += result.twoPairTrials;
        twoPairCandidates += result.twoPairCandidates;
        twoPairImprovements += result.twoPairImprovements;
        twoPairAcceptedWorse += result.twoPairAcceptedWorse;
    };
    const adoptGlobalBest = result => {
        if (compareSoftConstraintEvaluations(result.bestDetails, bestDetails) >= 0) return false;
        bestAssign = result.bestAssign;
        bestDetails = result.bestDetails;
        return true;
    };

    const scoutEntries = [];
    for (let index = 0; index < restartAssignments.length && bestDetails.totalScore > 0 && hasSearchTimeRemaining(annealingContext.safetyContext); index++) {
        const result = await runPhaseBSimulatedAnnealing(restartAssignments[index], index, restartAssignments.length, scoutContext, SEEDED_SEARCH_BUDGETS.reheatScoutProposalsPerStart);
        if (!result) return null;
        reheats++;
        addResultStats(result);
        adoptGlobalBest(result);
        scoutEntries.push({ assignment: [...result.bestAssign], details: result.bestDetails });
        await yieldToBrowser();
    }

    const focusedSelection = selectDiverseSearchEntries(
        scoutEntries.length > 0 ? scoutEntries : [{ assignment: [...bestAssign], details: bestDetails }],
        SEEDED_SEARCH_BUDGETS.reheatFocusedEliteStarts,
        SEEDED_SEARCH_BUDGETS.reheatFocusedDiverseStarts
    );
    const focusedEntries = focusedSelection.entries;
    let focusedSweeps = 0;
    let stoppedForStagnation = false;
    for (let sweep = 0; sweep < SEEDED_SEARCH_BUDGETS.reheatFocusedMaxSweeps && bestDetails.totalScore > 0 && hasSearchTimeRemaining(annealingContext.safetyContext); sweep++) {
        let sweepImproved = false;
        for (let index = 0; index < focusedEntries.length && bestDetails.totalScore > 0 && hasSearchTimeRemaining(annealingContext.safetyContext); index++) {
            const entry = focusedEntries[index];
            const result = await runPhaseBSimulatedAnnealing(entry.assignment, index, focusedEntries.length, focusedContext, SEEDED_SEARCH_BUDGETS.reheatFocusedProposalsPerStart);
            if (!result) return null;
            reheats++;
            addResultStats(result);
            entry.assignment = [...result.bestAssign];
            entry.details = result.bestDetails;
            if (adoptGlobalBest(result)) sweepImproved = true;
            await yieldToBrowser();
        }
        focusedSweeps++;
        if (!sweepImproved) {
            stoppedForStagnation = true;
            break;
        }
    }

    return {
        bestAssign,
        bestDetails,
        finalScore: bestDetails.totalScore,
        reheats,
        scoutRouteCount: scoutEntries.length,
        focusedRouteCount: focusedEntries.length,
        focusedSweeps,
        stoppedForStagnation,
        swapTrials,
        swapImprovements,
        acceptedWorse,
        threeCycleTrials,
        threeCycleImprovements,
        threeCycleAcceptedWorse,
        twoPairTrials,
        twoPairCandidates,
        twoPairImprovements,
        twoPairAcceptedWorse
    };
}

/** 残る不利益の当事者が座る可動席。空なら通常の可動席へ退避する。 */
function collectPenaltyFocusedIndices(assignment, details) {
    const penalized = new Set(Object.entries(details.studentPenaltyById || {})
        .filter(([, points]) => Number(points) > 0)
        .map(([studentId]) => studentId));
    return collectSwappableIndices(assignment).filter(seatIdx => assignment[seatIdx] && penalized.has(assignment[seatIdx].id));
}

function chooseTargetedThreeCycleIndices(assignment, details, random) {
    const all = collectThreeCycleEligibleIndices(assignment);
    const focused = collectPenaltyFocusedIndices(assignment, details);
    if (all.length < 3) return null;
    if (focused.length === 0 || random() >= 0.85) return chooseThreeDistinctIndices(all, random);
    const first = focused[Math.floor(random() * focused.length)];
    const remaining = all.filter(seatIdx => seatIdx !== first);
    const tail = chooseTwoDistinctItems(remaining, random);
    return tail ? [first, ...tail] : null;
}

/** 残る違反の当事者を優先して、改善のみを採用する局所修復。 */
async function runPhaseETargetedRepair(bestAssign, bestDetails, safetyContext, random, threeCycleRandom, twoPairRandom, evaluateAssignment, swapValidators, hasWindowEdge, hasCorridorEdge) {
    let finalScore = bestDetails.totalScore;
    let repairLoop = 0;
    let swapTrials = 0, swapImprovements = 0, threeCycleTrials = 0, threeCycleImprovements = 0;
    let twoPairTrials = 0, twoPairCandidates = 0, twoPairImprovements = 0;
    for (let proposalIndex = 0; proposalIndex < SEEDED_SEARCH_BUDGETS.targetedRepairProposals && finalScore > 0 && hasSearchTimeRemaining(safetyContext); proposalIndex++) {
        if (isShuffleCancelled) return null;
        const swappableIndices = collectSwappableIndices(bestAssign);
        if (swappableIndices.length < 2) break;
        const focusedIndices = collectPenaltyFocusedIndices(bestAssign, bestDetails);
        let candidate;
        let candidateDetails;
        let isThreeCycle = false;
        let isTwoPairReorganization = false;
        const useTwoPairReorganization = (proposalIndex + 1) % HILL_TWO_PAIR_REORGANIZE_EVERY_NTH_PROPOSAL === 0;
        const useThreeCycle = !useTwoPairReorganization && (proposalIndex + 1) % THREE_CYCLE_EVERY_NTH_PROPOSAL === 0;
        if (useTwoPairReorganization) {
            const chosenGroups = chooseTwoPairGroupsForReorganization(bestAssign, bestDetails, twoPairRandom);
            if (!chosenGroups) continue;
            const candidates = createTwoPairReorganizationCandidates(bestAssign, ...chosenGroups);
            const selected = selectBestHardValidCandidate(candidates, swapValidators.isAssignmentHardValid, evaluateAssignment, bestDetails);
            twoPairTrials++;
            twoPairCandidates += selected.hardValidCount;
            if (!selected.candidate) continue;
            candidate = selected.candidate;
            candidateDetails = selected.details;
            isTwoPairReorganization = true;
        } else if (useThreeCycle) {
            const chosenIndices = chooseTargetedThreeCycleIndices(bestAssign, bestDetails, threeCycleRandom);
            if (!chosenIndices) continue;
            candidate = createThreeCycleCandidate(bestAssign, ...chosenIndices);
            if (!candidate) continue;
            threeCycleTrials++;
            isThreeCycle = true;
        } else {
            const firstPool = focusedIndices.length > 0 && random() < 0.85 ? focusedIndices : swappableIndices;
            const idx1 = firstPool[Math.floor(random() * firstPool.length)];
            const remaining = swappableIndices.filter(seatIdx => seatIdx !== idx1);
            if (remaining.length === 0) continue;
            const idx2 = remaining[Math.floor(random() * remaining.length)];
            const s1 = bestAssign[idx1], s2 = bestAssign[idx2];
            if (!swapValidators.canSwapByCheckerboardRule(s1, s2)) continue;
            candidate = createTwoSwapCandidate(bestAssign, idx1, idx2);
            swapTrials++;
        }
        if (!isTwoPairReorganization && !swapValidators.isAssignmentHardValid(candidate)) continue;
        if (!candidateDetails) candidateDetails = evaluateAssignment(candidate);
        if (compareSoftConstraintEvaluations(candidateDetails, bestDetails) < 0) {
            bestAssign = candidate;
            bestDetails = candidateDetails;
            finalScore = bestDetails.totalScore;
            if (isTwoPairReorganization) twoPairImprovements++;
            else if (isThreeCycle) threeCycleImprovements++;
            else swapImprovements++;
        }
        repairLoop++;
        if (repairLoop % SEEDED_SEARCH_BUDGETS.yieldEveryProposals === 0) {
            showProgressModal({ phase: 'ポイントが残る配置を調整中', score: finalScore }, safetyContext, formatConstraintProgressHtml(bestDetails, hasWindowEdge, hasCorridorEdge));
            await yieldToBrowser();
        }
    }
    return { bestAssign, bestDetails, finalScore, swapTrials, swapImprovements, threeCycleTrials, threeCycleImprovements, twoPairTrials, twoPairCandidates, twoPairImprovements };
}

function escapeHtml(str) {
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildProgressMainInner(textOrOpts) {
    if (typeof textOrOpts === 'string') {
        return `<div class="progress-main">${escapeHtml(textOrOpts).replace(/\n/g, '<br>')}</div>`;
    }
    const phase = escapeHtml(textOrOpts.phase || '');
    let stats = '';
    if (textOrOpts.trials != null || textOrOpts.score != null) {
        stats += '<div class="progress-stats-row">';
        if (textOrOpts.trials != null) {
            const t = Number(textOrOpts.trials);
            const trialsStr = Number.isFinite(t) ? t.toLocaleString() : String(textOrOpts.trials);
            stats += `<div class="progress-stat"><span class="progress-stat-label">試行スワップ</span><div class="progress-stat-value-line"><span class="progress-stat-value">${escapeHtml(trialsStr)}</span><span class="progress-stat-unit">回</span></div></div>`;
        }
        if (textOrOpts.score != null) {
            stats += `<div class="progress-stat"><span class="progress-stat-label">総合ポイント</span><div class="progress-stat-value-line"><span class="progress-stat-value">${escapeHtml(String(textOrOpts.score))}</span><span class="progress-stat-unit">点</span></div></div>`;
        }
        stats += '</div>';
    }
    return `<div class="progress-main progress-main-structured"><div class="progress-phase-title">${phase}</div>${stats}</div>`;
}

function showProgressModal(textOrOpts, timelineContext, detailHtml = null, isComplete = false) {
    const elapsedMs = timelineContext && Number.isFinite(timelineContext.totalStartTime)
        ? Math.max(0, performance.now() - timelineContext.totalStartTime)
        : 0;
    const percent = isComplete ? 100 : Math.min(99, (elapsedMs / SEARCH_TIME_LIMIT_MS) * 100);
    const elapsedSeconds = elapsedMs / 1000;
    const timeLabel = isComplete
        ? `探索完了（${elapsedSeconds.toFixed(2)} 秒）`
        : `${elapsedSeconds.toFixed(1)} / ${(SEARCH_TIME_LIMIT_MS / 1000).toFixed(1)} 秒（上限）`;
    document.getElementById('progress-modal').style.display = 'flex';
    const progressBar = document.getElementById('progress-bar');
    progressBar.style.width = percent + '%';
    progressBar.setAttribute('aria-valuenow', String(Math.round(percent)));
    document.getElementById('progress-time-label').textContent = timeLabel;
    const el = document.getElementById('progress-text');
    el.classList.add('progress-text-block');
    const mainInner = buildProgressMainInner(textOrOpts);
    el.innerHTML = detailHtml ? `${mainInner}${detailHtml}` : mainInner;
}
function hideProgressModal() { document.getElementById('progress-modal').style.display = 'none'; }
function cancelShuffleCalculation() { isShuffleCancelled = true; }
function toggleLogDetail(id, btnEl) {
    const el = document.getElementById(id);
    if (!el) return;
    const hidden = getComputedStyle(el).display === 'none';
    el.style.display = hidden ? 'block' : 'none';
    if (btnEl) btnEl.textContent = hidden ? '[ ▲ 詳細 ]' : '[ ▼ 詳細 ]';
}
function closeLogModal() { document.getElementById('log-modal').style.display = 'none'; }

function computeCheckerboardConflictsAt(offset, tempStudents, parsedOverallRules, parsedRuleSet, bounds) {
    const prevOffset = checkerboardOffset;
    checkerboardOffset = offset;
    try {
        const localConflicts = [];
        tempStudents.forEach(s => {
            const personal = parsePersonalRuleConstraints(s.flags);
            if (personal.errors.length > 0) {
                localConflicts.push({ ...s, _parseErrors: personal.errors });
                return;
            }
            s.appliedOverallRules = [];
            parsedOverallRules.forEach(r => { if (studentIdMatchesPrefix(s.id, r.prefix)) s.appliedOverallRules.push(r); });
            s.appliedGlobalNgRules = parsedRuleSet.ngRules;
            const cands = calcAllowedSeatsForStudent(s, true, bounds);
            if (cands.length === 0) localConflicts.push(s);
        });
        return localConflicts;
    } finally {
        checkerboardOffset = prevOffset;
    }
}

/** モーダル内ミニグリッド（教卓 + 市松配色 + a1バッジ + 空席反映） */
function buildCheckerboardMiniGrid(offset) {
    let html = `<div class="cb-mini-wrap">`;
    html += `<div class="cb-mini-desk">教卓</div>`;
    html += `<div class="cb-mini-grid" style="grid-template-columns: repeat(${NUM_COLS}, 22px); grid-template-rows: repeat(${NUM_ROWS}, 18px);">`;
    html += `<span class="cb-a1-badge" title="左上=a1席（教卓側 左端）">a1</span>`;
    for (let i = 0; i < TOTAL_SEATS; i++) {
        if (inactiveSeats.has(i)) {
            html += `<span class="cb-mini-cell cb-inactive"></span>`;
        } else {
            const g = (Math.floor(i / NUM_COLS) + (i % NUM_COLS) + offset) % 2 === 0 ? '男' : '女';
            html += `<span class="cb-mini-cell ${g === '男' ? 'cb-boy' : 'cb-girl'}"></span>`;
        }
    }
    html += `</div></div>`;
    return html;
}

function renderCheckerboardPatternModal({ ok0, ok1, conflicts0, conflicts1 }) {
    const fmt = (arr) => {
        if (!arr.length) return '';
        const lines = arr.slice(0, 4).map(s =>
            s._parseErrors ? `${escapeHtml(s.id)} ${escapeHtml(s.name)}: 備考欄記法エラー`
                           : `${escapeHtml(s.id)} ${escapeHtml(s.name)}（${escapeHtml(s.gender || '?')}）: 候補席0`
        ).join('<br>');
        return lines + (arr.length > 4 ? `<br>…他 ${arr.length - 4} 名` : '');
    };

    const card = (offset, ok, conflicts) => {
        const labelGender = offset === 0 ? '男' : '女';
        const cls = ok ? '' : 'cb-disabled';
        const status = ok
            ? `<div class="cb-status-ok">✓ 配置可能</div>`
            : `<div class="cb-status-ng">⚠ 配置不能<br>${fmt(conflicts)}</div>`;
        const button = ok
            ? `<button class="btn" onclick="selectCheckerboardPattern(${offset})">この枠で実行</button>`
            : `<button class="btn btn-outline" disabled style="cursor:not-allowed;">使用不可</button>`;
        return `
          <div class="cb-option-card ${cls}">
            <div class="cb-option-title">左上=${labelGender}</div>
            ${buildCheckerboardMiniGrid(offset)}
            ${status}
            ${button}
          </div>`;
    };

    document.getElementById('checkerboard-pattern-options').innerHTML =
        card(0, ok0, conflicts0) + card(1, ok1, conflicts1);
}

function openCheckerboardPatternModal() {
    if (isCalculating) return;
    clearManualMoveSelection({ render: false, hideMessage: false });
    guardBothEdgesWindowForShuffle(() => openCheckerboardPatternModalImpl());
}

function openCheckerboardPatternModalImpl() {
    hideAlert();

    if (currentStudents.length === 0) return showAlert('名簿が空です。名簿管理タブから入力してください。');

    const ruleError = getRosterRuleError();
    if (ruleError) return showAlert(ruleError);
    const parsedRuleSet = parseOverallRulesText(document.getElementById('overall-rules').value);

    const activeCount = TOTAL_SEATS - inactiveSeats.size;
    const tempStudents = JSON.parse(JSON.stringify(currentStudents));
    if (tempStudents.length > activeCount) {
        return showAlert(`エラー：生徒数（${tempStudents.length}）が有効座席（${activeCount}）を上回っています。`);
    }

    const bounds = getGridBoundaries();
    const conflicts0 = computeCheckerboardConflictsAt(0, tempStudents, parsedRuleSet.placementRules, parsedRuleSet, bounds);
    const conflicts1 = computeCheckerboardConflictsAt(1, tempStudents, parsedRuleSet.placementRules, parsedRuleSet, bounds);
    const ok0 = conflicts0.length === 0;
    const ok1 = conflicts1.length === 0;

    renderCheckerboardPatternModal({ ok0, ok1, conflicts0, conflicts1 });
    document.getElementById('checkerboard-pattern-modal').style.display = 'flex';
}

function selectCheckerboardPattern(offset) {
    document.getElementById('checkerboard-pattern-modal').style.display = 'none';
    checkerboardOffset = offset;
    invalidateManualSwapEvalCache();
    prepareShuffle(true, { skipEdgeGuard: true });
}

function cancelCheckerboardPattern() {
    document.getElementById('checkerboard-pattern-modal').style.display = 'none';
}

/**
 * 例外席選択中に「反転を禁止すべき座席」を算出する。
 * 条件：
 *   - その席が個人備考欄 @(席,...) または全体ルール @prefix(席,...) で名指しされている
 *   - かつ、その指定先の生徒の性別が、現在の市松配色での席のデフォルト性別と一致する
 * （列指定 @(a) や行指定 @(1) は反転しても他席で代替可能なケースが多いので保護対象外）
 */
function computeProtectedExceptionSeats() {
    const result = new Set();
    const rulesEl = document.getElementById('overall-rules');
    const parsedRuleSet = parseOverallRulesText(rulesEl ? rulesEl.value.trim() : '');
    currentStudents.forEach(s => {
        if (!s.gender) return;
        const personal = parsePersonalRuleConstraints(s.flags || '');
        personal.seats.forEach(seatIdx => {
            if (getDefaultSeatGender(seatIdx) === s.gender) result.add(seatIdx);
        });
        parsedRuleSet.placementRules.forEach(rule => {
            if (rule.kind !== 'seat') return;
            if (!s.id || !studentIdMatchesPrefix(s.id, rule.prefix)) return;
            rule.values.forEach(seatIdx => {
                if (getDefaultSeatGender(seatIdx) === s.gender) result.add(seatIdx);
            });
        });
    });
    return result;
}

/** 保護席をクリックした時の短時間フラッシュ（不可を視覚的に伝える） */
function flashProtectedSeat(seatEl) {
    if (!seatEl) return;
    seatEl.classList.remove('protected-flash');
    void seatEl.offsetWidth; // reflow を強制してアニメーションを再起動
    seatEl.classList.add('protected-flash');
}

// NOTE: 既存挙動を維持するため、以降のロジックは元実装を保っています。
// --- 以降は元の関数をそのまま配置 ---
// (prepareShuffle 〜 hideAlert)

async function prepareShuffle(isCheckerboard, opts = {}) {
    if (isCalculating) return;
    if (!opts.skipEdgeGuard) {
        guardBothEdgesWindowForShuffle(() => { prepareShuffle(isCheckerboard, { skipEdgeGuard: true }); });
        return;
    }
    if (currentStudents.length === 0) return showAlert('名簿が空です。名簿管理タブから入力してください。');
    const ruleError = getRosterRuleError();
    if (ruleError) return showAlert(ruleError);
    const shuffleRun = createShuffleRun();
    if (!shuffleRun) return;
    clearManualMoveSelection({ render: false, hideMessage: false });
    shuffleRun.isCheckerboard = Boolean(isCheckerboard);
    isShuffleCancelled = false;
    activeShuffleRun = shuffleRun;
    isCalculating = true; hideAlert(); setActionButtons(false, false);
    // 非市松シャッフルではオフセットを使わないため確実に0へ。市松モードは openCheckerboardPatternModal が事前にセット済み。
    if (!isCheckerboard) checkerboardOffset = 0;
    invalidateManualSwapEvalCache();
    cancelExceptionMode();

    const tempStudents = JSON.parse(JSON.stringify(currentStudents));
    const rulesText = document.getElementById('overall-rules').value.trim();
    const parsedRuleSet = parseOverallRulesText(rulesText);
    assignPlacementRulesToStudents(tempStudents, parsedRuleSet);
    const activeCount = TOTAL_SEATS - inactiveSeats.size;
    if (tempStudents.length > activeCount) { isCalculating = false; return showAlert(`エラー：生徒数（${tempStudents.length}）が有効座席（${activeCount}）を上回っています。`); }

    const bounds = getGridBoundaries();
    const conflicts = tempStudents.filter(s => !calcAllowedSeatsForStudent(s, isCheckerboard, bounds).length);
    if (conflicts.length > 0) {
        isCalculating = false;
        const detail = conflicts.slice(0, 5).map(s => `${s.id} ${s.name}`).join('、');
        showAlert(`配置できません：必須ルール（備考欄／全体ルール／市松）により候補席がない生徒がいます。\n${detail}${conflicts.length > 5 ? ' ほか' : ''}`);
        return;
    }
    if (isCheckerboard) checkGenderBalance(tempStudents); else await executeSmartShuffle(tempStudents, false, shuffleRun);
}

function checkGenderBalance(tempStudents) {
    let boys = 0, girls = 0, boySeats = 0, girlSeats = 0;
    tempStudents.forEach(s => { if (s.gender === '男') boys++; if (s.gender === '女') girls++; });
    for (let i = 0; i < TOTAL_SEATS; i++) if (!inactiveSeats.has(i)) { getDefaultSeatGender(i) === '男' ? boySeats++ : girlSeats++; }
    const boyDiff = boys - boySeats, girlDiff = girls - girlSeats;
    if (boyDiff > 0) showExceptionModal('男', boyDiff, tempStudents);
    else if (girlDiff > 0) showExceptionModal('女', girlDiff, tempStudents);
    else executeSmartShuffle(tempStudents, true, activeShuffleRun);
}

function showExceptionModal(targetGender, count, tempStudents) {
    isCalculating = false; exceptionMode = true; document.body.classList.add('exception-mode-active');
    targetExceptionGender = targetGender; requiredExceptions = count; currentExceptions.clear(); pendingStudents = tempStudents;
    const oppositeLabel = targetGender === '男' ? '女の枠' : '男の枠';
    document.getElementById('modal-text').innerHTML = `${targetGender}の生徒が <b>${count}名</b> 多いです。<br><br>盤面の ${oppositeLabel} をクリックし、<br>市松の通常の区分と異なる生徒が座る<br>「例外席」を ${count}つ選んでください。`;
    document.getElementById('modal-overlay').style.display = 'flex';
}

function cancelExceptionMode() {
    // startExceptionSelection() が呼ばれていた場合、座席DOMの子要素（.seat-content / .seat-label）が
    // クリアされた状態のまま残る。renderAssignments は子要素が無い座席をスキップするため、
    // gender-boy/gender-girl クラスが残ってピンク・水色のままになってしまう。
    // ここで initGrid して構造を再生成することで、市松シャッフル前の状態に確実に戻す。
    const wasExceptionPhase = exceptionMode || document.body.classList.contains('exception-mode-active');
    document.getElementById('modal-overlay').style.display = 'none';
    exceptionMode = false;
    document.body.classList.remove('exception-mode-active');
    targetExceptionGender = '';
    requiredExceptions = 0;
    currentExceptions.clear();
    protectedExceptionSeats.clear();
    pendingStudents = null;
    isCalculating = false;
    hideAlert();
    if (wasExceptionPhase) {
        initGrid();
        inactiveSeats.forEach(idx => {
            const el = getSeatElement(idx);
            if (el) el.classList.add('inactive');
        });
    }
    renderAssignments();
}

function startExceptionSelection() {
    clearManualMoveSelection({ render: false, hideMessage: false });
    document.getElementById('modal-overlay').style.display = 'none';
    protectedExceptionSeats = computeProtectedExceptionSeats();
    for (let i = 0; i < TOTAL_SEATS; i++) {
        const seatElement = getSeatElement(i);
        seatElement.innerHTML = ''; seatElement.className = 'seat';
        if (!inactiveSeats.has(i)) seatElement.classList.add(getDefaultSeatGender(i) === '男' ? 'gender-boy' : 'gender-girl');
        if (protectedExceptionSeats.has(i)) seatElement.classList.add('protected-exception');
    }
    updateExceptionMessage();
}

function updateExceptionMessage() {
    const remain = requiredExceptions - currentExceptions.size;
    if (remain > 0) {
        const lockNote = protectedExceptionSeats.size > 0
            ? '\n🔒 マークの席は座席固定指定のため反転できません'
            : '';
        showAlert(`【市松モード例外選択】 盤面をクリックして、例外席をあと ${remain}つ 選んでください。${lockNote}`, 'info', {
            label: '中止して戻る',
            onClick: cancelExceptionMode
        });
    } else {
        exceptionMode = false; document.body.classList.remove('exception-mode-active'); hideAlert();
        initGrid();
        inactiveSeats.forEach(idx => { getSeatElement(idx).classList.add('inactive'); });
        isCalculating = true; executeSmartShuffle(pendingStudents, true, activeShuffleRun);
    }
}

function showLogModal() {
    if(!lastShuffleLog) return;
    const log = lastShuffleLog;
    const d = log.details || {};
    const hidePoints = ['off','no-history','unchecked'].includes(log.redesignSearch?.scoringStatus);
    let html = `
        <div class="log-section">
            <h3>配置調整の処理記録</h3>
            <ul class="log-list">
                <li>・総計算時間：<b>${log.totalTime.toFixed(2)} 秒</b> ${hidePoints ? '' : '（ポイントが残る場合は約20秒まで調整。0なら早期終了）'}</li>
                <li>・初期解生成（MRVバックトラッキング）：<b>${(log.phaseATime || 0).toFixed(2)} 秒</b>${log.initialSolutionRuns != null ? `（生成 <b>${log.initialSolutionRuns}</b> 通り）` : (log.multiStartRuns != null ? `（生成 <b>${log.multiStartRuns}</b> 通り）` : '')}</li>
                <li>・焼きなまし探索（SA）：<b>${(log.phaseBTime || 0).toFixed(2)} 秒</b>${log.annealingStartRuns != null ? `（上位 <b>${log.eliteStartRuns}</b> 通り＋多様 <b>${log.diverseStartRuns}</b> 通りの計 <b>${log.annealingStartRuns}</b> 通り／エリートは選抜内第 <b>${(log.eliteIndex ?? 0) + 1}</b>）` : (log.multiStartRuns != null ? `（エリートは<b>第 ${(log.eliteIndex ?? 0) + 1}</b> 通り）` : '')}</li>
                <li>・最終微調整（山登り）：<b>${(log.phaseCTime || 0).toFixed(2)} 秒</b></li>
                ${log.phaseDTime != null ? `<li>・段階的な再調整：<b>${log.phaseDTime.toFixed(2)} 秒</b>${log.reheatRuns ? `（短縮評価 ${log.reheatScoutRouteCount || 0} 経路 → 上位 ${log.reheatFocusedRouteCount || 0} 経路を ${log.reheatFocusedSweeps || 0} 巡${log.reheatStoppedForStagnation ? '／停滞で終了' : ''}）` : '（ポイント0のため不要）'}</li>` : ''}
                ${log.phaseETime != null ? `<li>・ポイントが残る配置の調整：<b>${log.phaseETime.toFixed(2)} 秒</b>（交換 ${(log.targetedSwapTrials || 0).toLocaleString()}回・改善 ${(log.targetedSwapImprovements || 0).toLocaleString()}回／3人循環 ${(log.targetedThreeCycleTrials || 0).toLocaleString()}回・改善 ${(log.targetedThreeCycleImprovements || 0).toLocaleString()}回／2ペア4人再配置 ${(log.targetedTwoPairTrials || 0).toLocaleString()}回・改善 ${(log.targetedTwoPairImprovements || 0).toLocaleString()}回）</li>` : ''}
                <li>・試行スワップ：<b>${(log.swapTrials || 0).toLocaleString()}回</b>（悪化受理 ${(log.acceptedWorse || 0).toLocaleString()}回）</li>
                ${log.threeCycleTrials != null ? `<li>・3人循環：<b>${log.threeCycleTrials.toLocaleString()}回</b>（SAでの改善 ${(log.threeCycleImprovements || 0).toLocaleString()}回、悪化受理 ${(log.threeCycleAcceptedWorse || 0).toLocaleString()}回／山登りでの試行 ${(log.hillThreeCycleTrials || 0).toLocaleString()}回、改善 ${(log.hillThreeCycleImprovements || 0).toLocaleString()}回）</li>` : ''}
                ${log.twoPairTrials != null ? `<li>・2ペア4人再配置：<b>${log.twoPairTrials.toLocaleString()}回</b>（有効候補 ${(log.twoPairCandidates || 0).toLocaleString()}通り、SAでの改善 ${(log.twoPairImprovements || 0).toLocaleString()}回、悪化受理 ${(log.twoPairAcceptedWorse || 0).toLocaleString()}回／山登りでの試行 ${(log.hillTwoPairTrials || 0).toLocaleString()}回、有効候補 ${(log.hillTwoPairCandidates || 0).toLocaleString()}通り、改善 ${(log.hillTwoPairImprovements || 0).toLocaleString()}回）</li>` : ''}
                ${hidePoints ? '' : `<li>・最終評価順序：<b>最大個人ポイント → 個人ポイントの分布 → 総合ポイント</b></li>
                <li style="padding-left: 15px; font-weight:bold;">最大個人ポイント：<span style="color:${(d.maxIndividualPenalty || 0) > 0 ? '#a56f00' : '#27ae60'}">${formatPenaltyPoints(d.maxIndividualPenalty)} 点</span> ／ ポイントがある生徒：${d.penalizedStudentCount || 0} 人</li>
                <li style="padding-left: 15px; font-weight:bold;">総合ポイント：<span style="color:${log.finalScore > 0 ? '#a56f00' : '#27ae60'}">${formatPenaltyPoints(log.finalScore)} 点</span></li>`}
            </ul>
        </div>
        <div class="log-section" ${hidePoints ? 'hidden' : ''}>
            <h3>総合ポイントの内訳（合計：${formatPenaltyPoints(log.finalScore)} 点）</h3>
    `;
    const parsePenaltyPoint = txt => {
        const m = String(txt).match(/\+(\d+)点/);
        return m ? parseInt(m[1], 10) : 0;
    };
    const parsePenaltyPrimaryId = txt => {
        const m = String(txt).match(/\[([^\]\s]+)\s/);
        return m ? m[1] : '';
    };
    const sortPenaltyStrings = arr => arr.slice().sort((a, b) => {
        const ds = parsePenaltyPoint(b) - parsePenaltyPoint(a);
        if (ds !== 0) return ds;
        return parsePenaltyPrimaryId(a).localeCompare(parsePenaltyPrimaryId(b), undefined, { numeric: true });
    });
    const renderPenalty = (title, ruleHint, arr, idBase, categoryScore) => {
        const sc = Number(categoryScore) || 0;
        const sortedArr = sortPenaltyStrings(arr);
        const penaltyCount = sortedArr.length;
        const status = penaltyCount === 0 ? `<span class="log-success">0件</span>` : `<span class="log-highlight">${penaltyCount}件（合計 ${sc}点）</span>`;
        const icon = penaltyCount === 0 ? 'OK' : (sc >= 500 ? '注意' : '要確認');
        let res = `<div class="penalty-item"><span>${icon} <b>${escapeHtml(title)}</b> <span style="font-size:0.82em;color:#666;font-weight:normal;">${escapeHtml(ruleHint)}</span>：${status}</span>`;
        if (penaltyCount > 0) {
            res += `<button class="toggle-btn" onclick="toggleLogDetail('${idBase}', this)">[ ▼ 詳細 ]</button></div>
            <div id="${idBase}" class="penalty-details"><ul>`;
            sortedArr.forEach(item => { res += `<li>${escapeHtml(item)}</li>`; });
            res += `</ul></div>`;
        } else res += `</div>`;
        return res;
    };
    /** 前列・後列・窓側/廊下側：構造化行（ソート・グレー）または旧ログの文字列配列 */
    const renderRotationDupPenalty = (title, ruleHint, detailsBlock, rowsKey, legacyStrsKey, idBase, categoryScore) => {
        const sc = Number(categoryScore) || 0;
        const raw = detailsBlock[rowsKey];
        const legacy = detailsBlock[legacyStrsKey];
        let items;
        if (raw && raw.length) {
            items = raw.slice();
            items.sort((a, b) => {
                const ds = (b.sortScore || 0) - (a.sortScore || 0);
                if (ds !== 0) return ds;
                return String(a.studentId).localeCompare(String(b.studentId), undefined, { numeric: true });
            });
        } else if (legacy && legacy.length) {
            items = legacy.map(s => ({ displayText: s, scored: true }));
        } else {
            items = [];
        }
        const hasStructuredRows = !!(raw && raw.length);
        const scoredOnlyCount = hasStructuredRows
            ? items.filter(it => it.scored === true).length
            : items.length;
        const status = scoredOnlyCount === 0 ? `<span class="log-success">0件</span>` : `<span class="log-highlight">${scoredOnlyCount}件（合計 ${sc}点）</span>`;
        const icon = scoredOnlyCount === 0 ? 'OK' : (sc >= 500 ? '注意' : '要確認');
        let res = `<div class="penalty-item"><span>${icon} <b>${escapeHtml(title)}</b> <span style="font-size:0.82em;color:#666;font-weight:normal;">${escapeHtml(ruleHint)}</span>：${status}</span>`;
        if (items.length > 0) {
            res += `<button class="toggle-btn" onclick="toggleLogDetail('${idBase}', this)">[ ▼ 詳細 ]</button></div>
            <div id="${idBase}" class="penalty-details"><ul>`;
            items.forEach(item => {
                const text = item.displayText != null ? item.displayText : item;
                const cls = item.scored === false ? ' class="log-line-muted"' : '';
                res += `<li${cls}>${escapeHtml(text)}</li>`;
            });
            res += `</ul></div>`;
        } else res += `</div>`;
        return res;
    };
    html += `<div style="font-size:0.85em; margin-bottom:10px; color:#555;">NGペア（8近傍への隣接禁止）は必須ルールとして候補から除外しています。</div>`;
    const rh = d.ruleHints || {};
    const hintFront = rh.front || '基準1000点・1段階ごとに100点減算';
    const hintBack = rh.back || '基準1000点・1段階ごとに100点減算';
    const hintPair = rh.pair || '基準330点・1段階ごとに33点減算';
    const hintWin = rh.window || '基準330点・1段階ごとに33点減算';
    const hintCor = rh.corridor || '基準330点・1段階ごとに33点減算';
    const hintSeat = rh.seat || `同じ座席: 基準600点・1段階ごとに15点減算（直近15段階） / 近傍8マス: 同点の20%（上限5回）`;
    if (Array.isArray(d.individualPenaltyRows)) {
        html += renderRotationDupPenalty('生徒別のポイント（優先ルールの合算）', `最大${formatPenaltyPoints(d.maxIndividualPenalty)}点・${d.penalizedStudentCount || 0}人`, d, 'individualPenaltyRows', 'legacyIndividualPenaltyRows', 'log-det-individual', d.totalScore);
    }
    html += renderRotationDupPenalty(`前列重複（各列の前${endRowDepth(NUM_ROWS)}行）`, hintFront, d, 'frontDupRows', 'frontDupStrs', 'log-det-front', d.scoreFront);
    html += renderRotationDupPenalty(`後列重複（各列の後ろ${endRowDepth(NUM_ROWS)}行）`, hintBack, d, 'backDupRows', 'backDupStrs', 'log-det-back', d.scoreBack);
    const pairs = REDESIGN_GRID ? getDeskPairLabels().join('/') : 'a-b/c-d/e-f';
    html += renderPenalty(`過去の机ペア重複（${pairs}）`, hintPair, d.pastPairStrs, 'log-det-pp', d.scorePair);
    if (boardHasWindowEdge()) {
        html += renderRotationDupPenalty('窓側重複（端列・窓トグル）', hintWin, d, 'windowDupRows', 'legacyWinStrs', 'log-det-win', d.scoreWindow != null ? d.scoreWindow : 0);
    }
    if (boardHasCorridorEdge()) {
        html += renderRotationDupPenalty('廊下側重複（端列・廊下トグル）', hintCor, d, 'corridorDupRows', 'legacyCorStrs', 'log-det-cor', d.scoreCorridor != null ? d.scoreCorridor : 0);
    }
    html += renderRotationDupPenalty('過去の座席重複', hintSeat, d, 'pastSeatRows', 'pastSeatStrs', 'log-det-ps', d.scoreSeat);
    html += `</div><div class="log-section" style="background:#fff3cd; border-color:#ffeeba;">
        <h3 style="color:#856404; border-bottom-color:#ffeeba;">配置結果の要約</h3>
        <p style="font-size:0.9em; line-height:1.6; color:#555; margin:0;">`;
    if (log.redesignSearch?.scoringStatus === 'off') html += '必須ルールを満たす候補です。優先ルールの採点はオフです。';
    else if (log.redesignSearch?.scoringStatus === 'no-history') html += '必須ルールを満たす候補です。比較する確定履歴はまだありません。';
    else if (log.redesignSearch?.scoringStatus === 'unchecked') html += '必須ルールを満たす候補です。採点を照合できなかったため、改善探索前の候補を表示しています。';
    else if (log.finalScore === 0) html += '必須ルールを満たす候補です。優先ルールの重複によるポイントはありません。';
    else html += `必須ルールはすべて満たしています。<br>まず一人にポイントが集中しないこと、次に分布、最後に総合ポイントを比較した配置です。`;
    html += `</p></div>`;
    document.getElementById('log-content-area').innerHTML = html; document.getElementById('log-modal').style.display = 'flex';
}

// ここから後半は既存ロジック（挙動維持のため変更最小）
// eslint-disable-next-line no-inner-declarations
async function executeSmartShuffle(tempStudents, isCheckerboard, shuffleRun) {
    try {
        if (!shuffleRun || !Number.isInteger(shuffleRun.seed)) {
            throw new Error('SHUFFLE_SEED_MISSING');
        }
        const totalStartTime = performance.now();
        const timelineContext = {
            totalStartTime,
            searchEndDeadline: totalStartTime + SEARCH_TIME_LIMIT_MS - SEARCH_FINISH_MARGIN_MS,
            totalEndDeadline: totalStartTime + SEARCH_TIME_LIMIT_MS
        };
        const randomStreams = createShuffleRandomStreams(shuffleRun.seed);
        showProgressModal("準備中...", timelineContext);
        await yieldToBrowser();
        if (isShuffleCancelled) {
            return abortShuffleWithMessage();
        }

        // 1) 準備フェーズ（入力同期・評価/配置コンテキスト構築）
        syncSoftScoresFromInputs();
        // 市松の例外選択などを挟むため、実際に探索する条件が有効か再確認する。
        const ruleError = getRosterRuleError(tempStudents);
        if (ruleError) return abortShuffleWithMessage(ruleError, 'error');
        const executionContext = buildShuffleExecutionContext(tempStudents, isCheckerboard, timelineContext, randomStreams);
        if (!executionContext) return;
        const { evaluateAssignment, swapValidators, backtrackingContext, annealingContext, hasWindowEdge, hasCorridorEdge } = executionContext;

        const MULTI_START_TARGET = SEEDED_SEARCH_BUDGETS.initialStarts;
        // 2) 初期解構築フェーズ（複数スタート候補をバックトラックで生成）

        const timelineMetrics = { phaseAStart: performance.now(), phaseAEndActual: 0, tAfterA: 0, phaseBEndActual: 0, phaseCEndActual: 0, phaseDEndActual: 0, phaseEEndActual: 0 };
        const initial = await runPhaseAInitialSolutions(MULTI_START_TARGET, timelineContext, backtrackingContext);
        if (initial == null) return abortShuffleWithMessage();
        const { initialSolutions, stopReason } = initial;
        timelineMetrics.phaseAEndActual = performance.now();

        if (initialSolutions.length === 0) {
            const message = stopReason === 'impossible'
                ? '現在の必須ルールでは配置できません。固定席・空席・NGを確認してください。'
                : '探索の制限内に配置を見つけられませんでした。再実行するか、条件を見直してください。';
            return abortShuffleWithMessage(message, "error");
        }

        const initialSelection = selectInitialSolutionsForAnnealing(initialSolutions, evaluateAssignment);
        const annealingInitialSolutions = initialSelection.entries.map(entry => entry.assignment);
        timelineMetrics.tAfterA = performance.now();
        // 3) 焼きなましフェーズ（品質上位3本と多様な3本を時間スロットで改善）
        const phaseBRun = await runPhaseBMultiStart(annealingInitialSolutions, annealingContext);
        if (!phaseBRun) return abortShuffleWithMessage();
        const { saResults, swapTrials, swapImprovements, acceptedWorse, threeCycleTrials, threeCycleImprovements, threeCycleAcceptedWorse, twoPairTrials, twoPairCandidates, twoPairImprovements, twoPairAcceptedWorse, k } = phaseBRun;

        let eliteIdx = 0;
        let bestAssign;
        let bestDetails;
        let finalScore;
        if (saResults.length === 0) {
            bestAssign = [...annealingInitialSolutions[0]];
            bestDetails = evaluateAssignment(bestAssign);
            finalScore = bestDetails.totalScore;
        } else {
            for (let i = 1; i < saResults.length; i++) {
                if (compareSoftConstraintEvaluations(saResults[i].bestDetails, saResults[eliteIdx].bestDetails) < 0) eliteIdx = i;
            }
            bestAssign = [...saResults[eliteIdx].bestAssign];
            bestDetails = saResults[eliteIdx].bestDetails;
            finalScore = bestDetails.totalScore;
        }

        timelineMetrics.phaseBEndActual = performance.now();
        const reheatStartAssignments = saResults.length > 0
            ? saResults.map(result => [...result.bestAssign])
            : annealingInitialSolutions.map(assignment => [...assignment]);

        // 4) 最終微調整フェーズ（短時間ヒルクライム）
        const phaseCRun = await runPhaseCHillClimb(bestAssign, bestDetails, timelineContext, randomStreams.hill, randomStreams.threeCycleHill, randomStreams.twoPairHill, evaluateAssignment, swapValidators, hasWindowEdge, hasCorridorEdge);
        if (!phaseCRun) return abortShuffleWithMessage();
        bestAssign = phaseCRun.bestAssign;
        bestDetails = phaseCRun.bestDetails;
        finalScore = phaseCRun.finalScore;
        timelineMetrics.phaseCEndActual = performance.now();
        if (reheatStartAssignments.length > 0) {
            reheatStartAssignments[Math.min(eliteIdx, reheatStartAssignments.length - 1)] = [...bestAssign];
        }

        // 5) 6経路を短く評価し、上位2＋多様1へ絞った再加熱を行う。
        const phaseDRun = await runPhaseDTimePriorityReheats(bestAssign, bestDetails, reheatStartAssignments, annealingContext);
        if (!phaseDRun) return abortShuffleWithMessage();
        bestAssign = phaseDRun.bestAssign;
        bestDetails = phaseDRun.bestDetails;
        finalScore = phaseDRun.finalScore;
        timelineMetrics.phaseDEndActual = performance.now();

        // 6) 再加熱が停滞したら、残る不利益の当事者を優先して局所修復する。
        const phaseERun = await runPhaseETargetedRepair(bestAssign, bestDetails, timelineContext, randomStreams.targetedRepair, randomStreams.threeCycleTargetedRepair, randomStreams.twoPairTargetedRepair, evaluateAssignment, swapValidators, hasWindowEdge, hasCorridorEdge);
        if (!phaseERun) return abortShuffleWithMessage();
        bestAssign = phaseERun.bestAssign;
        bestDetails = phaseERun.bestDetails;
        finalScore = phaseERun.finalScore;
        timelineMetrics.phaseEEndActual = performance.now();
        showProgressModal(
            { phase: finalScore === 0 ? 'ポイント0になりました' : '探索時間の上限に到達しました', score: finalScore },
            timelineContext,
            formatConstraintProgressHtml(bestDetails, hasWindowEdge, hasCorridorEdge),
            true
        );
        await yieldToBrowser();
        const totalEndTime = performance.now();
        hideProgressModal();

        // 7) 結果反映フェーズ（ログ保存・プレビュー反映・通知）
        lastShuffleLog = {
            totalTime: (totalEndTime - timelineContext.totalStartTime) / 1000,
            phaseATime: (timelineMetrics.phaseAEndActual - timelineMetrics.phaseAStart) / 1000,
            phaseBTime: (timelineMetrics.phaseBEndActual - timelineMetrics.tAfterA) / 1000,
            phaseCTime: (timelineMetrics.phaseCEndActual - timelineMetrics.phaseBEndActual) / 1000,
            phaseDTime: (timelineMetrics.phaseDEndActual - timelineMetrics.phaseCEndActual) / 1000,
            phaseETime: (timelineMetrics.phaseEEndActual - timelineMetrics.phaseDEndActual) / 1000,
            reheatRuns: phaseDRun.reheats,
            reheatScoutRouteCount: phaseDRun.scoutRouteCount,
            reheatFocusedRouteCount: phaseDRun.focusedRouteCount,
            reheatFocusedSweeps: phaseDRun.focusedSweeps,
            reheatStoppedForStagnation: phaseDRun.stoppedForStagnation,
            swapTrials: swapTrials + phaseDRun.swapTrials,
            swapImprovements: swapImprovements + phaseDRun.swapImprovements,
            acceptedWorse: acceptedWorse + phaseDRun.acceptedWorse,
            threeCycleTrials: threeCycleTrials + phaseDRun.threeCycleTrials,
            threeCycleImprovements: threeCycleImprovements + phaseDRun.threeCycleImprovements,
            threeCycleAcceptedWorse: threeCycleAcceptedWorse + phaseDRun.threeCycleAcceptedWorse,
            twoPairTrials: twoPairTrials + phaseDRun.twoPairTrials,
            twoPairCandidates: twoPairCandidates + phaseDRun.twoPairCandidates,
            twoPairImprovements: twoPairImprovements + phaseDRun.twoPairImprovements,
            twoPairAcceptedWorse: twoPairAcceptedWorse + phaseDRun.twoPairAcceptedWorse,
            hillSwapTrials: phaseCRun.swapTrials,
            hillSwapImprovements: phaseCRun.swapImprovements,
            hillThreeCycleTrials: phaseCRun.threeCycleTrials,
            hillThreeCycleImprovements: phaseCRun.threeCycleImprovements,
            hillTwoPairTrials: phaseCRun.twoPairTrials,
            hillTwoPairCandidates: phaseCRun.twoPairCandidates,
            hillTwoPairImprovements: phaseCRun.twoPairImprovements,
            targetedSwapTrials: phaseERun.swapTrials,
            targetedSwapImprovements: phaseERun.swapImprovements,
            targetedThreeCycleTrials: phaseERun.threeCycleTrials,
            targetedThreeCycleImprovements: phaseERun.threeCycleImprovements,
            targetedTwoPairTrials: phaseERun.twoPairTrials,
            targetedTwoPairCandidates: phaseERun.twoPairCandidates,
            targetedTwoPairImprovements: phaseERun.twoPairImprovements,
            finalScore: finalScore,
            details: Object.assign(bestDetails, { individualPenaltyRows: buildIndividualPenaltyRows(bestAssign, bestDetails) }),
            initialSolutionRuns: initialSolutions.length,
            annealingStartRuns: k,
            eliteStartRuns: initialSelection.eliteCount,
            diverseStartRuns: initialSelection.diverseCount,
            eliteIndex: saResults.length > 0 ? eliteIdx : 0,
            seed: shuffleRun.seed,
            seedSource: shuffleRun.seedSource,
            algorithmVersion: shuffleRun.algorithmVersion,
            searchBudgets: { ...SEEDED_SEARCH_BUDGETS }
        };

        finalizeShuffleSuccess(bestAssign, finalScore);
    } catch (e) {
        handleShuffleUnexpectedError(e);
    }
}

function renderAssignments() {
    if(exceptionMode) return;
    updateGridRowsVisibility();
    const seatGridElement = document.getElementById('seat-grid');
    if (seatGridElement) {
        seatGridElement.classList.toggle('previewing', Boolean(previewAssignment));
        seatGridElement.classList.toggle('shuffle-previewing', Boolean(previewAssignment && pendingHistoryShuffleMeta));
        seatGridElement.classList.toggle('manual-move-selecting', manualMoveSourceIdx !== null);
    }
    const cfg = getRenderConfig();
    const currentData = cfg.currentData;
    const rulesEl = document.getElementById('overall-rules');
    const rulesText = rulesEl?.value || '';
    // Pins and magnets show applied conditions, not rules that the number-order method skipped.
    const numbered = isNumberOrderBoard();
    const parsedOverallRules = numbered ? null : parseOverallRulesText(rulesText, currentStudents);
    updateBoardStatus(Boolean(parsedOverallRules?.errors.length));
    const ngMap = numbered ? null : buildNgPairsMap(currentStudents, rulesText, parsedOverallRules);
    const previewPointDetails = getPreviewPointDetails();
    syncShuffleCandidateControls();
    const previewLegend = document.getElementById('preview-points-legend');
    const hasPreviewPoints = Boolean(previewPointDetails && Number(previewPointDetails.totalScore) > 0);
    if (previewLegend) previewLegend.hidden = !hasPreviewPoints;

    for (let i = 0; i < TOTAL_SEATS; i++) {
        const contentEl = document.getElementById(`seat-content-${i}`);
        const seatEl = getSeatElement(i);
        const labelEl = seatEl.querySelector('.seat-label');

        if(!contentEl || !labelEl) continue;
        contentEl.innerHTML = ''; seatEl.style.border = ''; seatEl.style.backgroundColor = ''; seatEl.style.boxShadow = ''; seatEl.style.outline = ''; seatEl.style.outlineOffset = ''; // inlineスタイルリセット

        if (previewAssignment) seatEl.classList.add('uncommitted'); else seatEl.classList.remove('uncommitted');
        seatEl.classList.remove('has-adjustment-points');
        seatEl.removeAttribute('data-point-summary');
        seatEl.removeAttribute('title');
        seatEl.classList.remove('inactive');
        seatEl.classList.remove('inactive-hidden');
        seatEl.classList.remove('manual-move-source', 'manual-move-target');
        seatEl.classList.remove('gender-boy', 'gender-girl');
        updateOverallRulePin(seatEl, null, parsedOverallRules);
        updateNgMagnet(seatEl, null, ngMap);
        const occupant = currentData[i];
        const label = inactiveSeats.has(i) ? (REDESIGN_GRID ? '使わない席' : '空席（無効）') : occupant?.name || '空席（有効）';
        const selection = manualMoveSourceIdx === i ? '、移動元に選択中' : '';
        seatEl.setAttribute('aria-label', `${getSeatLabel(i)}、${label}${selection}`);
        if (inactiveSeats.has(i)) {
            seatEl.classList.add('inactive');
            seatEl.classList.add('inactive-hidden');
            if (manualMoveSourceIdx !== null) seatEl.classList.add('manual-move-target');
            labelEl.style.display = 'none';
            if (document.body.classList.contains('print-mode')) {
                seatEl.style.display = 'none';
            } else {
                seatEl.style.display = 'flex';
            }
            continue;
        }

        if (manualMoveSourceIdx === i) seatEl.classList.add('manual-move-source');

        const student = currentData[i];
        if (student) {
            updateOverallRulePin(seatEl, student, parsedOverallRules);
            updateNgMagnet(seatEl, student, ngMap);
            const pointSummary = formatStudentPointSummary(previewPointDetails, student.id);
            if (pointSummary) {
                seatEl.classList.add('has-adjustment-points');
                seatEl.dataset.pointSummary = pointSummary;
                seatEl.title = pointSummary;
            }
            const borderStyle = getGenderBorderStyle(student, cfg, false);
            if (borderStyle && borderStyle.border) seatEl.style.border = borderStyle.border;
            if (borderStyle && borderStyle.backgroundColor) seatEl.style.backgroundColor = borderStyle.backgroundColor;

            labelEl.style.display = 'none';
            contentEl.innerHTML = buildSeatContentHtml(student, cfg, false);
        } else {
            labelEl.style.display = 'block';
        }
    }
    autoFitText();
    if (document.body.classList.contains('print-mode')) renderPrintLayout();
}

function autoFitText() {
    document.querySelectorAll('.seat-content').forEach(el => el.classList.remove('is-fitted'));
    requestAnimationFrame(() => {
        const grid = document.getElementById('seat-grid');
        if (!grid) return;
        grid.style.removeProperty('height');grid.style.removeProperty('flex');
        document.querySelectorAll('#seat-grid .seat-fixed-row').forEach(row=>row.style.removeProperty('height'));
        const visible = getVisiblePrintGaps();
        const width = (grid.clientWidth - visible.columns.reduce((sum,n)=>sum+n*4,0)) / (visible.columns.length+1);
        document.documentElement.style.setProperty('--seat-min-height', `${Math.max(76,Math.min(130,width*.72))}px`);
        requestAnimationFrame(() => {
            const nRef = computeMainGridNameRefPx();
            const rowSizes = sampleRowSizesByKey('#seat-grid .seat-content');
            const sample = document.querySelector('#seat-grid .seat-content');
            const fontFamily = sample ? getComputedStyle(sample).fontFamily : null;
            const lineHeight = getMainSeatRowLineHeight();
            document.querySelectorAll('.seat-content').forEach(el => {
                fitFixedSeatRows(el, nRef, rowSizes, fontFamily, 1, lineHeight);
                el.classList.add('is-fitted');
            });
        });
    });
}

/**
 * 横画面で十分な高さがあるときだけ、画面上の座席をA4横印刷と同じ縦横比にする。
 * 高さが足りない画面では座席幅と一覧性を優先し、スクロールを発生させない。
 */
function syncLandscapeScreenGridAspect() {
    const grid = document.getElementById('seat-grid');
    const classroom = document.getElementById('classroom');
    const desk = classroom ? classroom.querySelector('.desk-row') : null;
    if (!grid || !classroom || !desk) return;

    grid.style.removeProperty('height');
    grid.style.removeProperty('flex');
    classroom.classList.remove('screen-print-aspect');
    if (!document.body.classList.contains('ui-layout-landscape') || document.body.classList.contains('print-mode')) return;

    const gridStyle = window.getComputedStyle(grid);
    const gapX = parseFloat(gridStyle.columnGap) || 0;
    const rowGap = parseFloat(gridStyle.rowGap);
    const gapY = Number.isFinite(rowGap) ? rowGap : gapX;
    const cellW = Math.max(1, (grid.clientWidth - (NUM_COLS - 1) * gapX) / NUM_COLS);
    const seatHeightRatio = getLandscapeSeatHeightRatio(NUM_ROWS);
    const desiredGridH = NUM_ROWS * (cellW * seatHeightRatio) + (NUM_ROWS - 1) * gapY;
    const deskStyle = window.getComputedStyle(desk);
    const availableGridH = classroom.clientHeight
        - desk.getBoundingClientRect().height
        - (parseFloat(deskStyle.marginTop) || 0);

    if (desiredGridH > availableGridH) return;
    grid.style.flex = '0 0 auto';
    grid.style.height = `${desiredGridH}px`;
    classroom.classList.add('screen-print-aspect');
}

// 確定・印刷の共通条件。手動調整で承認されたルール例外とは別に、名簿との一対一対応を確認する。
function getAssignmentIntegrityError(assignment = previewAssignment || seatAssignment) {
    if (!currentStudents.length) return '名簿が空です。名簿管理で生徒を登録し、配置してください。';
    if (!Array.isArray(assignment) || assignment.length !== TOTAL_SEATS ||
        [...inactiveSeats].some(i => !Number.isInteger(i) || i < 0 || i >= TOTAL_SEATS)) {
        return '座席数と配置が一致しません。座席数を確認し、配置し直してください。';
    }
    const rosterIds = new Set(currentStudents.map(student => normalizeRosterId(student.id)));
    if (rosterIds.has('') || rosterIds.size !== currentStudents.length) return '名簿の番号に空欄または重複があります。名簿管理で修正してください。';
    const placed = new Set();
    for (const [index, student] of assignment.entries()) {
        if (student == null) continue;
        if (inactiveSeats.has(index)) return `無効な${getSeatLabel(index)}席に生徒がいます。${INACTIVE_SETTINGS}を確認し、配置し直してください。`;
        const id = normalizeRosterId(student.id);
        if (!rosterIds.has(id)) return '現在の名簿にない番号が配置されています。名簿を確認し、配置し直してください。';
        if (placed.has(id)) return '同じ生徒の番号が重複しています。名簿を確認し、配置し直してください。';
        placed.add(id);
    }
    const missing = rosterIds.size - placed.size;
    if (missing) return `未配置の生徒が${missing}名います（${placed.size}/${rosterIds.size}名配置済み）。有効座席数を確認し、${REDESIGN_GRID ? '番号順' : '整列'}またはシャッフルで配置し直してください。`;
    if (assignment === previewAssignment && pendingHistoryShuffleMeta &&
        previewMandatoryRuleKey !== getMandatoryRuleKey() && !validatePlacementRulesForAssignment(assignment)) {
        return '必須ルールの変更により、この候補は使用できません。現在の条件で配置し直してください。';
    }
    return '';
}

function refreshAssignmentNotice() {
    const error = getAssignmentIntegrityError();
    if (error) showAlert(error);
    else hideAlert();
}

function commitSeats() {
    if (!previewAssignment) return;
    const error = getAssignmentIntegrityError(previewAssignment);
    if (error) return showAlert(error);
    const numbered = isNumberOrderBoard();
    const inputError = numbered ? getNumberOrderInputError() : getRosterRuleError();
    if (inputError) return showAlert(inputError);

    const fromKeyboard = document.activeElement?.id === 'btn-commit' && document.activeElement.matches(':focus-visible');
    const assignment = [...previewAssignment];
    const memo = pendingHistoryMemoOnCommit || '';
    const shuffleMeta = pendingHistoryShuffleMeta ? { ...pendingHistoryShuffleMeta } : null;
    const candidate = shuffleCandidates[shuffleCandidateIndex];
    const previousCandidate = candidate && { ...candidate };
    if (shuffleMeta) {
        const details = getPreviewPointDetails();
        shuffleMeta.totalScore = coerceStoredTotalScore(details?.totalScore) ?? coerceStoredTotalScore(shuffleMeta.totalScore);
        updateCurrentShuffleCandidate(shuffleMeta.totalScore, true);
    }
    const historyEntry = {
        ...getGridDimensions(), edgeMin, edgeMax,
        date: new Date().toLocaleString(),
        assignment: [...assignment],
        memo,
        inactiveSeats: Array.from(inactiveSeats),
        ...shuffleMeta, ...(numbered ? { numberOrder: true } : {})
    };
    const nextHistories = [historyEntry, ...histories].slice(0, 20);
    if (!saveCurrentClassData({ assignment, histories: nextHistories, inactiveSeats: historyEntry.inactiveSeats, numberOrder: numbered || undefined })) {
        if (candidate) Object.assign(candidate, previousCandidate);
        return;
    }

    clearManualMoveSelection({ render: false, hideMessage: false });
    invalidateManualSwapEvalCache();
    seatAssignment = assignment;
    committedNumberOrder = numbered;
    histories = nextHistories;
    previewAssignment = null;
    sortPreview = null;
    pendingHistoryMemoOnCommit = null;
    clearPendingHistoryShuffleMeta();
    previewInactiveSeatsBackup = null;
    clearManualSwapUndoStack();
    setActionButtons(false, false);
    document.getElementById('history-select').value = '';
    updateHistorySelect();
    renderAssignments();
    showAlert("座席を確定し、履歴に保存しました。", "success");
    if (fromKeyboard) document.getElementById('btn-open-print').focus();
}

function cancelPreview() {
    if (!previewAssignment) return;
    clearManualMoveSelection({ render: false, hideMessage: false });
    previewAssignment = null;
    pendingHistoryMemoOnCommit = null;
    clearPendingHistoryShuffleMeta();
    clearManualSwapUndoStack();
    if (previewInactiveSeatsBackup) {
        inactiveSeats = previewInactiveSeatsBackup;
        previewInactiveSeatsBackup = null;
        updateCounters();
    }
    setActionButtons(false, false);
    renderAssignments();
    showAlert("未確定の変更をキャンセルしました。", "info");
}

/** 選択した履歴に保存されている「その時点の空席」と同一視（無ければ空セット＝全席有効として解釈） */
function getInactiveSetForHistoryEntry(entry) {
    if (entry && Array.isArray(entry.inactiveSeats)) return new Set(entry.inactiveSeats.map(Number));
    return new Set();
}

/** 座席表を現在の行列数の TSV 文字列にする（1席=1セル、値は番号下2桁）。 */
function buildSeatLastTwoDigitsGridTsv(assignment, inactiveSet) {
    const rows = [];
    // 教員視点固定（教卓が下）でコピーするため、後列→前列の順で出力
    for (let r = NUM_ROWS - 1; r >= 0; r--) {
        const rowCells = [];
        for (let c = 0; c < NUM_COLS; c++) {
            const i = r * NUM_COLS + c;
            if (inactiveSet.has(i)) {
                rowCells.push('');
                continue;
            }
            const st = assignment[i];
            const id = st && st.id != null ? String(st.id).trim() : '';
            if (!id) {
                rowCells.push('');
                continue;
            }
            rowCells.push(id.length <= 2 ? id.padStart(2, '0') : id.slice(-2));
        }
        rows.push(rowCells.join('\t'));
    }
    return rows.join('\n');
}

function getSelectedHistoryEntry() {
    const sel = document.getElementById('history-select');
    if (!sel || sel.value === '') return null;
    const idx = parseInt(sel.value, 10);
    if (Number.isNaN(idx) || !histories[idx]) return null;
    return histories[idx];
}

/** 番号下2桁出力：履歴が選べればそれを使用。無ければ現在の盤面（確定 or プレビュー） */
function getTailExportSource() {
    const h = getSelectedHistoryEntry();
    if (h && Array.isArray(h.assignment) && h.assignment.length >= TOTAL_SEATS && sameGridDimensions(h)) {
        return {
            assignment: h.assignment,
            inactiveSet: getInactiveSetForHistoryEntry(h),
            memo: (h.memo || '').trim(),
            sourceLabel: '選択した履歴'
        };
    }
    const assignment = previewAssignment || seatAssignment;
    if (!Array.isArray(assignment) || assignment.length < TOTAL_SEATS) return null;
    const inactiveSet = inactiveSeats instanceof Set ? inactiveSeats : new Set(Array.isArray(inactiveSeats) ? inactiveSeats : []);
    return {
        assignment,
        inactiveSet,
        memo: '',
        sourceLabel: previewAssignment ? '現在のプレビュー盤面' : '現在の確定盤面'
    };
}

function copyTextToClipboardSafe(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text);
    }
    return new Promise((resolve, reject) => {
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
            resolve();
        } catch (e) {
            reject(e);
        }
    });
}

function exportHistoryLastTwoDigitsToClipboard() {
    const src = getTailExportSource();
    if (!src) {
        showAlert('出力できる配置がありません。座席に生徒がいる状態にするか、履歴を選択してください。', 'warning');
        return;
    }
    const text = buildSeatLastTwoDigitsGridTsv(src.assignment, src.inactiveSet);
    copyTextToClipboardSafe(text).then(
        () => showAlert(`クリップボードにコピーしました（${src.sourceLabel}・${NUM_COLS}列×${NUM_ROWS}行）。Excel にそのまま貼り付けできます。`, 'success'),
        () => showAlert('コピーに失敗しました。ブラウザの権限を確認してください。', 'error')
    );
}

// --- Excelインポート ---
const EXCEL_IMPORT_MEMO = 'Excel取込';
let excelImportState = null;
let excelImportEscListener = null;
/** インポートプレビュー時の空席設定復元用（キャンセル時） */
let previewInactiveSeatsBackup = null;
/** commitSeats 時に履歴メモへ使う（Excelインポート後プレビュー時） */
let pendingHistoryMemoOnCommit = null;

function resetExcelImportState() {
    excelImportState = {
        step: 1,
        rawGrid: [],
        resolved: [],
        rows: 0,
        cols: 0,
        startR: 0,
        startC: 0
    };
}

/** Excel貼り付け行の左右端の空セル（末尾タブ等）を除く */
function trimEmptyEdgeCells(row) {
    const r = [...row];
    while (r.length > 0 && !String(r[0] ?? '').trim()) r.shift();
    while (r.length > 0 && !String(r[r.length - 1] ?? '').trim()) r.pop();
    return r;
}

function parseExcelSeatTsv(text) {
    const trimmed = (text || '').trim();
    if (!trimmed) return { rows: 0, cols: 0, grid: [] };
    const lines = trimmed.split(/\r?\n/).map(line => {
        const cells = line.includes('\t')
            ? line.split('\t').map(cell => cell.trim())
            : line.trim().split(/\s+/).map(cell => cell.trim());
        return trimEmptyEdgeCells(cells);
    });
    while (lines.length > 0 && lines[lines.length - 1].every(cell => !String(cell ?? '').trim())) lines.pop();
    const rows = lines.length;
    const cols = rows ? Math.max(...lines.map(row => row.length)) : 0;
    return { rows, cols, grid: lines };
}

/** インポート用ミニグリッドの表示行（上=後列 r=6、下=前列 r=0＝教卓側。本番 seat-grid の scaleY(-1) と同じ見え方） */
function excelImportVisualRowToDataR(visualRow) {
    return NUM_ROWS - 1 - visualRow;
}

function resolveRosterStudentForImportCell(raw, students) {
    const v = String(raw ?? '').trim();
    if (!v) return { ok: true, student: null };
    const exact = students.filter(s => (s.id || '').trim() === v);
    if (exact.length === 1) return { ok: true, student: exact[0] };
    if (exact.length > 1) return { ok: false };
    const tail = /^\d+$/.test(v) ? v.padStart(2, '0') : v.slice(-2);
    const byTail = students.filter(s => {
        const id = (s.id || '').trim();
        return id.length >= 2 && id.slice(-2) === tail;
    });
    if (byTail.length === 1) return { ok: true, student: byTail[0] };
    return { ok: false };
}

function validateExcelImportStep1(grid, rows, cols, students) {
    if (rows === 0 || cols === 0) {
        return { ok: false, error: '座席表のデータを貼り付けてください。' };
    }
    if (cols > NUM_COLS || rows > NUM_ROWS) {
        return { ok: false, error: `現在の座席数（横${NUM_COLS}×縦${NUM_ROWS}）を超えています` };
    }
    const seen = new Set();
    for (let er = 0; er < rows; er++) {
        for (let ec = 0; ec < cols; ec++) {
            const cell = (grid[er][ec] ?? '').trim();
            if (!cell) continue;
            if (seen.has(cell)) {
                return { ok: false, error: '表内に重複する番号が含まれています' };
            }
            seen.add(cell);
        }
    }
    if (!students.length) {
        return { ok: false, error: '名簿が空です。名簿管理タブで生徒を登録してください。' };
    }
    const resolved = [];
    const badValues = [];
    let studentCount = 0;
    let emptyInTable = 0;
    for (let er = 0; er < rows; er++) {
        resolved[er] = [];
        for (let ec = 0; ec < cols; ec++) {
            const raw = grid[er][ec] ?? '';
            const cellTrim = String(raw).trim();
            const match = resolveRosterStudentForImportCell(raw, students);
            if (!match.ok) {
                if (cellTrim && !badValues.includes(cellTrim)) badValues.push(cellTrim);
            } else {
                resolved[er][ec] = match.student;
                if (match.student) studentCount++;
                else if (!cellTrim) emptyInTable++;
            }
        }
    }
    if (badValues.length) {
        const list = badValues.slice(0, 12).join(', ');
        const suffix = badValues.length > 12 ? ' ほか' : '';
        return {
            ok: false,
            error: `名簿と一致しない、または複数該当する番号があります: ${list}${suffix}`
        };
    }
    const matchedIds = new Set();
    for (let er = 0; er < rows; er++) {
        for (let ec = 0; ec < cols; ec++) {
            const st = resolved[er][ec];
            if (!st) continue;
            const id = normalizeRosterId(st.id);
            if (matchedIds.has(id)) {
                return { ok: false, error: `${er + 1}行${ec + 1}列目は番号「${st.id}」と重複しています。` };
            }
            matchedIds.add(id);
        }
    }
    const missingIds = [];
    for (const s of students) {
        const id = (s.id || '').trim();
        if (!id) continue;
        if (!matchedIds.has(normalizeRosterId(id))) missingIds.push(id);
    }
    if (missingIds.length) {
        const list = missingIds.slice(0, 12).join(', ');
        const suffix = missingIds.length > 12 ? ' ほか' : '';
        return {
            ok: false,
            error: `選択クラスの名簿のうち、貼り付けた表に含まれていない番号があります: ${list}${suffix}`
        };
    }
    return { ok: true, resolved, studentCount, emptyInTable };
}

function setExcelImportStep1NextEnabled(enabled) {
    const nextBtn = document.getElementById('excel-import-step1-next');
    if (!nextBtn) return;
    nextBtn.disabled = !enabled;
}

function isValidExcelImportAnchor(sr, sc, R, C) {
    return sr >= 0 && sc >= 0 && sr + R <= NUM_ROWS && sc + C <= NUM_COLS;
}

function setExcelImportStep(step) {
    if (excelImportState) excelImportState.step = step;
    [1, 2, 3].forEach(n => {
        const el = document.getElementById(`excel-import-step-${n}`);
        if (el) el.style.display = n === step ? 'block' : 'none';
    });
}

function showExcelImportModal() {
    const modal = document.getElementById('excel-import-modal');
    if (!modal) return;
    modal.style.display = 'flex';
    if (!excelImportEscListener) {
        excelImportEscListener = e => {
            if (e.key === 'Escape' || e.key === 'Esc') cancelExcelImportModal();
        };
        document.addEventListener('keydown', excelImportEscListener);
    }
}

function closeExcelImportModal() {
    const modal = document.getElementById('excel-import-modal');
    if (modal) modal.style.display = 'none';
    excelImportState = null;
    if (excelImportEscListener) {
        document.removeEventListener('keydown', excelImportEscListener);
        excelImportEscListener = null;
    }
}

function cancelExcelImportModal() {
    closeExcelImportModal();
}

function openExcelImportModal() {
    hideAlert();
    resetExcelImportState();
    const ta = document.getElementById('excel-import-tsv');
    if (ta) ta.value = '';
    setExcelImportStep(1);
    runExcelImportStep1Parse();
    showExcelImportModal();
}

function runExcelImportStep1Parse() {
    const ta = document.getElementById('excel-import-tsv');
    const errEl = document.getElementById('excel-import-error');
    const sumEl = document.getElementById('excel-import-summary');
    const nextBtn = document.getElementById('excel-import-step1-next');
    if (!ta || !errEl || !sumEl || !nextBtn || !excelImportState) return;

    const { rows, cols, grid } = parseExcelSeatTsv(ta.value);
    excelImportState.rawGrid = grid;
    excelImportState.rows = rows;
    excelImportState.cols = cols;

    const result = validateExcelImportStep1(grid, rows, cols, currentStudents);
    if (!result.ok) {
        errEl.textContent = result.error;
        errEl.style.display = 'block';
        sumEl.style.display = 'none';
        setExcelImportStep1NextEnabled(false);
        excelImportState.resolved = [];
        return;
    }

    excelImportState.resolved = result.resolved;
    errEl.style.display = 'none';
    sumEl.textContent = `${cols}列 × ${rows}行の表を認識しました（生徒${result.studentCount}名、空席${result.emptyInTable}マス）`;
    sumEl.style.display = 'block';
    setExcelImportStep1NextEnabled(true);
}

function goExcelImportStep1() {
    if (!excelImportState) return;
    setExcelImportStep(1);
    runExcelImportStep1Parse();
}

function goExcelImportStep2() {
    if (!excelImportState || !excelImportState.resolved.length) return;
    const nextBtn = document.getElementById('excel-import-step1-next');
    if (nextBtn && nextBtn.disabled) return;
    setExcelImportStep(2);
    renderExcelImportAnchorGrid();
}

function renderExcelImportAnchorGrid() {
    const host = document.getElementById('excel-import-anchor-grid');
    if (!host || !excelImportState) return;
    const { rows: R, cols: C } = excelImportState;
    let html = '<div class="excel-import-mini-wrap">';
    html += `<div class="excel-import-mini-grid" style="grid-template-columns: repeat(${NUM_COLS}, 28px);">`;
    for (let vr = 0; vr < NUM_ROWS; vr++) {
        const r = excelImportVisualRowToDataR(vr);
        for (let c = 0; c < NUM_COLS; c++) {
            const ok = isValidExcelImportAnchor(r, c, R, C);
            const cls = ok
                ? 'excel-import-cell excel-import-cell--pickable'
                : 'excel-import-cell excel-import-cell--disabled';
            const disabled = ok ? '' : ' disabled';
            const click = ok ? ` onclick="onExcelImportAnchorPick(${r},${c})"` : '';
            const a1Mark = r === 0 && c === 0 ? ' excel-import-cell--a1' : '';
            html += `<button type="button" class="${cls}${a1Mark}"${disabled}${click} title="${getSeatLabel(r * NUM_COLS + c)}"></button>`;
        }
    }
    html += '</div>';
    html += '<div class="excel-import-mini-desk">教卓</div>';
    html += '<p class="excel-import-note">※エクセルの最下行（例: 1,2,3…）を、教卓直上行の左端（a1付近）に合わせてクリックしてください</p>';
    html += '</div>';
    host.innerHTML = html;
}

function onExcelImportAnchorPick(sr, sc) {
    if (!excelImportState) return;
    const { rows: R, cols: C } = excelImportState;
    if (!isValidExcelImportAnchor(sr, sc, R, C)) return;
    excelImportState.startR = sr;
    excelImportState.startC = sc;
    goExcelImportStep3();
}

function goExcelImportStep2FromPreview() {
    if (!excelImportState) return;
    setExcelImportStep(2);
    renderExcelImportAnchorGrid();
}

function getExcelImportMappedCell(er, ec) {
    const { rows: R, cols: C, startR, startC } = excelImportState;
    if (er < 0 || ec < 0 || er >= R || ec >= C) return null;
    const r = startR + (R - 1 - er);
    const c = startC + ec;
    return { r, c, idx: r * NUM_COLS + c, student: excelImportState.resolved[er][ec], inTable: true };
}

function getExcelImportPreviewAtSeat(idx) {
    const { rows: R, cols: C } = excelImportState;
    for (let er = 0; er < R; er++) {
        for (let ec = 0; ec < C; ec++) {
            const m = getExcelImportMappedCell(er, ec);
            if (m && m.idx === idx) return m;
        }
    }
    return { inTable: false, student: null };
}

function renderExcelImportPreviewGrid() {
    const host = document.getElementById('excel-import-preview-grid');
    if (!host || !excelImportState) return;
    let html = '<div class="excel-import-mini-wrap">';
    html += `<div class="excel-import-mini-grid" style="grid-template-columns: repeat(${NUM_COLS}, 28px);">`;
    for (let vr = 0; vr < NUM_ROWS; vr++) {
        const r = excelImportVisualRowToDataR(vr);
        for (let c = 0; c < NUM_COLS; c++) {
            const i = r * NUM_COLS + c;
            const info = getExcelImportPreviewAtSeat(i);
            let cls = 'excel-import-cell';
            let label = '';
            if (!info.inTable) {
                cls += ' excel-import-cell--preview-outside';
                label = '—';
            } else if (info.student) {
                cls += ' excel-import-cell--preview-student';
                label = escapeHtml((info.student.id || '').trim());
            } else {
                cls += ' excel-import-cell--preview-empty';
                label = '空';
            }
            html += `<span class="${cls}" title="${escapeHtml(getSeatLabel(i))}">${label}</span>`;
        }
    }
    html += '</div><div class="excel-import-mini-desk">教卓</div></div>';
    host.innerHTML = html;
}

function goExcelImportStep3() {
    if (!excelImportState) return;
    setExcelImportStep(3);
    renderExcelImportPreviewGrid();
}

function buildAssignmentFromExcelImport(state) {
    const { rows: R, cols: C, resolved, startR, startC } = state;
    const assignment = new Array(TOTAL_SEATS).fill(null);
    const inactive = new Set();
    for (let i = 0; i < TOTAL_SEATS; i++) inactive.add(i);
    for (let er = 0; er < R; er++) {
        for (let ec = 0; ec < C; ec++) {
            const r = startR + (R - 1 - er);
            const c = startC + ec;
            const idx = r * NUM_COLS + c;
            const st = resolved[er][ec];
            if (st) {
                inactive.delete(idx);
                assignment[idx] = st;
            }
            // 表の長方形内で番号が空のマスは inactive のまま（空席設定）
        }
    }
    return { assignment, inactiveSeats: inactive };
}

function confirmExcelImport() {
    if (!excelImportState || !excelImportState.resolved.length) return;
    const { assignment, inactiveSeats: inactive } = buildAssignmentFromExcelImport(excelImportState);
    clearManualMoveSelection({ render: false, hideMessage: false });
    if (!previewInactiveSeatsBackup) previewInactiveSeatsBackup = new Set(inactiveSeats);
    inactiveSeats = inactive;
    previewAssignment = assignment;
    pendingHistoryMemoOnCommit = EXCEL_IMPORT_MEMO;
    clearPendingHistoryShuffleMeta();
    setActionButtons(true, false);
    closeExcelImportModal();
    updateCounters();
    renderAssignments();
    showAlert('インポート内容を盤面に反映しました。メイン画面の「座席を確定」で履歴に保存してください。', 'success');
}

// --- D&D（手動スワップ・事前確認） ---
let draggedIdx = null;
let seatDragGhost = null;
let manualSwapUndoStack = [];
let manualSwapEvalCache = null;
let manualSwapEvalCacheKeyStored = '';
let manualMoveSourceIdx = null;
let manualMoveEscListener = null;
let swapConfirmProceedCallback = null;
let swapConfirmCancelCallback = null;
let swapConfirmEscListener = null;

function invalidateManualSwapEvalCache() {
    manualSwapEvalCache = null;
    manualSwapEvalCacheKeyStored = '';
}

function clearManualSwapUndoStack() {
    manualSwapUndoStack = [];
    updateManualSwapUndoButton();
}

function updateManualSwapUndoButton() {
    const btn = document.getElementById('btn-undo-manual-swap');
    setPreviewActionButtonVisibility('btn-undo-manual-swap', previewAssignment && manualSwapUndoStack.length > 0);
}

function inactiveSeatSignature(inactiveSet = inactiveSeats) {
    return Array.from(inactiveSet).sort((a, b) => a - b).join(',');
}

function manualSwapCacheKey(inactiveSet = inactiveSeats) {
    const rulesEl = document.getElementById('overall-rules');
    const rules = rulesEl ? rulesEl.value : '';
    return `${currentStudents.length}|${inactiveSeatSignature(inactiveSet)}|${histories.length}|${checkerboardOffset}|${rules}`;
}

function prepareStudentSeatConstraintsSilent(students, checkerboard, gridBounds, inactiveSet = inactiveSeats) {
    for (const student of students) {
        const allowedSeats = calcAllowedSeatsForStudent(student, checkerboard, gridBounds, inactiveSet);
        if (allowedSeats.length === 0) return false;
        student.allowedSeats = allowedSeats;
        student.fairnessExemptions = getStudentFairnessExemptions(student);
        student.hasFixed = allowedSeats.length <= 1;
    }
    return true;
}

function buildManualSwapEvalContext(inactiveSet = inactiveSeats) {
    const key = manualSwapCacheKey(inactiveSet);
    if (manualSwapEvalCache && manualSwapEvalCacheKeyStored === key) return manualSwapEvalCache;

    const students = JSON.parse(JSON.stringify(currentStudents));
    const rulesEl = document.getElementById('overall-rules');
    const rulesText = rulesEl ? rulesEl.value.trim() : '';
    const parsedRuleSet = parseOverallRulesText(rulesText);
    assignPlacementRulesToStudents(students, parsedRuleSet);
    const bounds = getGridBoundaries();
    const isCheckerboard = Boolean(pendingHistoryShuffleMeta && pendingHistoryShuffleMeta.isCheckerboard);
    if (!prepareStudentSeatConstraintsSilent(students, isCheckerboard, bounds, inactiveSet)) return null;

    const preparedById = new Map(students.map(s => [s.id, s]));
    const placementContext = buildPlacementContext(students, rulesText);
    const canPlaceAt = (assignment, student, seatIdx) => {
        const prep = preparedById.get(student.id);
        if (!prep || !prep.allowedSeats.includes(seatIdx)) return false;
        for (const nIdx of placementContext.adjacentNeighbors[seatIdx]) {
            const other = assignment[nIdx];
            if (!other) continue;
            if (placementContext.ngPairsMap[student.id].has(other.id)) return false;
        }
        return true;
    };
    const swapValidators = createSwapValidators(isCheckerboard, canPlaceAt, students, inactiveSet);
    const pastMaps = buildPastConstraintMaps(students, histories);
    const scoreContext = buildScoreContext(bounds, pastMaps, inactiveSet);
    // 履歴・復元候補の保存当時の免除値ではなく、現在の名簿と全体ルールで採点する。
    const evaluateAssignment = (a) => analyzeSoftConstraintsWithContext(
        a.map(student => student && preparedById.get(student.id)), scoreContext);

    manualSwapEvalCache = {
        swapValidators,
        evaluateAssignment,
        preparedById,
        placementContext,
        canPlaceAt,
        isCheckerboard
    };
    manualSwapEvalCacheKeyStored = key;
    return manualSwapEvalCache;
}

function formatSwapStudentBrief(student) {
    if (!student) return '（不明）';
    const id = (student.id || '').trim();
    const name = (student.name || '').trim();
    if (id && name) return `${id} ${name}`;
    return id || name || '（不明）';
}

function collectNgAdjacencyViolationsForSeat(assignment, student, seatIdx, placementContext) {
    const msgs = [];
    const ngSet = placementContext.ngPairsMap[student.id];
    if (!ngSet || ngSet.size === 0) return msgs;
    const seen = new Set();
    for (const nIdx of placementContext.adjacentNeighbors[seatIdx]) {
        const other = assignment[nIdx];
        if (!other || !ngSet.has(other.id)) continue;
        const key = [student.id, other.id].sort().join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        msgs.push(
            `${formatSwapStudentBrief(student)} と ${formatSwapStudentBrief(other)} が ${getSeatLabel(seatIdx)}・${getSeatLabel(nIdx)} で隣接します（NG指定）`
        );
    }
    return msgs;
}

function collectSwapHardViolations(assignment, idx1, idx2, s1, s2, ctx) {
    const msgs = [];
    const swapped = assignment.slice();
    const t = swapped[idx1];
    swapped[idx1] = swapped[idx2];
    swapped[idx2] = t;

    if (s2 && !s2.allowedSeats.includes(idx1)) {
        const hint = s2.hasFixed ? '固定席' : '席指定';
        msgs.push(`${formatSwapStudentBrief(s2)} は ${getSeatLabel(idx1)} 席に座れません（${hint}）`);
    }
    if (s1 && !s1.allowedSeats.includes(idx2)) {
        const hint = s1.hasFixed ? '固定席' : '席指定';
        msgs.push(`${formatSwapStudentBrief(s1)} は ${getSeatLabel(idx2)} 席に座れません（${hint}）`);
    }

    if (s2 && s2.allowedSeats.includes(idx1) && !ctx.canPlaceAt(swapped, s2, idx1)) {
        msgs.push(...collectNgAdjacencyViolationsForSeat(swapped, s2, idx1, ctx.placementContext));
    }
    if (s1 && s1.allowedSeats.includes(idx2) && !ctx.canPlaceAt(swapped, s1, idx2)) {
        msgs.push(...collectNgAdjacencyViolationsForSeat(swapped, s1, idx2, ctx.placementContext));
    }

    if (ctx.isCheckerboard && s1 && s2 && s1.gender && s2.gender && s1.gender !== s2.gender) {
        msgs.push(
            `${formatSwapStudentBrief(s1)}（${s1.gender}）と ${formatSwapStudentBrief(s2)}（${s2.gender}）は市松模様のため入れ替えできません`
        );
    }

    return msgs;
}

function swapEvalStudent(student, preparedById) {
    if (!student) return null;
    const prep = preparedById.get(student.id);
    if (!prep) return student;
    return Object.assign({}, student, {
        allowedSeats: prep.allowedSeats,
        hasFixed: prep.hasFixed,
        fairnessExemptions: prep.fairnessExemptions
    });
}

const SWAP_SCORE_CATEGORY_SPECS = [
    { scoreKey: 'scoreFront', label: '前列重複', rowsKey: 'frontDupRows' },
    { scoreKey: 'scoreBack', label: '後列重複', rowsKey: 'backDupRows' },
    { scoreKey: 'scorePair', label: '過去ペア', strKey: 'pastPairStrs' },
    { scoreKey: 'scoreWindow', label: '窓側', rowsKey: 'windowDupRows', needsWindow: true },
    { scoreKey: 'scoreCorridor', label: '廊下側', rowsKey: 'corridorDupRows', needsCorridor: true },
    { scoreKey: 'scoreSeat', label: '過去座席', strKey: 'pastSeatStrs' }
];

function swapDetailLineInvolvesStudents(line, studentIds) {
    if (!studentIds || studentIds.size === 0) return true;
    for (const id of studentIds) {
        if (!id) continue;
        if (line.includes(`[${id} `)) return true;
    }
    return false;
}

function diffScoredDupRows(beforeRows, afterRows) {
    const beforeByText = new Map();
    (beforeRows || []).forEach(row => {
        if (!row || !row.scored) return;
        const prev = beforeByText.get(row.displayText);
        if (prev == null || row.sortScore > prev) beforeByText.set(row.displayText, row.sortScore);
    });
    const out = [];
    (afterRows || []).forEach(row => {
        if (!row || !row.scored || !row.displayText) return;
        const prev = beforeByText.get(row.displayText);
        if (prev == null || row.sortScore > prev) out.push(row.displayText);
    });
    return out;
}

function diffNewStrings(beforeArr, afterArr) {
    const beforeSet = new Set(beforeArr || []);
    return (afterArr || []).filter(s => s && !beforeSet.has(s));
}

function buildSwapScoreWorsenMessage(beforeDetails, afterDetails, swapStudents) {
    const studentIds = new Set(
        (swapStudents || []).filter(Boolean).map(s => (s.id || '').trim()).filter(Boolean)
    );
    const sections = [];

    const catLines = [];
    for (const spec of SWAP_SCORE_CATEGORY_SPECS) {
        if (spec.needsWindow && !boardHasWindowEdge()) continue;
        if (spec.needsCorridor && !boardHasCorridorEdge()) continue;
        const b = Number(beforeDetails[spec.scoreKey]) || 0;
        const a = Number(afterDetails[spec.scoreKey]) || 0;
        const d = a - b;
        if (d > 0) catLines.push(`・${spec.label}: +${d}点（${b} → ${a}）`);
    }
    if (catLines.length) {
        sections.push('【増加した項目】\n' + catLines.join('\n'));
    }

    const detailSet = new Set();
    const detailLines = [];
    const addDetail = (line, swapOnly) => {
        if (!line || detailSet.has(line)) return;
        if (swapOnly && studentIds.size > 0 && !swapDetailLineInvolvesStudents(line, studentIds)) return;
        detailSet.add(line);
        detailLines.push(line);
    };

    for (const spec of SWAP_SCORE_CATEGORY_SPECS) {
        const b = Number(beforeDetails[spec.scoreKey]) || 0;
        const a = Number(afterDetails[spec.scoreKey]) || 0;
        if (a <= b) continue;
        if (spec.rowsKey) {
            diffScoredDupRows(beforeDetails[spec.rowsKey], afterDetails[spec.rowsKey])
                .forEach(line => addDetail(line, true));
        }
        if (spec.strKey) {
            diffNewStrings(beforeDetails[spec.strKey], afterDetails[spec.strKey])
                .forEach(line => addDetail(line, true));
        }
    }

    if (detailLines.length === 0 && catLines.length > 0) {
        for (const spec of SWAP_SCORE_CATEGORY_SPECS) {
            const b = Number(beforeDetails[spec.scoreKey]) || 0;
            const a = Number(afterDetails[spec.scoreKey]) || 0;
            if (a <= b) continue;
            if (spec.rowsKey) {
                diffScoredDupRows(beforeDetails[spec.rowsKey], afterDetails[spec.rowsKey])
                    .forEach(line => addDetail(line, false));
            }
            if (spec.strKey) {
                diffNewStrings(beforeDetails[spec.strKey], afterDetails[spec.strKey])
                    .forEach(line => addDetail(line, false));
            }
        }
    }

    const MAX_DETAIL_LINES = 12;
    if (detailLines.length) {
        const shown = detailLines.slice(0, MAX_DETAIL_LINES);
        let block = '【該当の詳細】\n' + shown.map(l => `・${l}`).join('\n');
        if (detailLines.length > MAX_DETAIL_LINES) {
            block += `\n…他 ${detailLines.length - MAX_DETAIL_LINES} 件`;
        }
        sections.push(block);
    }

    return sections.join('\n\n');
}

function evaluateSwapBeforeConfirm(assignment, idx1, idx2) {
    const ctx = buildManualSwapEvalContext();
    if (!ctx) return { kind: 'error' };

    const s1 = swapEvalStudent(assignment[idx1], ctx.preparedById);
    const s2 = swapEvalStudent(assignment[idx2], ctx.preparedById);
    const hardMsgs = collectSwapHardViolations(assignment, idx1, idx2, s1, s2, ctx);
    if (hardMsgs.length) {
        return {
            kind: 'hard',
            message: '【警告】\n' + hardMsgs.map(m => `・${m}`).join('\n')
        };
    }

    const beforeDetails = ctx.evaluateAssignment(assignment);
    const swapped = assignment.slice();
    const t = swapped[idx1];
    swapped[idx1] = swapped[idx2];
    swapped[idx2] = t;
    const afterDetails = ctx.evaluateAssignment(swapped);
    const comparison = compareSoftConstraintEvaluations(afterDetails, beforeDetails);
    if (comparison > 0) {
        let message = `公平性評価が悪化します。\n前：${describeFairnessEvaluation(beforeDetails)}\n後：${describeFairnessEvaluation(afterDetails)}`;
        const detailBlock = buildSwapScoreWorsenMessage(beforeDetails, afterDetails, [s1, s2]);
        if (detailBlock) message += '\n\n' + detailBlock;
        return { kind: 'soft', message };
    }
    return { kind: 'ok' };
}

function buildRelocatedState(assignment, fromIdx, toIdx) {
    const nextAssignment = assignment.slice();
    const nextInactiveSeats = new Set(inactiveSeats);
    nextAssignment[toIdx] = nextAssignment[fromIdx];
    nextAssignment[fromIdx] = null;
    nextInactiveSeats.add(fromIdx);
    nextInactiveSeats.delete(toIdx);
    return { nextAssignment, nextInactiveSeats };
}

function collectRelocationHardViolations(nextAssignment, toIdx, student, ctx) {
    const msgs = [];
    if (!student) return ['移動元の生徒が見つかりません'];
    if (!student.allowedSeats.includes(toIdx)) {
        let expectedGender = getDefaultSeatGender(toIdx);
        if (currentExceptions.has(toIdx)) expectedGender = expectedGender === '男' ? '女' : '男';
        if (ctx.isCheckerboard && student.gender && student.gender !== expectedGender) {
            msgs.push(`${formatSwapStudentBrief(student)}（${student.gender}）は ${getSeatLabel(toIdx)} 席に座れません（市松模様）`);
        } else {
            const hint = student.hasFixed ? '固定席' : '席指定';
            msgs.push(`${formatSwapStudentBrief(student)} は ${getSeatLabel(toIdx)} 席に座れません（${hint}）`);
        }
    } else if (!ctx.canPlaceAt(nextAssignment, student, toIdx)) {
        msgs.push(...collectNgAdjacencyViolationsForSeat(nextAssignment, student, toIdx, ctx.placementContext));
    }
    if (!ctx.swapValidators.isAssignmentHardValid(nextAssignment) && msgs.length === 0) {
        msgs.push('移動後の配置が必須ルールを満たしません');
    }
    return msgs;
}

function evaluateRelocationBeforeConfirm(assignment, fromIdx, toIdx) {
    if (fromIdx === toIdx || inactiveSeats.has(fromIdx) || !inactiveSeats.has(toIdx) || !assignment[fromIdx] || assignment[toIdx]) {
        return { kind: 'error' };
    }
    const { nextAssignment, nextInactiveSeats } = buildRelocatedState(assignment, fromIdx, toIdx);
    const beforeCtx = buildManualSwapEvalContext(inactiveSeats);
    const afterCtx = buildManualSwapEvalContext(nextInactiveSeats);
    if (!beforeCtx || !afterCtx) return { kind: 'error' };

    const student = swapEvalStudent(assignment[fromIdx], afterCtx.preparedById);
    const hardMsgs = collectRelocationHardViolations(nextAssignment, toIdx, student, afterCtx);
    if (hardMsgs.length) {
        return {
            kind: 'hard',
            message: '【警告】\n' + hardMsgs.map(m => `・${m}`).join('\n')
        };
    }

    const beforeDetails = beforeCtx.evaluateAssignment(assignment);
    const afterDetails = afterCtx.evaluateAssignment(nextAssignment);
    const comparison = compareSoftConstraintEvaluations(afterDetails, beforeDetails);
    if (comparison > 0) {
        let message = `公平性評価が悪化します。\n前：${describeFairnessEvaluation(beforeDetails)}\n後：${describeFairnessEvaluation(afterDetails)}`;
        const detailBlock = buildSwapScoreWorsenMessage(beforeDetails, afterDetails, [student]);
        if (detailBlock) message += '\n\n' + detailBlock;
        return { kind: 'soft', message };
    }
    return { kind: 'ok' };
}

function clearManualMoveSelection(options = {}) {
    const { render = true, hideMessage = true } = options;
    const wasEditing = document.body.classList.contains('editing-inactive-seats');
    if (wasEditing) {
        document.body.classList.remove('editing-inactive-seats');
        document.getElementById('btn-edit-inactive').setAttribute('aria-pressed', 'false');
    }
    manualMoveSourceIdx = null;
    if (manualMoveEscListener) {
        document.removeEventListener('keydown', manualMoveEscListener);
        manualMoveEscListener = null;
    }
    if (hideMessage || wasEditing) hideAlert();
    if (render) renderAssignments();
}

function startManualMoveSelection(index, allowSwap = false) {
    if (document.body.classList.contains('print-mode') || exceptionMode || isCalculating || (!allowSwap && inactiveSeats.size === 0)) return;
    const assignment = getCurrentAssignmentForDrag();
    if (inactiveSeats.has(index) || !assignment[index]) return;
    manualMoveSourceIdx = index;
    if (!manualMoveEscListener) {
        manualMoveEscListener = e => {
            if (e.key === 'Escape' || e.key === 'Esc') clearManualMoveSelection();
        };
        document.addEventListener('keydown', manualMoveEscListener);
    }
    renderAssignments();
    showAlert(allowSwap ? '移動先の空席または入れ替える生徒を選んでください。Escで解除できます。'
        : '移動先の空席を選んでください。同じ生徒をもう一度選ぶと解除できます。', 'info');
}

function applyPreviewRelocation(fromIdx, toIdx) {
    sortPreview = null;
    if (!previewAssignment) {
        previewAssignment = [...seatAssignment];
        setActionButtons(true, false);
    }
    if (!previewInactiveSeatsBackup) previewInactiveSeatsBackup = new Set(inactiveSeats);

    const assignment = previewAssignment;
    const student = assignment[fromIdx];
    if (!student || assignment[toIdx] || inactiveSeats.has(fromIdx) || !inactiveSeats.has(toIdx)) return;
    const fromLabel = getSeatLabel(fromIdx);
    const toLabel = getSeatLabel(toIdx);

    assignment[fromIdx] = null;
    assignment[toIdx] = student;
    inactiveSeats.add(fromIdx);
    inactiveSeats.delete(toIdx);
    manualSwapUndoStack.push({ type: 'relocate', fromIdx, toIdx });
    invalidateManualSwapEvalCache();
    updateManualSwapUndoButton();
    markPendingShuffleAsManuallyModified();
    clearManualMoveSelection({ render: false, hideMessage: false });
    updateCounters();
    renderAssignments();
    showAlert(`${formatSwapStudentBrief(student)} を ${fromLabel}席から ${toLabel}席へ移動しました。元の${fromLabel}席は空席になりました。内容を確認し、「座席を確定」を押してください。`, 'success');
}

function requestManualRelocation(fromIdx, toIdx) {
    if (isCalculating) return;
    const assignment = getCurrentAssignmentForDrag();
    const evalResult = evaluateRelocationBeforeConfirm(assignment, fromIdx, toIdx);
    const doMove = () => applyPreviewRelocation(fromIdx, toIdx);
    if (evalResult.kind === 'ok') {
        doMove();
        return;
    }
    if (evalResult.kind === 'error') return showAlert('移動できません。固定席や座席指定、空席設定を確認してください。');
    if (evalResult.kind === 'hard') {
        showSwapConfirmModal('hard', evalResult.message, '移動を実行する', doMove, () => {}, '移動の警告');
        return;
    }
    showSwapConfirmModal('soft', evalResult.message, '移動する', doMove, () => {}, '移動の確認');
}

function dismissSwapConfirmModal() {
    const modal = document.getElementById('swap-confirm-modal');
    if (modal) {
        modal.close();
        modal.classList.remove('swap-confirm-modal--hard', 'swap-confirm-modal--soft');
    }
    swapConfirmProceedCallback = null;
    swapConfirmCancelCallback = null;
    if (swapConfirmEscListener) {
        document.removeEventListener('keydown', swapConfirmEscListener);
        swapConfirmEscListener = null;
    }
}

function showSwapConfirmModal(mode, message, proceedLabel, onProceed, onCancel, title = '') {
    const modal = document.getElementById('swap-confirm-modal');
    const titleEl = document.getElementById('swap-confirm-title');
    const msgEl = document.getElementById('swap-confirm-message');
    const proceedBtn = document.getElementById('swap-confirm-proceed-btn');
    if (!modal || !msgEl || !proceedBtn) {
        if (onProceed) onProceed();
        return;
    }
    modal.classList.remove('swap-confirm-modal--hard', 'swap-confirm-modal--soft');
    modal.classList.add(mode === 'hard' ? 'swap-confirm-modal--hard' : 'swap-confirm-modal--soft');
    if (titleEl) titleEl.textContent = title || (mode === 'hard' ? '入れ替えの警告' : '入れ替えの確認');
    msgEl.textContent = message;
    proceedBtn.textContent = proceedLabel;
    swapConfirmProceedCallback = onProceed;
    swapConfirmCancelCallback = onCancel;
    if (!modal.open) modal.showModal();
    modal.oncancel = event => { event.preventDefault(); cancelSwapConfirm(); };
    if (!swapConfirmEscListener) {
        swapConfirmEscListener = e => {
            if (e.key === 'Escape' || e.key === 'Esc') cancelSwapConfirm();
        };
        document.addEventListener('keydown', swapConfirmEscListener);
    }
}

function proceedSwapConfirm() {
    const cb = swapConfirmProceedCallback;
    dismissSwapConfirmModal();
    if (cb) cb();
}

function cancelSwapConfirm() {
    const cb = swapConfirmCancelCallback;
    dismissSwapConfirmModal();
    if (cb) cb();
}

function getCurrentAssignmentForDrag() {
    return previewAssignment || seatAssignment;
}

function applyPreviewSwap(idx1, idx2) {
    const source = getCurrentAssignmentForDrag();
    if (inactiveSeats.has(idx1) || inactiveSeats.has(idx2) || !source[idx1] || !source[idx2]) return;
    sortPreview = null;
    if (!previewAssignment) {
        previewAssignment = [...seatAssignment];
        setActionButtons(true, false);
    }
    const arr = previewAssignment;
    hideAlert();
    const temp = arr[idx1];
    arr[idx1] = arr[idx2];
    arr[idx2] = temp;
    manualSwapUndoStack.push({ type: 'swap', idx1, idx2 });
    updateManualSwapUndoButton();
    markPendingShuffleAsManuallyModified();
    clearManualMoveSelection({ render: false, hideMessage: false });
    renderAssignments();
}

function undoLastManualSwap() {
    if (!previewAssignment || manualSwapUndoStack.length === 0) return;
    hideAlert();
    const last = manualSwapUndoStack.pop();
    if (last.type === 'relocate') {
        const student = previewAssignment[last.toIdx];
        if (student) {
            previewAssignment[last.toIdx] = null;
            previewAssignment[last.fromIdx] = student;
            inactiveSeats.delete(last.fromIdx);
            inactiveSeats.add(last.toIdx);
            invalidateManualSwapEvalCache();
            updateCounters();
        }
    } else {
        const temp = previewAssignment[last.idx1];
        previewAssignment[last.idx1] = previewAssignment[last.idx2];
        previewAssignment[last.idx2] = temp;
    }
    updateManualSwapUndoButton();
    markPendingShuffleAsManuallyModified();
    clearManualMoveSelection({ render: false, hideMessage: false });
    renderAssignments();
}

function dragStart(e, i) {
    if (seatTouchGesture) { e.preventDefault(); return; }
    clearSeatDragGhost();
    if (document.body.classList.contains('print-mode') || document.body.classList.contains('editing-inactive-seats') || exceptionMode || inactiveSeats.has(i)) {
        e.preventDefault();
        return;
    }
    const assignment = getCurrentAssignmentForDrag();
    if (!assignment[i]) {
        e.preventDefault();
        return;
    }
    draggedIdx = i;
    clearDragOverStates();
    e.dataTransfer.effectAllowed = 'move';
    createSeatDragGhost(e);
}

/**
 * 反転した盤面の子要素をブラウザ既定のドラッグ画像に使うと、親の反転だけが失われて
 * 氏名などが上下／左右反転する。画面外に通常向きの複製を置き、専用のドラッグ画像にする。
 */
function createSeatDragGhost(e) {
    const source = e.currentTarget;
    if (!source || !e.dataTransfer || typeof e.dataTransfer.setDragImage !== 'function') return;

    const rect = source.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const ghost = source.cloneNode(true);
    ghost.classList.remove('drag-over', 'manual-move-source', 'manual-move-target', 'start-highlight', 'protected-flash');
    ghost.classList.add('seat-drag-ghost');
    ghost.querySelectorAll('.seat-label, .seat-corner-markers').forEach(el => el.remove());
    ghost.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
    ghost.style.width = `${rect.width}px`;
    ghost.style.height = `${rect.height}px`;
    document.body.appendChild(ghost);

    const grabX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const grabY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    e.dataTransfer.setDragImage(ghost, Math.round(grabX), Math.round(grabY));
    seatDragGhost = ghost;
}

function clearSeatDragGhost() {
    if (seatDragGhost) seatDragGhost.remove();
    seatDragGhost = null;
    document.querySelectorAll('.seat-drag-ghost').forEach(ghost => ghost.remove());
}

function dragOver(e) {
    if (document.body.classList.contains('print-mode') || exceptionMode) return;
    e.preventDefault();
    const targetIdx = parseInt(e.currentTarget.dataset.index, 10);
    if (draggedIdx === null || Number.isNaN(targetIdx) || targetIdx === draggedIdx) {
        e.dataTransfer.dropEffect = 'none';
        return;
    }
    const assignment = getCurrentAssignmentForDrag();
    const canRelocate = inactiveSeats.has(targetIdx) && !assignment[targetIdx];
    const canSwap = !inactiveSeats.has(targetIdx) && Boolean(assignment[targetIdx]);
    if (!assignment[draggedIdx] || (!canRelocate && !canSwap)) {
        e.dataTransfer.dropEffect = 'none';
        return;
    }
    e.dataTransfer.dropEffect = 'move';
    clearDragOverStates(e.currentTarget);
    e.currentTarget.classList.add('drag-over');
}

function dragLeave(e) { e.currentTarget.classList.remove('drag-over'); }

function clearDragOverStates(except = null) {
    document.querySelectorAll('.seat.drag-over').forEach(seat => {
        if (seat !== except) seat.classList.remove('drag-over');
    });
}

function dragEnd() {
    draggedIdx = null;
    clearSeatDragGhost();
    clearDragOverStates();
}

function drop(e, targetIdx) {
    clearSeatDragGhost();
    if (document.body.classList.contains('print-mode') || exceptionMode) return;
    e.preventDefault();
    e.currentTarget.classList.remove('drag-over');
    const fromIdx = draggedIdx;
    draggedIdx = null;
    clearDragOverStates();
    requestSeatDrop(fromIdx, targetIdx);
}

// マウスとタッチで、条件評価・確認・Undo の経路を共用する。
function requestSeatDrop(fromIdx, targetIdx) {
    if (document.body.classList.contains('print-mode') || document.body.classList.contains('editing-inactive-seats') || exceptionMode) return;
    if (fromIdx === null || fromIdx === targetIdx || inactiveSeats.has(fromIdx)) return;

    const assignment = getCurrentAssignmentForDrag();
    if (!assignment[fromIdx]) return;

    if (inactiveSeats.has(targetIdx)) {
        if (assignment[targetIdx]) return;
        requestManualRelocation(fromIdx, targetIdx);
        return;
    }

    if (!assignment[targetIdx]) return;

    const evalResult = evaluateSwapBeforeConfirm(assignment, fromIdx, targetIdx);
    const doSwap = () => applyPreviewSwap(fromIdx, targetIdx);

    if (evalResult.kind === 'ok') {
        doSwap();
        return;
    }
    if (evalResult.kind === 'error') return;

    if (evalResult.kind === 'hard') {
        showSwapConfirmModal('hard', evalResult.message, '入れ替えを実行する', doSwap, () => {});
        return;
    }
    showSwapConfirmModal('soft', evalResult.message, '入れ替える', doSwap, () => {});
}

// --- データ保存・復元拡張 ---
function saveCurrentClassData(overrides = {}) {
    if (classReadFailed || systemReadFailed) return reportSaveFailure('読み込みに失敗した保存データは保持されています。');
    syncSoftScoresFromInputs();
    const appearance = readSeatAppearanceSettingsFromMainUi();
    // プレビュー中の空席移動は、確定するまで保存データへ混ぜない。
    const persistedInactiveSeats = previewInactiveSeatsBackup || inactiveSeats;
    const data = {
        ...getGridDimensions(),
        students: currentStudents, rulesRaw: document.getElementById('overall-rules').value, layoutRaw: document.getElementById('layout-rules').value,
        seatLayoutFields: appearance.seatLayoutFields,
        ...exportFairnessSettings(),
        ...exportSoftScoreSettings(),
        ...exportEdgeSettings(),
        inactiveSeats: Array.from(persistedInactiveSeats), assignment: seatAssignment, histories: histories, shuffleCandidates: shuffleCandidates, colors: appearance.colors,
        ...(committedNumberOrder ? { numberOrder: true } : {}),
        lastUsedShuffleSeed: lastUsedShuffleSeed,
        lastBackupAt: lastBackupAt,
        genderBorderData: appearance.genderBorderData,
        printInactiveMode: printInactiveMode === 'frame' ? 'frame' : 'hide',
        printSeatGaps
    };
    try { writeClassStorage(`${PREFIX}data_${appData.currentClassId}`, JSON.stringify({ ...data, ...overrides })); }
    catch (error) { return reportSaveFailure(error); }
    return true;
}

function loadCurrentClassData() {
    document.getElementById('roster-alert').hidden = true;
    invalidateManualSwapEvalCache();
    clearManualMoveSelection({ render: false, hideMessage: false });
    classReadFailed = false;
    let data = null;
    try {
        const raw = readClassStorage(`${PREFIX}data_${appData.currentClassId}`);
        if (raw !== null) {
            const parsed = JSON.parse(raw);
            const error = validateTrialClassData(parsed);
            if (error) throw new Error(error);
            data = parsed;
        }
    } catch (error) {
        classReadFailed = true;
        console.error('クラス読み込みエラー', error);
    }

    previewAssignment = null;
    sortPreview = null;
    committedNumberOrder = false;
    previewInactiveSeatsBackup = null;
    clearPendingHistoryShuffleMeta();
    pendingHistoryMemoOnCommit = null;
    lastBackupAt = '';
    printSeatGaps = normalizePrintSeatGaps();
    setActionButtons(false, false);
    if (data) {
        try {
            const dimensions = getHistoryDimensions(data);
            setGridDimensions(dimensions.cols, dimensions.rows);
            initGrid();
            currentStudents = (data.students || []).map(s => ({
                id: s.id || '',
                name: s.name || '',
                kana: s.kana || '',
                gender: normalizeGender(s.gender) || String(s.gender || '').trim(),
                attr1: s.attr1 || '',
                attr2: s.attr2 || '',
                flags: s.flags || ''
            }));
            document.getElementById('overall-rules').value = data.rulesRaw || '';
            document.getElementById('layout-rules').value = data.layoutRaw || '';
            writeSeatAppearanceSettingsToMainUi({
                seatLayoutFields: data.seatLayoutFields,
                colors: data.colors,
                genderBorderData: data.genderBorderData
            });
            importFairnessSettings(data);
            importSoftScoreSettings(data);
            importEdgeSettings(data);
            syncClassScopedControlsFromGlobals();
            inactiveSeats = new Set(data.inactiveSeats || []); seatAssignment = data.assignment || new Array(TOTAL_SEATS).fill(null);
            committedNumberOrder = data.numberOrder === true;
            printInactiveMode = data.printInactiveMode === 'frame' ? 'frame' : 'hide';
            printSeatGaps = normalizePrintSeatGaps(data.printSeatGaps);
            lastUsedShuffleSeed = coerceStoredShuffleSeed(data.lastUsedShuffleSeed);
            lastBackupAt = typeof data.lastBackupAt === 'string' ? data.lastBackupAt : '';
            histories = (data.histories || []).map(h => ({
                ...getHistoryDimensions(h),
                edgeMin: h.edgeMin, edgeMax: h.edgeMax,
                date: h.date || '',
                assignment: h.assignment || [],
                memo: h.memo || '',
                ...(h.numberOrder === true ? { numberOrder: true } : {}),
                inactiveSeats: Array.isArray(h.inactiveSeats) ? h.inactiveSeats : undefined,
                seed: coerceStoredShuffleSeed(h.seed),
                seedSource: h.seedSource === 'specified' || h.seedSource === 'automatic' ? h.seedSource : undefined,
                algorithmVersion: typeof h.algorithmVersion === 'string' ? h.algorithmVersion : undefined,
                isCheckerboard: h.isCheckerboard === true,
                manuallyModified: h.manuallyModified === true,
                totalScore: coerceStoredTotalScore(h.totalScore)
            }));
            shuffleCandidates = loadShuffleCandidates(data.shuffleCandidates);
        } catch (error) {
            classReadFailed = true;
            console.error('クラス読み込みエラー', error);
        }
    }
    if (!data || classReadFailed) {
        committedNumberOrder = false;
        setGridDimensions(6, 7); initGrid();
        currentStudents = []; inactiveSeats.clear(); seatAssignment = new Array(TOTAL_SEATS).fill(null); histories = []; shuffleCandidates = [];
        printInactiveMode = 'hide';
        lastUsedShuffleSeed = null;
        lastBackupAt = '';
        resetClassScopedSettingsUI();
        // 初回・新規クラスのみ。旧データ（項目の指定がない形式を含む）は従来のまま読み込む。
        applySeatLayoutToUI(SEAT_LAYOUT_FIXED_META.map(({ key }) => ({ key, print: key === 'id' || key === 'name' })));
        applySeatColorCssVariablesAndSwatches();
    }
    clearRosterUndoHistory();
    setRosterDeleteMode(false);
    document.querySelector('#students-table tbody').innerHTML = ''; currentStudents.forEach(s => addRowToTable(s, { recordUndo: false }));
    syncPrintSettingsPanel(readSeatAppearanceSettingsFromMainUi());
    updateHistorySelect(); updateCounters();
    updateClassNameDisplay();
    updatePrintInactiveToggleUi();
    syncShuffleCandidateControls();
    refreshBackupStatus();
    updateSeatSizeButton();
    renderAssignments();
    syncConstraintsBaselineFromPersisted();
    if (document.getElementById('tab-students').classList.contains('active')) updateRosterStatus({ revealRuleError: true });
    if (classReadFailed || systemReadFailed) {
        const key = PREFIX + (systemReadFailed ? 'system' : 'data_' + appData.currentClassId);
        showAlert('保存データを読み込めませんでした。元のデータを保持しています。バックアップを確認してください。', 'error', {
            label: '元のデータを書き出す',
            onClick: () => {
                try {
                    let raw;
                    try { raw = readClassStorage(key); }
                    catch { raw = appStorage.getItem(restoredDataKey); }
                    if (raw === null) return showAlert('書き出せるデータがありません。');
                    const link = document.createElement('a');
                    link.href = 'data:text/plain;charset=utf-8,' + encodeURIComponent(raw);
                    link.download = 'SekiGae_復旧用.txt';
                    link.click();
                } catch (error) { reportSaveFailure(error); }
            }
        });
    } else if (seatAssignment.some(Boolean)) refreshAssignmentNotice();
    else hideAlert();
    return !data && !classReadFailed && !systemReadFailed;
}

function updateHistorySelect() {
    const historySelect = document.getElementById('history-select');
    const prevValue = historySelect ? historySelect.value : '';
    historySelect.innerHTML = '';
    if(histories.length === 0) {
        historySelect.innerHTML = '<option value="">履歴なし</option>';
        historySelect.dataset.appliedValue = '';
        updateHistorySelectTitle();
        const memoInput = document.getElementById('history-memo-input');
        if (memoInput) memoInput.value = '';
        updateDeskTitleDisplay();
        syncShuffleCandidateControls();
        return;
    }
    const currentOption = document.createElement('option');currentOption.value='';currentOption.textContent='現在の配置';historySelect.appendChild(currentOption);
    histories.forEach((historyEntry, index) => {
        const option = document.createElement('option');
        option.value = index;
        const memo = (historyEntry.memo || '').trim();
        const d = getHistoryDimensions(historyEntry);
        option.text = [historyEntry.date, `${d.cols}×${d.rows}`, memo].filter(Boolean).join(' │ ');
        option.title = option.text;
        historySelect.appendChild(option);
    });
    const matching = histories.findIndex(historyMatchesCurrentBoard);
    historySelect.value = prevValue !== '' && histories[prevValue] && historyMatchesCurrentBoard(histories[prevValue]) ? prevValue : matching >= 0 ? String(matching) : '';
    historySelect.dataset.appliedValue = historySelect.value;
    updateHistorySelectTitle();
    syncHistoryMemoInput();
    syncShuffleCandidateControls();
    updateDeskTitleDisplay();
}

function updateHistorySelectTitle() {
    const historySelect = document.getElementById('history-select');
    if (!historySelect) return;
    historySelect.title = historySelect.selectedOptions[0]?.text || '';
}

async function requestHistorySelectionToBoard() {
    const sel = document.getElementById('history-select');
    if (!sel) return false;
    if (previewAssignment && !(await appConfirm('未確定の配置は破棄されます。選択した履歴を盤面へ復元しますか？','復元する'))) {
        sel.value = sel.dataset.appliedValue || '';
        return false;
    }
    return applyHistorySelectionToBoard() !== false;
}

/** プルダウンで選んだ履歴の座席・空席を確定盤面として反映（グレー予約状態にはしない） */
function applyHistorySelectionToBoard() {
    const sel = document.getElementById('history-select');
    if (!sel) return;
    const selectedIndex = sel.value;
    if (selectedIndex === '' || !histories[selectedIndex]) {
        clearPendingHistoryShuffleMeta();
        invalidateManualSwapEvalCache();
        clearManualMoveSelection({ render: false, hideMessage: false });

        previewAssignment = null;
        if (previewInactiveSeatsBackup) inactiveSeats = previewInactiveSeatsBackup;
        previewInactiveSeatsBackup = null;
        pendingHistoryMemoOnCommit = null;
        clearManualSwapUndoStack();
        setActionButtons(false, false);
        updateCounters();
        renderAssignments();
        refreshAssignmentNotice();
        return;
    }
    const history = histories[selectedIndex];
    const dimensions = getHistoryDimensions(history);
    const gaps = normalizePrintSeatGaps(printSeatGaps, dimensions.cols, dimensions.rows);
    if (!saveCurrentClassData({ ...dimensions, assignment: history.assignment, inactiveSeats: history.inactiveSeats || [],
        printSeatGaps: gaps, shuffleCandidates: [], numberOrder: history.numberOrder === true || undefined })) {
        sel.value = sel.dataset.appliedValue || '';
        return false;
    }
    clearPendingHistoryShuffleMeta();
    invalidateManualSwapEvalCache();
    clearManualMoveSelection({ render: false, hideMessage: false });
    setGridDimensions(dimensions.cols, dimensions.rows);
    printSeatGaps = gaps;
    shuffleCandidates = [];
    initGrid(); updateSeatSizeButton();
    seatAssignment = [...history.assignment];
    committedNumberOrder = history.numberOrder === true;
    previewAssignment = null;
    previewInactiveSeatsBackup = null;
    pendingHistoryMemoOnCommit = null;
    clearManualSwapUndoStack();
    if (Array.isArray(history.inactiveSeats)) {
        inactiveSeats = new Set(history.inactiveSeats);
    } else {
        inactiveSeats = new Set();
    }
    setActionButtons(false, false);
    sel.dataset.appliedValue = selectedIndex;
    updateCounters();
    renderAssignments();
    refreshAssignmentNotice();
}

/** 履歴選択に合わせてメモ入力欄を同期（プログラム更新時は座席は触らない） */
function syncHistoryMemoInput() {
    const memoInput = document.getElementById('history-memo-input');
    if (!memoInput) return;
    const selectedIndex = document.getElementById('history-select').value;
    if (selectedIndex === '' || !histories[selectedIndex]) {
        memoInput.value = '';
        return;
    }
    memoInput.value = histories[selectedIndex].memo || '';
}

/** 入力欄のメモを選択中の履歴に保存 */
function saveHistoryMemo() {
    const memoInput = document.getElementById('history-memo-input');
    const sel = document.getElementById('history-select');
    if (!memoInput || !sel) return;
    const selectedIndex = sel.value;
    if (selectedIndex === '' || !histories[selectedIndex]) {
        return showAlert('メモを保存する履歴を選択してください。', 'info');
    }
    const memo = (memoInput.value || '').slice(0, 10);
    const next = histories.map((history, index) => index === Number(selectedIndex) ? { ...history, memo } : history);
    if (!saveCurrentClassData({ histories: next })) return;
    histories = next;
    updateHistorySelect();
    showAlert(memo ? 'メモを保存しました。' : 'メモを削除しました。', 'success');
}
async function deleteSelectedHistory() {
    const selectedIndex = document.getElementById('history-select').value;
    if(selectedIndex === "" || !histories[selectedIndex]) return await appAlert("削除する履歴がありません。");
    if(await appConfirm(`選択した履歴（${histories[selectedIndex].date}）を削除しますか？`,'履歴を削除')) {
        const next = histories.filter((_, index) => index !== Number(selectedIndex));
        if (!saveCurrentClassData({ histories: next })) return;
        histories = next;
        invalidateManualSwapEvalCache();
        updateHistorySelect();
        applyHistorySelectionToBoard();
        showAlert("指定した履歴を削除しました。", "success");
    }
}
async function clearAllHistories() {
    if(histories.length === 0 && shuffleCandidates.length === 0) return await appAlert("削除する履歴がありません。");
    if(await appConfirm("「" + getCurrentClassName() + "」の座席履歴とシャッフル候補をすべて削除します。元に戻せません。\n名簿・現在の座席・配置条件は残ります。過去の席やペアの記録は、次の抽選に使われません。","履歴と候補を削除")) {
        if (!saveCurrentClassData({ histories: [], shuffleCandidates: [] })) return;
        histories = [];
        shuffleCandidates = [];
        clearPendingHistoryShuffleMeta();
        invalidateManualSwapEvalCache();
        updateHistorySelect();
        applyHistorySelectionToBoard();
        showAlert("全履歴をリセットしました。", "success");
    }
}

/** 通常版では削除確認、サンプル版では機能説明を表示する。 */
function openDeleteAllDataFlow() {
    if (SAMPLE_MODE) {
        openSampleDeleteInfoModal();
        return;
    }
    openDeleteAllDataModal();
}

function openDeleteAllDataModal(statusMessage = '') {
    const modal = document.getElementById('delete-all-data-modal');
    const input = document.getElementById('delete-all-data-confirm-input');
    const status = document.getElementById('delete-all-data-status');
    if (!modal || !input) return;
    input.value = '';
    if (status) {
        status.textContent = statusMessage;
        status.hidden = !statusMessage;
    }
    updateDeleteAllDataConfirmButton();
    if (!modal.open) modal.showModal();
    input.focus();
}

function hideDeleteAllDataModal() {
    document.getElementById('delete-all-data-modal')?.close();
}

function closeDeleteAllDataModal() {
    hideDeleteAllDataModal();
}

function updateDeleteAllDataConfirmButton() {
    const input = document.getElementById('delete-all-data-confirm-input');
    const button = document.getElementById('delete-all-data-confirm-button');
    if (!input || !button) return;
    button.disabled = input.value.trim() !== '全削除';
}

function openExportBackupFromDeleteAllModal() {
    if (SAMPLE_MODE) return;
    hideDeleteAllDataModal();
    exportBackupReturnTarget = 'delete-all-data';
    openExportBackupModal();
}

/** 同一オリジンの他アプリを消さず、SekiGae所有キーだけを対象にする。 */
function isSekiGaeOwnedStorageKey(key) {
    const normalized = String(key || '');
    return normalized.startsWith(PREFIX) || (!SAMPLE_MODE &&
        (normalized === 'SekiGae_ui_layout' || normalized.startsWith(OLD_TRIAL_PREFIX) ||
            OLD_REGULAR_DATA_PREFIXES.some(prefix => normalized.startsWith(prefix))));
}

function deleteAllSekiGaeStoredData() {
    const keys = [];
    for (let index = 0; index < appStorage.length; index++) {
        const key = appStorage.key(index);
        if (key && isSekiGaeOwnedStorageKey(key)) keys.push(key);
    }
    keys.forEach(key => appStorage.removeItem(key));
    return keys.length;
}

function confirmDeleteAllData() {
    if (SAMPLE_MODE) {
        openSampleDeleteInfoModal();
        return;
    }
    const input = document.getElementById('delete-all-data-confirm-input');
    if (!input || input.value.trim() !== '全削除') return;
    deleteAllSekiGaeStoredData();
    hideDeleteAllDataModal();
    const url = new URL(window.location.href);
    url.searchParams.set('cleared', '1');
    location.replace(url.pathname + url.search + url.hash);
}

function showDeleteAllDataCompleteNotice() {
    const url = new URL(window.location.href);
    if (url.searchParams.get('cleared') !== '1') return;
    url.searchParams.delete('cleared');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
    showAlert('このブラウザのSekiGaeデータをすべて削除しました。', 'success');
}

function openSampleDeleteInfoModal() {
    const modal = document.getElementById('sample-delete-info-modal');
    if (!modal) return;
    if (!modal.open) modal.showModal();
    modal.querySelector('button')?.focus();
}

function closeSampleDeleteInfoModal() {
    document.getElementById('sample-delete-info-modal')?.close();
}

/** 旧バージョンの appStorage キーを現在の PREFIX に正規化 */
function normalizeBackupStorageKey(k) {
    const match = String(k).match(/^(?:Sekigae(?:Kun|App)_(?:sample_)?v\d+_|SekiGaeTrial_(?:sample_)?v1_)(system|data_[A-Za-z0-9_-]+)$/);
    return match ? PREFIX + match[1] : null;
}

/** バックアップ JSON からクラス一覧を取得（system 優先、無ければ data_* キーから推定） */
function getClassesFromBackupFile(obj) {
    if (!obj || typeof obj !== 'object') return [];
    const sysKey = `${PREFIX}system`;
    if (obj[sysKey]) {
        try {
            const d = JSON.parse(obj[sysKey]);
            if (d.classes && Array.isArray(d.classes) && d.classes.length > 0) {
                return d.classes.map(c => ({
                    id: c.id || '',
                    name: ((c.name != null ? String(c.name) : '') || c.id || '').trim() || (c.id || '')
                })).filter(c => c.id);
            }
        } catch (e) {}
    }
    const out = [];
    const prefixData = `${PREFIX}data_`;
    Object.keys(obj).forEach(k => {
        if (k.startsWith(prefixData)) {
            const id = k.slice(prefixData.length);
            if (id) out.push({ id, name: id });
        }
    });
    return out;
}

function buildFilteredSystemForExport(selectedIds) {
    const set = new Set(selectedIds);
    const filteredClasses = appData.classes.filter(c => c && set.has(c.id));
    let currentClassId = appData.currentClassId;
    if (!set.has(currentClassId)) {
        currentClassId = filteredClasses.length ? filteredClasses[0].id : '';
    }
    return { classes: filteredClasses, currentClassId };
}

async function openExportBackupModal() {
    const container = document.getElementById('export-class-checkboxes');
    if (!container) return;
    container.innerHTML = '';
    if (!appData.classes || appData.classes.length === 0) {
        await appAlert('クラスがありません。');
        return;
    }
    appData.classes.forEach(c => {
        const label = document.createElement('label');
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = true;
        cb.value = c.id;
        cb.className = 'export-class-cb';
        label.appendChild(cb);
        label.appendChild(document.createTextNode(` ${c.name || c.id}`));
        container.appendChild(label);
    });
    const deleteContextNote = document.getElementById('export-delete-context-note');
    if (deleteContextNote) deleteContextNote.hidden = exportBackupReturnTarget !== 'delete-all-data';
    const modal = document.getElementById('export-backup-modal');
    if (!modal.open) modal.showModal();
    modal.oncancel = event => { event.preventDefault(); closeExportBackupModal(); };
}

function closeExportBackupModal(options = {}) {
    const el = document.getElementById('export-backup-modal');
    if (el) el.close();
    const returnTarget = exportBackupReturnTarget;
    exportBackupReturnTarget = null;
    if (returnTarget === 'delete-all-data') {
        const message = options.downloadStarted
            ? `${options.classCount}クラスのバックアップのダウンロードを開始しました。ファイルが保存されたことを確認してください。`
            : 'バックアップは作成していません。必要に応じて作成してから削除してください。';
        openDeleteAllDataModal(message);
    }
}

function toggleExportClasses(checked) {
    document.querySelectorAll('.export-class-cb').forEach(cb => { cb.checked = checked; });
}

async function confirmExportBackup() {
    const selectedIds = Array.from(document.querySelectorAll('.export-class-cb:checked')).map(cb => cb.value).filter(Boolean);
    if (selectedIds.length === 0) {
        await appAlert('1つ以上クラスを選択してください。');
        return;
    }
    const filteredSystem = buildFilteredSystemForExport(selectedIds);
    const ids = filteredSystem.classes.map(c => c.id);
    if (!ids.length) return appAlert('書き出すクラスを選び直してください。');
    const backupData = {};
    backupData[`${PREFIX}system`] = JSON.stringify(filteredSystem);
    try {
        ids.forEach(id => {
            const key = `${PREFIX}data_${id}`;
            const val = readClassStorage(key);
            backupData[key] = val ?? JSON.stringify({ students: [] });
            markExportedLegacyRoster(backupData, id, val);
        });
    } catch (error) {
        console.error('バックアップ書き出しエラー', error);
        await appAlert('保存データを読み込めなかったため、バックアップを書き出せませんでした。');
        return;
    }
    const d = new Date();
    const yymmdd = String(d.getFullYear()).slice(2) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    const a = document.createElement('a');
    a.href = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(backupData));
    a.download = `SekiGae_${yymmdd}.json`;
    a.click();
    // A browser cannot observe whether a user finished saving the file. Record
    // the start only, scoped to the exported IDs, without reserializing a class.
    let recorded = true;
    try {
        writeClassStorageBatch(Object.fromEntries(ids.map(id => [PREFIX + 'export_started_' + id, d.toISOString()])));
    } catch { recorded = false; }
    refreshBackupStatus();
    closeExportBackupModal({ downloadStarted: true, classCount: ids.length });
    if (!recorded) {
        const note = document.getElementById('backup-status');
        if (note) note.textContent += '（今回の書き出し時刻は記録できませんでした）';
    }
}

function readRegularRecoveryTarget() {
    const raw = readClassStorage(PREFIX + 'system');
    const system = raw === null ? { ...appData, classes: [...appData.classes] } : JSON.parse(raw);
    if (!Array.isArray(system?.classes) || system.classes.some(entry => !entry || typeof entry.id !== 'string')) {
        throw new Error('現在のクラス一覧を読み込めません。');
    }
    return system;
}

// The old ID-only recovery marker cannot distinguish a newer old-version class
// from a revision already brought across. Never use it to hide unverified data.
const regularSourceVersions = new Map();
const regularVersionKey = id => PREFIX + 'regular_versions_' + id;
function regularSourceRows() {
    if (SAMPLE_MODE) return [];
    const overlay = JSON.parse(appStorage.getItem(OLD_REGULAR_PREFIX + 'restored') ?? '{}');
    if (!overlay || typeof overlay !== 'object' || Array.isArray(overlay)) throw Error('旧版の復元形式');
    const read = key => Object.hasOwn(overlay, key) ? overlay[key] : appStorage.getItem(key);
    const previous = readPreviousClassSystem(OLD_REGULAR_PREFIX, read);
    const classes = previous?.classes ?? [];
    if (new Set(classes.map(c => c.id)).size !== classes.length) throw Error('旧版のクラスIDが重複しています。');
    return classes.map(({id,name}) => ({id,name,data:readPreviousClassData(OLD_REGULAR_PREFIX,id,read)}));
}
// Native SHA-256 is used solely as a small identity for the exact source
// revision. Never hash/modify the saved target, and never keep a second roster.
async function prepareRegularVersions() {
    if (SAMPLE_MODE || !globalThis.crypto?.subtle || typeof TextEncoder === 'undefined') return;
    const rows = regularSourceRows();
    const present = new Set(rows.map(r => r.id));
    for (const id of regularSourceVersions.keys()) if (!present.has(id)) regularSourceVersions.delete(id);
    for (const row of rows) {
        const prior = regularSourceVersions.get(row.id);
        if (prior?.name === row.name && prior.data === row.data) continue;
        const bytes = new TextEncoder().encode(JSON.stringify([row.name,row.data]));
        const hash = await crypto.subtle.digest('SHA-256',bytes);
        const version = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,'0')).join('');
        regularSourceVersions.set(row.id,{...row,version});
    }
}
function regularVersion(row) {
    const saved = regularSourceVersions.get(row.id);
    return saved?.name === row.name && saved.data === row.data ? saved.version : null;
}
function readRegularVersions(raw) {
    const rows = JSON.parse(raw ?? '[]');
    if (!Array.isArray(rows) || rows.some(r=>!Array.isArray(r) || r.length!==2 || typeof r[0]!=='string' || typeof r[1]!=='string'))
        throw Error('引き継ぎ記録を読み込めません。');
    return rows;
}
function rememberRegularVersion(entries, row, target, read = readClassStorage) {
    const version = regularVersion(row);
    if (!version) return;
    const key = regularVersionKey(row.id);
    const refs = readRegularVersions(entries[key] ?? read(key));
    if (!refs.some(([v,id])=>v===version && id===target))
        entries[key] = JSON.stringify([...refs,[version,target]]);
}
// Editing/renaming keeps a class's history, but deletion or an external
// replacement severs the target identity, even if a new class reuses its ID.
function forgetLocalClassReceipts(entries, replaced) {
    const targets = new Set(replaced);
    for (const id of targets) {
        const key = PREFIX + 'export_started_' + id;
        if (readClassStorage(key) !== null) entries[key] = null;
    }
    for (const [key,value] of Object.entries(readRestoredData() ?? {})) {
        if (!key.startsWith(regularVersionKey('')) || !value) continue;
        const old = readRegularVersions(value);
        const remaining = old.filter(([,target]) => !targets.has(target));
        if (remaining.length !== old.length) entries[key] = remaining.length ? JSON.stringify(remaining) : null;
    }
}
function recoveryIdentityMatches(row, target, reserved) {
    if (row.id === target.id) return row.name === target.name;
    if (reserved.has(target.id) || !target.id.startsWith(row.id)) return false;
    const tail = target.id.slice(row.id.length);
    return (/^_legacy(?:[2-9]|[1-9]\d+)?$/.test(tail) && target.name === row.name+'（旧版）') ||
        (/^_copy\d+$/.test(tail) && target.name === row.name+'（コピー）');
}
// Same name, bytes, or suffix alone is not an identity. Existing duplicates
// are never deleted; ambiguity keeps the old source available for manual review.
function findRegularCopy(row, classes, reserved, read = readClassStorage) {
    return classes.find(c => recoveryIdentityMatches(row,c,reserved) && read(PREFIX+'data_'+c.id) === row.data);
}
function getRegularRecoveryCandidates(system) {
    const rows = regularSourceRows();
    if (!rows.length) return [];
    system ??= readRegularRecoveryTarget();
    const reserved = new Set(rows.map(r=>r.id)), live = new Set(system.classes.map(c=>c.id));
    return rows.filter(row => {
        const version = regularVersion(row);
        if (version && readRegularVersions(readClassStorage(regularVersionKey(row.id)))
            .some(([v,id])=>v===version && live.has(id))) return false;
        return !findRegularCopy(row,system.classes,reserved);
    });
}
function recoverRegularClasses(selectedIds) {
    if (SAMPLE_MODE) return 0;
    const system = readRegularRecoveryTarget();
    const recovered = new Set(JSON.parse(readClassStorage(regularRecoveryKey) ?? '[]'));
    const reserved = new Set(regularSourceRows().map(c => c.id));
    const candidates = getRegularRecoveryCandidates(system).filter(entry => selectedIds.includes(entry.id));
    if (!candidates.length) return 0;
    const entries = Object.create(null);
    for (const { id, name, data } of candidates) {
        let error;
        try { error = data === null ? null : validateTrialClassData(JSON.parse(data)); }
        catch { error = '保存データを解析できません。'; }
        if (error) throw new Error(`「${name}」を引き継げません。 ${error}`);
        const hasId = key => system.classes.some(entry => entry.id === key) ||
            readClassStorage(PREFIX + 'data_' + key) !== null;
        const collision = hasId(id);
        let targetId = id;
        if (collision) {
            targetId = id + '_legacy';
            let suffix = 2;
            while (hasId(targetId) || reserved.has(targetId)) targetId = id + '_legacy' + suffix++;
        }
        system.classes.push({ id: targetId, name: collision ? name + '（旧版）' : name });
        if (data !== null) entries[PREFIX + 'data_' + targetId] = data;
        rememberRegularVersion(entries,{id,name,data},targetId);
        recovered.add(id);
    }
    entries[PREFIX + 'system'] = JSON.stringify(system);
    entries[regularRecoveryKey] = JSON.stringify([...recovered]);
    writeClassStorageBatch(entries);
    return candidates.length;
}

function syncLegacyDataTools() {
    const group = document.getElementById('legacy-data-tools');
    if (!group) return;
    group.hidden = !group.querySelector('button:not([hidden])');
    if (group.hidden) group.open = false;
}
function updateRegularRecoveryButton() {
    const button = document.getElementById('btn-recover-regular-data');
    if (!button || SAMPLE_MODE) return;
    try { button.hidden = getRegularRecoveryCandidates().length === 0; }
    catch (error) {
        // 一覧の読み込みに失敗した場合は操作時に詳細を表示する。
        console.error('旧版データの確認エラー', error);
        button.hidden = false;
    }
    syncLegacyDataTools();
}

async function offerRegularRecoveryOnStartup() {
    if (SAMPLE_MODE) return;
    try {
        if (appStorage.getItem(regularRecoveryNoticeKey) !== null) return;
        const candidates = getRegularRecoveryCandidates();
        if (!candidates.length) return;
        // An old release did not record source versions. If its remapped copy
        // exists but has changed, never claim the source is missing. Leave
        // manual recovery available under Data for the teacher to decide.
        const current = readRegularRecoveryTarget().classes;
        const reserved = new Set(regularSourceRows().map(r=>r.id));
        if (candidates.every(row => current.some(c => c.id !== row.id && recoveryIdentityMatches(row,c,reserved)))) return;
    } catch (error) {
        console.warn('旧通常版の引き継ぎ案内を確認できませんでした。', error);
        return;
    }

    const proceed = await showAppDialog(
        '旧版のクラスを引き継ぎますか？ あとでも「データ」から選べます。',
        { confirm: true, confirmLabel: '引き継ぐクラスを選ぶ', cancelLabel: 'あとで' }
    );
    try { appStorage.setItem(regularRecoveryNoticeKey, '1'); }
    catch (error) { console.warn('引き継ぎ案内の表示済み状態を保存できませんでした。', error); }
    if (proceed) await openRegularRecovery();
}

async function openRegularRecovery() {
    if (SAMPLE_MODE) return;
    try {
        await prepareRegularVersions();
        const candidates = getRegularRecoveryCandidates();
        if (!candidates.length) {
            updateRegularRecoveryButton();
            await appAlert('このブラウザに、追加できる旧通常版のクラスはありません。');
            return;
        }
        pendingRegularRecovery = true;
        pendingImportBackupData = { [PREFIX + 'system']: JSON.stringify({
            classes: candidates.map(({ id, name }) => ({ id, name }))
        }) };
        await openImportBackupModal();
    } catch (error) {
        console.error('旧版データの読み込みエラー', error);
        await appAlert('旧通常版の保存データを読み込めませんでした。元のデータは保持されています。');
    }
}

async function confirmRegularRecovery(selectedIds) {
    try {
        await prepareRegularVersions();
        const count = recoverRegularClasses(selectedIds);
        closeImportBackupModal();
        loadAppSystemData();
        updateRegularRecoveryButton();
        await appAlert(count ? `旧通常版の${count}クラスを追加しました。クラス選択から開けます。`
            : '追加できる旧通常版のクラスはありません。');
    } catch (error) {
        console.error('旧版データの引き継ぎエラー', error);
        const message = error.name === 'QuotaExceededError'
            ? 'ブラウザの保存容量が不足しています。'
            : '選んだクラスの保存データを確認してください。';
        await appAlert(`引き継げませんでした。${message}元のデータも現在のクラスも保持されています。`);
    }
}

// Classify the same persisted IDs and data keys that the import will write.
// The initial unsaved UI placeholder is not a class in storage.
function getBackupImportTargets(ids) {
    const raw = readClassStorage(PREFIX + 'system');
    const classes = raw === null ? [] : JSON.parse(raw).classes;
    if (!Array.isArray(classes) || classes.some(c => !c || typeof c.id !== 'string')) {
        throw new Error('現在のクラス一覧を読み込めません。');
    }
    const existing = new Map(classes.map(c => [c.id, c.name || c.id]));
    return new Map(ids.filter(id => existing.has(id) || readClassStorage(PREFIX + 'data_' + id) !== null)
        .map(id => [id, existing.get(id) || id]));
}

async function openImportBackupModal() {
    if (!pendingImportBackupData || typeof pendingImportBackupData !== 'object') {
        await appAlert('読み込みデータがありません。');
        return;
    }
    const classes = getClassesFromBackupFile(pendingImportBackupData);
    if (classes.length === 0) {
        await appAlert('バックアップにクラス情報が見つかりません。');
        pendingImportBackupData = null;
        return;
    }
    const container = document.getElementById('import-class-checkboxes');
    if (!container) return;
    let targets;
    try { targets = pendingRegularRecovery ? new Map() : getBackupImportTargets(classes.map(c => c.id)); }
    catch { await appAlert('保存したクラス一覧を読み込めません。元のデータは変更していません。'); return; }
    container.innerHTML = '';
    classes.forEach(c => {
        const label = document.createElement('label');
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = true;
        cb.value = c.id;
        cb.className = 'import-class-cb';
        const name = document.createElement('span');
        name.className = 'import-class-name';
        name.textContent = c.name || c.id;
        const badge = document.createElement('span');
        badge.className = 'import-merge-badge' + (targets.has(c.id) ? ' is-overwrite' : '');
        badge.textContent = targets.has(c.id) ? '上書き' : '追加';
        label.append(cb, name, badge);
        container.appendChild(label);
    });
    const title = document.getElementById('import-backup-title');
    const note = document.getElementById('import-backup-note');
    const confirmButton = document.getElementById('import-backup-confirm');
    if (title) title.textContent = pendingRegularRecovery ? '引き継ぐ旧通常版のクラスを選択' : '読み込むクラスを選択';
    if (note) {
        note.textContent = repairableBackupRows.get(pendingImportBackupData)?.size
            ? '番号の空欄・重複はそのまま読み込みます。次の配置前に名簿で確認してください。' : '';
        note.hidden = !note.textContent;
    }
    if (confirmButton) confirmButton.textContent = pendingRegularRecovery ? '引き継ぐ' : '読み込む';
    const modal = document.getElementById('import-backup-modal');
    if (!modal.open) modal.showModal();
    modal.oncancel = event => { event.preventDefault(); closeImportBackupModal(); };
}

function closeImportBackupModal() {
    const el = document.getElementById('import-backup-modal');
    if (el) el.close();
    pendingImportBackupData = null;
    pendingRegularRecovery = false;
}

function toggleImportClasses(checked) {
    document.querySelectorAll('.import-class-cb').forEach(cb => { cb.checked = checked; });
}

/**
 * 選択したクラスの data_* を取り込み、system のクラス一覧をマージ（同名はファイル側の名前で更新）
 */
function mergeImportedBackupIntoLocalStorage(fileObj, selectedIds) {
    const sysKey = `${PREFIX}system`;
    let fileSystem = null;
    if (fileObj[sysKey]) {
        try { fileSystem = JSON.parse(fileObj[sysKey]); } catch (e) {}
    }

    const rawSystem = readClassStorage(sysKey);
    const localSys = rawSystem === null ? { classes: [], currentClassId: '' } : JSON.parse(rawSystem);
    if (!localSys || !Array.isArray(localSys.classes) || localSys.classes.some(c => !c || typeof c.id !== 'string')) {
        throw new Error('現在のクラス一覧を読み込めません。');
    }

    selectedIds.forEach(id => {
        let name = id;
        if (fileSystem && Array.isArray(fileSystem.classes)) {
            const fc = fileSystem.classes.find(c => c.id === id);
            if (fc && fc.name != null && String(fc.name).trim()) name = String(fc.name).trim();
        }
        const idx = localSys.classes.findIndex(c => c.id === id);
        if (idx >= 0) localSys.classes[idx] = { id, name };
        else localSys.classes.push({ id, name });
    });

    if (SAMPLE_MODE && !selectedIds.includes(localSys.currentClassId)) {
        localSys.currentClassId = selectedIds[0];
    } else if (!localSys.classes.some(c => c.id === localSys.currentClassId)) {
        localSys.currentClassId = localSys.classes.length ? localSys.classes[0].id : '';
    }
    const entries = Object.fromEntries(selectedIds.map(id => {
        const key = PREFIX + 'data_' + id;
        return [key, fileObj[key]];
    }));
    // Imported metadata is not proof of a download from this browser. An
    // overwrite can also change what the same class ID refers to.
    forgetLocalClassReceipts(entries,selectedIds);
    writeClassStorageBatch({ ...entries, [sysKey]: JSON.stringify(localSys) });
}

async function confirmImportBackup() {
    const selectedIds = Array.from(document.querySelectorAll('.import-class-cb:checked')).map(cb => cb.value).filter(Boolean);
    if (selectedIds.length === 0) {
        await appAlert('1つ以上クラスを選択してください。');
        return;
    }
    if (!pendingImportBackupData) {
        await appAlert('読み込みデータがありません。');
        return;
    }
    if (pendingRegularRecovery) return confirmRegularRecovery(selectedIds);
    const importError = validateImportedTrialBackup(pendingImportBackupData, selectedIds);
    if (importError) { await appAlert(`読み込めません。${importError}\n現在のデータは変更していません。`);return; }
    try { mergeImportedBackupIntoLocalStorage(pendingImportBackupData, selectedIds); }
    catch (error) {
        console.error('バックアップ読込エラー', error);
        await appAlert('復元を保存できませんでした。元のデータは変更していません。');
        return;
    }
    pendingImportBackupData = null;
    closeImportBackupModal();
    const fileInput = document.getElementById('import-file');
    if (fileInput) fileInput.value = '';
    if (SAMPLE_MODE) {
        loadAppSystemData();
        loadCurrentClassData();
        await appAlert('サンプルに復元しました。ページを再読み込みすると初期状態に戻ります。');
        return;
    }
    await appAlert('復元完了しました。ページを再読み込みします。');
    location.reload();
}

/** バックアップ読込ボタン：即ファイル選択ダイアログを開く */
function triggerBackupImportPicker() {
    const input = document.getElementById('import-file');
    if (input) input.click();
}

function onImportBackupFileChange(e) {
    const input = e.target;
    const selectedFile = input.files && input.files[0];
    if (!selectedFile) return;
    const reader = new FileReader();
    reader.onload = async (ev) => {
        try {
            const raw = JSON.parse(ev.target.result);
            const converted = {};
            for (const k of Object.keys(raw)) {
                const key = normalizeBackupStorageKey(k);
                if (!key) continue;
                if (Object.hasOwn(converted, key) && converted[key] !== raw[k]) {
                    throw new Error('複数の保存形式の同じクラスが混在しています。');
                }
                converted[key] = raw[k];
            }
            const oldKeys = Object.keys(raw).filter(k => normalizeBackupStorageKey(k));
            const older = oldKeys.length > 0 && oldKeys.every(k => /^(?:SekigaeKun_v[1-6]_|SekigaeApp_v4_|SekiGaeTrial_v1_)/.test(k));
            const tagged = Array.isArray(raw[LEGACY_ROSTER_FILE_KEY]) ? raw[LEGACY_ROSTER_FILE_KEY] : [];
            const drafts = new Set();
            for (const [key, value] of Object.entries(converted)) {
                if (!key.startsWith(PREFIX + 'data_') || typeof value !== 'string') continue;
                const id = key.slice((PREFIX + 'data_').length);
                const c = JSON.parse(value);
                if (!validateTrialClassData(c, true) || validateTrialClassData(c, false)) continue;
                // A v7 export may also contain a carried-over, unfinished roster from an
                // older installation. In an unseated draft there is no ambiguous placement.
                const boards = [c, ...(c.histories || []), ...(c.shuffleCandidates || [])];
                const unseated = boards.every(entry => !entry.assignment || entry.assignment.every(seat => seat === null));
                // Last official v7 could auto-upgrade and then export case-sensitive v6 IDs
                // without provenance. Preserve those genuinely distinct seats; this must not
                // bless an arbitrary repeated literal ID on a present-day board.
                const literalIdsUnique = list => {
                    const ids = list.filter(Boolean).map(person => person.id?.trim());
                    return !ids.some(id => !id) && new Set(ids).size === ids.length;
                };
                const distinctOldIds = literalIdsUnique(c.students || []) &&
                    boards.every(entry => !entry.assignment || literalIdsUnique(entry.assignment));
                if (older || tagged.includes(id) || unseated || distinctOldIds) drafts.add(id);
            }
            if (drafts.size) repairableBackupRows.set(converted, drafts);
            // v6 and earlier exported a class name but omitted its data until first save.
            // Only treat an omission in that known format as an empty class; never use it
            // to erase an existing class with the same ID. Modern incomplete files still fail.
            const systemKeys = Object.keys(raw).filter(k => normalizeBackupStorageKey(k) === PREFIX + 'system');
            if (systemKeys.length === 1 && /^(?:SekigaeKun_v[1-6]|SekigaeApp_v4)_system$/.test(systemKeys[0])) {
                const sys = JSON.parse(converted[PREFIX + 'system']);
                if (!Array.isArray(sys?.classes) || sys.classes.some(c => !c || typeof c.name !== 'string') ||
                    new Set(sys.classes.map(c => c.id)).size !== sys.classes.length) throw new Error('クラス一覧の形式');
                const reserved = new Set([...appData.classes.map(c => c.id), ...sys.classes.map(c => c.id)]);
                for (const c of sys.classes) {
                    if (!c || typeof c.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(c.id)) throw new Error('クラス番号の形式');
                    if (Object.hasOwn(converted, PREFIX + 'data_' + c.id)) continue;
                    if (appData.classes.some(existing => existing.id === c.id) && (readClassStorage(PREFIX + 'system') !== null ||
                        readClassStorage(PREFIX + 'data_' + c.id) !== null)) {
                        let n = 1, id;
                        do { id = c.id + '_empty' + n++; } while (reserved.has(id) || Object.hasOwn(converted, PREFIX + 'data_' + id));
                        reserved.add(id);
                        if (sys.currentClassId === c.id) sys.currentClassId = id;
                        c.id = id; c.name += '（旧版・空）';
                    }
                    converted[PREFIX + 'data_' + c.id] = JSON.stringify({students: []});
                }
                converted[PREFIX + 'system'] = JSON.stringify(sys);
            }
            pendingImportBackupData = converted;
            openImportBackupModal();
        } catch (err) {
            await appAlert('読み込み失敗');
            pendingImportBackupData = null;
        }
        input.value = '';
    };
    reader.onerror = async () => {
        await appAlert('読み込み失敗');
        pendingImportBackupData = null;
        input.value = '';
    };
    reader.readAsText(selectedFile);
}

/** 通知は利用者入力をHTMLとして解釈しない。操作が必要な場合もDOM要素で追加する。 */
function showAlert(msg, type='error', action = null) {
    syncShuffleCandidateControls();
    const b = document.getElementById('alert-box');
    if (!b) return;
    b.replaceChildren();
    const message = document.createElement('span');
    message.textContent = String(msg ?? '');
    b.appendChild(message);
    if (action && typeof action.onClick === 'function') {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-outline alert-action-button';
        button.textContent = action.label || '実行';
        button.addEventListener('click', action.onClick);
        b.appendChild(document.createElement('br'));
        b.appendChild(button);
    }
    b.style.display = 'block';
    b.className = `alert-${type}`;
}
function hideAlert() { document.getElementById('alert-box').style.display = 'none'; }

// --- クラスごとの座席寸法 ---
function getGridDimensions() { return {cols: NUM_COLS, rows: NUM_ROWS}; }
function validGridDimensions(cols, rows) {
    return Number.isInteger(cols) && cols >= GRID_MIN_COLS && cols <= GRID_COLUMNS.length
        && Number.isInteger(rows) && rows >= GRID_MIN_ROWS && rows <= GRID_MAX_ROWS;
}
function getHistoryDimensions(entry) {
    return validGridDimensions(entry?.cols, entry?.rows) ? {cols:entry.cols, rows:entry.rows} : {cols:6, rows:7};
}
function sameGridDimensions(entry) {
    const d = getHistoryDimensions(entry);
    return d.cols === NUM_COLS && d.rows === NUM_ROWS;
}
function setGridDimensions(cols, rows) {
    if (!validGridDimensions(cols, rows)) throw new Error('INVALID_GRID_DIMENSIONS');
    NUM_COLS = cols; NUM_ROWS = rows; TOTAL_SEATS = cols * rows;
    COLS_LABELS = GRID_COLUMNS.slice(0, cols).split('');
    const style = document.documentElement?.style;
    if (style) { style.setProperty('--grid-cols', cols); style.setProperty('--grid-rows', rows); }
}
function isPairInGrid(i, j, cols) {
    return i !== j && Math.floor(i / cols) === Math.floor(j / cols) && Math.floor((i % cols) / 2) === Math.floor((j % cols) / 2);
}
function getDeskPairLabels() {
    const labels = [];
    for (let col = 0; col + 1 < NUM_COLS; col += 2) labels.push(COLS_LABELS[col] + '-' + COLS_LABELS[col + 1]);
    return labels;
}
function getPairSeatIndex(index) {
    const col = index % NUM_COLS;
    if (col % 2 === 0) return col + 1 < NUM_COLS ? index + 1 : -1;
    return index - 1;
}
function planSeatResize(cols, rows) {
    if (!validGridDimensions(cols, rows)) return {ok:false, message:`${GRID_RANGE}で設定してください。`};
    const assignment = Array(cols * rows).fill(null), nextInactive = new Set();
    let clearPlacement = false;
    const committedInactive = previewInactiveSeatsBackup || inactiveSeats;
    for (let i = 0; i < TOTAL_SEATS; i++) {
        const r = Math.floor(i / NUM_COLS), c = i % NUM_COLS;
        if (c >= cols || r >= rows) { if (seatAssignment[i] || previewAssignment?.[i]) clearPlacement = true; continue; }
        const j = r * cols + c;
        assignment[j] = seatAssignment[i] || null;
        if (committedInactive.has(i)) nextInactive.add(j);
    }
    if (currentStudents.length > cols * rows - nextInactive.size) return {ok:false, message:`生徒${currentStudents.length}名に対して有効座席が${cols * rows - nextInactive.size}席です。${REDESIGN_GRID ? '座席数か「使わない席」を見直してください。' : '人数が収まる座席数・空席設定にしてください。'}`};
    const sources = [...currentStudents.map(s=>({label:s.name || s.id,text:s.flags || ''})),{label:'全体ルール',text:document.getElementById('overall-rules').value || ''}];
    // 新画面では個人の @(...) に加え、全体の @番号の先頭(...) も縮小前に確認する。
    const pattern = REDESIGN_GRID ? /@[a-z0-9]*\(([^)]+)\)/g : /@\(([^)]+)\)/g;
    for (const source of sources) {
        for (const match of normalizeStr(source.text).matchAll(pattern)) {
            for (const token of match[1].split(',').map(t=>t.trim())) {
                const seat = /^([a-z])([1-9]|10)$/.exec(token);
                const col = seat || token.length === 1 ? GRID_COLUMNS.indexOf(token[0]) : -1;
                const row = /^(?:[1-9]|10)$/.test(token) ? Number(token)-1 : seat && col >= 0 ? Number(seat[2])-1 : -1;
                if (col >= cols || row >= rows) return {ok:false,message:`${source.label}の指定 ${match[0]} が変更後の範囲外です。先に指定を修正してください。`};
            }
        }
    }
    if (clearPlacement) assignment.fill(null);
    return {ok:true, assignment, inactiveSeats:nextInactive, clearPlacement};
}
function updateSeatSizeButton() {
    const edit = document.getElementById('btn-edit-inactive');
    if (edit) edit.disabled = isCalculating || exceptionMode;
    const button = document.getElementById('btn-seat-size');
    if (button) { button.textContent = `座席数 ${NUM_COLS}×${NUM_ROWS}`; button.disabled = isCalculating || exceptionMode; }
}
function updateSeatSizeSummary() {
    const cols = Number(document.getElementById('seat-size-cols').value), rows = Number(document.getElementById('seat-size-rows').value);
    const plan = planSeatResize(cols, rows);
    const active = plan.ok ? cols * rows - plan.inactiveSeats.size : null;
    document.getElementById('seat-size-summary').textContent = `全${cols * rows}枠${active === null ? '' : `／有効${active}席`}・名簿${currentStudents.length}名`;
    const error = document.getElementById('seat-size-error');error.hidden = plan.ok;error.textContent = plan.message || '';
    document.getElementById('seat-size-apply').disabled = !plan.ok;
}
let seatSizeRestoreTarget = null, seatResizePending = false;
function openSeatSizeModal() {
    if (isCalculating || exceptionMode) return;
    for (const [id,min,max,value] of [['seat-size-cols',GRID_MIN_COLS,GRID_COLUMNS.length,NUM_COLS],
        ['seat-size-rows',GRID_MIN_ROWS,GRID_MAX_ROWS,NUM_ROWS]]) {
        const select = document.getElementById(id);select.replaceChildren();
        for (let i=min;i<=max;i++) { const option=document.createElement('option');option.value=i;option.textContent=i;select.appendChild(option); }
        select.value=value;
    }
    seatSizeRestoreTarget = document.activeElement;
    updateSeatSizeSummary();document.getElementById('seat-size-dialog').showModal();
}
function closeSeatSizeModal() {
    document.getElementById('seat-size-dialog').close();
    if (seatSizeRestoreTarget?.isConnected) seatSizeRestoreTarget.focus();
}
async function applySeatResize() {
    if (seatResizePending || isCalculating || exceptionMode) return false;
    const cols = Number(document.getElementById('seat-size-cols').value), rows = Number(document.getElementById('seat-size-rows').value);
    if (cols === NUM_COLS && rows === NUM_ROWS) { closeSeatSizeModal();return true; }
    const plan = planSeatResize(cols, rows);
    if (!plan.ok) { updateSeatSizeSummary();return false; }
    seatResizePending = true;
    try {
        const messages = [];
        if (plan.clearPlacement) messages.push('配置済みの席が変更後の範囲外になります。現在の配置をクリアして変更します。名簿・確定履歴は残ります。');
        if (previewAssignment) messages.push('未確定の配置は破棄されます。');
        if (messages.length && !(await appConfirm(messages.join('\n'),plan.clearPlacement ? '配置をクリアして変更' : '破棄して変更'))) return false;
        const gaps = normalizePrintSeatGaps(printSeatGaps, cols, rows);
        if (!saveCurrentClassData({ cols, rows, assignment: plan.assignment,
            inactiveSeats: [...plan.inactiveSeats], shuffleCandidates: [], printSeatGaps: gaps, numberOrder: undefined })) {
            const error = document.getElementById('seat-size-error');
            error.textContent = '保存できませんでした。ブラウザの設定や空き容量を確認してください。';
            error.hidden = false;
            return false;
        }
        clearManualMoveSelection({render:false,hideMessage:false});invalidateManualSwapEvalCache();
        previewAssignment=null;previewInactiveSeatsBackup=null;clearPendingHistoryShuffleMeta();pendingHistoryMemoOnCommit=null;
        clearManualSwapUndoStack();currentExceptions.clear();shuffleCandidates=[];lastShuffleLog=null;
        setGridDimensions(cols,rows);seatAssignment=plan.assignment;inactiveSeats=plan.inactiveSeats;committedNumberOrder=false;
        printSeatGaps=gaps;initGrid();setActionButtons(false,false);updateCounters();updateSeatSizeButton();
        updateHistorySelect();
        const historySelect=document.getElementById('history-select');historySelect.value='';historySelect.dataset.appliedValue='';
        syncHistoryMemoInput();updateDeskTitleDisplay();updateHistorySelectTitle();renderAssignments();closeSeatSizeModal();
        showAlert(`座席数を横${cols}列×縦${rows}行に変更しました。`,'success');return true;
    } finally {seatResizePending=false;}
}

// --- 中央メッセージ。確認の返答までは後続処理を進めない。 ---
let appDialogPending = null;
function showAppDialog(message, {confirm=false, confirmLabel='OK', cancelLabel='キャンセル'} = {}) {
    if (appDialogPending) return Promise.resolve(false);
    const dialog=document.getElementById('app-dialog'), previous=document.activeElement;
    const ok=document.getElementById('app-dialog-ok'), cancel=document.getElementById('app-dialog-cancel');
    document.getElementById('app-dialog-title').textContent=confirm ? '確認' : 'お知らせ';
    document.getElementById('app-dialog-message').textContent=message;
    ok.textContent=confirmLabel;cancel.textContent=cancelLabel;cancel.hidden=!confirm;
    return new Promise(resolve=>{
        const finish=result=>{
            if (!appDialogPending) return;
            appDialogPending=null;dialog.close();ok.onclick=null;cancel.onclick=null;
            if (previous?.isConnected) previous.focus();resolve(result);
        };
        appDialogPending={finish,confirm};ok.onclick=()=>finish(true);cancel.onclick=()=>finish(false);
        dialog.showModal();(confirm ? cancel : ok).focus();
    });
}
function appConfirm(message, confirmLabel='実行する') { return showAppDialog(message,{confirm:true,confirmLabel}); }
function appAlert(message) { return showAppDialog(message); }
document.addEventListener('keydown',event=>{
    const appDialog=document.getElementById('app-dialog'), sizeDialog=document.getElementById('seat-size-dialog');
    if (!appDialog?.open && !sizeDialog?.open) return;
    if (event.key === 'Tab') {
        const top=appDialog.open ? appDialog : sizeDialog;
        const controls=[...top.querySelectorAll('button:not([disabled]):not([hidden]),select:not([disabled]),input:not([disabled]),a[href]')].filter(el=>el.getClientRects().length);
        const first=controls[0],last=controls[controls.length-1];
        if (first && (!top.contains(document.activeElement) || (event.shiftKey ? document.activeElement===first : document.activeElement===last))) {
            event.preventDefault();event.stopImmediatePropagation();(event.shiftKey ? last : first).focus();
        }
    }
    if (event.key === 'Escape' || event.key === 'Esc') {
        event.preventDefault();event.stopImmediatePropagation();
        if (appDialogPending) appDialogPending.finish(!appDialogPending.confirm);
        else closeSeatSizeModal();
    }
},true);

/** 読込責任を持つ箇所で、選択した全クラスを保存前に検証する。 */
function validTrialStudentList(students, allowEmptySeats, strictIds = true) {
    if (!Array.isArray(students)) return false;
    const ids = new Set();
    for (const student of students) {
        if (student === null && allowEmptySeats) continue;
        if (!student || typeof student !== 'object' || Array.isArray(student)) return false;
        if (['id', 'name', 'kana', 'gender', 'attr1', 'attr2', 'flags'].some(key =>
            student[key] != null && typeof student[key] !== 'string')) return false;
        const id = student.id?.trim().toLowerCase();
        if (strictIds && (!id || ids.has(id))) return false;
        ids.add(id);
    }
    return true;
}

function validateTrialClassData(data, strictIds = false) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return 'クラスデータの形式が不正です。';
    if (data.students !== undefined && !validTrialStudentList(data.students, false, strictIds)) return '名簿の形式または番号が不正です。';
    if ((data.histories !== undefined && !Array.isArray(data.histories)) ||
        (data.shuffleCandidates !== undefined && !Array.isArray(data.shuffleCandidates))) return '履歴または候補の形式が不正です。';
    const snapshots = [data, ...(Array.isArray(data.histories) ? data.histories : []), ...(Array.isArray(data.shuffleCandidates) ? data.shuffleCandidates : [])];
    for (const entry of snapshots) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
            ['memo', 'date'].some(key => entry[key] != null && typeof entry[key] !== 'string')) return '履歴の形式が不正です。';
        if ((entry.cols !== undefined || entry.rows !== undefined) && !validGridDimensions(entry.cols,entry.rows)) return `座席数は${GRID_RANGE}である必要があります。`;
        const {cols,rows}=getHistoryDimensions(entry), total=cols*rows;
        if (entry.assignment !== undefined && (!Array.isArray(entry.assignment) || entry.assignment.length !== total)) return '座席数と配置データの長さが一致しません。';
        if (entry.assignment !== undefined && !validTrialStudentList(entry.assignment, true, strictIds)) return '配置の生徒データまたは番号が不正です。';
        if (entry.inactiveSeats !== undefined && (!Array.isArray(entry.inactiveSeats) || entry.inactiveSeats.some(i=>!Number.isInteger(i)||i<0||i>=total))) return REDESIGN_GRID ? '使わない席のデータが座席の範囲外です。' : '空席データが座席の範囲外です。';
    }
    return null;
}
function validateImportedTrialBackup(fileObj, selectedIds) {
    const system = fileObj[PREFIX + 'system'];
    if (system !== undefined) {
        try {
            const data = JSON.parse(system);
            const classes = data?.classes;
            if (!Array.isArray(classes) || classes.some(entry => !entry || typeof entry.id !== 'string' ||
                !entry.id || typeof entry.name !== 'string') || new Set(classes.map(entry => entry.id)).size !== classes.length) {
                return 'クラス一覧の形式が不正です。';
            }
        } catch { return 'クラス一覧を解析できません。'; }
    }
    for (const id of selectedIds) {
        if (!/^[A-Za-z0-9_-]+$/.test(id)) return 'クラス番号の形式が不正です。';
        const raw=fileObj[`${PREFIX}data_${id}`];
        if (typeof raw !== 'string') return '選択したクラスのデータがありません。';
        try {const error=validateTrialClassData(JSON.parse(raw), !repairableBackupRows.get(fileObj)?.has(id));if(error)return error;} catch {return 'クラスデータを解析できません。';}
    }
    return null;
}

function historyMatchesCurrentBoard(history) {
    if (!sameGridDimensions(history) || !Array.isArray(history.assignment) || history.assignment.length !== TOTAL_SEATS) return false;
    if (history.assignment.some((s,i)=>(s?.id || '') !== (seatAssignment[i]?.id || ''))) return false;
    const saved = new Set(history.inactiveSeats || []);
    const current = previewInactiveSeatsBackup || inactiveSeats;
    return saved.size === current.size && [...saved].every(i=>current.has(i));
}

// Filter only the seat-tracking display, never the stored history or fairness input.
function isSeatTrackHistoryEntry(entry) {
    if (!entry || !Array.isArray(entry.assignment) || entry.assignment.length !== TOTAL_SEATS) return false;
    // The old format omitted both dimensions; its fixed layout was 6 cols × 7 rows.
    // Do not guess a legacy layout when either dimension is explicitly malformed.
    const legacy = entry.cols === undefined && entry.rows === undefined;
    return (legacy || validGridDimensions(entry.cols, entry.rows)) && sameGridDimensions(entry);
}
function getPairTrackHistoryList() {
    const latest = histories[0];
    // Only the newest confirmed snapshot may duplicate "今回". Check before filtering:
    // a restored older board must not lose its history just because the newest is another shape.
    const skipLatest = !previewAssignment && isSeatTrackHistoryEntry(latest)
        && (latest.inactiveSeats == null || Array.isArray(latest.inactiveSeats))
        && historyMatchesCurrentBoard(latest);
    return histories.slice(skipLatest ? 1 : 0).filter(isSeatTrackHistoryEntry);
}

// 実際の書体・行間による一行の文字領域を、親行の領域と比較する。
function fitMainSeatText(text, row) {
    const cs=getComputedStyle(text), rs=getComputedStyle(row), box=row.getBoundingClientRect();
    const width=box.width-(parseFloat(rs.paddingLeft)||0)-(parseFloat(rs.paddingRight)||0)-1;
    const height=box.height-(parseFloat(rs.paddingTop)||0)-(parseFloat(rs.paddingBottom)||0)-1;
    const probe=text.cloneNode(true);
    Object.assign(probe.style,{position:'fixed',left:'-10000px',top:'0',display:'inline-block',width:'max-content',maxWidth:'none',height:'auto',margin:'0',padding:'0',border:'0',visibility:'hidden',whiteSpace:'nowrap',overflow:'visible',fontFamily:cs.fontFamily,fontWeight:cs.fontWeight,fontStyle:cs.fontStyle,letterSpacing:cs.letterSpacing,wordSpacing:cs.wordSpacing,lineHeight:'1.15',transform:'none'});
    document.body.appendChild(probe);
    const range=document.createRange();range.selectNodeContents(probe);
    let low=0, high=Math.max(1,height);
    for(let i=0;i<16;i++) {
        const mid=(low+high)/2;probe.style.fontSize=mid+'px';
        const line=probe.getBoundingClientRect(), glyph=range.getBoundingClientRect();
        if(Math.max(line.width,glyph.width)<=width && Math.max(line.height,glyph.height)<=height)low=mid;
        else high=mid;
    }
    text.style.fontSize=Math.max(.25,Math.floor(low*4)/4)+'px';
    probe.remove();
}
