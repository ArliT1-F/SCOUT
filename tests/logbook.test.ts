import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Logbook,mask} from '../server/logbook';

// The Host log shown in the app: secrets masked before a line is kept, console output mirrored, and a
// bounded buffer read incrementally.

test('known secrets and token query values are masked to their last four characters',()=>{
 const secret='a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6';
 const book=new Logbook(()=>[secret,'']);
 book.add('info',`[panel]   http://10.0.0.5:8080/?token=VYcD9MduVMCLNc--s_ynGF3HmnyGZBRK and GSI_TOKEN=${secret}`);
 const [line]=book.since();
 assert.equal(line.text.includes(secret),false);
 assert.equal(line.text.includes('VYcD9MduVMCLNc--s_ynGF3HmnyGZBRK'),false);
 assert.match(line.text,/token=•••ZBRK/);
 assert.match(line.text,/GSI_TOKEN=•••c5d6/);
 assert.equal(mask('short'),'•••');
});

test('console output is mirrored with its level, and reads are incremental and bounded',()=>{
 const printed:string[]=[];
 const fake={log:(...a:unknown[])=>printed.push(a.join(' ')),info:(...a:unknown[])=>printed.push(a.join(' ')),warn:(...a:unknown[])=>printed.push(a.join(' ')),error:(...a:unknown[])=>printed.push(a.join(' '))};
 const book=new Logbook(()=>[],3).capture(fake as any);
 fake.log('one');fake.warn('two %d',2);fake.error('\u001b[31mthree\u001b[0m');fake.info('four');
 assert.deepEqual(printed,['one','two %d 2','\u001b[31mthree\u001b[0m','four'],'the console still prints');
 const all=book.since();
 assert.deepEqual(all.map(e=>[e.level,e.text]),[['warn','two 2'],['error','three'],['info','four']],'oldest dropped, colours stripped, format applied');
 assert.deepEqual(book.since(all[1].seq).map(e=>e.text),['four']);
});
