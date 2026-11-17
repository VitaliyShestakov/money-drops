import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
const source=await readFile(new URL('../content.js',import.meta.url),'utf8');
function tracker(url,channel=''){
  const location=new URL(url),document={title:'Current video <title>',visibilityState:'visible',addEventListener(){},querySelectorAll(){return [{clientWidth:640,clientHeight:360,paused:false,ended:false,readyState:4,muted:false,volume:1,currentTime:20,getBoundingClientRect:()=>({width:640,height:360,top:0,left:0,bottom:360,right:640})}];},querySelector(selector){return selector.includes('#channel-name')&&channel?{textContent:channel}:null;}};
  let listener;
  const chrome={runtime:{sendMessage:async()=>{},onMessage:{addListener(fn){listener=fn;}}}};
  vm.runInNewContext(source,{location,document,chrome,URL,innerWidth:1000,innerHeight:700,addEventListener(){},setInterval(){},setTimeout(){},clearTimeout(){}});
  return {location,document,sample(){let value;listener({type:'MD_GET_SAMPLE'},null,result=>{value=result;});return value;}};
}
test('Twitch viewing labels follow the current channel and page title across navigation',()=>{
  const f=tracker('https://www.twitch.tv/stariy_bog');
  assert.equal(f.sample().creator,'stariy_bog');assert.equal(f.sample().title,'Current video <title>');assert.equal(f.sample().pageUrl,f.location.href);
  f.location.pathname='/another_streamer';f.document.title='New stream';assert.equal(f.sample().creator,'another_streamer');assert.equal(f.sample().title,'New stream');
  f.location.pathname='/directory';assert.equal(f.sample().creator,'');
});
test('YouTube displays a trimmed channel name and safely handles missing metadata',()=>{
  const f=tracker('https://www.youtube.com/watch?v=abc123','  My   Channel  ');
  assert.equal(f.sample().creator,'My Channel');assert.equal(f.sample().contentKey,'abc123');assert.equal(f.sample().platform,'YouTube');
  const missing=tracker('https://www.youtube.com/watch?v=abc123');assert.equal(missing.sample().creator,'');assert.equal(missing.sample().playing,true);
});
