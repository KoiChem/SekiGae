/* 印刷プレビューで使った配色だけを評価する。紙やプリンターの実測値ではない。 */
(() => {
    'use strict';
    const WHITE = '#FFFFFF';
    const MIN_RATIO = 4.5;

    // sRGB → 線形光 → 相対輝度。入力は getRenderConfig() の正規化済み #RRGGBB。
    function luminance(hex) {
        const linear = i => {
            const s = parseInt(hex.slice(i, i + 2), 16) / 255;
            return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
        };
        return .2126 * linear(1) + .7152 * linear(3) + .0722 * linear(5);
    }
    function ratio(a, b) {
        const l1 = luminance(a), l2 = luminance(b);
        return (Math.max(l1, l2) + .05) / (Math.min(l1, l2) + .05);
    }

    function createAnalyzer() {
        let lastKey, lastReport;
        function analyze(cfg, inactiveSeats, getGenderBorderStyle) {
            const fields = cfg.seatLayoutFields.filter(f => f.print);
            const backgrounds = new Map();
            const masks = new Map();
            // 印刷時に実在する「背景 × 空でない項目」だけ。名簿は保持しない。
            cfg.currentData.forEach((student, seat) => {
                if (!student || inactiveSeats.has(seat)) return;
                const group = cfg.isGbActive && cfg.gbFill ? student.gender : '';
                if (!backgrounds.has(group)) {
                    const bg = getGenderBorderStyle(student, cfg, true)?.backgroundColor || WHITE;
                    backgrounds.set(group, bg.toUpperCase());
                }
                const bg = backgrounds.get(group);
                let mask = masks.get(bg) || 0;
                fields.forEach(({key}, n) => {
                    if (!(mask & (1 << n)) && String(student[key] ?? '').trim()) mask |= 1 << n;
                });
                if (mask) masks.set(bg, mask);
            });

            const visible = [];
            for (const bg of [...masks.keys()].sort()) {
                fields.forEach(({key, colorNum}, n) => {
                    if (masks.get(bg) & (1 << n)) visible.push([key, cfg.colors['c' + colorNum].toUpperCase(), bg]);
                });
            }
            // 配置や配列の参照同一性に依存せず、実際の配色が同じなら再計算しない。
            const signature = JSON.stringify(visible);
            if (signature === lastKey) return lastReport;
            const pairs = new Map();
            const issues = [];
            for (const [key, color, background] of visible) {
                const pair = color + background;
                if (!pairs.has(pair)) pairs.set(pair, ratio(color, background));
                const value = pairs.get(pair);
                if (value < MIN_RATIO) issues.push({key, color, background, ratio: value});
            }
            lastKey = signature;
            return (lastReport = {pairCount: pairs.size, issues});
        }
        return {analyze, reset() { lastKey = lastReport = undefined; }};
    }

    const api = { createAnalyzer };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else globalThis.SekiPrintContrast = api;
})();
