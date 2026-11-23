export function liveBlock(media) {
  if (!media || media.live === true) return null;
  const path = media.contentKey || '';
  if (/\/clips?(?:\/|$)/i.test(path)) return { code: 'clip', reason: 'Клипы не засчитываются' };
  if (/\/videos(?:\/|$)/i.test(path)) return { code: 'recording', reason: 'Записи эфиров не засчитываются' };
  return { code: 'not-live', reason: 'Откройте прямой эфир' };
}

// Shared by the popup and browser action so their status and reason agree.
export function viewingStatus(state, media) {
  const paused = (code, reason) => ({ kind: 'paused', code, title: 'Пауза', reason });
  if (state?.serverError) return { kind: 'error', code: 'server-error', title: 'Нет связи с сервером' };
  if (media && media.twitchAuthenticated !== true) return { kind: 'error', code: 'twitch-login', title: 'Войдите в Twitch' };
  if (state?.otherInstallation) return paused('other-device', 'Сессия на другом устройстве');
  if (!media) return state?.armed ? paused('twitch-closed', 'Откройте Twitch')
    : { kind: 'idle', code: 'disconnected', title: 'Не запущено', reason: 'Откройте прямой эфир на Twitch' };
  const nonLive = liveBlock(media);
  if (nonLive) return paused(nonLive.code, nonLive.reason);
  if (!media.playing) return paused('video-paused', 'Видео на паузе');
  if (!media.visible || !media.focused) return paused('tab-inactive', 'Вкладка неактивна');
  if (!media.audible) return paused('muted', 'Выключен звук');
  if (media.seeking) return paused('seeking', 'Перемотка видео');
  if (state?.running) return { kind: 'ok', code: 'active', title: 'Начисления идут' };
  return { kind: 'waiting', code: 'confirming', title: 'Подтверждаем просмотр' };
}

export function toolbarBadge({state,media,authenticated=false,demo=false,offline=false,proofAt=0,proofTabId,now=Date.now(),production=false}) {
  const name=production?'Money Drops':'Money Drops · Dev';
  const balance=Number.isSafeInteger(state?.balanceMicro)?'\nБаллы активности — '+(state.balanceMicro/1e6).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2}):'';
  const view=(text,color,status,showBalance=true)=>({text,color,textColor:'#ffffff',title:name+' · '+status+(showBalance?balance:'')});
  if(demo)return view('D','#7c3aed','Демо: начисления имитируются',false);
  if(!authenticated)return view('!','#64748b','Войдите через Telegram',false);
  const fresh=proofAt>0&&now-proofAt<15_000&&now>=proofAt&&media?.tabId===proofTabId;
  const status=viewingStatus({...state,serverError:offline||state?.serverError,running:!!state?.running&&fresh},media);
  if(status.kind==='error')return view('!','#b91c1c',status.title);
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
  return view('II','#b45309',status.title);
}
