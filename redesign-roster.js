// Presentation of the redesign's draft roster; the shared editor owns undo and persistent state.
const SekiRoster = (() => {
    const fields = tr => Array.from(tr.querySelectorAll('td[contenteditable="true"]'));
    function identity(tr) {
        const cells=fields(tr);
        const id=cells[0].innerText.trim(), name=cells[1].innerText.trim();
        return [id || (tr.sectionRowIndex+1)+'行目（番号未入力）', name || '氏名未入力'].join('　');
    }
    function labelRow(tr) {
        const btn=tr.querySelector('.btn-icon-trash');
        if (btn && !btn.disabled) btn.setAttribute('aria-label',identity(tr)+'：編集表から外す');
    }
    let fitToggledTable = null;
    function setDeleteMode(tbody, enabled) {
        const table=tbody?.closest('table');
        if (!table) return;
        const button=document.getElementById('btn-roster-delete-mode');
        button.setAttribute('aria-pressed',String(enabled));
        const changed=table.classList.contains('roster-removing')!==enabled;
        table.classList.toggle('roster-removing',enabled);
        for (const row of tbody.rows) {
            const action=row.querySelector('.col-actions');
            const btn=action.querySelector('button');
            if (enabled && action.cellIndex!==2) row.insertBefore(action, row.cells[2]);
            if (!enabled && action!==row.lastElementChild) row.append(action);
            btn.disabled=!enabled;
            if (enabled) labelRow(row);
        }
        if (changed) fitToggledTable?.();
    }
    async function confirmRemove(tr, btn) {
        const body=tr.parentElement, i=tr.sectionRowIndex, label=identity(tr);
        if (!rosterDeleteMode || body!==getRosterTableBody() || appDialogPending) return;
        // Safari does not focus a button on pointer click. Restore the exact row on cancel.
        btn.focus({preventScroll:true});
        const dialog=document.getElementById('app-dialog');
        dialog.classList.add('roster-remove-confirm');
        let accepted;
        try { accepted=await appConfirm(label+'\nこの行を編集表から外しますか？','編集表から外す'); }
        finally { dialog.classList.remove('roster-remove-confirm'); }
        if (!accepted || !rosterDeleteMode || tr.parentElement!==body || identity(tr)!==label) return;
        deleteRosterTableRow(tr);
        (body.rows[Math.min(i,body.rows.length-1)]?.querySelector('.btn-icon-trash') || document.getElementById('btn-roster-delete-mode')).focus();
    }
    function initSizing(scroll) {
        const table=scroll.querySelector('table'), tbody=table.tBodies[0];
        const headers=[...table.tHead.rows[0].cells].filter(c=>!c.classList.contains('col-actions'));
        const context=document.createElement('canvas').getContext('2d');
        // Name/kana are usable text widths (no padding/borders). Other columns include padding.
        const min=[3.6,6.5,8.5,3.1,4.7,4.7,6], max=[6.2,11,16,4,12,12,18];
        const measurePadding=[12,0,0,16,16,16,16];
        const shortLandscape=matchMedia('(orientation: landscape) and (max-height: 540px)');
        let sizes=min.slice(), pending=0, needsMeasure=true;
        function layout() {
            pending=0;
            if (!scroll.clientWidth) return;
            const em=parseFloat(getComputedStyle(table).fontSize) || 14;
            if (needsMeasure) {
                sizes=min.slice();
                if (context) {
                    context.font=em+'px '+getComputedStyle(table).fontFamily;
                    for (const row of tbody.rows) fields(row).forEach((c,j)=>{
                        // Once capped, the remainder of a long value cannot widen its column.
                        if (sizes[j]<max[j]) sizes[j]=Math.min(max[j],Math.max(sizes[j],
                            (context.measureText(c.textContent.slice(0,96)).width+measurePadding[j])/em));
                    });
                }
                needsMeasure=false;
            }
            const widths=sizes.slice(), action=table.classList.contains('roster-removing')?44:0;
            const available=scroll.clientWidth;
            // Use the actual table viewport, not the window width (desktop has a sidebar).
            const caps=available<480?[7.5,10.5]
                :available<760 || (available<960 && shortLandscape.matches)?[8.5,11.5]
                :available<960?[9.5,13.5]:[11,16];
            for (const i of [1,2]) {
                const style=getComputedStyle(headers[i]);
                const inset=['paddingLeft','paddingRight','borderLeftWidth','borderRightWidth']
                    .reduce((px, side)=>px+parseFloat(style[side]),0);
                widths[i]=Math.min(widths[i],caps[i-1])+inset/em;
            }
            if (available<600) widths[0]=Math.min(widths[0],5.4);
            let free=(available-action)/em-widths.reduce((a,b)=>a+b,0);
            // Spare space helps attributes, without stretching the name/kana columns.
            for (let step=0;step<3 && free>0.05;step++) {
                const keys=[4,5,6].filter(i=>widths[i]<max[i]-0.01);
                if (!keys.length) break;
                const share=free/keys.length;
                for(const i of keys) {const add=Math.min(share,max[i]-widths[i]); widths[i]+=add; free-=add;}
            }
            const px=widths.map(w=>Math.round(w*em));
            headers.forEach((h,i)=>h.style.width=px[i]+'px');
            table.style.setProperty('--roster-width',(px.reduce((a,b)=>a+b,action))+'px');
        }
        const schedule=(measure=false)=>{needsMeasure ||= measure;if (!pending) pending=requestAnimationFrame(layout);};
        // Observe row-list changes (load/import/undo), never text mutations while typing.
        new MutationObserver(()=>schedule(true)).observe(tbody,{childList:true});
        // Apply committed edits on roster reentry, even if both tab switches occur between frames.
        const tab=scroll.closest('.tab-content');
        new MutationObserver(()=>{
            if (tab.classList.contains('active')) schedule(true);
        }).observe(tab,{attributes:true,attributeFilter:['class']});
        // Include/remove the action width before the very next interaction, not one frame later.
        fitToggledTable=()=>{if(pending) cancelAnimationFrame(pending);layout();};
        let previousWidth=-1;
        new ResizeObserver(()=>{if(scroll.clientWidth!==previousWidth){previousWidth=scroll.clientWidth;schedule();}}).observe(scroll);
        shortLandscape.addEventListener('change',()=>schedule());
        // Keep an edited long cell expanded for this draft row's lifetime.
        // Shrinking it on blur can move a trash button between pointerdown and click.
        tbody.addEventListener('focusin',e=>e.target.closest('td[contenteditable="true"]')?.classList.add('roster-open-value'));
        tbody.addEventListener('input',e=>{const row=e.target.closest('tr');if(row && table.classList.contains('roster-removing')) labelRow(row);});
        schedule(true);
    }
    return {setDeleteMode,confirmRemove,labelRow,initSizing};
})();
