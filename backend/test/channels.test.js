import { test } from 'node:test';
import assert from 'node:assert/strict';
import { twitchChannel,bonusChannelInput } from '../src/service.js';
test('bonus channel identities are canonical Twitch logins, never directories or arbitrary URLs',()=>{
  assert.equal(twitchChannel('/Stariy_Bog/'),'stariy_bog');assert.equal(twitchChannel('/videos/123'),'');assert.equal(twitchChannel('/directory'),'');
  const input=bonusChannelInput({channel:'https://www.twitch.tv/Stariy_Bog',multiplier:1.5,enabled:true});
  assert.equal(input.channel,'stariy_bog');assert.equal(input.milli,1500);
  for(const channel of ['https://evil.example/stariy_bog','http://twitch.tv/name','https://twitch.tv/videos/123','bad/channel','directory'])assert.throws(()=>bonusChannelInput({channel,multiplier:1.5,enabled:true}));
});
test('bonus coefficients are bounded fixed-point values with explicit enabled state',()=>{
  for(const multiplier of [1,0,-2,5.01,Infinity,1.234,'1.5'])assert.throws(()=>bonusChannelInput({channel:'stariy_bog',multiplier,enabled:true}));
  assert.throws(()=>bonusChannelInput({channel:'stariy_bog',multiplier:1.5}));
  assert.equal(bonusChannelInput({channel:'stariy_bog',multiplier:1.01,enabled:false}).milli,1010);
  assert.equal(bonusChannelInput({channel:'stariy_bog',multiplier:5,enabled:true}).milli,5000);
});
