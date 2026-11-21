let key='',environment='development';
const $=selector=>document.querySelector(selector),coins=value=>(Number(value)/1e6).toLocaleString('ru-RU',{maximumFractionDigits:3});
async function api(path,body){const response=await fetch('/v1/admin/'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000)});const value=await response.json();if(!response.ok)throw new Error(value.error||'Ошибка сервера');return value;}
function node(tag,text){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;}
function action(label,fn){const b=node('button',label);b.onclick=async()=>{b.disabled=true;try{await fn(b);}catch(error){$('#message').textContent=error.message;}finally{b.disabled=false;}};return b;}
async function refresh(){
 const data=await api('overview');environment=data.environment;$('#environment-badge').textContent=(environment==='production'?'PROD':'DEV')+' · ТЕСТОВЫЕ БАЛЛЫ';$('#dashboard').hidden=false;$('#message').textContent='Telegram: '+data.telegram+(data.miniappUrl?' · Mini App HTTPS настроен':' · Mini App локально через админку');
 const current=$('#fund-week').value;$('#fund-week').replaceChildren();for(const value of [data.week.id,new Date(data.week.end+3*3600000).toISOString().slice(0,10)]){const option=node('option',value);option.value=value;option.selected=current===value;$('#fund-week').append(option);}
 $('#rollover-source').replaceChildren(...data.funds.filter(fund=>Number(fund.ends_at)<=Date.now()).map(fund=>{const option=node('option',fund.id);option.value=fund.id;return option;}));
 $('#rollover-target').replaceChildren(...data.funds.filter(fund=>!fund.published&&Number(fund.opened)===0&&fund.id>=data.week.id).map(fund=>{const option=node('option',fund.id);option.value=fund.id;return option;}));
 $('#rollover-form button').disabled=!$('#rollover-source').options.length||!$('#rollover-target').options.length;
 $('#funds').replaceChildren(...data.funds.map(fund=>{const row=node('article');row.append(node('div',`${fund.id} · ${fund.published?'Открыт':'Приостановлен'} · ${fund.opened}/${fund.total} открытий · использовано $${(fund.allocated_cents/100).toFixed(2)} из $${(fund.budget_cents/100).toFixed(2)} · цена кейса в баллах — ${coins(fund.price_micro)}`));row.append(action(fund.published?'Приостановить':'Возобновить',async()=>{await api('fund/status',{id:fund.id,published:!fund.published});await refresh();}));return row;}));
 const labels={earning:'Начислено за просмотр',case_open:'Потрачено на кейсы',skin_exchange:'Возвращено за предметы',test_grant:'Тестовые пополнения'};
 $('#metrics').replaceChildren(...data.metrics.map(metric=>node('article',`${labels[metric.type]}: ${coins(Math.abs(Number(metric.amount_micro)))} · операций ${metric.count}`)));
 $('#users').replaceChildren(...data.users.map(user=>{
  const row=node('article'),info=node('div',user.display_name);
  row.dataset.userId=user.id;
  info.append(node('small',user.id),node('small',`Баланс баллов — ${coins(user.balance_micro)}`),node('small',`Лимит кейсов на неделю: ${user.quota_opening_id?'1 / 1':'0 / 1'}`));row.append(info);
  const select=node('select');select.setAttribute('aria-label','Тариф '+user.display_name);for(const [value,label]of [['free','Free'],['auto','Авто · 99 ₽'],['boost','Буст · 299 ₽']]){const option=node('option',label);option.value=value;option.selected=user.plan===value;select.append(option);}row.append(select,action('Выдать на 30 дней',async()=>{await api('plan',{userId:user.id,plan:select.value});await refresh();}));
  if(user.quota_opening_id){
   const reset=action('Сбросить лимит кейсов',async()=>{
    if(!window.confirm(`Сбросить недельный лимит кейсов для ${user.display_name} (${user.id})?`))return;
    const result=await api('case-limit/reset',{userId:user.id,openingId:user.quota_opening_id});
    await refresh();
    $('#message').textContent=result.reset?'Лимит кейсов сброшен для '+user.display_name+'.':'Лимит уже сброшен или изменилась неделя.';
   });
   reset.className='reset-case-limit';
   row.append(reset);
  }
  if(environment!=='production'){
   row.append(action('+1000 тестовых баллов',async button=>{button.dataset.requestKey||=crypto.randomUUID();await api('coins',{userId:user.id,coins:1000,requestKey:button.dataset.requestKey});await refresh();}));
   row.append(action('Открыть Mini App',async()=>{const previewWindow=window.open('about:blank','_blank');if(previewWindow)previewWindow.opener=null;try{const result=await api('miniapp-preview',{userId:user.id});const url='/miniapp/#preview='+encodeURIComponent(result.code);if(previewWindow)previewWindow.location.replace(url);else{const link=node('a','Нажмите, чтобы открыть Mini App (ссылка действует минуту)');link.href=url;link.target='_blank';link.rel='noopener noreferrer';row.append(link);}}catch(error){previewWindow?.close();throw error;}}));
  }return row;
 }));
 $('#channels').replaceChildren(...data.channels.map(channel=>{const row=node('article'),info=node('div',channel.displayName);info.append(node('small',`twitch.tv/${channel.channel} · ×${String(channel.multiplier).replace('.',',')} · ${channel.enabled?'Включён':'Выключен'}`));row.append(info,action('Изменить',async()=>{$('#channel-name').value=channel.channel;$('#channel-display').value=channel.displayName;$('#channel-multiplier').value=channel.multiplier;$('#channel-enabled').checked=channel.enabled;$('#channel-name').focus();}),action(channel.enabled?'Выключить':'Включить',async()=>{await api('channel',{...channel,enabled:!channel.enabled});await refresh();}));return row;}));
}
$('#login').onsubmit=async event=>{event.preventDefault();key=$('#key').value;$('#key').value='';try{await refresh();}catch(error){$('#message').textContent=error.message;}};
$('#refresh').onclick=()=>refresh().catch(error=>$('#message').textContent=error.message);$('#logout').onclick=()=>{key='';$('#dashboard').hidden=true;$('#users').replaceChildren();$('#message').textContent='Отключено';};
function form(selector,fn){$(selector).onsubmit=async event=>{event.preventDefault();const button=event.currentTarget.querySelector('button');button.disabled=true;try{await fn();await refresh();$('#message').textContent='Сохранено.';}catch(error){$('#message').textContent=error.message;}finally{button.disabled=false;}};}
form('#channel-form',()=>api('channel',{channel:$('#channel-name').value,displayName:$('#channel-display').value.trim()||undefined,multiplier:Number($('#channel-multiplier').value),enabled:$('#channel-enabled').checked}));
form('#fund-form',()=>api('fund',{id:$('#fund-week').value,budgetCents:Math.round(Number($('#fund-budget').value)*100),priceCoins:Number($('#fund-price').value),published:$('#fund-published').checked,groups:$('#fund-empty').checked?[]:[...document.querySelectorAll('.group-row')].map(row=>({name:row.dataset.name,rarity:row.dataset.rarity,count:Number(row.querySelector('[data-field=count]').value),costCents:Math.round(Number(row.querySelector('[data-field=cost]').value)*100),exchangeCoins:Number(row.querySelector('[data-field=exchange]').value)}))}));

form('#rollover-form',()=>api('fund/rollover',{sourceId:$('#rollover-source').value,targetId:$('#rollover-target').value}));
