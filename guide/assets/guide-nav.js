(() => {
 'use strict';
 const d = document.getElementById('zoom-dialog'), img = document.getElementById('zoom-img'), cap = document.getElementById('zoom-cap'), close = document.getElementById('zoom-close'), pan = d.querySelector('.pan');
 let opener = null;
 function size(mode) {
   pan.classList.toggle('native',mode==='native');
   d.querySelectorAll('[data-size]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.size===mode)));
   pan.scrollTo(0,0);
 }
 function open(btn) {
   opener=btn; const source=btn.querySelector('img');
   img.alt=source.alt;img.src=source.getAttribute('src');
   img.width=source.width;img.height=source.height;
   pan.style.setProperty('--native',source.getAttribute('width')+'px');
   cap.textContent=btn.closest('figure').querySelector('figcaption').textContent.trim();
   if (d.showModal) { d.showModal(); } else { d.setAttribute('open',''); }
   size('fit');close.focus({preventScroll:true});
 }
 function finish() {
   img.removeAttribute('src');img.alt='';
   if(opener){opener.focus({preventScroll:true});opener=null;}
 }
 close.addEventListener('click',()=>{ if(d.close)d.close();else {d.removeAttribute('open');finish();} });
 d.addEventListener('close',finish);
 d.addEventListener('cancel',()=>{if(!d.close){d.removeAttribute('open');finish();}});
 d.addEventListener('click',e=>{if(e.target===d&&d.close){const r=d.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close();}});
 d.querySelectorAll('[data-size]').forEach(btn=>btn.addEventListener('click',()=>size(btn.dataset.size)));
 document.querySelectorAll('[data-zoom]').forEach(btn=>btn.addEventListener('click',()=>open(btn)));
 function revealHash(shouldScroll=true){
   const id=location.hash.slice(1);
   if(!id)return;
   let node=document.getElementById(id); if(!node)return;
   let p=node.closest('details');
   // Keep prior expanded chapters; open nested ones only if necessary.
   while(p){p.open=true;p=p.parentElement.closest('details');}
   if(shouldScroll)requestAnimationFrame(()=>node.scrollIntoView({block:'start',behavior:'instant'}));
 }
 window.addEventListener('hashchange',()=>revealHash());
 // Same-fragment clicks do not fire hashchange; make their behavior consistent.
 document.querySelectorAll('a[href^="#"]').forEach(a=>a.addEventListener('click',()=>{const id=a.hash.slice(1),node=document.getElementById(id);if(!node)return;let p=node.closest('details');while(p){p.open=true;p=p.parentElement.closest('details');}if(location.hash===a.hash)requestAnimationFrame(()=>node.scrollIntoView({block:'start'}));}));
 if(location.hash)revealHash();
})();
