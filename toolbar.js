export function liveBlockReason(media) {
  if (!media || media.live === true) return '';
  const path = media.contentKey || '';
  if (/\/clips?(?:\/|$)/i.test(path)) return 'Клипы не засчитываются';
  if (/\/videos(?:\/|$)/i.test(path)) return 'Записи эфиров не засчитываются';
  return 'Откройте прямой эфир';
}

export function toolbarBadge({state,media,authenticated=false,demo=false,offline=false,proofAt=0,proofTabId,now=Date.now(),production=false}) {
  const name=production?'Money Drops':'Money Drops · Dev';
  const balance=Number.isSafeInteger(state?.balanceMicro)?'\nМонеты просмотра: '+(state.balanceMicro/1e6).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})+' монет':'';
  const view=(text,color,status,showBalance=true)=>({text,color,title:name+' · '+status+(showBalance?balance:'')});
  if(demo)return view('D','#7c3aed','Демо: начисления имитируются',false);
  if(!authenticated)return view('','#64748b','Войдите через Telegram',false);
  if(offline)return view('!','#b91c1c','Нет связи с сервером');
  if(state?.otherInstallation)return view('II','#b45309','Сессия на другом устройстве');
  if(!state?.armed)return view('','#64748b','Сессия не запущена');
  const fresh=proofAt>0&&now-proofAt<15_000&&now>=proofAt&&media?.tabId===proofTabId;
  const eligible=media?.live===true&&media.playing&&media.visible&&media.focused&&media.audible&&!media.seeking;
  if(state.running&&fresh&&eligible){
    const channel=String(media.contentKey||'').replace(/^\/|\/$/g,'').toLowerCase();
    const multiplier=state.channelMultiplier;
    if(Number.isFinite(multiplier)&&multiplier>1&&channel&&channel===state.channelKey){
      const factor=multiplier.toLocaleString('ru-RU',{maximumFractionDigits:2});
      const rate=Number.isSafeInteger(state.serverRateMicro)?' · '+(state.serverRateMicro/1e6).toLocaleString('ru-RU',{maximumFractionDigits:2})+' монет/час':'';
      return {...view('✓+','#6d28d9','Бонусный канал ×'+factor+rate),textColor:'#ffe29a'};
    }
    return view('✓','#15803d','Начисления идут');
  }
  const reason=liveBlockReason(media)||(!media?'Откройте Twitch':!media.playing?'Видео на паузе':!media.visible||!media.focused?'Вкладка неактивна':!media.audible?'Звук выключен':media.seeking?'Перемотка':'Ожидаем подтверждение просмотра');
  return view('II','#b45309',reason);
}
