// Read-only number-order diagrams for the redesign. The native radio inputs
// remain the only settings; only executeSort creates an actual candidate.
(() => {
    'use strict';
    if (document.body.inert || !window.onload) return;
    const dialog = document.getElementById('sort-modal-overlay');
    const get = id => document.getElementById('b-order-'+id);
    const lane = (i,c,dir) => dir==='side' ? Math.floor(i/c) : i%c;
    function firstTurn(route,c,dir) {
        return route.length ? route.findIndex(i => lane(i,c,dir)!==lane(route[0],c,dir)) : -1;
    }
    function describe(route,c,dir) {
        if (!route.length) return '配置する席はありません。';
        const turn = firstTurn(route,c,dir);
        return '1番目は '+getSeatLabel(route[0])+'。'+(turn<0 ? '次の列・行には移りません。' :
            (turn+1)+'番目で '+getSeatLabel(route[turn])+' へ移ります。');
    }
    function diagram(root, cols, rows, blocked, route, dir, pattern) {
        const id = root.id, W=30, H=26, pad=4;
        const svgWidth=cols*W+2*pad, svgHeight=rows*H+2*pad;
        const point = i => [
            pad+((isStudentView ? cols-1-i%cols : i%cols)+.5)*W,
            pad+((isStudentView ? Math.floor(i/cols) : rows-1-Math.floor(i/cols))+.5)*H
        ];
        const turn=firstTurn(route,cols,dir);
        // Trace one pass, its transition, and the beginning of the next pass.
        const end=turn<0 ? route.length : (turn+1<route.length &&
            lane(route[turn+1],cols,dir)===lane(route[turn],cols,dir) ? turn+2 : turn+1);
        const traced=new Set(route.slice(0,end));
        let cells='', lines='', labels='';
        for (let i=0;i<cols*rows;i++) {
            const [x,y]=point(i);
            cells+='<rect x="'+(x-12)+'" y="'+(y-10)+'" width="24" height="20" rx="3" fill="'+
                (blocked.has(i)?'url(#'+id+'-off)':traced.has(i)?'#dcecff':'#f4f7fa')+
                '" stroke="'+(traced.has(i)?'#85a8c8':'#cbd5e1')+'"/>';
        }
        const marked = new Set([0,1,turn].filter(i=>i>=0 && i<end));
        for (let j=1;j<end;j++) {
            const [x,y]=point(route[j-1]), [u,v]=point(route[j]);
            const len=Math.hypot(u-x,v-y), dx=(u-x)/len, dy=(v-y)/len;
            const from=marked.has(j-1)?10:2, to=marked.has(j)?11:3;
            const ex=u-dx*to, ey=v-dy*to;
            const crossing=j===turn;
            lines+='<path d="M'+(x+dx*from)+' '+(y+dy*from)+'L'+ex+' '+ey+'"'+
                (crossing && pattern==='z'?' stroke-dasharray="3 3"':'')+'/>';
            // Do not suggest intermediate inactive desks are stops. Only the destination gets a tip.
            lines+='<path d="M'+(ex-4*dx+3*dy)+' '+(ey-4*dy-3*dx)+'L'+ex+' '+ey+'L'+
                (ex-4*dx-3*dy)+' '+(ey-4*dy+3*dx)+'"/>';
        }
        for (const j of marked) {
            const [x,y]=point(route[j]);
            labels+='<circle cx="'+x+'" cy="'+y+'" r="8.6" fill="'+(j===0?'#1557a5':'#fff')+
                '" stroke="#1557a5" stroke-width="'+(j===0?2.5:1.5)+'"/>'+
                '<text x="'+x+'" y="'+(y+4)+'" text-anchor="middle" font-size="12" font-weight="700" fill="'+
                (j===0?'white':'#12477e')+'">'+(j+1)+'</text>';
        }
        const desk='<span class="b-order-desk">教卓</span>';
        const svg='<svg aria-hidden="true" focusable="false" viewBox="0 0 '+svgWidth+' '+svgHeight+'" style="max-width:'+svgWidth+'px"><defs>'+
            '<pattern id="'+id+'-off" width="6" height="6" patternUnits="userSpaceOnUse"><rect width="6" height="6" fill="#e5eaf0"/>'+
            '<path d="M-1 1l2-2M0 6l6-6M5 7l2-2" stroke="#98a6b3"/></pattern></defs>'+
            cells+'<g fill="none" stroke="#2161a6" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">'+
            lines+'</g>'+labels+'</svg>';
        root.innerHTML=isStudentView?desk+svg:svg+desk;
    }
    let previous='';
    function refresh(force=false) {
        if (dialog.style.display!=='flex') return;
        const left=get('left'), width=left.clientWidth;
        if (!width) return; // ResizeObserver fires once the native dialog has opened.
        const side=getCheckedRadioValue('sort-start'), dir=getCheckedRadioValue('sort-dir'), pattern=getCheckedRadioValue('sort-pattern');
        const compact = width/(NUM_COLS+0.3)<20;
        const key=[side,dir,pattern,compact,NUM_COLS,NUM_ROWS,isStudentView,currentStudents.length,[...inactiveSeats].join('-')].join(':');
        if (!force && previous===key) return;
        previous=key;
        const actual={};
        for (const start of ['left','right']) {
            const route=numberOrderRoute(NUM_COLS,NUM_ROWS,inactiveSeats,start,dir,pattern).slice(0,currentStudents.length);
            actual[start]=route;
            get('desc-'+start).textContent='このクラス：'+describe(route,NUM_COLS,dir);
            if (compact) {
                const empty=new Set();
                diagram(get(start),4,3,empty,numberOrderRoute(4,3,empty,start,dir,pattern),dir,pattern);
            } else diagram(get(start),NUM_COLS,NUM_ROWS,inactiveSeats,route,dir,pattern);
        }
        get('kind').textContent=compact?'並び方の見本（4列×3行）':'このクラスの座席・数字は並べる順番';
        const detail=dialog.querySelector('.b-order-detail');
        detail.hidden=!compact;
        if (compact) {
            get('detail-title').textContent='このクラスの座席｜'+(side==='left'?'左端から':'右端から');
            diagram(get('actual'),NUM_COLS,NUM_ROWS,inactiveSeats,actual[side],dir,pattern);
        }
    }
    updateSortHighlight=()=>refresh(true); // Do not light the wrong corner on the darkened underlying board.
    dialog.addEventListener('change',()=>refresh());
    new ResizeObserver(()=>refresh()).observe(get('left'));
})();
