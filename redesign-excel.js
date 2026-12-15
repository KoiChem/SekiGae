/* B案だけ：外側の空列と、座席表内で行ごとに異なる先頭の空席を区別する。 */
(() => {
    'use strict';
    const original = parseExcelSeatTsv;
    parseExcelSeatTsv = function (text) {
        const parsed = original(text);
        // Excelからの長方形TSVだけを補正。自由入力等は通常版の解釈を保つ。
        if (parsed.rows < 2 || parsed.rows > NUM_ROWS || parsed.cols > NUM_COLS ||
                !text.includes('\t') || text.includes('"')) return parsed;

        const lines = text.split(/\r?\n/);
        const first = lines.findIndex(line => line.trim());
        const table = lines.slice(first, first + parsed.rows).map(line => line.split('\t'));
        if (table.some(row => row.length !== table[0].length)) return parsed;

        // 通常版の行ごとの左詰めを、全行に共通する余白だけ除いた位置まで戻す。
        const start = table.map(row => row.findIndex(cell => cell.trim()));
        const left = Math.min(...start.filter(col => col >= 0));
        if (!start.some(col => col > left)) return parsed;
        const grid = parsed.grid.map((row, i) => {
            const offset = Math.max(0, start[i] - left);
            return Array(offset).fill('').concat(row);
        });
        return {rows: parsed.rows, cols: Math.max(...grid.map(row => row.length)), grid};
    };
})();
