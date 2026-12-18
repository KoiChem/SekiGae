const { test } = require('node:test');
const assert = require('node:assert/strict');
const {chooseNameLines} = require('../redesign-paper.js');
const probe = text => Array.from(text).reduce((a,c)=>a+(/[ A-Za-z]/.test(c)?.6:1),0);
const choose=(text, w=100,h=70,px=9)=>chooseNameLines(text,{width:w,height:h,lineHeight:1.12,cap:24,onePx:px,em:probe});
test('only the entire chosen space/dot delimiter run is omitted',()=>{
 for(const sep of [' ','　',' 　',' ・ ','　・　','　・・ ']) {
   const t='マルティネス'+sep+'アレ・ハンドロ';
   assert.deepEqual(choose(t).lines,['マルティネス','アレ・ハンドロ']);
   assert.equal(choose(t,300,100,24),null);
 }
});
test('prefer spaces, then balanced middle dot; another middle dot survives',()=>{
 assert.deepEqual(choose('マルティネス・アレハンドロ・海斗').lines,['マルティネス','アレハンドロ・海斗']);
 assert.deepEqual(choose('マルティネス・アレ ハンドロ・海斗').lines,['マルティネス・アレ','ハンドロ・海斗']);
});
test('already readable or no vertical benefit stays exactly as typed',()=>{
 assert.equal(choose('西・田　春',100,70,24),null);
 assert.equal(choose('マルティネス・アレハンドロ・海斗',100,10,8),null);
});
test('fallback only splits valid graphemes, avoids unwanted line heads and Latin word interiors',()=>{
 for(const name of ['髙𠮷𠮷岡葛󠄀林林田郎','あいうえおか\u3099きくけこ','青木Alexandre三笘']) {
  const r=choose(name,90,70,6); assert.ok(r); assert.equal(r.lines.join(''),name);
  assert.ok(Array.from(new Intl.Segmenter('ja',{granularity:'grapheme'}).segment(name)).some(v=>v.index===r.lines[0].length));
  assert.doesNotMatch(r.lines[1],/^[\p{Mark}・）]/u);
  assert.ok(!(/[A-Za-z]$/.test(r.lines[0]) && /^[A-Za-z]/.test(r.lines[1])));
 }
 const longLatin='Supercalifragilisticexpialidocious';
 assert.equal(choose(longLatin,100,70,5).lines.join(''),longLatin); // No word boundary: preserve glyphs instead of tiny text.
 assert.equal(choose('Alexandre',100,70,14),null);
});
