const test=require('node:test');
const assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');
test('print options are allowlisted with wrapping and repeating headers',async()=>{
 const {printCss}=await import('../src/app/html-export.mjs');
 assert.match(printCss({paper:'A4',margin:'normal'}),/@page \{ size: A4; margin: 18mm/);
 assert.match(printCss({paper:'Letter',margin:'wide'}),/@page \{ size: Letter; margin: 25mm/);
 const invalid=printCss({paper:'evil{}',margin:'url(https://evil.test)'});
 assert.doesNotMatch(invalid,/evil/);assert.match(invalid,/white-space:pre-wrap/);
 assert.match(invalid,/thead\{display:table-header-group/);
 assert.match(invalid,/pre,blockquote,table\{break-inside:auto/);
});
test('print option changes preserve sanitized snapshot, links, Chinese and image bytes',async()=>{
 const {buildStandaloneHtml}=await import('../src/app/html-export.mjs');
 const {withPrintOptions}=await import('../src/app/print-preview.mjs');
 const dom=new JSDOM('').window.document;
 const snapshot=await buildStandaloneHtml({markdown:'中文',title:'中文',document:dom,
 renderMarkdown:()=>'<h1>中文</h1><a href="https://example.com">链接</a><img src="a.png"><script>alert(1)</script>',
 documentKey:'A',readImage:async()=>({mime:'image/png',bytes:[137,80,78,71,13,10,26,10]})});
 const old=new JSDOM(snapshot.html).window.document;
 const changed=new JSDOM(withPrintOptions(snapshot.html,{paper:'Letter',margin:'narrow'},dom)).window.document;
 assert.equal(old.body.innerHTML,changed.body.innerHTML);
 assert.equal(changed.querySelector('a').getAttribute('href'),'https://example.com');
 assert.equal(changed.querySelector('img').src,old.querySelector('img').src);
 assert.equal(changed.querySelectorAll('script,iframe,object,embed').length,0);
 assert.match(changed.querySelector('style').textContent,/size: Letter; margin: 12mm/);
 assert.throws(()=>withPrintOptions('<html><head><style></style></head><body><script>x</script></body></html>',{},dom));
});


test('image height follows paper and margin, preserving Chinese font fallback',async()=>{
 const {printCss}=await import('../src/app/html-export.mjs');
 assert.match(printCss({paper:'A4',margin:'wide'}),/max-height:239mm/);
 assert.match(printCss({paper:'Letter',margin:'wide'}),/max-height:221\.39999999999998mm|max-height:221\.4mm/);
 assert.match(printCss(),/Microsoft YaHei.*DengXian.*SimSun/);
});

async function fixture(exportPdf) {
 const {bindPrintPreview}=await import('../src/app/print-preview.mjs');
 const dom=new JSDOM('').window.document;
 const handlers={}, dialogEvents={},errors=[];
 const dialog={open:false,showModal(){this.open=true;},close(){this.open=false;dialogEvents.close?.();},addEventListener(k,fn){dialogEvents[k]=fn;}};
 const page=new JSDOM('<html><body><article>原始正文</article></body></html>').window.document;
 const frame={contentDocument:page,addEventListener(k,fn){handlers[k]=fn;},removeAttribute(){this.srcdoc='';},
  set srcdoc(v){this._srcdoc=v;page.documentElement.dataset.printGeneration=/data-print-generation="(\d+)"/.exec(v)?.[1]||'';},
  get srcdoc(){return this._srcdoc;}};
 const paper={},margin={},title={},note={},confirm={},close={};
 const api=bindPrintPreview({dialog,frame,paper,margin,title,note,confirm,close,exportPdf,onError:e=>errors.push(e.message),dom});
 return {api,dialog,frame,paper,margin,note,confirm,close,errors,handlers,dialogEvents,page};
}
const snapshot={html:'<!doctype html>\n<html><head><style></style></head><body><article>原始正文</article></body></html>',title:'中文.md',intent:'pdf'};
test('direct export uses the preview snapshot and selected settings, serializes clicks, reports actual path',async()=>{
 let resolve,requests=[];
 const f=await fixture(req=>{requests.push(req);return new Promise(r=>{resolve=r;});});
 f.api.open(snapshot);assert.equal(f.confirm.disabled,true);
 await f.handlers.load();assert.equal(f.confirm.disabled,false);
 f.paper.value='Letter';f.margin.value='wide';f.paper.onchange();
 assert.equal(f.confirm.disabled,true);await f.handlers.load();
 const pending=f.confirm.onclick();await f.confirm.onclick();f.close.onclick();
 assert.equal(requests.length,1);assert.equal(f.dialog.open,true);assert.equal(f.paper.disabled,true);
 assert.equal(requests[0].paper,'Letter');assert.equal(requests[0].margin,'wide');
 assert.match(requests[0].html,/原始正文/);
 resolve('C:/test/中文.pdf');await pending;
 assert.match(f.note.textContent,/已导出 PDF：C:/);assert.equal(f.confirm.disabled,false);
});
test('native cancellation and failure do not report success and allow retry',async()=>{
 let n=0;const f=await fixture(async()=>{if(++n===1)return null;throw Error('目标已存在');});
 f.api.open(snapshot);await f.handlers.load();await f.confirm.onclick();
 assert.match(f.note.textContent,/已取消 PDF 导出/);
 await f.confirm.onclick();assert.match(f.note.textContent,/导出失败.*目标已存在/);
 assert.equal(f.errors.length,1);assert.equal(f.confirm.disabled,false);
 f.close.onclick();assert.equal(f.dialog.open,false);
});
test('stale image decode after preview replacement cannot enable a newer preview',async()=>{
 const f=await fixture(async()=>null);f.api.open(snapshot);
 let release;const img=f.page.createElement('img');img.decode=()=>new Promise(r=>{release=r;});f.page.body.append(img);
 const old=f.handlers.load();f.paper.value='Letter';f.paper.onchange();release();await old;
 assert.equal(f.confirm.disabled,true);img.remove();await f.handlers.load();assert.equal(f.confirm.disabled,false);
});
