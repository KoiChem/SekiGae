/* Redesign only. A secondary preference, not a constraint and not part of the
   solver's certified objective. This code never writes history or edits its input. */
'use strict';

const REDESIGN_EDGE_SWAP_LIMIT = 24;
const REDESIGN_EDGE_TIME_MS = 12;

// The historical row nearest the teacher is row zero in both views. Empty
// but enabled desks still define a row; missing corners do not move it forward.
function redesignEdgeBands(cols, rows, inactive) {
    const bands = new Uint8Array(cols * rows);
    let first = rows, last = -1;
    for (let i = 0; i < bands.length; i++) if (!inactive.has(i)) {
        const r = Math.floor(i / cols);
        first = Math.min(first, r); last = Math.max(last, r);
    }
    if (last <= first) return bands;
    for (let i = 0; i < bands.length; i++) if (!inactive.has(i)) {
        const r = Math.floor(i / cols);
        bands[i] = r === first ? 1 : r === last ? 2 : 0;
    }
    return bands;
}

// Signed surplus: times at an edge minus the sum of that round's occupied-edge
// share over rounds this student actually attended. Not an estimate of old
// hard-rule probabilities. Archived assignments retain their physical grid.
// Saving a new layout retains only nineteen previous entries.
function redesignEdgeExposure(history, hasTime = () => true) {
    const exposure = new Map();
    for (const h of history.slice(0, 19)) {
        if (!hasTime()) return null;
        if (!Array.isArray(h?.assignment)) continue;
        const {cols, rows} = getHistoryDimensions(h);
        if (h.assignment.length !== cols * rows) continue;
        const inactive = getInactiveSetForHistoryEntry(h);
        const bands = redesignEdgeBands(cols, rows, inactive);
        if (!bands.includes(1)) continue;
        const seen = new Map();
        let front = 0, back = 0, ambiguous = false;
        for (let i = 0; i < bands.length; i++) {
            if (inactive.has(i)) continue;
            const id = normalizeRosterId(h.assignment[i]?.id);
            if (!id) continue;
            if (seen.has(id)) { ambiguous = true; break; }
            seen.set(id, bands[i]);
            if (bands[i] === 1) front++;
            if (bands[i] === 2) back++;
        }
        if (ambiguous || seen.size === 0) continue;
        for (const [id, band] of seen) {
            const v = exposure.get(id) || [0, 0];
            v[0] += Number(band === 1) - front / seen.size;
            v[1] += Number(band === 2) - back / seen.size;
            exposure.set(id, v);
        }
    }
    return exposure;
}

// A partial Fisher–Yates on integer indexes. Each cross-band pair has exactly
// one index, so sampling is duplicate-free without building O(students²) swaps.
function redesignPolishEdgeRows({assignment, history, cols, rows, inactive, random,
        hasTime, hardValid, baseline, evaluate}) {
    let attempts = 0;
    const unchanged = () => ({assignment, changed:false, attempts, gainFront:0, gainBack:0});
    if (!history.length || !hasTime()) return unchanged();
    const bands = redesignEdgeBands(cols, rows, inactive);
    if (!bands.includes(1)) return unchanged();
    const seats = [[], [], []];
    for (let i = 0; i < assignment.length; i++) {
        if (assignment[i] && !assignment[i].hasFixed && !inactive.has(i)) seats[bands[i]].push(i);
    }
    const buckets = [[seats[1],seats[0]], [seats[2],seats[0]], [seats[1],seats[2]]];
    const poolSize = buckets.reduce((n,[a,b])=>n+a.length*b.length,0);
    if (!poolSize) return unchanged();
    const exposure = redesignEdgeExposure(history, hasTime);
    if (!exposure?.size) return unchanged();
    const zero = [0,0];
    const surplus = assignment.map(s=>s ? exposure.get(normalizeRosterId(s.id)) || zero : zero);
    const permutation = new Map(), finalists = [];
    let bestOld = baseline;
    const eps = 1e-8;
    for (; attempts < Math.min(REDESIGN_EDGE_SWAP_LIMIT, poolSize); attempts++) {
        if (!hasTime()) return unchanged();
        const left = poolSize - attempts, offset = Math.floor(random() * left);
        let pick = permutation.get(offset) ?? offset;
        permutation.set(offset, permutation.get(left - 1) ?? (left - 1));
        let a, b;
        for (const [ax, bx] of buckets) {
            const count = ax.length * bx.length;
            if (pick < count) { a = ax[Math.floor(pick / bx.length)]; b = bx[pick % bx.length]; break; }
            pick -= count;
        }
        // Half the decrease in sum of squared surpluses on each edge. The new
        // round's expected value is the same for both occupants and cancels.
        const gain = band => ((bands[a] === band) - (bands[b] === band))
            * (surplus[a][band - 1] - surplus[b][band - 1]);
        const front = gain(1), back = gain(2), total = front + back;
        if (front < -eps || back < -eps || total <= eps) continue;
        const candidate = assignment.slice();
        [candidate[a], candidate[b]] = [candidate[b], candidate[a]];
        if (!hardValid(candidate)) continue;
        const old = evaluate(candidate);
        const rank = compareSoftConstraintEvaluations(old, bestOld);
        if (rank > 0) continue;
        if (rank < 0) { finalists.length = 0; bestOld = old; }
        finalists.push({a,b,front,back,total});
    }
    if (!finalists.length || !hasTime()) return unchanged();
    // Keep one exposure unit of slack rather than forcing the absolute best.
    const best = Math.max(...finalists.map(x=>x.total));
    const near = finalists.filter(x => x.total >= best - 1 - eps);
    const chosen = near[Math.floor(random() * near.length)];
    const result = assignment.slice();
    [result[chosen.a],result[chosen.b]] = [result[chosen.b],result[chosen.a]];
    return {assignment:result, changed:true, attempts, gainFront:chosen.front, gainBack:chosen.back};
}
