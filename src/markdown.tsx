import React from 'react';

// A small Markdown renderer for release notes and changelog posts (releases/, changelog/, src/releases-page.tsx).
//
// It parses to a tree and renders React elements: no HTML string is ever injected, so a note cannot
// carry a script, an iframe or an event handler. Raw HTML in the source shows as text. Links keep only
// http(s), mailto, same-site paths and #anchors; images only https and same-site paths.
//
// Covered: ATX and setext headings, paragraphs, hard line breaks, **bold**, *italic*, ~~strike~~,
// `code`, fenced code blocks, links, autolinks, images, bullet / numbered / task lists (nested),
// block quotes, horizontal rules and GitHub-style tables.

export type Inline=
 |{type:'text';text:string}
 |{type:'strong'|'em'|'del';children:Inline[]}
 |{type:'code';text:string}
 |{type:'link';href:string;children:Inline[]}
 |{type:'image';src:string;alt:string}
 |{type:'br'};
export type Align='left'|'center'|'right'|null;
export type Block=
 |{type:'heading';level:number;children:Inline[];text:string}
 |{type:'paragraph';children:Inline[]}
 |{type:'code';lang:string;text:string}
 |{type:'quote';children:Block[]}
 |{type:'list';ordered:boolean;start:number;tight:boolean;items:{checked:boolean|null;children:Block[]}[]}
 |{type:'table';align:Align[];head:Inline[][];rows:Inline[][][]}
 |{type:'hr'};

/** A link target that is safe to put in href, or null. */
export function safeHref(raw:string):string|null{
 const href=raw.trim();
 if(!href) return null;
 if(/^(https?:|mailto:)/i.test(href)) return href;
 if(/^[a-z][a-z0-9+.-]*:/i.test(href)||href.startsWith('//')) return null;
 return href;
}
function safeSrc(raw:string):string|null{
 const src=raw.trim();
 if(/^https:\/\//i.test(src)) return src;
 return src.startsWith('/')&&!src.startsWith('//')?src:null;
}

// ---------------------------------------------------------------- inline
const PUNCTUATION=/[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
const WORD=/[\p{L}\p{N}]/u;
function closing(text:string,from:number,marker:string):number{
 for(let index=from;index<text.length;index++){
  if(text[index]==='\\'){index++;continue}
  if(text[index]==='`'){const run=/^`+/.exec(text.slice(index))![0];const end=text.indexOf(run,index+run.length);if(end>0){index=end+run.length-1;continue}}
  if(text.startsWith(marker,index)&&index>from&&!/\s/.test(text[index-1])){
   const run=/^(.)\1*/.exec(text.slice(index))![0].length;
   // "**bold *em***": the closing "**" is the end of the run, after the em's own "*".
   if(marker.length===2&&run>2) return index+run-2;
   if(marker.length===1&&run===2){index++;continue}
   if(marker==='_'&&WORD.test(text[index+1]||'')) continue;
   return index;
  }
 }
 return -1;
}
/** The index of the `]` that closes the `[` at `open`, allowing nesting. */
function bracket(text:string,open:number):number{
 let depth=0;
 for(let index=open;index<text.length;index++){
  if(text[index]==='\\'){index++;continue}
  if(text[index]==='[') depth++;
  else if(text[index]===']'&&--depth===0) return index;
 }
 return -1;
}
/** `(href "title")` right after a `]`: the href and where the construct ends. */
function destination(text:string,at:number):{href:string;end:number}|null{
 if(text[at]!=='(') return null;
 let depth=0;
 for(let index=at;index<text.length;index++){
  if(text[index]==='\\'){index++;continue}
  if(text[index]==='(') depth++;
  else if(text[index]===')'&&--depth===0){
   const inner=text.slice(at+1,index).trim();
   const href=inner.startsWith('<')?inner.slice(1,inner.indexOf('>')>0?inner.indexOf('>'):undefined):inner.split(/\s+/)[0]||'';
   return {href,end:index+1};
  }
 }
 return null;
}
export function parseInline(text:string):Inline[]{
 const out:Inline[]=[];
 let buffer='';
 const flush=()=>{if(buffer){out.push({type:'text',text:buffer});buffer=''}};
 const push=(node:Inline)=>{flush();out.push(node)};
 for(let index=0;index<text.length;){
  const char=text[index],rest=text.slice(index);
  if(char==='\\'&&text[index+1]==='\n'){push({type:'br'});index+=2;continue}
  if(char==='\\'&&PUNCTUATION.test(text[index+1]||'')){buffer+=text[index+1];index+=2;continue}
  if(char==='\n'){
   if(/ {2,}$/.test(buffer)){buffer=buffer.replace(/ +$/,'');push({type:'br'})}
   else buffer=buffer.replace(/ +$/,'')+' ';
   index++;while(text[index]===' ') index++;
   continue;
  }
  if(char==='`'){
   const run=/^`+/.exec(rest)![0];
   const end=text.indexOf(run,index+run.length);
   if(end>0){
    let code=text.slice(index+run.length,end).replace(/\n/g,' ');
    if(/^ .* $/.test(code)) code=code.slice(1,-1);
    push({type:'code',text:code});index=end+run.length;continue;
   }
   buffer+=run;index+=run.length;continue;
  }
  if(char==='!'&&text[index+1]==='['){
   const close=bracket(text,index+1);
   const target=close>0?destination(text,close+1):null;
   if(target){
    const src=safeSrc(target.href),alt=text.slice(index+2,close);
    if(src) push({type:'image',src,alt});
    else buffer+=alt;
    index=target.end;continue;
   }
  }
  if(char==='['){
   const close=bracket(text,index);
   const target=close>0?destination(text,close+1):null;
   if(target){
    const label=parseInline(text.slice(index+1,close));
    const href=safeHref(target.href);
    if(href) push({type:'link',href,children:label});
    else{flush();out.push(...label)}
    index=target.end;continue;
   }
  }
  if(char==='<'){
   const auto=/^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(rest);
   if(auto){push({type:'link',href:auto[1],children:[{type:'text',text:auto[1].replace(/^mailto:/i,'')}]});index+=auto[0].length;continue}
  }
  if((char==='h'||char==='H')&&!WORD.test(text[index-1]||'')){
   const bare=/^https?:\/\/[^\s<>]+/i.exec(rest);
   if(bare){
    let url=bare[0];
    while(/[.,:;!?'"*_~]$/.test(url)||(url.endsWith(')')&&(url.match(/\(/g)||[]).length<(url.match(/\)/g)||[]).length)) url=url.slice(0,-1);
    push({type:'link',href:url,children:[{type:'text',text:url}]});index+=url.length;continue;
   }
  }
  const marker=rest.startsWith('**')?'**':rest.startsWith('__')?'__':rest.startsWith('~~')?'~~':char==='*'||char==='_'?char:'';
  if(marker&&!/\s/.test(text[index+marker.length]||' ')&&!(marker[0]==='_'&&WORD.test(text[index-1]||''))){
   const end=closing(text,index+marker.length,marker);
   if(end>0){
    const children=parseInline(text.slice(index+marker.length,end));
    push({type:marker==='~~'?'del':marker.length===2?'strong':'em',children});
    index=end+marker.length;continue;
   }
  }
  buffer+=char;index++;
 }
 flush();
 if(out.length){const last=out[out.length-1];if(last.type==='text') last.text=last.text.replace(/\s+$/,'')}
 return out;
}
export function plainText(nodes:Inline[]):string{
 return nodes.map(node=>node.type==='text'||node.type==='code'?node.text:node.type==='image'?node.alt:node.type==='br'?' ':plainText(node.children)).join('');
}

// ---------------------------------------------------------------- blocks
const FENCE=/^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
const HEADING=/^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const RULE=/^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE=/^ {0,3}> ?/;
const ITEM=/^( {0,3})([-*+]|(\d{1,9})[.)])(?:[ \t]+|$)/;
const TABLE_RULE=/^ *\|? *:?-+:? *(\| *:?-+:? *)*\|? *$/;
const isBlank=(line:string)=>!line.trim();
function cells(line:string):string[]{
 let row=line.trim();
 if(row.startsWith('|')) row=row.slice(1);
 if(row.endsWith('|')&&!row.endsWith('\\|')) row=row.slice(0,-1);
 const out:string[]=[];let current='';
 for(let index=0;index<row.length;index++){
  if(row[index]==='\\'&&row[index+1]==='|'){current+='|';index++;continue}
  if(row[index]==='|'){out.push(current.trim());current='';continue}
  current+=row[index];
 }
 out.push(current.trim());
 return out;
}
function startsBlock(line:string){
 return FENCE.test(line)||HEADING.test(line)||RULE.test(line)||QUOTE.test(line)||ITEM.test(line);
}
function slug(text:string){return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-|-$/g,'')||'section'}

export function parseMarkdown(source:string):Block[]{
 return parseBlocks(source.replace(/\r\n?/g,'\n').replace(/\t/g,'    ').split('\n'));
}
function parseBlocks(lines:string[]):Block[]{
 const blocks:Block[]=[];
 let index=0;
 while(index<lines.length){
  const line=lines[index];
  if(isBlank(line)){index++;continue}
  const fence=FENCE.exec(line);
  if(fence){
   const marker=fence[1],indent=/^ */.exec(line)![0].length,body:string[]=[];
   index++;
   while(index<lines.length&&!new RegExp(`^ {0,3}${marker[0]}{${marker.length},}\\s*$`).test(lines[index])){body.push(lines[index].replace(new RegExp(`^ {0,${indent}}`),''));index++}
   index++;
   blocks.push({type:'code',lang:fence[2]||'',text:body.join('\n')});
   continue;
  }
  const heading=HEADING.exec(line);
  if(heading){
   const text=heading[2]||'';
   blocks.push({type:'heading',level:heading[1].length,children:parseInline(text),text:plainText(parseInline(text))});
   index++;continue;
  }
  if(RULE.test(line)){blocks.push({type:'hr'});index++;continue}
  if(QUOTE.test(line)){
   const body:string[]=[];
   while(index<lines.length&&!isBlank(lines[index])&&(QUOTE.test(lines[index])||!startsBlock(lines[index]))){body.push(lines[index].replace(QUOTE,''));index++}
   blocks.push({type:'quote',children:parseBlocks(body)});
   continue;
  }
  const item=ITEM.exec(line);
  if(item){
   const ordered=!!item[3],bullet=item[2].slice(-1);
   const list:Extract<Block,{type:'list'}>={type:'list',ordered,start:ordered?Number(item[3]):1,tight:true,items:[]};
   while(index<lines.length){
    const match=ITEM.exec(lines[index]);
    if(!match||!!match[3]!==ordered||match[2].slice(-1)!==bullet) break;
    const content=match[0].length;
    const body=[lines[index].slice(content)];
    index++;
    while(index<lines.length){
     const next=lines[index];
     if(isBlank(next)){
      const following=lines.slice(index+1).find(candidate=>!isBlank(candidate));
      if(following!==undefined&&/^ */.exec(following)![0].length>=content){body.push('');index++;continue}
      break;
     }
     const indent=/^ */.exec(next)![0].length;
     if(indent>=content){body.push(next.slice(content));index++;continue}
     if(ITEM.test(next)||startsBlock(next)) break;
     if(isBlank(body[body.length-1])) break;
     body.push(next.trim());index++; // a lazy continuation of the item's paragraph
    }
    let checked:boolean|null=null;
    const task=/^\[([ xX])\][ \t]+/.exec(body[0]);
    if(task){checked=task[1]!==' ';body[0]=body[0].slice(task[0].length)}
    // A blank line inside an item, or between items, makes the list loose: its items are paragraphs.
    if(body.some(isBlank)) list.tight=false;
    list.items.push({checked,children:parseBlocks(body)});
    while(index<lines.length&&isBlank(lines[index])){
     const following=lines.slice(index).find(candidate=>!isBlank(candidate));
     const again=following?ITEM.exec(following):null;
     if(again&&!!again[3]===ordered&&again[2].slice(-1)===bullet){index++;list.tight=false}
     else break;
    }
   }
   blocks.push(list);
   continue;
  }
  if(line.includes('|')&&index+1<lines.length&&TABLE_RULE.test(lines[index+1])&&lines[index+1].includes('-')){
   const head=cells(line);
   const align=cells(lines[index+1]).map(cell=>cell.startsWith(':')&&cell.endsWith(':')?'center':cell.endsWith(':')?'right':cell.startsWith(':')?'left':null) as Align[];
   if(align.length===head.length){
    index+=2;
    const rows:Inline[][][]=[];
    while(index<lines.length&&!isBlank(lines[index])&&lines[index].includes('|')){
     const row=cells(lines[index]);
     rows.push(head.map((_cell,column)=>parseInline(row[column]||'')));
     index++;
    }
    blocks.push({type:'table',align,head:head.map(cell=>parseInline(cell)),rows});
    continue;
   }
  }
  const paragraph:string[]=[];
  while(index<lines.length&&!isBlank(lines[index])){
   if(paragraph.length){
    // "Title" over "=====" or "-----" is a heading, not a paragraph and a rule.
    const setext=/^ {0,3}(=+|-+)[ \t]*$/.exec(lines[index]);
    if(setext){
     const text=paragraph.join('\n');
     blocks.push({type:'heading',level:setext[1][0]==='='?1:2,children:parseInline(text),text:plainText(parseInline(text))});
     paragraph.length=0;index++;break;
    }
    if(startsBlock(lines[index])) break;
   }
   paragraph.push(lines[index].replace(/^ {0,3}/,''));index++;
  }
  if(paragraph.length) blocks.push({type:'paragraph',children:parseInline(paragraph.join('\n'))});
 }
 return blocks;
}

/** Heading anchors, unique within one rendered document. */
export function headingIds(blocks:Block[],prefix=''):Map<Block,string>{
 const ids=new Map<Block,string>(),used=new Map<string,number>();
 const walk=(list:Block[])=>{for(const block of list){
  if(block.type==='heading'){const base=prefix+slug(block.text);const count=used.get(base)||0;used.set(base,count+1);ids.set(block,count?`${base}-${count}`:base)}
  else if(block.type==='quote') walk(block.children);
  else if(block.type==='list') block.items.forEach(item=>walk(item.children));
 }};
 walk(blocks);
 return ids;
}

// ---------------------------------------------------------------- React
function renderInline(nodes:Inline[]):React.ReactNode[]{
 return nodes.map((node,key)=>{
  switch(node.type){
   case 'text':return node.text;
   case 'strong':return <strong key={key}>{renderInline(node.children)}</strong>;
   case 'em':return <em key={key}>{renderInline(node.children)}</em>;
   case 'del':return <del key={key}>{renderInline(node.children)}</del>;
   case 'code':return <code key={key}>{node.text}</code>;
   case 'br':return <br key={key}/>;
   case 'image':return <img key={key} src={node.src} alt={node.alt} loading="lazy" decoding="async"/>;
   case 'link':{
    const external=/^(https?:)?\/\//i.test(node.href);
    return <a key={key} href={node.href} {...(external?{target:'_blank',rel:'noreferrer noopener'}:{})}>{renderInline(node.children)}</a>;
   }
  }
 });
}
function renderBlocks(blocks:Block[],ids:Map<Block,string>,offset:number,tight=false):React.ReactNode[]{
 return blocks.map((block,key)=>{
  switch(block.type){
   case 'heading':{
    const level=Math.min(6,block.level+offset),id=ids.get(block);
    return React.createElement(`h${level}`,{key,id},<a href={`#${id}`} className="md-anchor">{renderInline(block.children)}</a>);
   }
   case 'paragraph':return tight?<React.Fragment key={key}>{renderInline(block.children)}</React.Fragment>:<p key={key}>{renderInline(block.children)}</p>;
   case 'code':return <pre key={key} className="md-code" data-lang={block.lang||undefined}><code>{block.text}</code></pre>;
   case 'quote':return <blockquote key={key}>{renderBlocks(block.children,ids,offset)}</blockquote>;
   case 'hr':return <hr key={key}/>;
   case 'list':{
    const items=block.items.map((item,index)=>{
     return <li key={index} className={item.checked===null?undefined:'md-task'}>
      {item.checked!==null&&<input type="checkbox" checked={item.checked} disabled readOnly aria-label={item.checked?'Done':'Not done'}/>}
      {renderBlocks(item.children,ids,offset,block.tight)}
     </li>;
    });
    return block.ordered?<ol key={key} start={block.start===1?undefined:block.start}>{items}</ol>:<ul key={key}>{items}</ul>;
   }
   case 'table':return <div key={key} className="md-table"><table>
    <thead><tr>{block.head.map((cell,column)=><th key={column} style={block.align[column]?{textAlign:block.align[column]!}:undefined}>{renderInline(cell)}</th>)}</tr></thead>
    <tbody>{block.rows.map((row,index)=><tr key={index}>{row.map((cell,column)=><td key={column} style={block.align[column]?{textAlign:block.align[column]!}:undefined}>{renderInline(cell)}</td>)}</tr>)}</tbody>
   </table></div>;
  }
 });
}
/**
 * Markdown as React. `headingOffset` pushes heading levels down (a `#` in a note under the page's own
 * h1 becomes an h2); `idPrefix` keeps anchors unique when several notes share a page.
 */
export function Markdown({source,headingOffset=0,idPrefix='',className='md'}:{source:string;headingOffset?:number;idPrefix?:string;className?:string}){
 const blocks=React.useMemo(()=>parseMarkdown(source),[source]);
 const ids=React.useMemo(()=>headingIds(blocks,idPrefix),[blocks,idPrefix]);
 return <div className={className}>{renderBlocks(blocks,ids,headingOffset)}</div>;
}
