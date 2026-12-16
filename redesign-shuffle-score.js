/* Design variant only: exact numerical scoring, full hard validation, and a proved lower bound. */
'use strict';

const redesignOriginalDetailedScore = analyzeSoftConstraintsWithContext;

function analyzeRedesignSeatDetails(assignment, context) {
    // Preserve all existing dates, labels, exemptions and mask rules. A legacy
    // underscore-joined key is ambiguous, e.g. A + B_C and A_B + C.
    if (context.fairPair <= 0 || !assignment.some(s => typeof s?.id === 'string' && s.id.includes('_'))) {
        return redesignOriginalDetailedScore(assignment, context);
    }
    const legacyKeys = new Set();
    let collision = false;
    for (let i = 0; i < assignment.length && !collision; i++) {
        const pair = getPairSeatIndex(i);
        const first = assignment[i], second = pair > i ? assignment[pair] : null;
        if (!first || !second) continue;
        const key = first.id < second.id ? first.id + '_' + second.id : second.id + '_' + first.id;
        if (legacyKeys.has(key)) collision = true;
        legacyKeys.add(key);
    }
    if (!collision) return redesignOriginalDetailedScore(assignment, context);

    const details = redesignOriginalDetailedScore(assignment, { ...context, fairPair: 0 });
    for (let i = 0; i < assignment.length; i++) {
        const pair = getPairSeatIndex(i);
        const first = assignment[i], second = pair > i ? assignment[pair] : null;
        if (!first || !second) continue;
        for (const past of context.pastPairsMap[first.id]) {
            if (past.partnerId !== second.id || past.depth >= context.fairPair) continue;
            const points = weightedSoftScore(past.depth, context.softPairBase, context.softPairStep);
            if (points <= 0) continue;
            details.scorePair += points;
            details.totalScore += points;
            addStudentPenalty(details, first.id, points / 2, 'pair');
            addStudentPenalty(details, second.id, points / 2, 'pair');
            details.pastPairStrs.push(`該当ペア：[${first.id} ${first.name}] ＆ [${second.id} ${second.name}]（${depthLabel(past.depth)} +${points}点）`);
        }
    }
    return details;
}

// This script is loaded by redesign.html only. Shared app.js remains unchanged.
// Preview, manual moves and confirmation must use the same pair counting as search.
analyzeSoftConstraintsWithContext = analyzeRedesignSeatDetails;

function buildRedesignShuffleScoreContext(students, _isCheckerboard, executionContext) {
    const seats = executionContext.backtrackingContext.activeSeats;
    const seatCount = TOTAL_SEATS;
    const seatSize = seats.length;
    const personCount = students.length;
    const byId = new Map(students.map((student, index) => [student.id, index]));
    const placement = buildPlacementContext(students, document.getElementById('overall-rules').value.trim());
    const allowed = students.map(student => {
        const mask = new Uint8Array(seatCount);
        for (const index of student.allowedSeats) mask[index] = 1;
        return mask;
    });
    const ng = students.map(student => Uint8Array.from(students, other =>
        Number(placement.ngPairsMap[student.id].has(other.id))));
    const hasNg = ng.some(row => row.some(Boolean));
    const earlierNeighbors = placement.adjacentNeighbors.map((neighbors, index) => neighbors.filter(i => i < index));
    const seen = new Uint8Array(personCount);
    const occupant = new Int16Array(seatCount);
    const partnerAt = Array.from({ length: seatCount }, (_, index) => getPairSeatIndex(index));
    const originalHardValidator = executionContext.swapValidators.isAssignmentHardValid;

    function isAssignmentHardValid(assignment) {
        if (!Array.isArray(assignment) || assignment.length !== seatCount) return false;
        let count = 0;
        seen.fill(0);
        for (let index = 0; index < seatCount; index++) {
            const student = assignment[index];
            if (!student) { occupant[index] = -1; continue; }
            const i = byId.get(student.id);
            if (i === undefined || seen[i] || !allowed[i][index]) return false;
            occupant[index] = i;
            seen[i] = 1;
            count++;
            // Symmetric NG checks (only previous neighbours are needed).
            if (hasNg) {
                const banned = ng[i];
                for (const neighbor of earlierNeighbors[index]) {
                    const j = occupant[neighbor];
                    if (j >= 0 && banned[j]) return false;
                }
            }
        }
        return count === personCount;
    }

    const scoreContext = buildScoreContext(getGridBoundaries(), buildPastConstraintMaps(students, histories));
    const evaluateDetailed = assignment => analyzeRedesignSeatDetails(assignment, scoreContext);

    // Legacy imports can contain fractional or very large settings. Preserve
    // normal detailed scoring, and do not certify using a rounded table.
    const scoreKeys = Object.keys(scoreContext).filter(key => /^soft.*(Base|Step)$/.test(key));
    const bases = scoreKeys.filter(key => key.endsWith('Base')).map(key => scoreContext[key]);
    // Histories may contain a larger grid than today’s, or repeated IDs in
    // old backups. Double the bound to keep half-point pair costs exact.
    const maxHistorySeats = GRID_COLUMNS.length * GRID_MAX_ROWS;
    const bound = 2 * Math.max(1, histories.length) * maxHistorySeats * seatCount *
        bases.reduce((sum, score) => sum + score, 0);
    const canUseNumbers = Number.isSafeInteger(bound) &&
        scoreKeys.every(key => Number.isSafeInteger(scoreContext[key]) && scoreContext[key] >= 0 &&
            Number.isSafeInteger(scoreContext[key] * Math.max(1, histories.length)));
    const size = personCount * seatCount;
    const weights = new Float64Array(size);
    const unaryParts = ['front', 'back', 'window', 'corridor', 'seat'];
    const categories = unaryParts.map(() => new Float64Array(size));
    const halfPair = new Float64Array(personCount * personCount);
    if (canUseNumbers && histories.length > 0) {
        const unaryContext = { ...scoreContext, fairPair: 0 };
        // Rotate our students over the active seats. Each student-seat cost is
        // independent when the pair terms are off, so N score calls cover N²
        // costs while preserving the shared evaluator's exact zone/exemption logic.
        const rotated = Array(seatCount).fill(null);
        for (let shift = 0; shift < seatSize; shift++) {
            rotated.fill(null);
            for (let i = 0; i < personCount; i++) {
                const seat = seats[(i + shift) % seatSize];
                if (allowed[i][seat]) rotated[seat] = students[i];
            }
            const details = redesignOriginalDetailedScore(rotated, unaryContext);
            for (let i = 0; i < personCount; i++) {
                const id = students[i].id, offset = i * seatCount + seats[(i + shift) % seatSize];
                weights[offset] = details.studentPenaltyById[id] || 0;
                const parts = details.studentPenaltyBreakdownById[id];
                if (!parts) continue;
                for (let j = 0; j < unaryParts.length; j++) categories[j][offset] = parts[unaryParts[j]] || 0;
            }
        }
        for (let i = 0; i < personCount; i++) {
            for (const past of scoreContext.pastPairsMap[students[i].id]) {
                const j = byId.get(past.partnerId);
                if (j === undefined || past.depth >= scoreContext.fairPair) continue;
                halfPair[i * personCount + j] += weightedSoftScore(past.depth, scoreContext.softPairBase, scoreContext.softPairStep) / 2;
            }
        }
    }

    function evaluateNumbers(assignment) {
        let totalScore = 0, maxIndividualPenalty = 0, penalizedStudentCount = 0;
        let scoreFront = 0, scoreBack = 0, scoreWindow = 0, scoreCorridor = 0, scoreSeat = 0, scorePair = 0;
        const studentPenaltyById = Object.create(null);
        for (let index = 0; index < seatCount; index++) {
            const student = assignment[index];
            if (!student) continue;
            const i = byId.get(student.id), offset = i * seatCount + index;
            const partner = assignment[partnerAt[index]];
            const pair = partner ? halfPair[i * personCount + byId.get(partner.id)] : 0;
            const score = weights[offset] + pair;
            if (!score) continue;
            studentPenaltyById[student.id] = score;
            totalScore += score;
            maxIndividualPenalty = Math.max(maxIndividualPenalty, score);
            penalizedStudentCount++;
            scoreFront += categories[0][offset]; scoreBack += categories[1][offset];
            scoreWindow += categories[2][offset]; scoreCorridor += categories[3][offset];
            scoreSeat += categories[4][offset]; scorePair += pair;
        }
        return { totalScore, maxIndividualPenalty, penalizedStudentCount, studentPenaltyById,
            scoreFront, scoreBack, scoreWindow, scoreCorridor, scoreSeat, scorePair };
    }

    async function seekCertified({ random, hasTime = () => true, pause = async () => {}, maxTries = 64 } = {}) {
        if (!canUseNumbers || !hasTime() || !(maxTries > 0) || typeof random !== 'function' ||
            personCount === 0 || personCount > seatSize || typeof BigInt !== 'function') return null;
        const n = seatSize;
        const levels = new Set([0]);
        for (let i = 0; i < personCount; i++) {
            for (const seat of seats) if (allowed[i][seat]) levels.add(weights[i * seatCount + seat]);
        }
        // Work stays bounded; do not spend the main-search budget on atypical score scales.
        if (levels.size > 1024) return null;
        const powerByScore = new Map();
        let power = BigInt(1), zero = BigInt(0), radix = BigInt(n + 1);
        for (const score of [...levels].sort((a, b) => a - b)) {
            powerByScore.set(score, power);
            power *= radix;
        }
        const forbidden = power; // greater than the sum of ANY feasible set of n costs
        const matrix = Array.from({ length: n }, (_, i) => seats.map(seat => {
            if (i >= personCount) return powerByScore.get(0); // extra rows are empty seats
            if (!allowed[i][seat]) return forbidden;
            return powerByScore.get(weights[i * seatCount + seat]);
        }));
        const dual = await solveRedesignScoreAssignment(matrix, forbidden, hasTime, pause, zero);
        if (!dual || !hasTime()) return null;

        const lower = [];
        for (let j = 0; j < n; j++) {
            const i = dual.match[j];
            if (i < personCount) lower.push(weights[i * seatCount + seats[j]]);
        }
        const positive = lower.filter(value => value > 0).sort((a, b) => b - a);
        const exactTotal = positive.reduce((sum, value) => sum + value, 0);
        for (let attempt = 0; attempt < Math.min(64, Math.floor(maxTries)); attempt++) {
            await pause();
            if (!hasTime()) return null;
            const match = randomRedesignTiedMatch(dual.tight, random);
            if (!match) return null;
            const assignment = Array(seatCount).fill(null);
            for (let j = 0; j < n; j++) assignment[seats[j]] = students[match[j]] || null;
            if (!isAssignmentHardValid(assignment)) continue;
            if (evaluateNumbers(assignment).scorePair !== 0) continue;
            if (!originalHardValidator(assignment)) continue;
            const details = evaluateDetailed(assignment);
            const vector = getSortedIndividualPenaltyVector(details);
            // Restrictions removed from the model can only increase individual
            // burdens; matching the lower bound under all original checks proves
            // the result without assuming that every search reaches the bound.
            if (details.scorePair === 0 && details.totalScore === exactTotal && vector.length === positive.length &&
                vector.every((value, idx) => value === positive[idx]) && hasTime()) return { assignment, details };
        }
        return null;
    }

    return { evaluateAssignment: canUseNumbers ? evaluateNumbers : evaluateDetailed,
        evaluateDetailed, isAssignmentHardValid, seekCertified };
}

async function solveRedesignScoreAssignment(cost, forbidden, hasTime, pause, zero) {
    // Hungarian primal-dual algorithm. Radix > seat count makes its min-sum
    // result equivalent to minimising the sorted individual scores lexicographically.
    const n = cost.length;
    const u = Array(n + 1).fill(zero), v = u.slice();
    const mate = new Int16Array(n + 1), way = new Int16Array(n + 1);
    for (let i = 1; i <= n; i++) {
        if (i % 4 === 1) await pause();
        if (!hasTime()) return null;
        mate[0] = i;
        let col = 0;
        const seen = new Uint8Array(n + 1), slack = Array(n + 1).fill(null);
        do {
            seen[col] = 1;
            const row = mate[col];
            let delta = null, next = 0;
            for (let j = 1; j <= n; j++) {
                if (seen[j]) continue;
                const reduced = cost[row - 1][j - 1] - u[row] - v[j];
                if (slack[j] === null || reduced < slack[j]) { slack[j] = reduced; way[j] = col; }
                if (delta === null || slack[j] < delta) { delta = slack[j]; next = j; }
            }
            for (let j = 0; j <= n; j++) {
                if (seen[j]) { u[mate[j]] += delta; v[j] -= delta; }
                else slack[j] -= delta;
            }
            col = next;
        } while (mate[col] !== 0);
        do {
            const prev = way[col];
            mate[col] = mate[prev];
            col = prev;
        } while (col);
    }
    const match = Array.from({ length: n }, (_, j) => mate[j + 1] - 1);
    const tight = Array.from({ length: n }, () => []);
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
            const floor = u[i + 1] + v[j + 1];
            if (cost[i][j] < floor) return null;
            if (cost[i][j] < forbidden && cost[i][j] === floor) tight[i].push(j);
            else if (match[j] === i) return null;
        }
    }
    return { match, tight };
}

function randomRedesignTiedMatch(tight, random) {
    // Deliberately randomise tied optima only. This is not a uniform matching
    // sampler when there are restrictions, and must not be described as such.
    const n = tight.length;
    const order = shuffleArray(Array.from({ length: n }, (_, i) => i), random);
    const choices = tight.map(row => shuffleArray(row, random));
    const match = new Int16Array(n).fill(-1), seen = new Int16Array(n).fill(-1);
    function assign(i, pass) {
        for (const j of choices[i]) {
            if (seen[j] === pass) continue;
            seen[j] = pass;
            if (match[j] === -1 || assign(match[j], pass)) { match[j] = i; return true; }
        }
        return false;
    }
    for (const i of order) if (!assign(i, i)) return null;
    return match;
}
