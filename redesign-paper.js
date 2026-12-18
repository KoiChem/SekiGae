// Paper-only layout for redesign.html. The original roster and the on-screen board never receive line breaks.
(() => {
    'use strict';
    const splitter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('ja', {granularity:'grapheme'}) : null;
    const noHead = /^[、。，．・：；？！ー々ヽヾゝゞぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ）〕］｝〉》」』】,.:;!?\)\]}]/u;
    const noTail = /[（〔［｛〈《「『【(\[{]$/u;
    const latin = /[\p{Script=Latin}\p{Number}]/u;

    // Text measurement is in em; select a split using the actual printed typeface and the available NAME row.
    // Only the delimiter at the selected boundary disappears. Never normalize a name or infer a surname.
    function chooseNameLines(text, {width, height, lineHeight, cap, onePx, em}) {
        if (!text || onePx >= cap * .87 || !(height > 0 && width > 0)) return null;
        const max = Math.min(cap, height / (2 * lineHeight));
        if (max < onePx * 1.12) return null;
        const sets = [[], []];
        for (const m of text.matchAll(/[ \u3000・]+/gu)) {
            const a=m.index, b=a+m[0].length;
            if (a>0 && b<text.length && !noHead.test(text.slice(b)) && !noTail.test(text.slice(0,a)))
                sets[m[0].includes('・')?1:0].push([a,b]);
        }
        function best(bounds) {
            // Width on each line changes monotonically in opposite directions. Evaluate near the balance point;
            // do not measure two growing substrings for every character of a long imported label.
            if (!bounds.length) return null;
            let lo=0, hi=bounds.length-1;
            const seen=new Map();
            const sample=i=>{
                if (!seen.has(i)) {
                    const [a,b]=bounds[i], lines=[text.slice(0,a),text.slice(b)];
                    const w1=em(lines[0]), w2=em(lines[1]);
                    seen.set(i,{lines,delta:w1-w2,width:Math.max(w1,w2)});
                }
                return seen.get(i);
            };
            while (lo<hi) {
                const mid=(lo+hi)>>1;
                if (sample(mid).delta<0) lo=mid+1; else hi=mid;
            }
            let choice=sample(lo);
            for(let i=Math.max(0,lo-2);i<=Math.min(bounds.length-1,lo+2);i++) {
                const v=sample(i);
                if(v.width<choice.width || (v.width===choice.width && Math.abs(v.delta)<Math.abs(choice.delta))) choice=v;
            }
            const px=Math.min(max,width/Math.max(.001,choice.width));
            return px>=onePx*1.12 ? {lines:choice.lines,px} : null;
        }
        for(const group of sets) {
            const choice=best(group);
            if(choice) return choice;
        }
        if (sets.some(group=>group.length) || !splitter) return null;
        const gs=[...splitter.segment(text)], fallback=[], withinWord=[];
        for(let i=1;i<gs.length;i++) {
            const left=gs[i-1].segment, right=gs[i].segment;
            if(/[ ・\u3000]/u.test(left+right) || noHead.test(right) || noTail.test(left)) continue;
            const group=latin.test(left)&&latin.test(right) ? withinWord : fallback;
            group.push([gs[i].index,gs[i].index]);
        }
        return best(fallback) || (onePx*.75<8 ? best(withinWord) : null);
    }
    if(typeof module!=='undefined' && module.exports) {module.exports={chooseNameLines}; return;}

    const root=document.getElementById('print-root');
    const notice=document.getElementById('print-advice');
    const contrast=SekiPrintContrast.createAnalyzer();
    const originalNames=new WeakMap();
    let issues=[], dark=false, omitOversizeMemo=false, oversizedMemo=false;
    const allSmall=document.createElement('details');
    const expandSmall=document.createElement('summary');
    const smallList=document.createElement('span');
    allSmall.className='bp-small-seats'; allSmall.append(expandSmall,smallList);
    const render=renderPrintLayout;
    renderPrintLayout=function(focusGap=null) {
        render(focusGap);
        const desk=root.querySelector('.print-desk-class');
        if(!desk) return;
        const title=desk.querySelector('.print-class-name-in-desk');
        title.textContent=getCurrentClassName()||'';
        const memo=getSelectedHistoryMemoForDesk();
        if(memo && !omitOversizeMemo) {
            const note=document.createElement('div');
            note.className='print-history-note';
            note.textContent=memo;
            desk.classList.add('bp-desk-with-note');
            // Center the pair as a group; their text baselines align independently of the desk.
            const pair=document.createElement('div');
            pair.className='bp-desk-labels';
            pair.append(title,note);
            desk.append(pair);
        }
        const cfg=getRenderConfig();
        issues=contrast.analyze(cfg,inactiveSeats,getGenderBorderStyle).issues;
        root.classList.toggle('print-dark-ink',dark && issues.length>0);
    };
    const filename=buildPrintFilenameBase;
    buildPrintFilenameBase=function() {
        return omitOversizeMemo ? sanitizePrintFilenamePart(getCurrentClassName())||'SekiGae' : filename();
    };

    // Called synchronously at actual paper dimensions, before the seat grid takes its share of the page.
    fitPrintDeskClassName=function() {
        const label=root.querySelector('.print-class-name-in-desk');
        if(!label) return;
        const desk=label.closest('.print-desk-class');
        const ctx=getSeatMeasureCtx(), family=getComputedStyle(label).fontFamily;
        ctx.font='bold 100px '+family;
        const natural=ctx.measureText(label.textContent).width;
        const memo=desk.querySelector('.print-history-note');
        // Measure the physical frame, not the preview's transformed box or the label's
        // previous fitted width. A long class name must leave space for the note.
        // The frame is content-sized; reset a previous fit before measuring it again.
        desk.style.fontSize='16px';
        const style=getComputedStyle(desk);
        const inside=desk.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
        const titleBudget=memo ? inside*.70 : inside;
        const titlePx=Math.min(16,100*Math.max(1,titleBudget-2)/Math.max(1,natural));
        const setSize=px=>{desk.style.fontSize=px+'px';};
        setSize(titlePx);
        oversizedMemo=false;
        if(!memo) return;
        const fits=()=>memo.scrollHeight<=memo.clientHeight+1 && memo.scrollWidth<=memo.clientWidth+1;
        if(fits()) return;
        // Imported memos can exceed today's input limit. Never shrink a normal title just to print tiny text;
        // prefer the existing print-only omit/retry path once the memo would need to go below 8pt.
        let lo=Math.min(titlePx,(8*96/72)/.8), hi=titlePx;
        setSize(lo);
        if(!fits()) {oversizedMemo=true;return;}
        for(let i=0;i<7;i++) {
            const mid=(lo+hi)/2;setSize(mid);
            if(fits()) lo=mid; else hi=mid;
        }
        setSize(lo);
    };

    const fitSeats=fitAllPrintSeatsSync;
    fitAllPrintSeatsSync=function() {
        const names=[...root.querySelectorAll('[data-row-key="name"] .seat-fixed-text')];
        // Native print and a preview refit can run more than once on the same DOM. Always start from the raw string.
        for(const name of names) if(originalNames.has(name)) {
            name.textContent=originalNames.get(name);
            name.classList.remove('bp-name-two');
            originalNames.delete(name);
        }
        fitSeats();
        const ref=computePrintGridNameRefPx();
        if(ref===null) return;
        const ctx=getSeatMeasureCtx();
        for(const name of names) {
            const raw=name.textContent, row=name.parentElement;
            const onePx=parseFloat(name.style.fontSize);
            if(!raw || !Number.isFinite(onePx) || onePx>=ref*.87) continue;
            const box=getRowContentBox(row), family=getComputedStyle(name).fontFamily;
            ctx.font='bold 100px '+family;
            const pick=chooseNameLines(raw,{width:Math.max(1,box.w-SEAT_FIT_SAFETY_PX),height:box.h,
                lineHeight:1.15,cap:ref,onePx,em:s=>ctx.measureText(s).width/100});
            if(!pick) continue;
            name.textContent=pick.lines.join('\n');
            name.classList.add('bp-name-two');
            const range=document.createRange();range.selectNodeContents(name);
            const rowRect=row.getBoundingClientRect();
            let px=pick.px, accepted=false;
            while(px>=onePx*1.10) {
                name.style.fontSize=px+'px';
                const glyph=range.getBoundingClientRect();
                if(name.scrollWidth<=name.clientWidth+1 && glyph.left>=rowRect.left-.25 &&
                    glyph.right<=rowRect.right+.25 && glyph.top>=rowRect.top-.25 && glyph.bottom<=rowRect.bottom+.25) {
                    accepted=true;break;
                }
                px*=.96;
            }
            if(accepted) originalNames.set(name,raw);
            else {
                name.textContent=raw;name.classList.remove('bp-name-two');name.style.fontSize=onePx+'px';
            }
        }
    };

    const darkButton=document.createElement('button');
    darkButton.type='button'; darkButton.className='btn btn-outline bp-print-option';
    darkButton.id='bp-print-dark';
    darkButton.addEventListener('click',()=>{
        dark=!dark; root.classList.toggle('print-dark-ink',dark); updatePrintAdvice(); darkButton.focus({preventScroll:true});
    });
    const omitButton=document.createElement('button');
    omitButton.type='button'; omitButton.className='btn btn-outline bp-print-option';omitButton.id='bp-print-memo';
    omitButton.addEventListener('click',()=>{
        omitOversizeMemo=!omitOversizeMemo; renderPrintLayout();
        requestAnimationFrame(()=>requestAnimationFrame(()=>omitButton.focus({preventScroll:true})));
    });
    const nativeAdvice=updatePrintAdvice;
    updatePrintAdvice=function() {
        const active=document.activeElement;
        nativeAdvice();
        const messages=[notice.textContent].filter(Boolean);
        const bounds=getGridBoundaries(), small=[];
        const names=root.querySelectorAll('[data-row-key="name"] .seat-fixed-text');
        for(const el of names) {
            if(parseFloat(el.style.fontSize)*.75>=8) continue;
            const seat=el.closest('.print-seat');
            const r=bounds.currMinR+(parseInt(seat.style.gridRow,10)-1)/2;
            const c=bounds.currMinC+(parseInt(seat.style.gridColumn,10)-1)/2;
            small.push(getSeatLabel(r*NUM_COLS+c));
        }
        const detail=small.length>4 && small.length<names.length;
        if(small.length) messages.push(small.length>4 && small.length===names.length
            ? '氏名を印刷する'+small.length+'席すべてで氏名が8pt未満です。'
            : '氏名が8pt未満の席：'+small.slice(0,4).join('、')+(detail?' ほか'+(small.length-4)+'席':''));
        if(detail) {
            const v=small.join('、');
            if(smallList.textContent!==v) allSmall.open=false;
            smallList.textContent=v;
            expandSmall.textContent='該当する'+small.length+'席をすべて見る';
        }
        if(oversizedMemo) messages.push('履歴メモが教卓枠の2行に収まりません。短くするか、今回の印刷から外してください。');
        if(omitOversizeMemo) messages.push('今回は履歴メモを用紙と保存候補名から外しています。');
        if(issues.length) {
            const labels=SEAT_LAYOUT_FIXED_META.filter(f=>issues.some(i=>i.key===f.key)).map(f=>f.label);
            messages.push(dark ? '今回の印刷だけ文字を濃くしています。' : '背景に対して文字色が薄い項目：'+labels.join('、'));
        }
        notice.textContent=messages.join(' ／ ');
        notice.hidden=!messages.length;
        if(detail) notice.append(allSmall);
        if(issues.length) {
            darkButton.textContent=dark?'元の文字色に戻す':'今回の印刷だけ文字を濃くする';
            darkButton.setAttribute('aria-pressed',String(dark));notice.append(darkButton);
        }
        if(oversizedMemo || omitOversizeMemo) {
            omitButton.textContent=omitOversizeMemo?'履歴メモを戻す':'今回の印刷からメモを外す';
            omitButton.setAttribute('aria-pressed',String(omitOversizeMemo));notice.append(omitButton);
        }
        if((active===darkButton || active===omitButton || active===expandSmall) && active.isConnected) active.focus({preventScroll:true});
    };
    // A pathological legacy/backup memo cannot silently turn into a clipped, misleading print.
    const prepare=preparePrintSheet;
    preparePrintSheet=function() {
        document.body.classList.remove('bp-print-memo-blocked');
        const error=prepare();
        if(error || !oversizedMemo) return error;
        restorePrintScreenState();
        document.body.classList.add('bp-print-memo-blocked');
        return '履歴メモが教卓枠に収まりません。印刷プレビューでメモを外すか、履歴のメモを短くしてください。';
    };
    window.addEventListener('afterprint',()=>document.body.classList.remove('bp-print-memo-blocked'));
    function resetSession() {
        dark=false; omitOversizeMemo=false; oversizedMemo=false; issues=[]; contrast.reset();
        root.classList.remove('print-dark-ink'); document.body.classList.remove('bp-print-memo-blocked');
        notice.replaceChildren(); notice.hidden=true; allSmall.open=false;
    }
    const toggle=togglePrintMode;
    togglePrintMode=function() {
        const wasOpen=document.body.classList.contains('print-mode');
        if(!wasOpen) resetSession();
        toggle();
        if(wasOpen && !document.body.classList.contains('print-mode')) resetSession();
    };
})();
