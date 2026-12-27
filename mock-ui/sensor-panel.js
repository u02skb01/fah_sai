// Venue-sensor strip: a live reading from the air station in the room, shown above the portal.
// It reads the air-station bridge on this laptop and fills <section id="venue-air">.
// It uses nothing from the page's own script (no ENGINE, no state) and writes nowhere outside that section.
// The sensor is at the hackathon venue in December 2026. It is not at any plot and is not part of the 2025 evidence.
//
//   ?station=http://host:port   bridge address (default http://127.0.0.1:8787)
//   ?station=off                no strip
(()=>{
 const root=document.getElementById('venue-air');if(!root)return;
 const arg=new URLSearchParams(location.search).get('station');
 if(arg==='off'){root.hidden=true;return}
 const BASE=(arg&&/^https?:\/\//i.test(arg)?arg:'http://127.0.0.1:8787').replace(/\/+$/,'');
 const TITLE='Air in this room, now',NOTE='This sensor is at the hackathon venue in December 2026: it is not at any plot, it is not part of the 2025 evidence, and it cannot say who burned.';
 root.className='vs';root.dataset.state='connecting';root.setAttribute('aria-labelledby','vs-h');
 root.innerHTML=`<div class="w">
 <div class="vs-id"><div class="row"><h2 id="vs-h">${TITLE}</h2><span id="vs-chips" role="status"><span class="st vs-n">Connecting</span></span></div><p class="sm" id="vs-site"></p><p class="sm" id="vs-note">${NOTE}</p></div>
 <dl class="vs-hero"><div><dt id="vs-pml">PM2.5</dt><dd><span class="vs-pm" id="vs-pm">–</span> <small>µg/m³</small></dd><dd class="vs-when" id="vs-when">Looking for the sensor</dd></div></dl>
 <dl class="nums"><div><dt>Temperature</dt><dd><span id="vs-t">–</span> <small>°C</small></dd></div><div><dt>Humidity</dt><dd><span id="vs-rh">–</span> <small>%</small></dd></div></dl>
 <div class="plot vs-plot"><svg id="vs-chart" role="img" aria-label="PM2.5 in this room over the last 30 minutes"></svg><div class="tip" id="vs-tip"></div></div>
</div>`;
 const $=i=>document.getElementById('vs-'+i),TZ='Asia/Bangkok';
 const put=(i,t)=>{const e=$(i);if(e.textContent!==t)e.textContent=t};
 const clock=d=>d.toLocaleTimeString('en-GB',{timeZone:TZ}),hm=d=>clock(d).slice(0,5),date=d=>d.toLocaleDateString('en-GB',{timeZone:TZ,day:'numeric',month:'short'});
 const when=t=>{const d=new Date(t);return isNaN(d)?'':date(d)===date(new Date())?clock(d):`${clock(d)} on ${date(d)}`};
 const ago=ms=>{const s=Math.max(0,Math.round(ms/1000));if(s<90)return s+' s';const m=Math.round(s/60);if(m<90)return m+' min';const h=Math.floor(m/60);return h<48?`${h} h ${m%60} min`:Math.round(h/24)+' days'};
 const num=(v,dp)=>typeof v==='number'&&isFinite(v)?(dp==null?String(v):v.toFixed(dp)):'–';
 // quality.flags that make a reading unusable, and the two harmless ones worth a word. TVOC flags are ignored: no gas value is shown.
 const BAD={range:"a value is outside the sensor's stated range",stuck:'the same values repeated for 60 readings'};
 const HINT={rh_high:'Humidity above 85%, so particle readings run high',moved:'The station was moved in the last minute'};
 const H=96,L=34,T=26,B=H-23;
 let hist=null,pts=[],hx=null,fails=0,seen=false,histAt=0,sim='',chipsNow='',barred=false;
 // Where the host's content policy forbids calling the bridge (a published artifact, for one), there is nothing to show: no strip.
 document.addEventListener('securitypolicyviolation',e=>{if(String(e.blockedURI).startsWith(BASE.split('/').slice(0,3).join('/'))){barred=true;root.hidden=true}});

 function chips(list){const h=list.map(c=>`<span class="st ${c[0]||'vs-n'}">${c[1]}</span>`).join(' ');if(h!==chipsNow)$('chips').innerHTML=chipsNow=h}

 function show(r){
  const rec=r.record&&typeof r.record==='object'?r.record:null,q=rec&&rec.quality,m=rec&&rec.measured||{};
  // The four checks of the bridge contract, in its order.
  // 1. Simulated or replayed data is labelled and never shown as a measurement.
  sim=r.fixture===true||r.mode!=='live'||!!rec&&(rec.fixture===true||!!rec.source&&rec.source.kind==='dev_fixture')?(r.mode==='replay'?'replayed':'simulated'):'';
  // 2. No reading yet.  3. Stale: the sensor is silent or unplugged.
  const state=r.state==='no_data'||!rec?'no_data':r.state!=='live'||r.age_ms>6000?'stale':'live';
  // 4. A reading the bridge marks as not ok is not headlined; the reason is shown.
  const ok=!!q&&q.ok===true,flags=q&&Array.isArray(q.flags)?q.flags.map(String):[],val=state!=='no_data'&&ok;
  root.dataset.state=state==='live'&&!ok?'flagged':state;
  if(sim)root.dataset.sim=sim;else delete root.dataset.sim;
  put('h',!sim?TITLE:sim==='replayed'?'Replay of a sensor recording, not live':'Simulated sensor data');
  put('note',!sim?NOTE:'These values are replayed or simulated: not the air in this room now.');
  chips([...(sim?[['amb','Not a measurement']]:[]),...(state==='no_data'?[['','No sensor data']]:state==='stale'?[['',sim?'Source silent':'Sensor silent']]:!ok?[['amb','Reading flagged']]:sim?[]:[['ai','<i class="dot"></i>Live']])]);
  put('site',rec&&rec.site&&typeof rec.site.label==='string'?rec.site.label:'');
  put('pml',(sim?'PM2.5, '+sim:!val?'PM2.5':state==='live'?'PM2.5 now':'PM2.5, last reading')+(val&&state==='stale'?' (not current)':''));
  put('pm',val?num(m.pm25_ugm3):'–');put('t',val?num(m.temp_c,1):'–');put('rh',val?num(m.rh_pct,1):'–');
  const at=rec?when(rec.host_ts):'',stamp=`${sim?'Served':'Sample'} ${at||'time unknown'}`,age=typeof r.age_ms==='number'?r.age_ms:rec?Date.now()-Date.parse(rec.host_ts):NaN;
  put('when',state==='no_data'?'No reading yet':
   !ok?`Reading${at?' of '+at:''} not shown: ${flags.filter(f=>BAD[f]).map(f=>BAD[f]).join('; ')||flags.join(', ')||'no quality information'}`:
   state==='stale'?stamp+(isFinite(age)?', '+ago(age)+' ago':''):
   [stamp,...flags.filter(f=>HINT[f]).map(f=>HINT[f])].join('. '));
  $('when').title=rec&&typeof rec.host_ts==='string'?rec.host_ts:'';
 }

 function offline(){
  root.dataset.state='offline';delete root.dataset.sim;sim='';hist=null;histAt=0;
  put('h',TITLE);put('note',NOTE);chips([['','Sensor not connected']]);put('site','');put('pml','PM2.5');put('pm','–');put('t','–');put('rh','–');
  put('when','No answer from the sensor service. Retrying');$('when').title=BASE;
 }

 // 30-minute trend. One point per 10 s step from the bridge; the line is broken wherever a step is missing. Nothing is filled in.
 function draw(){
  const v=$('chart'),W=v.clientWidth||320,R=W-12,st=root.dataset.state;
  const recs=hist&&Array.isArray(hist.records)?hist.records:[];
  const fake=sim||(hist&&(hist.fixture===true||hist.mode!=='live')||recs.some(r=>r&&r.fixture===true)?'replayed or simulated':'');
  const t1=hist&&Date.parse(hist.to)||Date.now(),t0=hist&&Date.parse(hist.from)||t1-18e5;
  const P=recs.map(r=>({t:Date.parse(r&&r.host_ts),v:r&&r.measured&&r.measured.pm25_ugm3,ok:!!(r&&r.quality&&r.quality.ok===true)})).filter(p=>p.t>=t0&&p.t<=t1&&typeof p.v==='number'&&isFinite(p.v)).sort((a,b)=>a.t-b.t);
  const good=P.filter(p=>p.ok),top=Math.max(0,...good.map(p=>p.v)),max=top<=18?20:top<=36?40:top<=54?60:top<=90?100:Math.ceil(top*1.1/50)*50;
  const x=t=>L+(R-L)*(t-t0)/(t1-t0),y=k=>B-(B-T)*k/max,col=fake?'#7d8a90':'#1b5fc7',xy=p=>x(p.t).toFixed(1)+','+y(p.v).toFixed(1);
  const tx=(X,Y,t,a='')=>`<text x="${X}" y="${Y}" font-size="13" fill="#56636a" ${a}>${t}</text>`;
  const segs=[];let seg=null,prev=null;
  for(const p of P){if(!p.ok){seg=null;continue}if(!seg||p.t-prev.t>15000)segs.push(seg=[]);seg.push(p);prev=p}
  let o=[0,max/2,max].map(k=>`<line x1="${L}" x2="${R}" y1="${y(k)}" y2="${y(k)}" stroke="#dde3e5"/>`+tx(L-6,y(k)+4.5,k,'text-anchor="end"')).join('');
  o+=[0,.5,1].map(f=>tx(L+(R-L)*f,H-6,hm(new Date(t0+(t1-t0)*f)),`text-anchor="${f?f===1?'end':'middle':'start'}"`)).join('');
  o+=segs.map(s=>s.length>1?`<polyline points="${s.map(xy).join(' ')}" fill="none" stroke="${col}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>`:`<circle cx="${x(s[0].t).toFixed(1)}" cy="${y(s[0].v).toFixed(1)}" r="1.8" fill="${col}"/>`).join('');
  const end=good[good.length-1];
  if(end&&st==='live'&&!fake)o+=`<circle cx="${x(end.t).toFixed(1)}" cy="${y(end.v).toFixed(1)}" r="4" fill="${col}" stroke="#fff" stroke-width="2"/>`;
  if(!good.length)o+=tx((L+R)/2,(T+B)/2+4.5,st==='offline'?'Sensor not connected':st==='connecting'?'Looking for the sensor':'No readings in the last 30 minutes','text-anchor="middle" paint-order="stroke" stroke="#fff" stroke-width="4"');
  o+=tx(10,16,fake?fake[0].toUpperCase()+fake.slice(1)+', not a measurement · PM2.5, µg/m³, 30 min':'PM2.5, µg/m³, last 30 minutes')+'<g id="vs-cur"></g>';
  v.setAttribute('height',H);v.innerHTML=o;
  v.setAttribute('aria-label',good.length?`PM2.5 over the last 30 minutes${fake?' ('+fake+', not a measurement)':''}: ${good.length} readings between ${Math.min(...good.map(p=>p.v))} and ${top} µg/m³, ${segs.length-1} gap${segs.length===2?'':'s'} left open`:'PM2.5 over the last 30 minutes: no readings');
  pts=good.map(p=>[x(p.t),y(p.v),`${clock(new Date(p.t))}<br>PM2.5 ${num(p.v)} µg/m³${fake?'<br>Not a measurement':''}`]);
  tip();
 }
 function tip(){
  const t=$('tip'),c=$('cur');if(!c)return;
  if(hx==null||!pts.length){t.style.display='none';c.innerHTML='';return}
  const W=$('chart').clientWidth,p=pts.reduce((a,b)=>Math.abs(b[0]-hx)<Math.abs(a[0]-hx)?b:a);
  c.innerHTML=`<line x1="${p[0]}" x2="${p[0]}" y1="${T}" y2="${B}" stroke="#12191d" stroke-width="1"/><circle cx="${p[0]}" cy="${p[1]}" r="4" fill="#12191d" stroke="#fff" stroke-width="2"/>`;
  t.innerHTML=p[2];t.style.display='block';t.style.left=(p[0]>W/2?p[0]-t.offsetWidth-10:p[0]+10)+'px';t.style.top='4px';
 }
 $('chart').onpointermove=e=>{hx=e.clientX-$('chart').getBoundingClientRect().left;tip()};
 $('chart').onpointerleave=()=>{hx=null;tip()};
 addEventListener('resize',draw);

 async function get(p){
  const c=new AbortController(),t=setTimeout(()=>c.abort(),2500);
  try{const r=await fetch(BASE+p,{signal:c.signal,cache:'no-store'});if(!r.ok)throw new Error('HTTP '+r.status);return await r.json()}finally{clearTimeout(t)}
 }
 // Latest reading every 2 s; the trend every 10 s. A bridge that does not answer is retried quietly, more slowly after a few misses.
 async function poll(){
  if(barred)return;
  if(!document.hidden){
   try{
    const r=await get('/api/telemetry/latest');if(!r||typeof r!=='object')throw new Error('unexpected answer');
    show(r);fails=0;seen=true;
    if(Date.now()-histAt>9500){histAt=Date.now();get('/api/telemetry/history?minutes=30&step_s=10').then(h=>{hist=h&&typeof h==='object'?h:null;draw()},()=>{})}
    draw();
   }catch(e){if(++fails>1||!seen){offline();draw()}}
  }
  setTimeout(poll,fails>2?5000:2000);
 }
 draw();poll();
})();
