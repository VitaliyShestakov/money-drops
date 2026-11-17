let key='';
const $=s=>document.querySelector(s),money=v=>(Number(v)/1e6).toLocaleString('ru-RU',{maximumFractionDigits:6});
async function api(path,body){const r=await fetch('/v1/admin/'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const value=await r.json();if(!r.ok)throw new Error(value.error);return value;}
function node(tag,text){const n=document.createElement(tag);if(text)n.textContent=text;return n;}
async function refresh(){
  try{
    const data=await api('overview');$('#environment-badge').textContent=(data.environment==='production'?'PROD':'DEV')+' · ТЕСТОВЫЕ ДЕНЬГИ';$('#dashboard').hidden=false;$('#message').textContent='Telegram: '+data.telegram;
    $('#channels').replaceChildren(...data.channels.map(channel=>{
      const row=node('article'),info=node('div',channel.displayName);info.append(node('small',`twitch.tv/${channel.channel} · ×${String(channel.multiplier).replace('.',',')} · ${channel.enabled?'Включён':'Выключен'}`));row.append(info);
      const edit=node('button','Изменить');edit.onclick=()=>{$('#channel-name').value=channel.channel;$('#channel-display').value=channel.displayName;$('#channel-multiplier').value=channel.multiplier;$('#channel-enabled').checked=channel.enabled;$('#channel-name').focus();};row.append(edit);
      const toggle=node('button',channel.enabled?'Выключить':'Включить');toggle.onclick=async()=>{toggle.disabled=true;try{await api('channel',{...channel,enabled:!channel.enabled});await refresh();}catch(error){$('#message').textContent=error.message;toggle.disabled=false;}};row.append(toggle);return row;
    }));
    $('#users').replaceChildren(...data.users.map(u=>{
      const row=node('article'),info=node('div',u.display_name);info.append(node('small',u.id),node('small',`Баланс ${money(u.balance_micro)} ₽ · резерв ${money(u.reserved_micro)} ₽`));row.append(info);
      const select=node('select');select.setAttribute('aria-label','Тариф '+u.display_name);
      for(const [value,label]of [['free','Free'],['auto','Авто · 99 ₽'],['boost','Буст · 299 ₽']]){const option=node('option',label);option.value=value;option.selected=u.plan===value;select.append(option);}row.append(select);
      const button=node('button','Выдать на 30 дней');button.onclick=async()=>{button.disabled=true;try{await api('plan',{userId:u.id,plan:select.value});await refresh();}catch(e){$('#message').textContent=e.message;button.disabled=false;}};row.append(button);return row;
    }));
    $('#withdrawals').replaceChildren(...data.withdrawals.map(w=>{const row=node('article');row.append(node('div',`${money(w.amount_micro)} ₽ · ${w.status}`));if(w.status==='pending')for(const [status,label]of [['test_paid','Отметить тестовую выплату'],['rejected','Отклонить и вернуть баланс']]){const b=node('button',label);b.onclick=async()=>{b.disabled=true;try{await api('withdrawal',{id:w.id,status});await refresh();}catch(e){$('#message').textContent=e.message;b.disabled=false;}};row.append(b);}return row;}));
    $('#periods').replaceChildren(...data.periods.map(p=>node('article',`${p.id}: начислено ${money(p.allocated_micro)} из ${money(p.budget_micro)} тестовых ₽`)));
  }catch(error){$('#message').textContent=error.message;}
}
$('#login').onsubmit=async e=>{e.preventDefault();key=$('#key').value;$('#key').value='';await refresh();};
$('#refresh').onclick=refresh;$('#logout').onclick=()=>{key='';$('#dashboard').hidden=true;$('#message').textContent='Отключено';};

$('#channel-form').onsubmit=async event=>{event.preventDefault();const button=event.currentTarget.querySelector('button');button.disabled=true;try{await api('channel',{channel:$('#channel-name').value,displayName:$('#channel-display').value.trim()||undefined,multiplier:Number($('#channel-multiplier').value),enabled:$('#channel-enabled').checked});await refresh();$('#message').textContent='Канал сохранён. Повышение применяется к следующим подтверждённым интервалам.';}catch(error){$('#message').textContent=error.message;}finally{button.disabled=false;}};
