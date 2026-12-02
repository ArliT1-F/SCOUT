import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Markdown,parseInline,parseMarkdown,safeHref} from '../src/markdown';

const html=(source:string,props:Record<string,unknown>={})=>renderToStaticMarkup(createElement(Markdown,{source,...props}));

test('blocks: headings, paragraphs, rules, quotes and code',()=>{
 assert.equal(html('# Title\n\nA *line*\nand **more**.\n\n---\n\n> quoted\n> text'),
  '<div class="md"><h1 id="title"><a href="#title" class="md-anchor">Title</a></h1><p>A <em>line</em> and <strong>more</strong>.</p><hr/><blockquote><p>quoted text</p></blockquote></div>');
 assert.equal(html('```ts\nconst a = <b>1</b>;\n  indented\n```'),'<div class="md"><pre class="md-code" data-lang="ts"><code>const a = &lt;b&gt;1&lt;/b&gt;;\n  indented</code></pre></div>');
 assert.equal(html('Big\n===\n\nSmall\n---'),'<div class="md"><h1 id="big"><a href="#big" class="md-anchor">Big</a></h1><h2 id="small"><a href="#small" class="md-anchor">Small</a></h2></div>');
 assert.equal(html('## New ##',{headingOffset:2,idPrefix:'v1-'}),'<div class="md"><h4 id="v1-new"><a href="#v1-new" class="md-anchor">New</a></h4></div>');
 assert.match(html('## Fixed\n\n## Fixed'),/id="fixed".*id="fixed-1"/,'repeated headings get unique anchors');
 assert.equal(html('line one  \nline two\\\nthree'),'<div class="md"><p>line one<br/>line two<br/>three</p></div>');
});

test('lists: bullets, numbers, nesting, tasks and loose items',()=>{
 assert.equal(html('- one\n- two\n  - nested\n- three'),'<div class="md"><ul><li>one</li><li>two<ul><li>nested</li></ul></li><li>three</li></ul></div>');
 assert.equal(html('3. c\n4. d'),'<div class="md"><ol start="3"><li>c</li><li>d</li></ol></div>');
 assert.equal(html('- [x] done\n- [ ] todo'),'<div class="md"><ul><li class="md-task"><input type="checkbox" disabled="" readonly="" aria-label="Done" checked=""/>done</li><li class="md-task"><input type="checkbox" disabled="" readonly="" aria-label="Not done"/>todo</li></ul></div>');
 assert.equal(html('- first\n\n  more of first\n- second'),'<div class="md"><ul><li><p>first</p><p>more of first</p></li><li><p>second</p></li></ul></div>','a loose list: every item is paragraphs');
 assert.equal(html('- a\nlazy line\n\nAfter.'),'<div class="md"><ul><li>a lazy line</li></ul><p>After.</p></div>');
 assert.equal(parseMarkdown('- a\n* b').length,2,'a different bullet starts a new list');
});

test('tables with alignment and escaped pipes',()=>{
 assert.equal(html('| Key | Value |\n| :-- | --: |\n| `a\\|b` | **1** |'),
  '<div class="md"><div class="md-table"><table><thead><tr><th style="text-align:left">Key</th><th style="text-align:right">Value</th></tr></thead><tbody><tr><td style="text-align:left"><code>a|b</code></td><td style="text-align:right"><strong>1</strong></td></tr></tbody></table></div></div>');
});

test('inline: code, strike, escapes, links and autolinks',()=>{
 assert.equal(html('Use `**not bold**`, ~~old~~ and \\*stars\\*.'),'<div class="md"><p>Use <code>**not bold**</code>, <del>old</del> and *stars*.</p></div>');
 assert.equal(html('snake_case_name and 2*3*4'),'<div class="md"><p>snake_case_name and 2<em>3</em>4</p></div>');
 assert.equal(html('[Docs](/docs#obs) and [site](https://scoutcs2.xyz "title")'),'<div class="md"><p><a href="/docs#obs">Docs</a> and <a href="https://scoutcs2.xyz" target="_blank" rel="noreferrer noopener">site</a></p></div>');
 assert.equal(html('See https://example.com/a_(b). Or <mailto:help@example.com>'),'<div class="md"><p>See <a href="https://example.com/a_(b)" target="_blank" rel="noreferrer noopener">https://example.com/a_(b)</a>. Or <a href="mailto:help@example.com">help@example.com</a></p></div>');
 assert.equal(html('![Radar](/docs/radar-window.jpg)'),'<div class="md"><p><img src="/docs/radar-window.jpg" alt="Radar" loading="lazy" decoding="async"/></p></div>');
 assert.deepEqual(parseInline('**bold *and em***'),[{type:'strong',children:[{type:'text',text:'bold '},{type:'em',children:[{type:'text',text:'and em'}]}]}]);
 assert.deepEqual(parseInline('a * b * c'),[{type:'text',text:'a * b * c'}],'a lone asterisk between spaces is text');
});

test('nothing in a note can run: HTML is text and unsafe links lose their href',()=>{
 const out=html('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[click](javascript:alert(1)) [data](data:text/html,x) [proto](//evil.example)\n\n![x](http://insecure.example/a.png)');
 assert.doesNotMatch(out,/<script|<img[^>]*onerror|href="javascript|href="data|href="\/\/evil|http:\/\/insecure/);
 assert.match(out,/&lt;img src=x onerror=alert\(1\)&gt;/,'raw HTML shows as text');
 assert.match(out,/&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
 assert.match(out,/click data proto/);
 for(const bad of ['javascript:alert(1)','JAVASCRIPT:x','vbscript:x','data:x','//evil','file:///etc/passwd']) assert.equal(safeHref(bad),null,bad);
 for(const good of ['https://a.example','http://a.example','mailto:a@b.c','/releases','#new','notes.md']) assert.equal(safeHref(good),good,good);
});
