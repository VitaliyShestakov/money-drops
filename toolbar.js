export function liveBlockReason(media) {
  if (!media || media.live === true) return '';
  const path = media.contentKey || '';
  if (/\/clips?(?:\/|$)/i.test(path)) return 'Клипы не засчитываются';
  if (/\/videos(?:\/|$)/i.test(path)) return 'Записи эфиров не засчитываются';
  return 'Откройте прямой эфир';
}

export function needsManualStart(state,media,now=Date.now()) {
  const automatic=['auto','boost'].includes(state?.plan)&&state.planUntil>now&&state.autoStart===true;
  return state?.armed===false&&state.running!==true&&!state.otherInstallation&&!state.serverError&&!automatic
    &&media?.twitchAuthenticated===true&&media.live===true&&media.playing===true&&media.visible===true&&media.focused===true&&media.audible===true&&media.seeking===false;
}

// Shared by the popup and browser action so their status and reason agree.
export function viewingStatus(state, media, now = Date.now()) {
  const paused = reason => ({ kind: 'paused', title: 'Пауза', reason });
  if (state?.serverError) return { kind: 'error', title: 'Нет связи с сервером' };
  if (media && media.twitchAuthenticated !== true) return { kind: 'error', title: 'Войдите в Twitch' };
  if (state?.otherInstallation) return paused('Сессия на другом устройстве');
  if (!media) return state?.armed ? paused('Откройте Twitch') : { kind: 'idle', title: 'Не запущено', reason: 'Проверьте условия просмотра' };
  const nonLiveReason = liveBlockReason(media);
  if (nonLiveReason) return paused(nonLiveReason);
  if (!media.playing) return paused('Видео на паузе');
  if (!media.visible || !media.focused) return paused('Вкладка неактивна');
  if (!media.audible) return paused('Выключен звук');
  if (media.seeking) return paused('Перемотка видео');
  if (needsManualStart(state, media, now)) return { kind: 'ready', title: 'Нажмите «Копить баллы»' };
  if (state?.running) return { kind: 'ok', title: 'Начисления идут' };
  if (state?.armed) return paused('Подтверждаем просмотр');
  return { kind: 'idle', title: 'Не запущено', reason: 'Проверьте условия просмотра' };
}

export function toolbarBadge({state,media,authenticated=false,demo=false,offline=false,proofAt=0,proofTabId,now=Date.now(),production=false}) {
  const name=production?'Money Drops':'Money Drops · Dev';
  const balance=Number.isSafeInteger(state?.balanceMicro)?'\nБаллы активности — '+(state.balanceMicro/1e6).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2}):'';
  const view=(text,color,status,showBalance=true)=>({text,color,textColor:'#ffffff',title:name+' · '+status+(showBalance?balance:'')});
  if(demo)return view('D','#7c3aed','Демо: начисления имитируются',false);
  if(!authenticated)return view('!','#64748b','Войдите через Telegram',false);
  const fresh=proofAt>0&&now-proofAt<15_000&&now>=proofAt&&media?.tabId===proofTabId;
  const status=viewingStatus({...state,serverError:offline||state?.serverError,running:!!state?.running&&fresh},media,now);
  if(status.kind==='error')return view('!','#b91c1c',status.title);
  if(status.kind==='ready')return {...view('!','#b91c1c',status.title),outline:true};
  if(status.kind==='idle')return view('II','#64748b',status.title+' — '+status.reason);
  if(status.kind==='paused')return view('II','#b45309',status.title+' — '+status.reason);
  if(status.kind==='ok'){
    const channel=String(media.contentKey||'').replace(/^\/|\/$/g,'').toLowerCase();
    const multiplier=state.channelMultiplier;
    if(Number.isFinite(multiplier)&&multiplier>1&&channel&&channel===state.channelKey){
      const factor=multiplier.toLocaleString('ru-RU',{maximumFractionDigits:2});
      const rate=Number.isSafeInteger(state.serverRateMicro)?' · '+(state.serverRateMicro/1e6).toLocaleString('ru-RU',{maximumFractionDigits:2})+' баллов/час':'';
      return view('✦','#503079','Бонусный канал ×'+factor+rate);
    }
    return view('✔','#15803d','Начисления идут');
  }
  return view('II','#b45309','Подтверждаем просмотр');
}
