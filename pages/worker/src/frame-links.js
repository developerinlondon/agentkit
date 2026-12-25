// The owner reads a page inside the shell's sandboxed frame, where a link that
// navigates the frame lands on a document that refuses to be framed: a blank
// page. Links that leave the page therefore open in a new tab. This is added as
// the content is served, so pages already published need nothing; a
// `<base target>` could not do it, because it sends in-page `#` links away too.
//
// The page's own handlers go first, so a router that takes over a click is left
// to it: the decision is made by listeners added behind the page's own on every
// node the click will visit. A node's listeners all run even when one of them
// stops propagation, so that node is where a stopped click is decided. Two
// stops skip those listeners, an immediate one and one in window capture, and
// are caught on the event instead. The browser's methods are kept from the
// start, in case the page replaces them.
const ROUTE_LINKS = `<script>(function(){
var on=EventTarget.prototype.addEventListener,off=EventTarget.prototype.removeEventListener;
var soon=window.queueMicrotask,flag=Object.getOwnPropertyDescriptor(Event.prototype,"cancelBubble");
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
on.call(window,"click",function(event){
var path=event.composedPath();
var decided=false;
function decide(){
if(decided)return;
decided=true;
path.forEach(function(node){off.call(node,"click",captured,true);off.call(node,"click",bubbled)});
if(!event.defaultPrevented)route(path);
}
function captured(){if(flag.get.call(event))decide()}
function bubbled(){var at=event.currentTarget;if(flag.get.call(event)||at===window||(!event.bubbles&&at===path[0]))decide()}
function later(){if(event.isTrusted)soon.call(window,decide);else decide()}
path.forEach(function(node){on.call(node,"click",captured,true);on.call(node,"click",bubbled)});
var stop=event.stopPropagation,stopNow=event.stopImmediatePropagation;
event.stopImmediatePropagation=function(){stopNow.call(event);later()};
event.stopPropagation=function(){stop.call(event);if(event.currentTarget===window&&event.eventPhase===1)later()};
Object.defineProperty(event,"cancelBubble",{configurable:true,get:function(){return flag.get.call(event)},set:function(value){if(value)event.stopPropagation()}});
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
