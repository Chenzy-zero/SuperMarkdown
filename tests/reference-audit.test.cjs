const test=require('node:test');
const assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');
const path=require('node:path');
require(path.join(path.dirname(require.resolve('vditor')), 'js/lute/lute.min.js'));
const lute=global.Lute.New();
test('extracts distinct local and external links from inert parsed output',async()=>{
  const {collectWorkspaceReferences}=await import('../src/app/reference-audit.mjs');
  const dom=new JSDOM('').window.document;
  const parsed=collectWorkspaceReferences([{id:'a.md',revision:'r',content:'text'}],
    ()=>'<a href="b.md">link</a><img src="a.assets/i.png"><img src="a.assets/i.png"><a href="https://example.com">external</a><pre><code>&lt;img src="fake"&gt;</code></pre>',dom);
  assert.equal(parsed.count,3);
  assert.deepEqual(parsed.groups[0].references,[{kind:'link',path:'b.md'},{kind:'image',path:'a.assets/i.png'},{kind:'link',path:'https://example.com'}]);
  assert.equal(parsed.groups[0].revision,'r');
});
test('caps references and reports parse failures without orphan claims',async()=>{
  const {collectWorkspaceReferences,formatWorkspaceReferences}=await import('../src/app/reference-audit.mjs');
  const dom=new JSDOM('').window.document;
  const docs=[{id:'bad.md',revision:'r',content:'bad'},{id:'a.md',revision:'s',content:'good'}];
  const parsed=collectWorkspaceReferences(docs,s=>{if(s==='bad')throw Error('bad');return Array.from({length:520},(_,i)=>'<a href="x'+i+'.md">x</a>').join('');},dom);
  assert.equal(parsed.count,512); assert.equal(parsed.truncated,true); assert.equal(parsed.parseFailures,1);
  const report=formatWorkspaceReferences({documents:docs,skipped:0,truncated:false},parsed,{references:[],staleDocuments:0},'a.md');
  assert.match(report,/结果不完整/); assert.match(report,/不代表没有其他引用/);
});
test('reverse references filter target without confusing other missing links',async()=>{
  const {formatWorkspaceReferences}=await import('../src/app/reference-audit.mjs');
  const report=formatWorkspaceReferences({documents:[{}],skipped:0,truncated:false},{parseFailures:0,truncated:false},
    {references:[{source:'a.md',targetId:'Docs/B.md',path:'Docs/B.md',kind:'link',status:'exists'},{source:'c.md',targetId:'other.png',path:'other.png',kind:'image',status:'missing'}],staleDocuments:0},'docs/b.md');
  assert.match(report,/a\.md → Docs\/B\.md/);assert.doesNotMatch(report,/c\.md → other/);
});

test('actual Lute recognizes inline and reference links but not fenced examples',async()=>{
  const {collectWorkspaceReferences}=await import('../src/app/reference-audit.mjs');
  const dom=new JSDOM('').window.document;
  const content=['正文 [链接](docs/b.md#section)','', '![图片][p]','','[p]: a.assets/i.png','', '\x60\x60\x60md','[not](fake.md)','\x60\x60\x60'].join('\n');
  const parsed=collectWorkspaceReferences([{id:'a.md',revision:'r',content},{id:'empty.md',revision:'s',content:'plain text'}],s=>lute.Md2HTML(s),dom);
  assert.deepEqual(parsed.groups[0].references,[{kind:'link',path:'docs/b.md#section'},{kind:'image',path:'a.assets/i.png'}]);
  assert.deepEqual(parsed.groups[1],{id:'empty.md',revision:'s',references:[]});
  assert.equal(dom.querySelectorAll('img,a').length,0);
});

test('operation impact lists distinct other sources and flags incomplete or dirty snapshots',async()=>{
  const {summarizeOperationImpact,unavailableOperationImpact}=await import('../src/app/reference-audit.mjs');
  const inventory={documents:[{}],skipped:0,truncated:false}, parsed={truncated:false,parseFailures:0};
  const refs=[{source:'b.md',targetId:'A.md',status:'exists'},{source:'b.md',targetId:'a.md',status:'exists'},{source:'a.md',targetId:'a.md',status:'exists'}];
  const impact=summarizeOperationImpact(inventory,parsed,{references:refs,staleDocuments:0},'a.md');
  assert.equal(impact.requiresAck,true);assert.match(impact.text,/1 个其他文档/);assert.match(impact.text,/b\.md/);
  const empty={references:[],staleDocuments:0};
  assert.equal(summarizeOperationImpact(inventory,parsed,empty,'a.md').requiresAck,false);
  assert.equal(summarizeOperationImpact(inventory,parsed,empty,'a.md',1).requiresAck,true);
  assert.equal(summarizeOperationImpact({...inventory,truncated:true},parsed,empty,'a.md').requiresAck,true);
  assert.equal(unavailableOperationImpact().requiresAck,true);
});


test('recovery provenance and conservative asset classification',async()=>{
  const {collectWorkspaceReferences,classifyAssetCandidates,summarizeOperationImpact}=await import('../src/app/reference-audit.mjs');
  const dom=new JSDOM('').window.document;
  const documents=[{id:'docs/a.md',revision:'r',content:'backup',backupToken:'token'}];
  const parsed=collectWorkspaceReferences(documents,()=>'<img src="a.assets/i.png">',dom);
  assert.equal(parsed.groups[0].backupToken,'token');
  const assets=['p','s','r','c','u'].map(id=>({id:id+'.png',inspection:id==='u'?'unknown':'valid_header'}));
  const ref=(source,targetId,backupToken)=>({source,targetId,status:'exists',backupToken});
  const checked={staleDocuments:0,references:[ref('old.md','p.png','token'),ref('a.md','S.png'),ref('b.md','s.png'),ref('a.md','r.png')]};
  const inventory={documents,assets:assets.slice(0,4),skipped:0,truncated:false};
  const states=(inv,open=0)=>classifyAssetCandidates(inv,parsed,checked,open).map(r=>r.state);
  assert.deepEqual(states(inventory),['protected','shared','referenced','candidate']);
  assert.deepEqual(states({...inventory,assets,skipped:1}),['protected','shared','referenced','uncertain','unsupported']);
  assert.equal(states(inventory,1)[3],'uncertain');
  assert.equal(summarizeOperationImpact(inventory,parsed,{staleDocuments:0,references:[ref('a.md','a.md','token')]},'a.md').requiresAck,true);
  assert.equal(classifyAssetCandidates(inventory,parsed,{...checked,references:[...checked.references,{status:'external',path:'file:///C:/other.png'}]})[3].state,'uncertain');
});
