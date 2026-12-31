'use strict';
(() => {
const $=id=>document.getElementById(id);
const host=document.body.dataset.role==='host';
const WS='wss://dreamecho.onrender.com/concert-v1';
let ws, desired=false, joined=false, live=false, room='', secret='', retry=0, retryTimer, syncTimer, generation=0, offset=0, syncSamples=[], seq=0, output=null,input=null,access=null,mode=null,latency=500, audio=null, gain=null, loadPromise=null, enabled=false, audioChoice=0;
const samples=new Map(), voices=new Map(), held=new Map(), pedal=new Map(), activeVisual=new Set(), pending=new Set(), fingers=new Map(), channelControls=new Map();
const savedKey='dreamecho.concert.host.v1';
function setStatus(text,l=false){$('statusText').textContent=text;$('connection').classList.toggle('live',l)}
function err(t=''){$('error').textContent=t}
function send(m){if(ws?.readyState===WebSocket.OPEN){try{ws.send(JSON.stringify(m));return true}catch{}}return false}
function clearTimers(){for(const t of pending)clearTimeout(t);pending.clear()}
function stopVoice(key,t=0.15){const v=voices.get(key);if(!v)return;voices.delete(key);held.delete(key);if(!audio)return;try{const n=audio.currentTime;v.g.gain.cancelScheduledValues(n);v.g.gain.setTargetAtTime(0,n,t/4);for(const s of v.src)s.stop(n+t+.06)}catch{}}
function panic(clear=true){
 if(clear)clearTimers();
 for(const k of [...voices.keys()])stopVoice(k,.06);
 held.clear();pedal.clear();channelControls.clear();
 if(output){for(let ch=0;ch<16;ch++)try{output.send([176+ch,64,0]);output.send([176+ch,123,0]);output.send([176+ch,120,0]);}catch{}}
 activeVisual.clear();renderKeys();$('noteState').textContent='Esperando notas';$('meter').style.width='0%';
}
function noteName(n){return ['Do','Do♯','Re','Re♯','Mi','Fa','Fa♯','Sol','Sol♯','La','La♯','Si'][n%12]+(Math.floor(n/12)-1)}
const white=n=>![1,3,6,8,10].includes(n%12);
const keyMap=new Map(), start=48,end=84;
function buildKeyboard(){
 const k=$('keyboard'), whiteCount=Array.from({length:end-start+1},(_,i)=>start+i).filter(white).length;let wc=0;
 for(let n=start;n<=end;n++){
  const b=document.createElement('button');b.type='button';b.className='key'+(white(n)?'':' black');b.setAttribute('aria-label',noteName(n));b.dataset.note=n;
  if(white(n)){wc++;if(n%12===0)b.textContent='Do'+(Math.floor(n/12)-1);}
  else{b.style.left=((wc-.32)*100/whiteCount)+'%';b.style.width=(.64*100/whiteCount)+'%';}
  if(!host){b.disabled=true;b.tabIndex=-1}
  else{
   b.addEventListener('pointerdown',e=>{e.preventDefault();b.setPointerCapture?.(e.pointerId);if(!fingers.has(e.pointerId)){fingers.set(e.pointerId,n);hostMidi([144,n,92])}});
   const off=e=>{if(fingers.has(e.pointerId)){const p=fingers.get(e.pointerId);fingers.delete(e.pointerId);hostMidi([128,p,0])}};
   b.addEventListener('pointerup',off);b.addEventListener('pointercancel',off);b.addEventListener('lostpointercapture',off);
   b.addEventListener('keydown',e=>{if((e.key===' '||e.key==='Enter')&&!e.repeat){e.preventDefault();hostMidi([144,n,92]);}});
   b.addEventListener('keyup',e=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();hostMidi([128,n,0]);}});
  }
  k.append(b);keyMap.set(n,b);
 }
}
function renderKeys(){
 const notes=new Set([...activeVisual].map(k=>Number(k.split(':')[1])));
 for(const [n,b] of keyMap)b.classList.toggle('on',notes.has(n));
}
function visualize(d){
 const ch=d[0]&15,cmd=d[0]&240,n=d[1],v=d[2],key=ch+':'+n;
 if(cmd===144&&v>0){activeVisual.add(key);$('noteState').textContent=noteName(n)+' · intensidad '+v;$('meter').style.width=(v/127*100)+'%'}
 else if(cmd===128||cmd===144)activeVisual.delete(key);
 else if(cmd===176&&[120,123].includes(n))for(const k of [...activeVisual])if(k.startsWith(ch+':'))activeVisual.delete(k);
 renderKeys();
}
async function prepareAudio(){
 if(!audio){audio=new (window.AudioContext||window.webkitAudioContext)();gain=audio.createGain();gain.gain.value=host ? .6 : Number($('volume').value);gain.connect(audio.destination);}
 await audio.resume();
 if(!loadPromise){loadPromise=Promise.allSettled(Array.from({length:8},(_,i)=>i+1).map(async oct=>{
   const ctrl=new AbortController();const timeout=setTimeout(()=>ctrl.abort(),12000);
   try{const res=await fetch('https://tonejs.github.io/audio/salamander/C'+oct+'.mp3',{signal:ctrl.signal});if(!res.ok)throw Error('sample');const b=await audio.decodeAudioData(await res.arrayBuffer());samples.set(12*(oct+1),b)}finally{clearTimeout(timeout)}
 }))}
 return loadPromise;
}
function startVoice(ch,n,v){
 if(!audio||audio.state!=='running')return;
 const key=ch+':'+n;
 stopVoice(key,.035);
 if(voices.size>=160)stopVoice(voices.keys().next().value,.025);
 const level=(v/127)**1.5;
 const vol=channelControls.get(ch)?.get(7)??100, exp=channelControls.get(ch)?.get(11)??127;
 const a=audio.currentTime,g=audio.createGain();
 const amp=.28*level*vol/100*exp/127;
 g.gain.setValueAtTime(.0001,a);g.gain.linearRampToValueAtTime(amp,a+.009);
 g.connect(gain);let src=[];
 if(samples.size){
  let nearest=[...samples.keys()].sort((x,y)=>Math.abs(x-n)-Math.abs(y-n))[0];
  const s=audio.createBufferSource();s.buffer=samples.get(nearest);s.playbackRate.value=2**((n-nearest)/12);s.connect(g);s.start(a);src=[s];
 }else{
  const hz=440*2**((n-69)/12);
  for(const [h,weight] of [[1,1],[2,.25],[3,.08]]){
   const o=audio.createOscillator(),og=audio.createGain();o.type='sine';o.frequency.value=hz*h;og.gain.value=weight;o.connect(og);og.connect(g);o.start(a);src.push(o);
  }
  g.gain.setTargetAtTime(amp*.13,a+.04,Math.max(.15,1.5-(n-48)*.018));
 }
 voices.set(key,{g,src});held.delete(key);
 // Automatically clean finite sampled voices when the natural decay ends.
 const first=src[0];if(first)first.onended=()=>{if(voices.get(key)?.src[0]===first){voices.delete(key);held.delete(key)}try{g.disconnect()}catch{}};
}
function virtualMidi(d){
 const ch=d[0]&15,cmd=d[0]&240,n=d[1],v=d[2],key=ch+':'+n;
 if(cmd===144&&v>0){startVoice(ch,n,v);return;}
 if(cmd===128||cmd===144){if((pedal.get(ch)||0)>=64&&voices.has(key))held.set(key,true);else stopVoice(key);return;}
 if(cmd===176){
  if(n===64){pedal.set(ch,v);if(v<64)for(const k of [...held.keys()])if(k.startsWith(ch+':'))stopVoice(k);return;}
  if([120,123].includes(n)){for(const k of [...voices.keys()])if(k.startsWith(ch+':'))stopVoice(k,.08);return;}
  if(n===121){pedal.set(ch,0);channelControls.delete(ch);for(const k of [...held.keys()])if(k.startsWith(ch+':'))stopVoice(k);return;}
  if(!channelControls.has(ch))channelControls.set(ch,new Map());
  channelControls.get(ch).set(n,v);
 }
}
function perform(d){
 visualize(d);
 if(host){if(enabled)virtualMidi(d);return;}
 if(!enabled)return;
 if(mode==='midi'&&output)try{output.send(d)}catch{enabled=false;$('audioStatus').textContent='Dispositivo MIDI desconectado. Selecciónalo de nuevo.';panic()}
 else if(mode==='virtual')virtualMidi(d);
}
function enqueue(d,at){
 const elapsed=Math.max(0,at+latency-offset-Date.now());
 const id=setTimeout(()=>{pending.delete(id);perform(d)},elapsed);pending.add(id);
}
function snapshot(m){
 panic();
 seq=m.seq??seq;live=!!m.live;
 if(!live)return;const at=m.at??Date.now()+offset;
 for(const chs of m.channels||[]){
  const ch=chs.ch;
  for(const pair of chs.controls||[])enqueue(pair[1],at);
  if(chs.pedal>=64)enqueue([176+ch,64,chs.pedal],at);
  for(const [n,v] of chs.active||[])enqueue([144+ch,n,v],at);
  for(const [n,v] of chs.held||[]){enqueue([144+ch,n,v],at);enqueue([128+ch,n,0],at+4);}
 }
}
function setButtons(){
 $('connect').disabled=desired;$('stop').disabled=!desired;
 if(host){$('panic').disabled=!joined;$('resume').hidden=desired||!sessionStorage.getItem(savedKey);}
}
function sync(){send({type:'sync',id:Date.now()})}
function handle(m){
 if(m.type==='sync'&&Number.isFinite(m.id)&&Number.isFinite(m.serverTime)){
  const rtt=Date.now()-m.id;syncSamples.push({rtt,offset:m.serverTime-(m.id+rtt/2)});if(syncSamples.length>6)syncSamples.shift();
  offset=syncSamples.reduce((a,b)=>a.rtt<=b.rtt?a:b).offset;return;
 }
 if(m.type==='error'){err(m.text||'Error');desired=false;joined=false;live=false;setButtons();setStatus('No conectado');ws?.close();return;}
 if(m.type==='created'||m.type==='resumed'){
  joined=true;live=true;retry=0;room=m.code;
  if(m.secret)secret=m.secret;
  sessionStorage.setItem(savedKey,JSON.stringify({room,secret}));
  $('share').hidden=false;$('roomCode').textContent=room;
  const u=new URL('./',location.href);u.searchParams.set('sala',room);$('shareUrl').value=u.href;$('openAudience').href=u.href;
  setStatus('Emisión en directo',true);setButtons();return;
 }
 if(m.type==='joined'){joined=true;retry=0;room=m.code;$('room').value=room;setStatus('Conectado · esperando al pianista');setButtons();return;}
 if(m.type==='stats'){
  $('audience').textContent=m.listeners+' '+(m.listeners===1?'oyente':'oyentes');live=!!m.live;
  setStatus(host?'Emisión en directo':live?'Concierto en directo':'Esperando al pianista',live);return;
 }
 if(m.type==='snapshot'&&!host){snapshot(m);return;}
 if(m.type==='reset'){panic();seq=m.seq??seq;return;}
 if(m.type==='midi'&&!host&&m.seq>seq&&Array.isArray(m.data)){
  seq=m.seq;if(!enabled){visualize(m.data);return;}enqueue(m.data,m.at);return;
 }
 if(m.type==='ended'){desired=false;joined=false;live=false;room='';secret='';panic();if(host){sessionStorage.removeItem(savedKey);$('share').hidden=true};setButtons();setStatus('Concierto finalizado');$('audience').textContent='0 oyentes';}
}
function connect(kind){
 clearTimeout(retryTimer);clearInterval(syncTimer);
 const myGen=++generation;desired=true;joined=false;setButtons();err();setStatus('Conectando…');
 if(ws)try{ws.close()}catch{}
 const thisWs=new WebSocket(WS);ws=thisWs;syncSamples=[];
 thisWs.onopen=()=>{if(myGen!==generation)return;sync();syncTimer=setInterval(sync,3500);send(kind==='create'?{type:'create'}:kind==='resume'?{type:'resume',code:room,secret}:{type:'join',code:room})};
 thisWs.onmessage=e=>{if(myGen!==generation)return;try{handle(JSON.parse(e.data))}catch(e){console.warn('Mensaje descartado',e)}};
 thisWs.onerror=()=>{if(myGen===generation)setStatus('Conexión interrumpida…')};
 thisWs.onclose=()=>{
  if(myGen!==generation)return;
  clearInterval(syncTimer);joined=false;live=false;panic();
  if(desired){setStatus('Reconectando…');setButtons();retryTimer=setTimeout(()=>connect(host?(secret?'resume':'create'):'join'),Math.min(8000,700*2**Math.min(retry++,4)))}
  else setButtons();
 };
}
function disconnect(){
 if(host&&joined)send({type:'stop'});
 desired=false;joined=false;live=false;clearInterval(syncTimer);clearTimeout(retryTimer);generation++;
 ws?.close();panic();room='';secret='';if(host){sessionStorage.removeItem(savedKey);$('share').hidden=true};setButtons();setStatus(host?'Concierto finalizado':'Has salido de la sala');$('audience').textContent='0 oyentes';
}
const valid=d=>Array.isArray(d)&&d[0]>=128&&d[0]<=239&&d.length===([192,208].includes(d[0]&240)?2:3)&&d.slice(1).every(n=>Number.isInteger(n)&&n>=0&&n<=127);
function hostMidi(data){
 if(!valid(data))return;perform(data);
 if(joined)send({type:'midi',data,at:Date.now()+offset});
}
function refreshDevices(){
 if(!access)return;
 const list=Array.from((host?access.inputs:access.outputs).values()).filter(d=>d.state!=='disconnected');
 const prev=$('device').value;
 $('device').replaceChildren(new Option(host?'Teclado en pantalla':'Selecciona el dispositivo',''),...list.map(d=>new Option(d.name||'Dispositivo MIDI',d.id)));
 const id=list.some(d=>d.id===prev)?prev:list.length===1?list[0].id:'';
 $('device').value=id;
 const selected=id?(host?access.inputs:access.outputs).get(id)||null:null;
 if(host?input!==selected:output!==selected||!enabled)selectDevice();
}
function selectDevice(){
 const id=$('device').value;
 if(host){
  if(input)input.onmidimessage=null;
  input=access?.inputs.get(id)||null;
  if(joined)send({type:'reset'});panic();
  if(input)input.onmidimessage=e=>hostMidi(Array.from(e.data));
 }else{
  panic();output=access?.outputs.get(id)||null;enabled=!!output;mode='midi';
  $('audioStatus').textContent=enabled?'Sonando en '+(output.name||'el piano MIDI'):'Selecciona una salida MIDI.';
  if(joined)send({type:'snapshot'});
 }
}
async function chooseMidi(){
 const choice=++audioChoice;
 try{
  if(!navigator.requestMIDIAccess)throw Error('Web MIDI no disponible. Usa MIDIWeb en iPhone/iPad.');
  if(!host){panic();enabled=false;mode='midi';output=null;$('deviceField').hidden=false;}
  const requested=await navigator.requestMIDIAccess({sysex:false});if(choice!==audioChoice)return;access=requested;access.onstatechange=()=>{if(host||mode==='midi')refreshDevices()};
  refreshDevices();
  if(host){if(!access.inputs.size)err('No se han encontrado entradas MIDI. Puedes usar el teclado en pantalla.');else err();}
  else if(!access.outputs.size)$('audioStatus').textContent='No se han detectado salidas MIDI.';
 }catch(e){err(e.message||'No se pudo acceder al MIDI.');}
}
async function chooseVirtual(){
 const choice=++audioChoice;
 if(host){if(enabled){enabled=false;for(const k of [...voices.keys()])stopVoice(k,.06);held.clear();pedal.clear();$('monitor').textContent='Activar piano virtual local';return;}}
 else{panic();enabled=false;mode='virtual';output=null;$('deviceField').hidden=true;$('audioStatus').textContent='Preparando el piano virtual…';}
 try{const loading=prepareAudio();await audio.resume();if(choice!==audioChoice)return;enabled=true;if(host)$('monitor').textContent='Desactivar piano virtual local';
  else {$('audioStatus').textContent='Piano virtual activo. Cargando timbre de piano…';if(joined)send({type:'snapshot'});}
  await loading;
  if(choice===audioChoice&&enabled&&(host||mode==='virtual')&&!host)$('audioStatus').textContent=samples.size?'Piano virtual activo · muestras acústicas':'Piano virtual activo · timbre de respaldo';
 }catch(e){if(choice===audioChoice){enabled=false;err('No se pudo activar el audio. Toca otra vez para permitirlo.')}}
}
buildKeyboard();
$('midi').onclick=chooseMidi;$('device').onchange=selectDevice;$('stop').onclick=disconnect;
$('panic').onclick=()=>{
 panic();
 if(host){send({type:'reset'});err('Notas y pedal liberados.');}
 else {audioChoice++;enabled=false;$('audioStatus').textContent='Silenciado. Pulsa Piano virtual o Mi piano digital para volver a escuchar.';}
};
if(host){
 $('connect').onclick=()=>{room='';secret='';connect('create')};
 $('resume').onclick=()=>{try{const r=JSON.parse(sessionStorage.getItem(savedKey));room=r.room;secret=r.secret;connect('resume')}catch{sessionStorage.removeItem(savedKey);setButtons()}};
 $('copy').onclick=async()=>{try{await navigator.clipboard.writeText($('shareUrl').value);$('copy').textContent='¡Copiado!';setTimeout(()=>$('copy').textContent='Copiar enlace',1600)}catch{$('shareUrl').select();err('Selecciona y copia el enlace manualmente.')}};
 $('monitor').onclick=chooseVirtual;
}else{
 const param=new URLSearchParams(location.search).get('sala');
 if(param&&/^[a-f0-9]{10}$/i.test(param))$('room').value=param.toUpperCase();
 $('connect').onclick=()=>{room=$('room').value.trim().toUpperCase();if(!/^[A-F0-9]{10}$/.test(room)){err('Introduce el código de diez caracteres.');return}seq=0;connect('join')};
 $('room').addEventListener('keydown',e=>{if(e.key==='Enter'&&!desired)$('connect').click()});
 $('virtual').onclick=chooseVirtual;$('latency').onchange=()=>{latency=Number($('latency').value);panic();if(joined)send({type:'snapshot'})};
 $('volume').oninput=()=>{if(gain)gain.gain.value=Number($('volume').value)};
}
window.addEventListener('blur',()=>{if(host&&fingers.size){for(const n of fingers.values())hostMidi([128,n,0]);fingers.clear();}});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){sync();if(host&&joined){panic();send({type:'reset'})}else if(joined){panic();send({type:'snapshot'})}}});
window.addEventListener('pagehide',()=>{panic();if(host&&joined)send({type:'reset'});try{ws?.close()}catch{}});
setButtons();
})();
