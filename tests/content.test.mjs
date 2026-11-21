import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
const source=await readFile(new URL('../content.js',import.meta.url),'utf8');
function tracker(url,{duration=Infinity,hasLiveIndicator=false,hasPlayer=true}={}){
  const player={querySelector:()=>hasLiveIndicator?{}:null};
  const location=new URL(url),document={guest:false,querySelector(){return this.guest?{}:null;},title:'Current video <title>',visibilityState:'visible',addEventListener(){},querySelectorAll(){return [{clientWidth:640,clientHeight:360,duration,closest:()=>hasPlayer?player:null,paused:false,ended:false,readyState:4,muted:false,volume:1,currentTime:20,getBoundingClientRect:()=>({width:640,height:360,top:0,left:0,bottom:360,right:640})}];}};
  let listener;
  const chrome={runtime:{sendMessage:async()=>{},onMessage:{addListener(fn){listener=fn;}}}};
  vm.runInNewContext(source,{location,document,chrome,URL,innerWidth:1000,innerHeight:700,addEventListener(){},setInterval(){},setTimeout(){},clearTimeout(){}});
  return {location,document,sample(){if(!listener)return undefined;let value;listener({type:'MD_GET_SAMPLE'},null,result=>{value=result;});return value;}};
}
test('Twitch viewing labels follow the current channel and page title across navigation',()=>{
  const f=tracker('https://www.twitch.tv/stariy_bog');
  assert.equal(f.sample().creator,'stariy_bog');assert.equal(f.sample().title,'Current video <title>');assert.equal(f.sample().pageUrl,f.location.href);
  f.location.pathname='/another_streamer';f.document.title='New stream';assert.equal(f.sample().creator,'another_streamer');assert.equal(f.sample().title,'New stream');
  f.location.pathname='/directory';assert.equal(f.sample().creator,'');
});
test('tracker only starts on supported HTTPS Twitch hosts',()=>{
  for(const url of ['https://example.org/watch?v=abc','https://twitch.tv.example.org/channel','http://www.twitch.tv/channel'])assert.equal(tracker(url).sample(),undefined);
  const sample=tracker('https://twitch.tv/streamer').sample();assert.equal(sample.platform,'Twitch');assert.equal(sample.contentKey,'/streamer');assert.equal(sample.playing,true);
});

test('only live playback on the main channel page is marked live',()=>{
  const stream=tracker('https://www.twitch.tv/stariy_bog');
  assert.equal(stream.sample().live,true);
  for(const path of ['/stariy_bog/clip/Example','/videos/123456','/stariy_bog/videos','/directory','/']){
    stream.location.pathname=path;
    assert.equal(stream.sample().live,false,path);
  }
  stream.location.pathname='/stariy_bog';
  assert.equal(stream.sample().live,true);
  assert.equal(tracker(stream.location.href,{duration:30}).sample().live,false);
  assert.equal(tracker(stream.location.href,{duration:30,hasLiveIndicator:true}).sample().live,true);
  assert.equal(tracker(stream.location.href,{hasPlayer:false}).sample().live,false);
});
test('visible Twitch login controls mark the page as a guest without reading page credentials',()=>{
  const f=tracker('https://www.twitch.tv/stariy_bog');
  assert.equal(f.sample().twitchGuest,false);
  f.document.guest=true;assert.equal(f.sample().twitchGuest,true);
  f.document.guest=false;assert.equal(f.sample().twitchGuest,false);
  assert.equal(Object.hasOwn(f.sample(),'twitchAuthenticated'),false,'content script cannot assert a trusted authenticated state');
});
