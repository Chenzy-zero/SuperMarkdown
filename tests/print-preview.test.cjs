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
