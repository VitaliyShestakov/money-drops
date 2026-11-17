import { API_URL, BUILD_ENV } from './runtime-config.js';
const API=API_URL,ENV='money-drops-environment',AUTH=BUILD_ENV==='production'?'money-drops-production-auth':'money-drops-dev-auth',INSTALL=BUILD_ENV==='production'?'money-drops-production-installation-id':'money-drops-installation-id',CHALLENGE=BUILD_ENV==='production'?'money-drops-production-login-challenge':'money-drops-login-challenge';
const extension=location.protocol==='chrome-extension:';
if(extension&&typeof chrome!=='undefined'){
  let port,ownerWindowId,documentId,stopped=false,reconnect;
  const report=()=>{try{port?.postMessage({focused:document.visibilityState==='visible'&&document.hasFocus(),windowId:ownerWindowId,documentId});}catch{}};
  async function connectPopup(){
    if(stopped)return;
    try{
      if(await chrome.tabs.getCurrent())return;
      const contexts=await chrome.runtime.getContexts({contextTypes:['POPUP']});
      const context=contexts.find(context=>context.documentUrl===location.href);
      if(!context)return;
      documentId=context.documentId;
      const window=await chrome.windows.getCurrent();
      const connected=chrome.runtime.connect({name:'MD_POPUP_FOCUS'});
      ownerWindowId=window.id;port=connected;
      connected.onDisconnect.addListener(()=>{if(port===connected)port=null;if(!stopped)reconnect=setTimeout(connectPopup,500);});
      report();
    }catch{/* Reloading an extension invalidates the old popup's context. */}
  }
  addEventListener('focus',report);addEventListener('blur',report);
  document.addEventListener('visibilitychange',report);
  const timer=setInterval(report,2000);
  addEventListener('pagehide',()=>{stopped=true;clearTimeout(reconnect);clearInterval(timer);port?.disconnect();},{once:true});
  connectPopup();
}
export async function environment(){
  if(BUILD_ENV==='production')return 'production';
  if(new URL(location.href).searchParams.has('mode'))return new URL(location.href).searchParams.get('mode')==='dev'?'development':'demo';
  return extension?(await chrome.storage.local.get(ENV))[ENV]||'development':localStorage.getItem(ENV)||'demo';
}
export async function setEnvironment(value){if(BUILD_ENV==='production')throw new Error('Окружение prod-сборки фиксировано.');if(!['development','demo'].includes(value))throw new Error('Неизвестное окружение.');if(extension)await chrome.storage.local.set({[ENV]:value});else localStorage.setItem(ENV,value);location.href=location.pathname;}
async function request(path,body,method){
  const auth=localStorage.getItem(AUTH);
  let response;
  try{response=await fetch(API+path,{method:method||(body?'POST':'GET'),headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+auth}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(8000)});}catch{throw new Error(BUILD_ENV==='production'?'Сервер временно недоступен. Попробуйте позже.':'Backend недоступен. Запустите dev-стенд.');}
  const serverEnvironment=response.headers.get('X-Money-Drops-Environment');
  if((serverEnvironment&&serverEnvironment!==BUILD_ENV)||(BUILD_ENV==='production'&&!serverEnvironment))throw new Error('Окружение сервера не совпадает со сборкой расширения.');
  const data=await response.json();if(!response.ok){if(response.status===401)localStorage.removeItem(AUTH);throw new Error(data.error);}return data;
}
export async function remote(action,extra={}){
  if(extension){const result=await chrome.runtime.sendMessage({type:'MD_COMMAND',action,...extra});if(!result?.ok)throw new Error(result?.error||'Перезагрузите расширение в chrome://extensions.');return result.value;}
  switch(action){
    case 'config':return request('/v1/config');
    case 'channels':return request('/v1/channels');
    case 'state':return request('/v1/me');
    case 'pending':return !!sessionStorage.getItem(CHALLENGE);
    case 'login':{
      let id=localStorage.getItem(INSTALL);if(!id){id=crypto.randomUUID();localStorage.setItem(INSTALL,id);}
      const challenge=await request('/v1/auth/start',{installationId:id});sessionStorage.setItem(CHALLENGE,JSON.stringify(challenge));window.open(challenge.botUrl,'_blank','noopener');return {auth:'channel'};
    }
    case 'poll':{
      const challenge=JSON.parse(sessionStorage.getItem(CHALLENGE)||'null');if(!challenge)return {status:'guest'};
      const result=await request('/v1/auth/poll',{id:challenge.id,pollToken:challenge.pollToken});
      if(result.status==='ready'){localStorage.setItem(AUTH,result.token);sessionStorage.removeItem(CHALLENGE);}return {status:result.status};
    }
    case 'channel':window.open((await request('/v1/config')).channelUrl,'_blank','noopener');return {};
    case 'start':await request('/v1/sessions/start',{});return request('/v1/me');
    case 'stop':await request('/v1/sessions/stop',{});return request('/v1/me');
    case 'autostart':await request('/v1/settings',{autoStart:extra.value},'PATCH');return request('/v1/me');
    case 'telegram':{const config=await request('/v1/config');if(!/^[A-Za-z0-9_]+$/.test(config.botUsername||''))throw new Error('Бот ещё не настроен.');window.open('https://t.me/'+config.botUsername,'_blank','noopener');return {};}
    case 'admin':if(BUILD_ENV==='production')throw new Error('Команда недоступна.');window.open(API+'/admin','_blank','noopener');return {};
    case 'logout':try{await request('/v1/logout',{});}finally{localStorage.removeItem(AUTH);sessionStorage.removeItem(CHALLENGE);}return {};
    default:throw new Error('Неизвестная команда.');
  }
}
