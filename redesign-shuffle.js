/* index.html のシャッフル。従来版の探索や保存形式には影響させない。 */
const REDESIGN_SHUFFLE_VERSION = 'seed-v12-redesign-row-balance';
const REDESIGN_SHUFFLE_SLICE_MS = 12;

function redesignShouldYieldSearch(timeline) {
    return performance.now() - timeline.sliceStart >= REDESIGN_SHUFFLE_SLICE_MS;
}
async function redesignYieldSearch(timeline) {
    await yieldToBrowser();
    timeline.sliceStart = performance.now();
}

// The legacy move/acceptance rules are retained; only the redesign checks UI
// time at every proposal boundary, including proposals rejected before scoring.
async function redesignRunPhaseBSimulatedAnnealing(initialAssign, runIdx, runTotal, context, proposalBudget = SEEDED_SEARCH_BUDGETS.annealingProposalsPerStart) {
    let currentAssign = [...initialAssign];
    const initialDetails = context.evaluateAssignment(currentAssign);
    let currentScore = initialDetails.totalScore;
    let currentDetails = initialDetails;
    let bestDetails = initialDetails;
    let finalScore = bestDetails.totalScore;
    let bestAssign = [...currentAssign];
    const phaseKey = context.phaseName ? "D" : "B";
    const swappableIndicesLocal = collectSwappableIndices(currentAssign);

    let swapTrials = 0, swapImprovements = 0, acceptedWorse = 0, loopCount = 0;
    let threeCycleTrials = 0, threeCycleImprovements = 0, threeCycleAcceptedWorse = 0;
    let twoPairTrials = 0, twoPairCandidates = 0, twoPairImprovements = 0, twoPairAcceptedWorse = 0;

    for (let proposalIndex = 0; proposalIndex < proposalBudget && currentScore > 0 && hasSearchTimeRemaining(context.safetyContext); proposalIndex++) {
        if (redesignShouldYieldSearch(context.safetyContext)) await redesignYieldSearch(context.safetyContext);
        if (isShuffleCancelled) return null;
        if (!hasSearchTimeRemaining(context.safetyContext)) break;
        context.safetyContext.proposals[phaseKey]++;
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
            await redesignYieldSearch(context.safetyContext);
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

async function redesignRunPhaseCHillClimb(bestAssign, bestDetails, safetyContext, random, threeCycleRandom, twoPairRandom, evaluateAssignment, swapValidators, hasWindowEdge, hasCorridorEdge) {
    const phaseKey = "C";
    let finalScore = bestDetails.totalScore;
    const swappableIndices = collectSwappableIndices(bestAssign);
    let hillLoop = 0;
    let swapTrials = 0, swapImprovements = 0, threeCycleTrials = 0, threeCycleImprovements = 0;
    let twoPairTrials = 0, twoPairCandidates = 0, twoPairImprovements = 0;
    for (let proposalIndex = 0; proposalIndex < SEEDED_SEARCH_BUDGETS.hillProposals && finalScore > 0 && hasSearchTimeRemaining(safetyContext); proposalIndex++) {
        if (redesignShouldYieldSearch(safetyContext)) await redesignYieldSearch(safetyContext);
        if (isShuffleCancelled) return null;
        if (!hasSearchTimeRemaining(safetyContext)) break;
        safetyContext.proposals[phaseKey]++;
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
            await redesignYieldSearch(safetyContext);
        }
    }
    return { bestAssign, bestDetails, finalScore, swapTrials, swapImprovements, threeCycleTrials, threeCycleImprovements, twoPairTrials, twoPairCandidates, twoPairImprovements };
}

async function redesignRunPhaseETargetedRepair(bestAssign, bestDetails, safetyContext, random, threeCycleRandom, twoPairRandom, evaluateAssignment, swapValidators, hasWindowEdge, hasCorridorEdge) {
    const phaseKey = "E";
    let finalScore = bestDetails.totalScore;
    let repairLoop = 0;
    let swapTrials = 0, swapImprovements = 0, threeCycleTrials = 0, threeCycleImprovements = 0;
    let twoPairTrials = 0, twoPairCandidates = 0, twoPairImprovements = 0;
    let lastFocusedAssignment = null;
    let cachedSwappable, cachedFocused;
    for (let proposalIndex = 0; proposalIndex < SEEDED_SEARCH_BUDGETS.targetedRepairProposals && finalScore > 0 && hasSearchTimeRemaining(safetyContext); proposalIndex++) {
        if (redesignShouldYieldSearch(safetyContext)) await redesignYieldSearch(safetyContext);
        if (isShuffleCancelled) return null;
        if (!hasSearchTimeRemaining(safetyContext)) break;
        safetyContext.proposals[phaseKey]++;
        // A rejected move does not change either pool; keep their order and draw sequence.
        if (lastFocusedAssignment !== bestAssign) {
            lastFocusedAssignment = bestAssign;
            cachedSwappable = collectSwappableIndices(bestAssign);
            cachedFocused = collectPenaltyFocusedIndices(bestAssign, bestDetails);
        }
        const swappableIndices = cachedSwappable;
        if (swappableIndices.length < 2) break;
        const focusedIndices = cachedFocused;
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
            await redesignYieldSearch(safetyContext);
        }
    }
    return { bestAssign, bestDetails, finalScore, swapTrials, swapImprovements, threeCycleTrials, threeCycleImprovements, twoPairTrials, twoPairCandidates, twoPairImprovements };
}

async function redesignRunPhaseBMultiStart(initialSolutions, annealingContext) {
    let swapTrials = 0, swapImprovements = 0, acceptedWorse = 0;
    let threeCycleTrials = 0, threeCycleImprovements = 0, threeCycleAcceptedWorse = 0;
    let twoPairTrials = 0, twoPairCandidates = 0, twoPairImprovements = 0, twoPairAcceptedWorse = 0;
    const saResults = [];
    const k = initialSolutions.length;
    for (let i = 0; i < k; i++) {
        if (isShuffleCancelled) return null;
        await redesignYieldSearch(annealingContext.safetyContext);
        if (!hasSearchTimeRemaining(annealingContext.safetyContext)) break;
        const res = await redesignRunPhaseBSimulatedAnnealing(initialSolutions[i], i, k, annealingContext);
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
        if (res.finalScore === 0) break;
    }
    return { saResults, swapTrials, swapImprovements, acceptedWorse, threeCycleTrials, threeCycleImprovements, threeCycleAcceptedWorse, twoPairTrials, twoPairCandidates, twoPairImprovements, twoPairAcceptedWorse, k: saResults.length };
}

async function redesignRunPhaseDTimePriorityReheats(bestAssign, bestDetails, reheatStartAssignments, annealingContext) {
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
        const result = await redesignRunPhaseBSimulatedAnnealing(restartAssignments[index], index, restartAssignments.length, scoutContext, SEEDED_SEARCH_BUDGETS.reheatScoutProposalsPerStart);
        if (!result) return null;
        reheats++;
        addResultStats(result);
        adoptGlobalBest(result);
        scoutEntries.push({ assignment: [...result.bestAssign], details: result.bestDetails });
        await redesignYieldSearch(annealingContext.safetyContext);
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
            const result = await redesignRunPhaseBSimulatedAnnealing(entry.assignment, index, focusedEntries.length, focusedContext, SEEDED_SEARCH_BUDGETS.reheatFocusedProposalsPerStart);
            if (!result) return null;
            reheats++;
            addResultStats(result);
            entry.assignment = [...result.bestAssign];
            entry.details = result.bestDetails;
            if (adoptGlobalBest(result)) sweepImproved = true;
            await redesignYieldSearch(annealingContext.safetyContext);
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

(function installRedesignShuffle() {
    const modal = document.getElementById('progress-modal');
    const cancelButton = modal.querySelector('button');
    const heading = modal.querySelector('h2');
    heading.id = 'shuffle-progress-title';
    heading.tabIndex = -1;
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', heading.id);

    let active = null;
    let priorCheckerboard = null;
    const originalCheckboardPicker = selectCheckerboardPattern;
    const originalCancelException = cancelExceptionMode;
    const originalShowLog = showLogModal;

    const defaultEdgeBalance = true;
    const edgeSwitch = document.getElementById('redesign-edge-balance');
    let edgeBalanceEnabled = defaultEdgeBalance;
    const setEdgeBalance = on => { edgeBalanceEnabled = on; edgeSwitch.checked = on; };
    const originalExportFairness = exportFairnessSettings;
    const originalImportFairness = importFairnessSettings;
    const originalResetFairness = resetFairnessToDefaults;
    const saveClass = saveCurrentClassData;
    // Keep the original candidate signature (ON has a flag, OFF omits it),
    // while preserving an explicit OFF in class storage and backups.
    saveCurrentClassData = function(overrides = {}) {
        return saveClass({ ...overrides, redesignBalanceEdges:edgeBalanceEnabled });
    };
    exportFairnessSettings = function() {
        const settings = originalExportFairness();
        if (edgeBalanceEnabled) settings.redesignBalanceEdges = true;
        return settings;
    };
    importFairnessSettings = function(data) {
        originalImportFairness(data);
        const saved = data.redesignBalanceEdges;
        setEdgeBalance(typeof saved === 'boolean' ? saved : defaultEdgeBalance);
    };
    resetFairnessToDefaults = function() {
        originalResetFairness();
        setEdgeBalance(defaultEdgeBalance);
    };
    edgeSwitch.addEventListener('change', () => {
        const previous = edgeBalanceEnabled;
        setEdgeBalance(edgeSwitch.checked);
        if (!saveCurrentClassData()) setEdgeBalance(previous);
        syncShuffleCandidateControls();
    });

    function capturePlacementMode() {
        return { offset: checkerboardOffset, exceptions: new Set(currentExceptions) };
    }
    function restorePlacementMode(mode) {
        if (!mode) return;
        checkerboardOffset = mode.offset;
        currentExceptions = new Set(mode.exceptions);
        invalidateManualSwapEvalCache();
    }
    function updatePreviousActions() {
        setActionButtons(Boolean(previewAssignment), Boolean(previewAssignment && lastShuffleLog));
    }
    selectCheckerboardPattern = function(offset) {
        if (isCalculating || active) return;
        priorCheckerboard = capturePlacementMode();
        return originalCheckboardPicker(offset);
    };
    cancelExceptionMode = function() {
        if (active) return;
        const recovering = exceptionMode ? priorCheckerboard : null;
        originalCancelException();
        if (recovering) {
            priorCheckerboard = null;
            if (activeShuffleRun) lastUsedShuffleSeed = activeShuffleRun.priorSeed;
            activeShuffleRun = null;
            restorePlacementMode(recovering);
            updatePreviousActions();
            renderAssignments();
        }
    };

    const stopLabels = {
        zero: 'ポイント0で終了',
        certified: '優先ルールのポイント基準で最適な配置です',
        checked: '必須ルールを満たす初期配置を表示します',
        time: '探索時間の上限に到達しました',
        budget: '予定した探索を完了しました'
    };
    function stopLabel(reason, status) {
        if ((status === 'off' || status === 'no-history') && reason === 'zero') return '必須ルールを満たす候補を作成';
        return stopLabels[reason];
    }
    showLogModal = function() {
        originalShowLog();
        if (!lastShuffleLog?.redesignSearch) return;
        const summary = document.querySelector('#log-content-area .log-section .log-list');
        if (!summary) return;
        const log = lastShuffleLog;
        const { reason, proposals, samples, initialMethod, samplingStop } = log.redesignSearch;
        const initial = [...summary.children].find(row => row.textContent.startsWith('・初期解生成'));
        if (initial) {
            const seconds = `（${log.phaseATime.toFixed(2)} 秒）`;
            const tries = `抽選 ${samples} 回`;
            const methods = {
                unbiased: `条件を満たすまで配置全体を抽選（${tries}）`,
                certified: '改善の余地がないことを確認',
                backtracking: samplingStop === 'budget' ? `全体抽選（${tries}）の後、必須ルールから配置を探索`
                    : '必須ルールから配置を探索'
            };
            initial.textContent = '・最初の配置：' + (methods[initialMethod] || methods.backtracking) + seconds;
        }
        if (!log.reheatRuns) {
            const reheat = [...summary.children].find(row => row.textContent.startsWith('・段階的な再調整'));
            if (reheat) reheat.textContent = '・段階的な再調整：省略';
        }
        const row = document.createElement('li');
        const count = Object.values(proposals).reduce((sum, n) => sum + n, 0);
        row.textContent = '・終了理由：' + stopLabel(reason,log.redesignSearch.scoringStatus) + (count ? '（改善の試行 ' + count.toLocaleString() + ' 回）' : '');
        summary.prepend(row);
        const edge = log.redesignSearch.edgeBalance;
        if (edge?.enabled) {
            const note = document.createElement('li');
            note.textContent = '・最前列・最後列の偏り：' + (edge.changed ? '2人の席を交換して調整'
                : edge.noHistory ? '確定履歴がないため未適用' : '元の配置を維持');
            summary.append(note);
        }
    };

    function handleModalKey(event) {
        if (!active || event.isComposing) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopImmediatePropagation();
            cancelShuffleCalculation();
        } else if (event.key === 'Tab') {
            event.preventDefault();
            if (!cancelButton.disabled) cancelButton.focus();
        }
    }
    function lock(run, timeline) {
        active = run;
        isCalculating = true;
        isShuffleCancelled = false;
        run.focus = document.activeElement;
        const bodyChild = [...document.body.children].find(child => child.contains(modal));
        run.inert = [...document.body.children].filter(child =>
            child !== bodyChild && !child.inert && !['SCRIPT', 'TEMPLATE', 'STYLE'].includes(child.tagName));
        run.inert.forEach(child => { child.inert = true; });
        cancelButton.disabled = false;
        showProgressModal("準備中...", timeline);
        heading.focus({preventScroll:true});
        window.addEventListener('keydown', handleModalKey, true);
    }
    function unlock(run) {
        if (active !== run) return;
        window.removeEventListener('keydown', handleModalKey, true);
        run.inert?.forEach(child => { child.inert = false; });
        cancelButton.disabled = false;
        hideProgressModal();
        active = null;
        activeShuffleRun = null;
        isCalculating = false;
        isShuffleCancelled = false;
        if (run.focus?.isConnected && !run.focus.disabled && run.focus.getClientRects().length) {
            run.focus.focus({preventScroll:true});
        } else {
            document.getElementById('btn-shuffle').focus({preventScroll:true});
        }
    }
    cancelShuffleCalculation = function() {
        if (!active || isShuffleCancelled) return;
        isShuffleCancelled = true;
        cancelButton.disabled = true;
    };
    prepareShuffle = function(isCheckerboard, opts = {}) {
        if (active || isCalculating || exceptionMode) return;
        if (!opts.skipEdgeGuard) {
            guardBothEdgesWindowForShuffle(() => prepareShuffle(isCheckerboard, { skipEdgeGuard: true }));
            return;
        }
        const priorMode = (isCheckerboard && priorCheckerboard) || capturePlacementMode();
        priorCheckerboard = null;
        const reject = text => {
            restorePlacementMode(priorMode);
            return showAlert(text);
        };
        if (!currentStudents.length) return reject('名簿が空です。名簿管理タブから入力してください。');
        const ruleError = getRosterRuleError();
        if (ruleError) return reject(ruleError);
        const tempStudents = JSON.parse(JSON.stringify(currentStudents));
        const rulesText = document.getElementById('overall-rules').value.trim();
        assignPlacementRulesToStudents(tempStudents, parseOverallRulesText(rulesText));
        const activeCount = TOTAL_SEATS - inactiveSeats.size;
        if (tempStudents.length > activeCount) return reject(`エラー：生徒数（${tempStudents.length}）が有効座席（${activeCount}）を上回っています。`);
        // Reset old exceptions before evaluating the new checkerboard.
        currentExceptions.clear();
        if (!isCheckerboard) checkerboardOffset = 0;
        const bounds = getGridBoundaries();
        const conflicts = tempStudents.filter(s => !calcAllowedSeatsForStudent(s, isCheckerboard, bounds).length);
        if (conflicts.length) {
            const list = conflicts.slice(0,5).map(s => `${s.id} ${s.name}`).join('、');
            return reject(`配置できません：必須ルール（備考欄／全体ルール／市松）により候補席がない生徒がいます。\n${list}${conflicts.length > 5 ? ' ほか' : ''}`);
        }
        const oldSeed = lastUsedShuffleSeed;
        const run = createShuffleRun();
        run.priorSeed = oldSeed;
        run.algorithmVersion = REDESIGN_SHUFFLE_VERSION;
        run.isCheckerboard = Boolean(isCheckerboard);
        run.priorMode = priorMode;
        run.classId = appData.currentClassId;
        activeShuffleRun = run;
        clearManualMoveSelection({ render:false, hideMessage:false });
        invalidateManualSwapEvalCache();
        isCalculating = true;
        hideAlert();
        setActionButtons(false,false);
        if (!isCheckerboard) return executeSmartShuffle(tempStudents, false, run);
        priorCheckerboard = priorMode;
        checkGenderBalance(tempStudents);
    };

    function startSnapshot() {
        return {
            classId: appData.currentClassId, history: histories, historyLength: histories.length,
            rules: getShuffleCandidateContextKey(), inactive: [...inactiveSeats].join(','),
            offset: checkerboardOffset, exceptions: [...currentExceptions].join(',')
        };
    }
    function sameSnapshot(snapshot) {
        return snapshot.classId === appData.currentClassId && snapshot.history === histories
            && snapshot.historyLength === histories.length && snapshot.rules === getShuffleCandidateContextKey()
            && snapshot.inactive === [...inactiveSeats].join(',') && snapshot.offset === checkerboardOffset
            && snapshot.exceptions === [...currentExceptions].join(',');
    }
    async function searchInitial(timeline, context, mayUseUnbiased, validate, seed) {
        if (mayUseUnbiased && typeof redesignTryUnbiasedInitial === 'function') {
            const sample = await redesignTryUnbiasedInitial(context, validate, seed);
            timeline.initialMethod = sample.reason === 'found' ? 'unbiased' : 'backtracking';
            timeline.samplingStop = sample.reason;
            timeline.samples = sample.attempted;
            if (sample.assignment) return { initialSolutions: [sample.assignment] };
            if (sample.reason === 'cancelled') return null;
            if (sample.reason === 'time') return { initialSolutions: [], stopReason: 'time' };
        }
        const initialSolutions = [];
        let stopReason;
        const maxStarts = SEEDED_SEARCH_BUDGETS.initialStarts;
        for (let attempt = 0; attempt < maxStarts; attempt++) {
            if (isShuffleCancelled) return null;
            if (!hasSearchTimeRemaining(timeline)) { stopReason = 'time'; break; }
            showProgressModal(`初期解を構築中 (${attempt + 1}/${maxStarts})...`, timeline);
            await redesignYieldSearch(timeline);
            if (isShuffleCancelled) return null;
            const build = typeof redesignBuildInitialByBacktracking === 'function'
                ? redesignBuildInitialByBacktracking : buildInitialByBacktracking;
            const result = await build(attempt, context);
            if (result.assignment) {
                initialSolutions.push(result.assignment);
                if (mayUseUnbiased) break;
            } else {
                stopReason = result.stopReason;
                if (stopReason === 'cancelled') return null;
                if (stopReason !== 'nodes') break;
            }
        }
        return { initialSolutions, stopReason };
    }

    executeSmartShuffle = async function(tempStudents, isCheckerboard, run) {
        if (active || !run || run !== activeShuffleRun) return;
        priorCheckerboard = null;
        const started = performance.now();
        const timeline = {
            totalStartTime: started, sliceStart: started,
            searchEndDeadline: started + SEARCH_TIME_LIMIT_MS - SEARCH_FINISH_MARGIN_MS,
            totalEndDeadline: started + SEARCH_TIME_LIMIT_MS,
            proposals: { B:0, C:0, D:0, E:0 }, samples:0, initialMethod:'backtracking'
        };
        let published = false;
        let outcome = ['シャッフルを中止しました。','info'];
        const elapsed = () => performance.now();
        try {
            lock(run, timeline);
            await redesignYieldSearch(timeline);
            if (isShuffleCancelled) return;
            const ruleError = getRosterRuleError(tempStudents);
            if (ruleError) { outcome = [ruleError,'error']; return; }
            syncSoftScoresFromInputs();
            const snapshot = startSnapshot();
            const streams = createShuffleRandomStreams(run.seed);
            const ctx = buildShuffleExecutionContext(tempStudents, isCheckerboard, timeline, streams);
            if (!ctx) { outcome = ['配置できません。必須ルールと使わない席を確認してください。','error']; return; }
            const { hasWindowEdge, hasCorridorEdge, backtrackingContext, annealingContext, swapValidators } = ctx;
            const legacyScoring = redesignHasActiveHistoryScoring(
                {...exportFairnessSettings(), ...exportSoftScoreSettings()}, hasWindowEdge, hasCorridorEdge);
            // Row balance is a post-draw preference. It must not, by itself,
            // run an assignment proof against a legacy objective that is always zero.
            const drawFirst = histories.length === 0 || !legacyScoring;
            const scored = (histories.length === 0 || !drawFirst) && typeof buildRedesignShuffleScoreContext === 'function'
                ? buildRedesignShuffleScoreContext(tempStudents, isCheckerboard, ctx) : null;
            const evaluate = scored?.evaluateAssignment ?? ctx.evaluateAssignment;
            const hardGuard = scored?.isAssignmentHardValid ?? swapValidators.isAssignmentHardValid;
            const validators = { ...swapValidators, isAssignmentHardValid: hardGuard };
            Object.assign(annealingContext, { evaluateAssignment:evaluate, isAssignmentHardValid:hardGuard });

            const phases = {};
            let mark = elapsed();
            let proof;
            if (scored && !drawFirst) {
                const probeEnds = mark + 160;
                proof = await scored.seekCertified({
                    random:createSeededRandom(deriveShuffleSeed(run.seed, 0xC3E45B7F)),
                    hasTime:() => !isShuffleCancelled && elapsed() < probeEnds && hasSearchTimeRemaining(timeline),
                    pause:async () => { if (redesignShouldYieldSearch(timeline)) await redesignYieldSearch(timeline); }
                });
                if (isShuffleCancelled) return;
                if (proof && !swapValidators.isAssignmentHardValid(proof.assignment)) proof = null;
                if (proof) timeline.initialMethod = 'certified';
            }
            if (!proof) await redesignYieldSearch(timeline);
            const initial = proof ? {initialSolutions:[proof.assignment]} :
                await searchInitial(timeline, backtrackingContext, drawFirst, hardGuard, run.seed);
            if (!initial || isShuffleCancelled) return;
            if (!initial.initialSolutions.length) {
                outcome = [initial.stopReason === 'impossible'
                    ? '現在の必須ルールでは配置できません。固定席・使わない席・NGを確認してください。'
                    : '探索の制限内に配置を見つけられませんでした。再実行するか、条件を見直してください。',
                    'error'];
                return;
            }
            phases.A = (elapsed() - mark) / 1000;
            const selected = selectInitialSolutionsForAnnealing(initial.initialSolutions, evaluate);
            const entries = selected.entries;
            let bestAssign = entries[0].assignment;
            let bestDetails = entries[0].details;
            let B, C, D, E, eliteIdx = 0;
            if (!proof && bestDetails.totalScore > 0 && hasSearchTimeRemaining(timeline)) {
                mark = elapsed();
                B = await redesignRunPhaseBMultiStart(entries.map(e => e.assignment), annealingContext);
                if (!B || isShuffleCancelled) return;
                for (let i = 0; i < B.saResults.length; i++) {
                    const result = B.saResults[i];
                    if (compareSoftConstraintEvaluations(result.bestDetails, bestDetails) < 0) {
                        bestAssign = result.bestAssign; bestDetails = result.bestDetails; eliteIdx = i;
                    }
                }
                phases.B = (elapsed() - mark) / 1000;
                if (bestDetails.totalScore > 0 && hasSearchTimeRemaining(timeline)) {
                    mark = elapsed();
                    C = await redesignRunPhaseCHillClimb(bestAssign, bestDetails, timeline, streams.hill, streams.threeCycleHill,
                        streams.twoPairHill, evaluate, validators, hasWindowEdge, hasCorridorEdge);
                    if (!C || isShuffleCancelled) return;
                    bestAssign = C.bestAssign; bestDetails = C.bestDetails;
                    phases.C = (elapsed() - mark) / 1000;
                }
                if (bestDetails.totalScore > 0 && hasSearchTimeRemaining(timeline)) {
                    mark = elapsed();
                    const routes = B.saResults.length ? B.saResults.map(r => r.bestAssign) : entries.map(e => e.assignment);
                    routes[Math.min(eliteIdx, routes.length-1)] = bestAssign;
                    D = await redesignRunPhaseDTimePriorityReheats(bestAssign, bestDetails, routes, annealingContext);
                    if (!D || isShuffleCancelled) return;
                    bestAssign = D.bestAssign; bestDetails = D.bestDetails;
                    phases.D = (elapsed() - mark) / 1000;
                }
                if (bestDetails.totalScore > 0 && hasSearchTimeRemaining(timeline)) {
                    mark = elapsed();
                    E = await redesignRunPhaseETargetedRepair(bestAssign, bestDetails, timeline, streams.targetedRepair,
                        streams.threeCycleTargetedRepair, streams.twoPairTargetedRepair, evaluate, validators,
                        hasWindowEdge, hasCorridorEdge);
                    if (!E || isShuffleCancelled) return;
                    bestAssign = E.bestAssign; bestDetails = E.bestDetails;
                    phases.E = (elapsed() - mark) / 1000;
                }
            }
            if (!swapValidators.isAssignmentHardValid(bestAssign)) throw new Error('REDESIGN_INVALID_SHUFFLE_RESULT');
            const exactScore = scored?.evaluateDetailed ?? ctx.evaluateAssignment;
            let detailed = exactScore(bestAssign);
            // Verify the full scored objective using the detailed evaluator. If
            // future scoring changes break parity, don't show an optimized claim:
            // return the best exact-scored valid bootstrap candidate instead.
            const comparableFields = ['totalScore','maxIndividualPenalty','penalizedStudentCount',
                'scoreFront','scoreBack','scorePair','scoreWindow','scoreCorridor','scoreSeat'];
            const sameScores = comparableFields.every(key => detailed[key] === bestDetails[key])
                && tempStudents.every(({id}) => (detailed.studentPenaltyById[id] || 0) === (bestDetails.studentPenaltyById[id] || 0));
            if (!sameScores) {
                const exactInitial = initial.initialSolutions.filter(swapValidators.isAssignmentHardValid)
                    .map(assignment => ({ assignment, details:exactScore(assignment) }));
                if (!exactInitial.length) throw new Error('REDESIGN_SHUFFLE_SCORE_MISMATCH_NO_FALLBACK');
                exactInitial.sort((a,b) => compareSoftConstraintEvaluations(a.details,b.details));
                bestAssign = exactInitial[0].assignment;
                detailed = exactInitial[0].details;
            }
            const edgeBalance = {enabled:edgeBalanceEnabled, changed:false, attempts:0, noHistory:!histories.length};
            if (sameScores && edgeBalanceEnabled && histories.length && hasSearchTimeRemaining(timeline)) {
                const edgeEnd = Math.min(timeline.searchEndDeadline, elapsed() + REDESIGN_EDGE_TIME_MS);
                const hasTime = () => !isShuffleCancelled && elapsed() < edgeEnd;
                const polish = redesignPolishEdgeRows({
                    assignment:bestAssign, history:histories, cols:NUM_COLS, rows:NUM_ROWS, inactive:inactiveSeats,
                    random:createSeededRandom(deriveShuffleSeed(run.seed, 0x57FD8A21)),
                    hasTime, hardValid:hardGuard, baseline:detailed,
                    // With every base objective disabled, all valid candidates tie;
                    // still run the detailed evaluator on the actual final swap below.
                    evaluate:legacyScoring ? evaluate : () => detailed
                });
                edgeBalance.attempts = polish.attempts;
                // Keep the already verified result on timeout or any disagreement.
                if (polish.changed && hasTime() && swapValidators.isAssignmentHardValid(polish.assignment)) {
                    const checked = exactScore(polish.assignment);
                    if (hasTime() && compareSoftConstraintEvaluations(checked, detailed) <= 0) {
                        bestAssign = polish.assignment;
                        detailed = checked;
                        edgeBalance.changed = true;
                    }
                }
            }
            const finalScore = detailed.totalScore;
            const reason = !sameScores ? 'checked' : finalScore === 0 ? 'zero' : proof ? 'certified'
                : hasSearchTimeRemaining(timeline) ? 'budget' : 'time';
            const scoringStatus = !sameScores ? 'unchecked' : !legacyScoring ? 'off' : !histories.length ? 'no-history' : 'scored';
            const showPoints = scoringStatus === 'scored';
            showProgressModal({ phase:stopLabel(reason,scoringStatus), score:showPoints ? finalScore : null }, timeline,
                showPoints ? formatConstraintProgressHtml(detailed, hasWindowEdge, hasCorridorEdge) : null, true);
            await redesignYieldSearch(timeline);
            // Never attach a result after cancellation, nor under a different class/board.
            if (isShuffleCancelled || active !== run || activeShuffleRun !== run) return;
            if (!sameSnapshot(snapshot)) {
                outcome = ['条件が変わったため、配置を反映していません。現在の条件でシャッフルし直してください。','warning'];
                return;
            }
            const stats = {};
            for (const metric of ['swapTrials','swapImprovements','acceptedWorse','threeCycleTrials','threeCycleImprovements',
                'threeCycleAcceptedWorse','twoPairTrials','twoPairCandidates','twoPairImprovements','twoPairAcceptedWorse']) {
                stats[metric] = (B?.[metric] ?? 0) + (D?.[metric] ?? 0);
                const suffix = metric[0].toUpperCase() + metric.slice(1);
                stats['hill'+suffix] = C?.[metric] ?? 0;
                stats['targeted'+suffix] = E?.[metric] ?? 0;
            }
            lastShuffleLog = {
                ...stats, totalTime:(elapsed()-started)/1000, phaseATime:phases.A, phaseBTime:phases.B || 0,
                phaseCTime:phases.C || 0, phaseDTime:phases.D || 0, phaseETime:phases.E || 0,
                reheatRuns:D?.reheats ?? 0, reheatScoutRouteCount:D?.scoutRouteCount ?? 0,
                reheatFocusedRouteCount:D?.focusedRouteCount ?? 0, reheatFocusedSweeps:D?.focusedSweeps ?? 0,
                reheatStoppedForStagnation:Boolean(D?.stoppedForStagnation),
                finalScore, details:Object.assign(detailed, { individualPenaltyRows:buildIndividualPenaltyRows(bestAssign, detailed) }),
                initialSolutionRuns:initial.initialSolutions.length, annealingStartRuns:B?.k ?? 0, eliteStartRuns:selected.eliteCount,
                diverseStartRuns:selected.diverseCount, eliteIndex:eliteIdx, seed:run.seed, seedSource:run.seedSource,
                algorithmVersion:run.algorithmVersion, searchBudgets:{...SEEDED_SEARCH_BUDGETS},
                redesignSearch:{ reason, scoringStatus, proposals:timeline.proposals, samples:timeline.samples,
                    initialMethod:timeline.initialMethod, samplingStop:timeline.samplingStop, edgeBalance }
            };
            finalizeShuffleSuccess(bestAssign, finalScore, scoringStatus);
            published = true;
        } catch (error) {
            console.error(error);
            outcome = ['予期せぬエラーが発生しました。設定を見直すかリロードしてください。','error'];
        } finally {
            const mayRestore = !published && (appData.currentClassId === run.classId || run.classId == null);
            if (mayRestore) {
                restorePlacementMode(run.priorMode);
                lastUsedShuffleSeed = run.priorSeed;
            }
            pendingStudents = null;
            unlock(run);
            updatePreviousActions();
            if (!published) {
                renderAssignments();
                showAlert(...outcome);
            }
        }
    };
})();
