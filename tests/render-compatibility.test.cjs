const test = require('node:test');
const assert = require('node:assert/strict');

test('relative image references preserve source and use read-only reader', async () => {
  const {hydrateManagedImages,isLocalImagePath} = await import('../src/app/image-assets.mjs');
  for (const p of ['images/collaboration.jpg','./images/workflow.png','../images/a.jpeg','images/%E4%B8%AD%20a.png']) assert.ok(isLocalImagePath(p),p);
  for (const p of ['https://x/a.png','/a.png','C:/a.png','a.svg','a%5Cb.png']) assert.equal(isLocalImagePath(p),false,p);
  const path = 'images/collaboration.jpg';
  const image = {style:{},dataset:{},isConnected:true,getAttribute: n=>n==='src'?path:null};
  const root = {querySelectorAll:()=>[image],contains:()=>true};
  await hydrateManagedImages(root,'document',()=>{throw Error('incorrect reader')},()=>{},()=>true,async req=>{
    assert.equal(req.relativePath,path);
    return {mime:'image/jpeg',bytes:[255,216,255]};
  });
  assert.match(image.style.content,/data:image\/jpeg;base64/);
  assert.equal(image.getAttribute('src'),path);
});
test('Mermaid renderer blocks overrides and serializes strict rendering to image URLs', async()=>{
  const {renderMermaid,isSafeMermaidSource}=await import('../src/app/diagram-render.mjs');
  for(const s of ['%%{init: {}}%%\ngraph TD','---\nconfig: {}\n---','graph TD\n click A callback']) assert.equal(isSafeMermaidSource(s),false);
  const options=[], ids=[];
  const fake={initialize:o=>options.push(o),render:async id=>{ids.push(id);return {svg:'<svg xmlns="http://www.w3.org/2000/svg"></svg>'}}};
  const results=await Promise.all([renderMermaid('flowchart TD\n A-->B',fake),renderMermaid('sequenceDiagram\n A->>B: hi',fake)]);
  assert.ok(results.every(u=>u.startsWith('data:image/svg+xml;charset=utf-8,')));
  assert.ok(options.every(o=>o.securityLevel==='strict'&&!o.htmlLabels));
  assert.notEqual(ids[0],ids[1]);
  await assert.rejects(renderMermaid('%%{init:{}}%%',fake));
});
