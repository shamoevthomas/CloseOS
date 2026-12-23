/** Texte de bulle proposé par défaut (affiché à côté du rond, comme un chatbot). */
export const BUBBLE_TEXT_MAX = 60

// Le code est collé dans le site du client : aucune valeur ne doit pouvoir refermer la balise <script>.
const js = (v: string) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')

/**
 * Code à coller sur un site : bulle ronde en bas à droite qui ouvre et ferme le formulaire de capture.
 * Le formulaire n'est chargé qu'au premier clic, pour ne pas compter une vue à chaque visite du site.
 */
export function buildBubbleCode(o: { url: string; color: string; background: string; radius: number; text: string; openLabel: string; closeLabel: string }): string {
  return `<!-- CloseOS Capture Bubble -->
<script>
(function(){
  if(window.__closeosBubble)return; window.__closeosBubble=true;
  var URL_=${js(o.url)},COLOR=${js(o.color)},BG=${js(o.background)},TEXT=${js(o.text.trim().slice(0, BUBBLE_TEXT_MAX))},OPEN=${js(o.openLabel)},CLOSE=${js(o.closeLabel)};
  function el(tag,css,parent){var e=document.createElement(tag);e.style.cssText=css;if(parent)parent.appendChild(e);return e;}
  function init(){
    var icon=function(d){return '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;pointer-events:none">'+d+'</svg>';};
    var CHAT=icon('<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.8-.9L3 21l1.9-5.2A8.4 8.4 0 1 1 21 11.5z"/>'),CROSS=icon('<path d="M18 6 6 18M6 6l12 12"/>');
    var FONT='font-family:system-ui,-apple-system,"Segoe UI",sans-serif;',Z='z-index:2147483000;';
    var panel=el('div','position:fixed;right:20px;bottom:92px;width:400px;max-width:calc(100vw - 40px);height:600px;max-height:calc(100vh - 116px);box-sizing:border-box;background:'+BG+';border-radius:${o.radius}px;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.28);opacity:0;transform:translateY(16px);visibility:hidden;transition:opacity .25s,transform .25s,visibility .25s,height .3s;'+Z,document.body);
    panel.id='closeos-bubble-panel';panel.setAttribute('role','dialog');panel.setAttribute('aria-label',TEXT||OPEN);
    var btn=el('button','position:fixed;right:20px;bottom:20px;width:60px;height:60px;margin:0;padding:0;border:0;border-radius:50%;background:'+COLOR+';color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:0 6px 24px rgba(0,0,0,.25);'+Z,document.body);
    btn.id='closeos-bubble-button';btn.type='button';btn.innerHTML=CHAT;
    var tip=null,frame=null,open=false;
    if(TEXT){
      tip=el('button','position:fixed;right:92px;bottom:30px;max-width:calc(100vw - 120px);margin:0;padding:11px 16px;border:0;border-radius:20px;background:#fff;color:#1b1c1b;font-size:14px;font-weight:600;line-height:1.3;text-align:left;cursor:pointer;box-shadow:0 6px 24px rgba(0,0,0,.16);'+FONT+Z,document.body);
      tip.id='closeos-bubble-text';tip.type='button';tip.textContent=TEXT;tip.onclick=function(){toggle(true);};
    }
    function toggle(v){
      open=v;
      if(open&&!frame){frame=el('iframe','border:0;display:block;width:100%;height:100%;',panel);frame.title=TEXT||OPEN;frame.src=URL_;}
      panel.style.opacity=open?'1':'0';panel.style.visibility=open?'visible':'hidden';panel.style.transform=open?'none':'translateY(16px)';
      btn.innerHTML=open?CROSS:CHAT;btn.setAttribute('aria-label',open?CLOSE:OPEN);btn.setAttribute('aria-expanded',String(open));
      if(tip)tip.style.display='none';
    }
    btn.setAttribute('aria-label',OPEN);btn.setAttribute('aria-expanded','false');
    btn.onclick=function(){toggle(!open);};
    document.addEventListener('keydown',function(e){if(e.key==='Escape'&&open)toggle(false);});
    var done=false;
    window.addEventListener('message',function(e){
      if(!frame||e.source!==frame.contentWindow)return;
      if(e.data==='closeos-capture-done'){done=true;panel.style.height='600px';}
      else if(!done&&e.data&&e.data.type==='closeos-capture-resize'&&e.data.height>0)panel.style.height=Math.max(320,Number(e.data.height)||0)+'px';
    });
  }
  if(document.body)init();else document.addEventListener('DOMContentLoaded',init);
})();
</script>`
}
