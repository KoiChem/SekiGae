/* 履歴による採点がないときに使う抽選と、必須条件の探索。redesign.html 専用。 */
const REDESIGN_INITIAL_SAMPLE_LIMIT = 128;

// Near-seat points are derived from softSeatBase and cannot be active alone.
// The seat-history depth itself never goes below 8 in the settings UI.
function redesignHasActiveHistoryScoring(s, hasWindowEdge, hasCorridorEdge) {
    return (s.fairFB > 0 && (s.softFrontBase > 0 || s.softBackBase > 0))
        || (s.fairPair > 0 && s.softPairBase > 0)
        || (s.fairSeat > 0 && s.softSeatBase > 0)
        || (hasWindowEdge && s.fairWin > 0 && s.softWindowBase > 0)
        || (hasCorridorEdge && s.fairCor > 0 && s.softCorridorBase > 0);
}

function redesignSeatDomainKey(seats) {
    return seats.join(',');
}

/** 整数化の丸めで組によって違う確率にならないよう、割り切れない端を引き直す。 */
function redesignDrawSeatIndex(random, length) {
    const range = 0x100000000;
    const limit = range - range % length;
    let word;
    do { word = Math.floor(random() * range); } while (word >= limit);
    return word % length;
}

/**
 * 既知の固定席を除き、同じ候補席を持つ人を組にする。
 * 小さい組に任せる席を除くのは、その組の候補席がすべて自分の組に含まれる場合だけ。
 * そうすればどの途中配置でも、次の組が抽選する席数は一定になる。
 * 一部だけが重なる組の席を事前除外すると、この性質が失われる。
 */
function redesignBuildInitialSamplePlan({ activeSeats, tempStudents }) {
    const fixed = Array(TOTAL_SEATS).fill(null);
    const groupsByDomain = new Map();
    for (const s of tempStudents) {
        if (s.allowedSeats.length !== 1) continue;
        const seat = s.allowedSeats[0];
        if (fixed[seat]) return null;
        fixed[seat] = s;
    }
    const remaining = new Set(activeSeats.filter(seat => !fixed[seat]));
    for (const s of tempStudents) {
        if (s.allowedSeats.length === 1) continue;
        const seats = s.allowedSeats.filter(seat => remaining.has(seat)).sort((a, b) => a - b);
        if (seats.length === 0) return null;
        const key = redesignSeatDomainKey(seats);
        if (!groupsByDomain.has(key)) groupsByDomain.set(key, { seats, students: [] });
        groupsByDomain.get(key).students.push(s);
    }
    const groups = Array.from(groupsByDomain.values()).sort((a, b) => a.seats.length - b.seats.length);
    for (let i = 0; i < groups.length; i++) {
        const group = groups[i];
        const seatsSet = new Set(group.seats);
        group.knownOccupants = new Set(groups.slice(0, i)
            .filter(earlier => earlier.seats.every(seat => seatsSet.has(seat)))
            .flatMap(earlier => earlier.students));
        if (group.seats.length - group.knownOccupants.size < group.students.length) return null;
    }
    return { fixed, groups };
}

function redesignSampleInitialWholeAssignment(plan, random) {
    const assignment = plan.fixed.slice();
    for (const { seats, students, knownOccupants } of plan.groups) {
        const pool = knownOccupants.size
            ? seats.filter(seat => !knownOccupants.has(assignment[seat]))
            : seats.slice();
        for (let i = 0; i < students.length; i++) {
            const remaining = pool.length - i;
            const j = remaining > 1 ? i + redesignDrawSeatIndex(random, remaining) : i;
            const seat = pool[j];
            // 包含ではなく一部だけ重なる組は、席単位ではなく抽選全体を引き直す。
            if (assignment[seat]) return null;
            [pool[j], pool[i]] = [pool[i], pool[j]];
            assignment[seat] = students[i];
        }
    }
    return assignment;
}

/**
 * 履歴なし、または履歴による採点を使わないときに呼ぶ。理想的な一様乱数なら、当たりになった配置は等確率。
 * 現実の有限シードと、打切り後の従来探索を含めた全体の一様性は保証しない。
 */
async function redesignTryUnbiasedInitial(context, isAssignmentHardValid, seed) {
    let attempted = 0;
    if (isShuffleCancelled) return { assignment: null, attempted, reason: 'cancelled' };
    if (!hasSearchTimeRemaining(context.safetyContext)) return { assignment: null, attempted, reason: 'time' };
    const plan = redesignBuildInitialSamplePlan(context);
    if (!plan) return { assignment: null, attempted, reason: 'unsupported' };
    const random = createSeededRandom(deriveShuffleSeed(seed, 0x43E920F1));
    let sliceStarted = performance.now();
    while (attempted < REDESIGN_INITIAL_SAMPLE_LIMIT) {
        if (isShuffleCancelled) return { assignment: null, attempted, reason: 'cancelled' };
        if (!hasSearchTimeRemaining(context.safetyContext)) return { assignment: null, attempted, reason: 'time' };
        if (performance.now() - sliceStarted >= 8) {
            await yieldToBrowser();
            if (isShuffleCancelled) return { assignment: null, attempted, reason: 'cancelled' };
            if (!hasSearchTimeRemaining(context.safetyContext)) return { assignment: null, attempted, reason: 'time' };
            sliceStarted = performance.now();
        }
        attempted++;
        const candidate = redesignSampleInitialWholeAssignment(plan, random);
        if (candidate && isAssignmentHardValid(candidate)) return { assignment: candidate, attempted, reason: 'found' };
    }
    return { assignment: null, attempted, reason: 'budget' };
}

/**
 * app.js の初期解探索と同じ候補順・ノード上限に、明らかな席不足の判定だけ加える。
 * 配置によって同じ候補席を共有する人数が残席数を上回った枝に解はない。
 * NG が残席をさらに減らしても、安全側なので既存の個別チェックは保持する。
 */
async function redesignBuildInitialByBacktracking(attemptIndex, context) {
    const assignment = Array(TOTAL_SEATS).fill(null);
    const availableSeats = new Set(context.activeSeats);
    let unassigned = shuffleArray(context.tempStudents, context.random);
    for (let i = 0; i < attemptIndex; i++) unassigned = shuffleArray(unassigned, context.random);
    const groupsByDomain = new Map();
    for (const student of unassigned) {
        if (student.allowedSeats.length >= context.activeSeats.length) continue;
        const key = redesignSeatDomainKey(student.allowedSeats);
        if (!groupsByDomain.has(key)) groupsByDomain.set(key, { seats: student.allowedSeats, students: [] });
        groupsByDomain.get(key).students.push(student);
    }
    const groups = [...groupsByDomain.values()].filter(group => group.students.length > 1);
    const groupByStudent = new Map();
    for (const group of groups) {
        group.needed = group.students.length;
        for (const student of group.students) groupByStudent.set(student, group);
    }
    let nodeCount = 0, stopReason = null;

    function enoughSeatsForGroups() {
        for (const { seats, needed } of groups) {
            if (needed === 0) continue;
            let remaining = needed;
            for (const seat of seats) {
                if (availableSeats.has(seat) && --remaining === 0) break;
            }
            if (remaining > 0) return false;
        }
        return true;
    }

    async function dfs() {
        if (isShuffleCancelled) { stopReason = 'cancelled'; return false; }
        if (!hasSearchTimeRemaining(context.safetyContext)) { stopReason = 'time'; return false; }
        if (++nodeCount > SEEDED_SEARCH_BUDGETS.initialNodesPerStart) { stopReason = 'nodes'; return false; }
        const periodicProgress = nodeCount % SEEDED_SEARCH_BUDGETS.yieldEveryInitialNodes === 0;
        const cooperativeYield = nodeCount % 32 === 0 && typeof redesignShouldYieldSearch === 'function'
            && redesignShouldYieldSearch(context.safetyContext);
        if (periodicProgress || cooperativeYield) {
            if (periodicProgress) showProgressModal('初期解を構築中...', context.safetyContext);
            if (typeof redesignYieldSearch === 'function') await redesignYieldSearch(context.safetyContext);
            else await yieldToBrowser();
            if (isShuffleCancelled) { stopReason = 'cancelled'; return false; }
            if (!hasSearchTimeRemaining(context.safetyContext)) { stopReason = 'time'; return false; }
        }
        if (unassigned.length === 0) return true;
        if (nodeCount === 1 && !enoughSeatsForGroups()) return false;

        let bestIndex = -1, bestDomain = null;
        for (let i = 0; i < unassigned.length; i++) {
            const student = unassigned[i], domain = [];
            for (const seat of student.allowedSeats) {
                if (availableSeats.has(seat) && context.canPlaceAt(assignment, student, seat)) domain.push(seat);
            }
            if (bestDomain === null || domain.length < bestDomain.length) {
                bestIndex = i;
                bestDomain = domain;
                if (domain.length <= 1) break;
            }
        }
        if (!bestDomain?.length) return false;
        const selected = unassigned.splice(bestIndex, 1)[0];
        const group = groupByStudent.get(selected);
        if (group) group.needed--;
        const seatsToTry = shuffleArray(bestDomain, context.random);
        for (const seat of seatsToTry) {
            assignment[seat] = selected;
            availableSeats.delete(seat);

            let forwardOK = enoughSeatsForGroups();
            if (forwardOK) {
                for (const student of unassigned) {
                    if (!student.allowedSeats.some(i => availableSeats.has(i) && context.canPlaceAt(assignment, student, i))) {
                        forwardOK = false;
                        break;
                    }
                }
            }
            if (forwardOK && await dfs()) return true;
            assignment[seat] = null;
            availableSeats.add(seat);
            if (stopReason) break;
        }
        unassigned.splice(bestIndex, 0, selected);
        if (group) group.needed++;
        return false;
    }

    const ok = await dfs();
    return { assignment: ok ? assignment : null, stopReason: ok ? null : stopReason || 'impossible' };
}
