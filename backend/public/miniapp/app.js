const root=document.querySelector('#app'),modal=document.querySelector('#modal'),notice=document.querySelector('#notice');
const esc=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const coins=value=>(value/1e6).toLocaleString('ru-RU',{maximumFractionDigits:2});
const pointPlural=new Intl.PluralRules('ru-RU',{maximumFractionDigits:2});
const pointAmount=value=>coins(value)+' '+({one:'балл',few:'балла',many:'баллов',other:'балла'})[pointPlural.select(value/1e6)];
const date=value=>new Date(value).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})+' МСК';
const icons={case:'<path d="m3 8 9-5 9 5v11l-9 4-9-4V8Zm0 0 9 5 9-5M12 13v10M7 5l10 5"/>',inventory:'<path d="M5 6h14v15H5zM8 6V3h8v3M8 11h8M8 15h5"/>',history:'<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7M12 7v5l3 2"/>',profile:'<circle cx="12" cy="7" r="4"/><path d="M4 22v-3a8 8 0 0 1 16 0v3"/>',arrow:'<path d="m6 18 12-12M6 6h12v12"/>',coin:'<path d="m12 2 9 10-9 10L3 12Z"/><path d="m12 7 4 5-4 5-4-5z"/>',check:'<path d="m5 12 4 4L19 6"/>',bolt:'<path d="m14 2-3 8h8L9 22l2-9H4z"/>'};
const icon=name=>`<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]||icons.coin}</svg>`;
const art=rarity=>`<svg class="skin-art ${rarity}" viewBox="0 0 280 120" fill="none" aria-hidden="true"><path class="skin-shadow" d="M43 87h184"/><path class="skin-body" d="m30 45 48 3 18-14h71l8 12h64v10h-78l-11 16h-18l-9-12H91L66 76H35l16-19-21-2z"/><path class="skin-accent" d="m96 34 8 26h19l-5-26m33 0 10 22m-48 4-9 25 17 8 13-21M178 46v-8h43v8"/><path class="skin-line" d="M82 49h78M187 51h44M144 41h8M42 64h22"/><path class="skin-glint" d="m230 18 2 8 8 2-8 2-2 8-2-8-8-2 8-2z"/></svg>`;
let token='',key='',state,screen='case',busy=false,refreshing=false,pending,toastTimer,environment='development';
const requestedScreen=new URLSearchParams(location.search).get('screen');
if(['case','inventory','history','profile'].includes(requestedScreen))screen=requestedScreen;
function toast(text){notice.textContent=text;notice.classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>notice.classList.remove('visible'),5000);}
async function api(path,body){
 let response;try{response=await fetch('/v1/miniapp/'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(10000)});}catch{throw new Error('Нет связи с сервером. Баллы и предметы хранятся на сервере.');}
 const data=await response.json();if(!response.ok){if(response.status===401){sessionStorage.removeItem(key);token='';}const error=new Error(data.error||'Не удалось выполнить действие.');error.status=response.status;throw error;}return data;
}
function shell(){
 root.innerHTML=`<div class="mini-shell"><header class="mini-header"><div class="brand"><span class="brand-mark">${icon('coin')}</span><span>money<span>drops</span></span></div><button class="balance-chip" data-screen="profile" aria-label="Баланс баллов">${icon('coin')}<strong class="coin-balance">${coins(state.balanceMicro)}</strong></button></header><div class="test-banner"><span></span>ТЕСТОВЫЙ РЕЖИМ · РЕАЛЬНЫХ ПРЕДМЕТОВ НЕТ</div><main class="screen-${screen}">${({case:casePage,inventory:inventoryPage,history:historyPage,profile:profilePage})[screen]()}</main><nav aria-label="Основная навигация">${[['case','Кейс'],['inventory','Инвентарь'],['history','История'],['profile','Профиль']].map(([id,title])=>`<button data-screen="${id}" ${screen===id?'aria-current="page"':''}>${icon(id)}<span>${title}</span></button>`).join('')}</nav></div>`;
}
function casePage(){
 const box=state.case,affordable=state.balanceMicro>=box.priceMicro;
 const reason=box.used?'Кейс этой недели уже открыт':!box.published?'Фонд готовится к открытию':!box.remaining?'Предметы этой недели закончились':!affordable?`Не хватает баллов · ${coins(box.priceMicro-state.balanceMicro)}`:'Один кейс на аккаунт за неделю';
 const button=box.used?'До следующей недели':!box.published?'Скоро открытие':!box.remaining?'Запас закончился':affordable?'Открыть кейс':'Копите баллы за просмотр';
 return `<section class="intro"><span class="eyebrow">ВАШ ПРОСМОТР ПРЕВРАЩАЕТСЯ В ДРОП</span><h1>Смотрите стримы.<br><span>Открывайте новое.</span></h1><p>Один кейс. Случайный предмет. Только баллы за просмотр.</p></section><section class="case-card"><div class="case-card-top"><span class="pill">WEEKLY DROP</span><span class="stock">${box.remaining} предметов осталось</span></div><div class="case-visual"><div class="halo"></div><div class="crate"><span class="crate-top"></span><span class="crate-face">${icon('coin')}<b>MD</b></span><span class="crate-side"></span></div><span class="spark spark-a">✦</span><span class="spark spark-b">✧</span></div><div class="case-card-bottom"><div><h2>Weekly Drop</h2><p>Каждое открытие — тестовый скин</p></div><span class="price">${icon('coin')}${coins(box.priceMicro)}</span></div><button class="primary open-case" data-action="open" ${!box.canOpen||!affordable?'disabled':''}>${icon('case')}${button}</button><p class="case-reason">${reason}</p>${pending?'<button class="text-button" data-action="retry">Проверить результат прошлого открытия</button>':''}</section><div class="week-strip"><span>${icon(box.used?'check':'history')}${box.used?'Лимит использован: 1 / 1':'Доступно: 1 открытие в неделю'}</span><small>Обновление: ${date(box.endsAt)}</small></div><div class="section-title"><h2>Что внутри</h2><button class="text-button" data-action="refresh">Обновить</button></div><p class="section-note">Вероятности рассчитаны по оставшимся предметам и могут меняться перед открытием.</p>${box.groups.length?`<div class="drop-grid">${box.groups.map(group=>`<article class="drop-card ${group.rarity}">${art(group.rarity)}<span class="rarity-label">${rarityName(group.rarity)}</span><h3>${esc(group.name)}</h3><div><span>${(group.probability*100).toLocaleString('ru-RU',{maximumFractionDigits:2})}% · ${group.count} шт.</span><strong>${icon('coin')}${coins(group.exchangeMicro)}</strong></div></article>`).join('')}</div>`:'<div class="empty">Состав появится после подготовки нового фонда. Ваши баллы сохраняются.</div>'}<p class="fine-print">Баллы не имеют денежного курса. Тестовые предметы нельзя вывести в Steam или продать за деньги.</p>`;
}
function rarityName(rarity){return {common:'ОБЫЧНЫЙ',uncommon:'УЛУЧШЕННЫЙ',rare:'РЕДКИЙ'}[rarity];}
function inventoryPage(){
 const owned=state.inventory.filter(item=>item.state==='owned');
 return `<section class="page-intro"><span class="eyebrow">ВАШИ НАХОДКИ</span><h1>Инвентарь<span class="count">${owned.length}</span></h1><p>Оставьте предмет в коллекции или обменяйте на баллы для следующих кейсов.</p></section>${owned.length?`<div class="inventory-grid">${owned.map(item=>`<article class="inventory-card ${item.rarity}"><span class="pill">ТЕСТОВЫЙ</span>${art(item.rarity)}<span class="rarity-label">${rarityName(item.rarity)}</span><h2>${esc(item.name)}</h2><p>${date(item.createdAt)}</p><button class="secondary" data-action="exchange-confirm" data-id="${item.id}">Обменять на ${coins(item.exchangeMicro)} ${icon('coin')}</button></article>`).join('')}</div>`:`<div class="empty tall">${icon('inventory')}<h2>Первый дроп ещё впереди</h2><p>Накопите баллы и откройте Weekly Drop.</p><button class="secondary" data-screen="case">К кейсу</button></div>`}<div class="info">Вывод в Steam не подключён. В инвентаре только демонстрационные предметы.</div>`;
}
function historyPage(){
 const labels={earning:'За просмотр',case_open:'Открытие Weekly Drop',skin_exchange:'Обмен предмета',test_grant:'Тестовое пополнение администратором'};
 return `<section class="page-intro"><span class="eyebrow">ВСЁ ПОД КОНТРОЛЕМ</span><h1>История баллов</h1><p>Только подтверждённые сервером операции.</p></section><div class="history-list">${state.history.length?state.history.map(item=>`<article class="history-row"><span class="history-icon">${icon(item.type==='earning'?'bolt':item.type==='case_open'?'case':'coin')}</span><div><strong>${labels[item.type]||'Операция'}</strong><small>${date(item.at)}</small></div><b class="${item.amountMicro>0?'positive':''}">${item.amountMicro>0?'+':''}${coins(item.amountMicro)} ◈</b></article>`).join(''):'<div class="empty">История появится после первого просмотра.</div>'}</div>`;
}
function profilePage(){return `<section class="page-intro"><span class="eyebrow">MONEY DROPS</span><h1>${esc(state.profile.name)}</h1><p>Общий аккаунт с расширением. Баллы активности — <strong class="coin-balance">${coins(state.balanceMicro)}</strong>.</p></section><section class="profile-info"><h2>Как это работает</h2><ol><li>Смотрите Twitch с расширением.</li><li>Копите баллы: 100 в час по базовой ставке.</li><li>Открывайте один кейс в неделю, пока есть запас.</li><li>Оставляйте дроп или меняйте его на баллы.</li></ol><p>Бонус канала перемножается с Бустом: ×1,5 ×2 = ×3. Шансы в одинаковом кейсе равны для всех.</p></section><div class="section-title"><h2>Ваш режим просмотра</h2><span class="pill">${esc({free:'Free',auto:'Авто',boost:'Буст'}[state.plan])}</span></div><div class="plan-grid">${[['auto','Авто',99,'Автозапуск сессий','100 баллов/час'],['boost','Буст',299,'Автозапуск и баллы ×2','200 баллов/час']].map(([id,name,price,benefit,rate])=>`<article class="plan ${id==='boost'?'boost':''}"><span class="plan-icon">${icon('bolt')}</span><h3>${name}</h3><p>${benefit}<br>${rate} без бонуса канала</p><strong>${price} ₽ <small>/ 30 дней</small></strong><button class="secondary" data-action="plan" ${state.plan===id?'disabled':''}>${state.plan===id?'Подключено':'Подробнее'}</button></article>`).join('')}</div><div class="info">Оплата отключена. Тестовый тариф выдаёт администратор. Подписка не увеличивает недельный лимит и не гарантирует наличие кейсов.</div><button class="text-button logout" data-action="logout">Выйти из Mini App</button>`;}
function dialog(html){modal.innerHTML=html;modal.showModal();}
async function refresh(force=false){
 if(refreshing||busy||!token)return;refreshing=true;
 try{const next=await api('state'),important=force||!state||state.case.version!==next.case.version||state.case.id!==next.case.id||state.case.used!==next.case.used||state.plan!==next.plan||state.inventory.filter(x=>x.state==='owned').length!==next.inventory.filter(x=>x.state==='owned').length||(state.balanceMicro>=state.case.priceMicro)!==(next.balanceMicro>=next.case.priceMicro)||screen==='history';state=next;if(important&&!modal.open)shell();else root.querySelectorAll('.coin-balance').forEach(node=>node.textContent=coins(state.balanceMicro));}
 catch(error){toast(error.message);if(!token){state=null;entry(error.message);}}finally{refreshing=false;}
}
async function openCase(retry=false){
 if(busy)return;busy=true;root.querySelectorAll('button').forEach(button=>button.disabled=true);
 pending=retry?pending:null;
 if(!pending)pending={requestKey:crypto.randomUUID(),version:state.case.version};
 sessionStorage.setItem(key+'-pending',JSON.stringify(pending));
 try{
  const result=await api('open',pending);pending=null;sessionStorage.removeItem(key+'-pending');
  dialog(`<div class="reveal"><span class="eyebrow">WEEKLY DROP</span><h2>Ваш дроп уже определён</h2><div class="wheel"><span class="wheel-marker"></span><div class="wheel-track">${Array.from({length:24},(_,i)=>{const rarity=i===18?result.rarity:['common','uncommon','rare'][i%3];return `<div class="wheel-item ${rarity}">${art(rarity)}</div>`;}).join('')}</div></div><p>Сохраняем предмет в инвентаре…</p></div>`);
  const track=modal.querySelector('.wheel-track'),end=modal.querySelector('.wheel').clientWidth/2-(18*140+70);
  const animation=track.animate([{transform:'translateX(0)'},{transform:`translateX(${end}px)`}],{duration:matchMedia('(prefers-reduced-motion: reduce)').matches?1:2500,easing:'cubic-bezier(.12,.7,.1,1)',fill:'forwards'});
  await animation.finished.catch(()=>{});
  modal.innerHTML=`<div class="result ${result.rarity}"><span class="eyebrow">ВАШ ТЕСТОВЫЙ ДРОП</span>${art(result.rarity)}<span class="rarity-label">${rarityName(result.rarity)}</span><h2>${esc(result.name)}</h2><p>Предмет уже в вашем инвентаре. Реальная выдача отключена.</p><button class="primary" data-modal="inventory">Оставить в инвентаре</button><button class="secondary" data-modal="exchange" data-id="${result.id}">Обменять на ${coins(result.exchangeMicro)} ◈</button></div>`;
 }catch(error){if(error.status&&error.status<500){pending=null;sessionStorage.removeItem(key+'-pending');}toast(error.message);}finally{busy=false;await refresh(true);if(!modal.open&&state)shell();}
}
async function exchange(id){if(busy)return;busy=true;modal.querySelectorAll('button').forEach(b=>b.disabled=true);try{await api('inventory/'+id+'/exchange',{});modal.close();toast('Предмет обменян. Баллы зачислены.');}catch(error){toast(error.message);}finally{busy=false;await refresh(true);modal.querySelectorAll('button').forEach(b=>b.disabled=false);}}
root.addEventListener('click',async event=>{
 const button=event.target.closest('button');if(!button||button.disabled||busy)return;
 if(button.dataset.screen){screen=button.dataset.screen;shell();window.scrollTo(0,0);return;}
 const action=button.dataset.action;
 if(action==='open')return openCase();if(action==='retry')return openCase(true);if(action==='refresh')return refresh(true);
 if(action==='exchange-confirm'){const item=state.inventory.find(x=>x.id===button.dataset.id&&x.state==='owned');if(item)dialog(`<h2>Обменять предмет?</h2><p>${esc(item.name)}</p><p>Получите ${pointAmount(item.exchangeMicro)}. Предмет исчезнет из инвентаря. Недельный лимит открытия сохранится.</p><button class="primary" data-modal="exchange" data-id="${item.id}">Обменять на ${coins(item.exchangeMicro)} ◈</button><button class="text-button" data-modal="close">Оставить предмет</button>`);}
 if(action==='plan')dialog('<h2>Подписки в тестовом режиме</h2><p>Оплата ещё не подключена. «Авто» и «Буст» выдаёт администратор через dev-админку. Деньги не списываются.</p><button class="primary" data-modal="close">Понятно</button>');
 if(action==='logout'){try{await api('logout',{});}catch{}sessionStorage.removeItem(key);sessionStorage.removeItem(key+'-pending');token='';state=null;pending=null;entry('Вы вышли. Откройте новую ссылку из админки или зайдите через Telegram.');}
});
modal.addEventListener('click',event=>{const button=event.target.closest('[data-modal]');if(!button||button.disabled||busy)return;if(button.dataset.modal==='exchange')return exchange(button.dataset.id);modal.close();if(button.dataset.modal==='inventory'){screen='inventory';shell();}});
modal.addEventListener('close',()=>{if(state&&!busy)shell();});
modal.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
function entry(message){root.innerHTML=`<main class="entry"><div class="brand-mark">${icon('coin')}</div><span class="eyebrow">MONEY DROPS · MINI APP</span><h1>Ваш следующий<br><span>дроп начинается здесь.</span></h1><p>${esc(message||'Откройте Mini App из Telegram-бота. Для локального тестирования используйте одноразовую ссылку из dev-админки.')}</p><div class="info">Только тестовые баллы и предметы. Реальной выдачи и платежей нет.</div>${environment!=='production'?'<a class="secondary" href="/admin">Открыть dev-админку</a>':''}</main>`;}
async function boot(){
 try{
  const config=await(await fetch('/v1/config')).json();environment=config.environment;key='money-drops-miniapp-'+environment;
  const preview=new URLSearchParams(location.hash.slice(1)).get('preview');if(location.hash)history.replaceState(null,'',location.pathname);
  if(preview){const login=await api('preview',{code:preview});token=login.token;sessionStorage.setItem(key,token);}
  else if(window.Telegram?.WebApp?.initData){const login=await api('auth',{initData:window.Telegram.WebApp.initData});token=login.token;sessionStorage.setItem(key,token);}
  else token=sessionStorage.getItem(key)||'';
  try{pending=JSON.parse(sessionStorage.getItem(key+'-pending')||'null');}catch{pending=null;}
  if(!token){entry();return;}
  window.Telegram?.WebApp?.ready();window.Telegram?.WebApp?.expand();await refresh(true);
 }catch(error){entry(error.message);}
}
void boot();setInterval(()=>{if(document.visibilityState==='visible')void refresh();},5000);addEventListener('focus',()=>void refresh());
