(() => {
  if (location.protocol!=='https:'||!['twitch.tv','www.twitch.tv'].includes(location.hostname)||globalThis.__moneyDropsTracker) return;
  globalThis.__moneyDropsTracker = true;
  let timeout,followup;
  const sample = () => {
    const videos=[...document.querySelectorAll('video')];
    const video=videos.sort((a,b)=>b.clientWidth*b.clientHeight-a.clientWidth*a.clientHeight)[0];
    const platform='Twitch';
    const rect=video?.getBoundingClientRect();
    const clean=value=>String(value||'').replace(/\s+/g,' ').trim().slice(0,240);
    const channel=location.pathname.split('/').filter(Boolean)[0]||'';
    const reserved=['directory','videos','settings','downloads','subscriptions','inventory','search','p','wallet'];
    const creator=!reserved.includes(channel.toLowerCase())&&/^[a-z0-9_]{3,25}$/i.test(channel)?channel:'';
    // Clips and archives may have a video or retain a live player briefly during SPA navigation.
    const player = video?.closest('[data-a-target="video-player"]');
    const channelPage = creator && /^\/[a-z0-9_]{3,25}\/?$/i.test(location.pathname);
    const live = !!(channelPage && player && (
      video.duration === Infinity || player.querySelector('[data-a-target="player-live-indicator"]')
    ));

    return {
      creator,title:clean(document.title),pageUrl:location.href,
      twitchGuest:!!document.querySelector('[data-a-target="login-button"], [data-a-target="signup-button"]'),
      platform,contentKey:location.pathname,live,
      playing:!!(video&&!video.paused&&!video.ended&&video.readyState>=2),
      visible:!!(video&&document.visibilityState==='visible'&&rect.width>0&&rect.height>0&&rect.bottom>0&&rect.right>0&&rect.top<innerHeight&&rect.left<innerWidth),
      audible:!!(video&&!video.muted&&video.volume>0),seeking:!!video?.seeking,position:video?.currentTime||0
    };
  };
  async function send(){try{await chrome.runtime.sendMessage({type:'MD_SAMPLE',sample:sample()});}catch{/* An extension reload invalidates old content-script contexts. */}}
  const changed=()=>{clearTimeout(timeout);clearTimeout(followup);timeout=setTimeout(()=>{void send();if(document.visibilityState==='visible')followup=setTimeout(send,350);},50);};
  for(const type of ['play','pause','playing','waiting','ended','volumechange','seeking','seeked','durationchange','emptied'])document.addEventListener(type,changed,true);
  document.addEventListener('visibilitychange',changed);
  addEventListener('focus',changed);addEventListener('blur',changed);addEventListener('pageshow',changed);
  chrome.runtime.onMessage.addListener((message,sender,respond)=>{if(message.type==='MD_GET_SAMPLE')respond(sample());});
  setInterval(send,5000);send();
})();
