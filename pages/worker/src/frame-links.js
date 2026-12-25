// The owner reads a page inside the shell's sandboxed frame, where a link that
// navigates the frame lands on a document that refuses to be framed: a blank
// page. Links that leave the page therefore open in a new tab. This is added as
// the content is served, so pages already published need nothing; a
// `<base target>` could not do it, because it sends in-page `#` links away too.
const ROUTE_LINKS = `<script>(function(){
addEventListener("click",function(event){
var path=event.composedPath();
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
},true);
})()</script>`;

// Ahead of the content, so no unclosed tag or comment in it can swallow the
// script, but behind a doctype, which has to stay first to keep standards mode.
const PREAMBLE = /^\uFEFF?(?:\s|<!--[\s\S]*?-->)*(?:<!doctype[^>]*>)?/i;

/** @param {string} html */
export function routeLinks(html) {
  const preamble = /** @type {RegExpExecArray} */ (PREAMBLE.exec(html))[0];
  return preamble + ROUTE_LINKS + html.slice(preamble.length);
}

/** @param {BodyInit} body */
export async function framedPage(body) {
  return routeLinks(await new Response(body, {}).text());
}
