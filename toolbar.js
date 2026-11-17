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
  const eligible=media?.playing&&media.visible&&media.focused&&media.audible&&!media.seeking;
  if(state.running&&fresh&&eligible)return view('✓','#15803d','Начисления идут');
  const reason=!media?'Откройте Twitch или YouTube':!media.playing?'Видео на паузе':!media.visible||!media.focused?'Вкладка неактивна':!media.audible?'Звук выключен':media.seeking?'Перемотка':'Ожидаем подтверждение просмотра';
  return view('II','#b45309',reason);
}
