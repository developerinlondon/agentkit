// The owner reads a page inside the shell's sandboxed frame, where a link that
// navigates the frame lands on a document that refuses to be framed: a blank
// page. Links that leave the page therefore open in a new tab. This is added as
// the content is served, so pages already published need nothing; a
// `<base target>` could not do it, because it sends in-page `#` links away too.
//
// The page's own handlers go first, so a router that takes over a click is left
// to it. A handler that stops propagation would keep the decision from ever
// running, so stopping also schedules it: after the handler returns for a real
// click, and at once for a scripted one, whose default action cannot wait.
const ROUTE_LINKS = `<script>(function(){
function route(path){
for(var i=0;i<path.length;i++){
var link=path[i];
if(!link.localName||(link.localName!=="a"&&link.localName!=="area"))continue;
var href=link.getAttribute("href");
if(href===null)href=link.getAttributeNS("http://www.w3.org/1999/xlink","href");
if(href===null||link.hasAttribute("download"))return;
var target=(link.getAttribute("target")||"").toLowerCase();
if(target&&target!=="_self"&&target!=="_top"&&target!=="_parent"&&target!=="_blank")return;
var to;
try{to=new URL(href,document.baseURI)}catch(e){return}
if(to.protocol!=="http:"&&to.protocol!=="https:")return;
var here=location.href.split("#")[0];
if(to.href.split("#")[0]===here&&(to.hash||target!=="_blank"))return;
link.setAttribute("target","_blank");
var rel=(link.getAttribute("rel")||"").split(/\\s+/).filter(function(word){return word&&word!=="opener"&&word!=="noopener"});
link.setAttribute("rel",rel.concat("noopener").join(" "));
return;
}
}
addEventListener("click",function(event){
var path=event.composedPath();
var decided=false;
function decide(){
if(decided)return;
decided=true;
removeEventListener("click",decide);
if(!event.defaultPrevented)route(path);
}
function stopped(){if(event.isTrusted)queueMicrotask(decide);else decide()}
["stopPropagation","stopImmediatePropagation"].forEach(function(name){
var stop=event[name];
event[name]=function(){stop.call(event);stopped()};
});
Object.defineProperty(event,"cancelBubble",{configurable:true,set:function(value){if(value)event.stopPropagation()}});
addEventListener("click",decide);
},true);
})()</script>`;

// Ahead of the content, so no unclosed tag or comment in it can swallow the
// script, but behind a doctype and anything allowed before one, which keeps
// standards mode.
const PREAMBLE = /^\uFEFF?(?:\s|<!--[\s\S]*?-->|<\?[^>]*>)*(?:<!doctype[^>]*>)?/i;

/** @param {string} html */
export function routeLinks(html) {
  const preamble = /** @type {RegExpExecArray} */ (PREAMBLE.exec(html))[0];
  return preamble + ROUTE_LINKS + html.slice(preamble.length);
}

// A byte order mark outranks the response's charset in the browser, so a page
// shown directly is read by it, and the framed copy has to be too. The reply is
// sent as UTF-8 either way.
/** @param {Uint8Array} bytes */
function decode(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    // Swapped by hand: the runtime is only sure to decode little endian.
    const swapped = bytes.slice(0, bytes.length - (bytes.length % 2));
    for (let index = 0; index < swapped.length; index += 2) {
      [swapped[index], swapped[index + 1]] = [swapped[index + 1], swapped[index]];
    }
    return new TextDecoder("utf-16le").decode(swapped);
  }
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
}

/** @param {BodyInit} body */
export async function framedPage(body) {
  return routeLinks(decode(new Uint8Array(await new Response(body, {}).arrayBuffer())));
}
