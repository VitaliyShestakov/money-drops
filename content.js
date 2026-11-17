(() => {
  if (globalThis.__moneyDropsTracker) return;
  globalThis.__moneyDropsTracker = true;
  let timeout;
  const sample = () => {
    const videos=[...document.querySelectorAll('video')];
    const video=videos.sort((a,b)=>b.clientWidth*b.clientHeight-a.clientWidth*a.clientHeight)[0];
    const platform=location.hostname.endsWith('youtube.com')?'YouTube':'Twitch';
    const rect=video?.getBoundingClientRect();
    return {
      platform,contentKey:platform==='YouTube'?new URL(location.href).searchParams.get('v')||location.pathname:location.pathname,
      playing:!!(video&&!video.paused&&!video.ended&&video.readyState>=2),
      visible:!!(video&&document.visibilityState==='visible'&&rect.width>0&&rect.height>0&&rect.bottom>0&&rect.right>0&&rect.top<innerHeight&&rect.left<innerWidth),
      audible:!!(video&&!video.muted&&video.volume>0),seeking:!!video?.seeking,position:video?.currentTime||0
    };
  };
  async function send(){try{await chrome.runtime.sendMessage({type:'MD_SAMPLE',sample:sample()});}catch{/* An extension reload invalidates old content-script contexts. */}}
  const changed=()=>{clearTimeout(timeout);timeout=setTimeout(send,120);};
  for(const type of ['play','pause','playing','waiting','ended','volumechange','seeking','seeked'])document.addEventListener(type,changed,true);
  document.addEventListener('visibilitychange',changed);
  chrome.runtime.onMessage.addListener((message,sender,respond)=>{if(message.type==='MD_GET_SAMPLE')respond(sample());});
  setInterval(send,5000);send();
})();
