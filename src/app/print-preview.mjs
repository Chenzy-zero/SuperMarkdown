import { EXPORT_CSS, printCss } from './html-export.mjs';

// Only accepts the sanitized output of buildStandaloneHtml. Paper changes
// replace fixed CSS rather than re-reading the current editor or images.
export function withPrintOptions(html,options,dom=document,generation=null) {
  const parsed=new dom.defaultView.DOMParser().parseFromString(html,'text/html');
  const style=parsed.head.querySelector('style');
  if(!style||parsed.querySelector('script,iframe,object,embed,link,base')) throw new Error('打印快照结构无效。');
  style.textContent=EXPORT_CSS+printCss(options);
  if(generation!==null) parsed.documentElement.dataset.printGeneration=String(generation);
  else delete parsed.documentElement.dataset.printGeneration;
  return '<!doctype html>\n'+parsed.documentElement.outerHTML;
}
export function bindPrintPreview({dialog,frame,paper,margin,title,note,confirm,close,onError,exportPdf,dom=document}) {
  let session=null,generation=0,printing=false,readyGeneration=null;
  function reset(){generation++;session=null;readyGeneration=null;confirm.disabled=true;frame.removeAttribute('srcdoc');}
  function refresh(){
    if(!session||!dialog.open||printing)return;
    const token=String(++generation);
    confirm.disabled=true;readyGeneration=null;
    note.textContent=session.message+'；正在准备打印预览…';
    frame.srcdoc=withPrintOptions(session.html,{paper:paper.value,margin:margin.value},dom,token);
  }
  frame.addEventListener('load',async()=>{
    const current=session,token=String(generation);
    if(!current||!dialog.open)return;
    try{
      const page=frame.contentDocument;
      if(!page||page.documentElement.dataset.printGeneration!==token)return;
      for(const event of ['click','auxclick','submit','dragstart'])page.addEventListener(event,e=>e.preventDefault(),true);
      for(const link of page.querySelectorAll('a'))link.tabIndex=-1;
      const decoded=await Promise.all([...page.images].map(async img=>{try{await img.decode();return true;}catch{return false;}}));
      await page.fonts?.ready;
      if(session!==current||String(generation)!==token||!dialog.open)return;
      const bad=decoded.filter(ok=>!ok).length;
      note.textContent=current.message+(bad?'；'+bad+' 张图片解码失败，请检查预览。':'');
      readyGeneration=token;confirm.disabled=false;
    }catch(error){if(session===current&&String(generation)===token)onError(error);}
  });
  paper.onchange=margin.onchange=()=>{try{refresh();}catch(error){onError(error);}};
  close.onclick=()=>{if(!printing){reset();dialog.close();}};
  dialog.addEventListener('cancel',e=>{if(printing)e.preventDefault();else reset();});
  dialog.addEventListener('close',()=>{if(!dialog.open)reset();});
  confirm.onclick=async()=>{
    if(!session||!dialog.open||confirm.disabled||printing)return;
    const current=session,token=String(generation);
    const page=frame.contentDocument;
    if(!page||page.documentElement.dataset.printGeneration!==token||readyGeneration!==token)return;
    printing=true;confirm.disabled=close.disabled=paper.disabled=margin.disabled=true;
    try{
      if(current.intent==='pdf'&&exportPdf){
        note.textContent='正在生成 PDF，请勿关闭应用…';
        const options={paper:paper.value,margin:margin.value};
        const target=await exportPdf({name:current.title,documentKey:current.documentKey,html:withPrintOptions(current.html,options,dom),...options});
        if(session===current&&dialog.open&&String(generation)===token) note.textContent=target?'已导出 PDF：'+target:'已取消 PDF 导出。';
      }else{
        const view=frame.contentWindow;
        if(typeof view?.print!=='function')throw new Error('当前 WebView 不支持打印。');
        view.focus();view.print();
        note.textContent=current.message+'；已请求打印对话框，保存/取消结果请在系统界面确认。';
      }
    }catch(error){if(session===current&&dialog.open)note.textContent='导出失败：'+(error.message||String(error));onError(error);}
    finally{printing=false;close.disabled=paper.disabled=margin.disabled=false;confirm.disabled=session!==current||!dialog.open||String(generation)!==token||readyGeneration!==token;}
  };
  return {open({html,warnings=[],title:documentTitle,documentKey,intent}){
    if(session||dialog.open)throw new Error('请先关闭已有打印预览。');
    session={html,intent,documentKey,title:documentTitle,message:(intent==='pdf'&&exportPdf?'选择保存位置后生成 PDF，可替换同名文件。':intent==='pdf'?'在打印对话框选择 PDF 打印机。':'在打印对话框选择打印机。')+(warnings.length?' '+warnings.join(' '):'')};
    confirm.textContent=intent==='pdf'&&exportPdf?'保存 PDF…':'打开打印对话框';
    paper.value='A4';margin.value='normal';title.textContent=(intent==='pdf'?'PDF 导出预览 · ':'打印预览 · ')+documentTitle;
    note.textContent=session.message;dialog.showModal();
    try{refresh();}catch(error){reset();dialog.close();throw error;}
  }};
}
