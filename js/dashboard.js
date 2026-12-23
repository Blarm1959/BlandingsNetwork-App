"use strict";
const sections = ["Overview","Proxmox","Storage","Backups","Applications","Router","Networks","Devices","WireGuard","NAS","Maintenance","Documentation"];
const $ = id => document.getElementById(id);
const esc = v => String(v ?? "—").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const num = v => typeof v === "number" && Number.isFinite(v);
const pct = v => num(v) ? v.toFixed(1)+"%" : "—";
const gib = v => num(v) ? (v/1073741824).toFixed(2)+" GiB" : "—";
const size = v => num(v) ? (v/1048576).toFixed(1)+" MiB" : "—";
const date = t => num(t) ? new Date(t*1000).toLocaleString("en-GB",{dateStyle:"medium",timeStyle:"short"}) : "—";
const uptime = t => num(t) ? Math.floor(t/86400)+"d "+Math.floor(t%86400/3600)+"h "+Math.floor(t%3600/60)+"m" : "—";
const ratio = (a,b) => num(a)&&num(b)&&b>0 ? a/b*100 : null;
const tone = x => !num(x)?"muted":x>=90?"critical":x>=75?"warning":"ok";
const badge = (v,t="muted") => '<span class="badge '+t+'">'+esc(v)+'</span>';
const bar = v => num(v) ? '<progress class="'+tone(v)+'" max="100" value="'+Math.min(100,Math.max(0,v))+'" aria-label="'+esc(pct(v))+'"></progress>' : "—";
const metric = (name,value,detail,p) => '<div class="metric"><div class="label">'+esc(name)+'</div><div class="value">'+esc(value)+'</div><small>'+esc(detail)+'</small>'+(num(p)?bar(p):"")+'</div>';
const panel = (heading,body) => '<section class="panel section"><h2>'+esc(heading)+'</h2>'+body+'</section>';
const table = (headers, rows) => rows.length ? '<div class="table-wrap"><table><thead><tr>'+headers.map(h=>'<th scope="col">'+esc(h)+'</th>').join("")+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(x=>'<td>'+x+'</td>').join("")+'</tr>').join("")+'</tbody></table></div>' : '<p class="empty">No observations available.</p>';
const details = list => '<dl class="detail-list">'+list.map(([k,v])=>'<dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd>').join("")+'</dl>';
const empty = message => '<p class="empty">'+esc(message)+'</p>';
const sectionLink = (label,section) => '<a href="#'+section.toLowerCase()+'">'+esc(label)+'</a>';
const safeLink = (url,label) => {try {let u=new URL(url);if(!["http:","https:"].includes(u.protocol))return esc(label);return '<a target="_blank" rel="noopener noreferrer" href="'+esc(u.href)+'">'+esc(label)+'</a>';}catch{return esc(label);}};
let snapshot=null, baseline=null, state=null, failed=false, refreshing=false, chartToken=0, active="overview", period=7, metricKey="pool", filter="";
const guests=()=>snapshot?.guests||[];
const pool=()=>snapshot?.pool||{};
const host=()=>snapshot?.host||{};
const net=()=>snapshot?.network||{};
const memory=p=>ratio(p?.mem_used,p?.mem_total);
const statusTone=s=>s==="running"?"ok":s==="stopped"?"warning":"muted";

function alerts() {
  let a=[];
  const add=(p,label,sub)=>{if(num(p)&&p>=75)a.push({p,label,sub});};
  add(pool().percent,"Physical thin pool","local-lvm actual occupied space");
  add(pool().metadata_percent,"Thin-pool metadata","LVM metadata use");
  add(host().root?.percent,"Host root filesystem","PVE system disk");
  guests().forEach(g=>add(g.filesystem?.percent,g.id+" · "+g.name,"Root filesystem"));
  if(num(pool().provisioned_percent)&&pool().provisioned_percent>=100)a.push({p:75,label:"Thin-pool overcommit",sub:pct(pool().provisioned_percent)+" virtual allocation, not physical usage"});
  return a.sort((x,y)=>y.p-x.p);
}
function alertList() {
  const a=alerts();
  if(!snapshot)return empty("Waiting for the first live snapshot.");
  return a.length?'<ul class="alert-list">'+a.map(x=>'<li>'+badge(x.p>=90?"Critical":"Warning",tone(x.p))+'<div><strong>'+esc(x.label)+'</strong><div class="muted-text">'+esc(x.sub)+'</div></div><strong>'+esc(pct(x.p))+'</strong></li>').join("")+'</ul>':empty("No measured storage values exceed the warning threshold. Unmonitored parts of the network are not included.");
}
function networkMap() {
  const t=baseline?.topology;if(!t)return empty("Documented topology unavailable.");
  const ns=t.nodes||[], map=Object.fromEntries(ns.map(n=>[n.id,n]));
  // Use the source's connections; arrange as a legible top-down map.
  const pos={ISP:[390,40],Router:[390,120],Garage:[390,200],Rooms:[125,285],Loft:[390,285],NeoHub:[655,285],NAS:[145,390],PVE:[390,390],Flight:[635,390]};
  let html='<div class="map-wrap"><svg class="network-map" viewBox="0 0 780 438" role="img" aria-label="Documented physical network topology">';
  for(const e of t.edges||[]){if(!pos[e.from]||!pos[e.to])continue;const [x,y]=pos[e.from],[x2,y2]=pos[e.to];html+='<path class="map-edge" d="M '+x+' '+(y+27)+' L '+x+' '+((y+y2)/2)+' L '+x2+' '+((y+y2)/2)+' L '+x2+' '+(y2-27)+'"/>';if(e.label)html+='<text class="map-port" x="'+((x+x2)/2+22)+'" y="'+((y+y2)/2-5)+'">'+esc(e.label)+'</text>';}
  for(const n of ns){if(!pos[n.id])continue;const [x,y]=pos[n.id],lines=n.label.split("\n");html+='<rect class="map-node" x="'+(x-99)+'" y="'+(y-27)+'" width="198" height="54" rx="8"/>';lines.forEach((l,i)=>html+='<text class="map-label" x="'+x+'" y="'+(y+(lines.length===1?4:i*16-4))+'">'+esc(l)+'</text>');}
  return html+'</svg></div><p class="connection-note">Dashed connections: recovered physical wiring, not a live port inspection. See Networks for the verified logical network and historical garage port map.</p>';
}
function overview(){
  const p=pool(),h=host(),gs=guests(),ns=baseline?.networks||[],neigh=net().neighbours||[];
  return '<div class="metrics">'+metric("PVE CPU",pct(h.cpu_percent),h.cpus? h.cpus+" logical CPUs":"Awaiting host data",h.cpu_percent)+metric("Host RAM",pct(memory(h)),gib(h.mem_used)+" / "+gib(h.mem_total),memory(h))+metric("Physical storage",pct(p.percent),gib(p.free)+" free",p.percent)+metric("Virtual allocation",pct(p.provisioned_percent),gib(p.virtual)+" committed",p.provisioned_percent)+metric("Running LXCs",snapshot?gs.filter(g=>g.type==="lxc"&&g.status==="running").length+" / "+gs.filter(g=>g.type==="lxc").length:"—","Live guest inventory")+metric("Network neighbours",snapshot&&net().neighbour_query_ok?neigh.length:"—","PVE neighbour cache only")+'</div>'+
  '<div class="grid"><section class="panel"><h2>Whole-network connections</h2>'+networkMap()+'<div class="jump">'+sectionLink("Network details","networks")+sectionLink("Device inventory","devices")+sectionLink("WireGuard","wireguard")+'</div></section><section class="panel"><h2>Issues requiring attention</h2>'+alertList()+'<div class="jump">'+sectionLink("Storage","storage")+sectionLink("Backup coverage","backups")+sectionLink("Maintenance","maintenance")+'</div></section></div>'+
  '<div class="grid"><section class="panel"><h2>Router & network segments</h2>'+details([["Router",baseline?.router?.name],["Firmware (documented)",baseline?.router?.firmware],["WAN service",baseline?.router?.isp],["LAN",baseline?.networks?.[0]?.cidr],["Logical ranges",ns.length||null]])+'<div class="jump">'+sectionLink("Router","router")+'</div></section><section class="panel"><h2>Monitoring coverage</h2>'+details([["Proxmox",snapshot?"Live snapshot":"Awaiting collector"],["Storage",snapshot?.pool?"Live + historical":"Awaiting collector"],["Physical connections","Documented; verify wiring"],["Router / VLAN clients","Documented; router telemetry pending"],["NAS volume capacity","Not yet collected"],["WireGuard", "Documented peers; handshakes pending"],["Database",size(state?.db_bytes)]])+'</section></div>';
}
function proxmox(){
  const h=host();
  return '<div class="metrics">'+metric("Host CPU",pct(h.cpu_percent),h.cpus? h.cpus+" CPUs":"Unavailable",h.cpu_percent)+metric("Memory",pct(memory(h)),gib(h.mem_used)+" / "+gib(h.mem_total),memory(h))+metric("Swap",pct(ratio(h.swap_used,h.swap_total)),gib(h.swap_used)+" / "+gib(h.swap_total))+metric("Uptime",uptime(h.uptime),h.name||"Host unavailable")+'</div>'+
  panel("Host",details([["Node",h.name],["PVE version",h.version],["Host root",gib(h.root?.used)+" / "+gib(h.root?.total)],["Root utilisation",pct(h.root?.percent)]]))+
  panel("Live guests",table(["ID","Name","Type","Status","CPU","RAM used / total","Uptime","Configured IPs"],guests().map(g=>[esc(g.id),esc(g.name),esc(g.type.toUpperCase()),badge(g.status,statusTone(g.status)),esc(pct(g.cpu_percent)),esc(gib(g.mem_used)+" / "+gib(g.mem_total)),esc(uptime(g.uptime)),esc((g.ips||[]).join(", ")||"Unknown")]))); 
}
function storage(){
  const p=pool(),h=host(),l=guests().filter(g=>g.type==="lxc").sort((a,b)=>(b.filesystem?.percent??-1)-(a.filesystem?.percent??-1));
  const options=[["pool","Physical thin pool"],["host-root","Host root filesystem"],...l.filter(g=>g.filesystem).map(g=>["guest-"+g.id,g.id+" · "+g.name])];
  if(!options.some(o=>o[0]===metricKey))metricKey="pool";
  return '<div class="metrics">'+metric("Physical used",pct(p.percent),gib(p.used)+" / "+gib(p.total),p.percent)+metric("Physical free",gib(p.free),"Available pool capacity")+metric("Virtual commitment",gib(p.virtual),pct(p.provisioned_percent)+" provisioned",p.provisioned_percent)+metric("Uncommitted virtual",num(p.total)&&num(p.virtual)?((p.total-p.virtual)/1073741824).toFixed(2)+" GiB":"—","Capacity less virtual allocation")+metric("VG reserve",gib(p.reserve),"Unallocated LVM space")+metric("Metadata",pct(p.metadata_percent),"Thin-pool metadata",p.metadata_percent)+'</div>'+
  '<section class="panel section"><div class="panel-heading"><h2>Storage history</h2><div class="controls"><label for="metric">Metric</label><select id="metric">'+options.map(([k,v])=>'<option value="'+esc(k)+'"'+(metricKey===k?" selected":"")+'>'+esc(v)+'</option>').join("")+'</select><label for="period">Period</label><select id="period">'+[1,7,30,90,365].map(d=>'<option value="'+d+'"'+(period===d?" selected":"")+'>'+d+' day'+(d>1?"s":"")+'</option>').join("")+'</select></div></div><div class="legend"><span>Used</span><span class="virtual" id="virtual-legend">Virtual provision</span><span class="threshold">75% warning / 90% critical</span></div><div class="chart-wrap"><canvas id="history-chart" role="img" aria-label="Storage utilisation history"></canvas></div><p class="chart-caption" id="chart-caption">Loading historical observations…</p></section>'+
  panel("Root filesystem usage",'<p class="muted-text">Local-lvm roots only. Non-local, stopped or locked guests are not queried. Mapped thin blocks and filesystem usage measure different things.</p>'+table(["ID","Guest","Root storage","Allocated","Mapped","FS used","FS available","Use","Status"],l.map(g=>[esc(g.id),esc(g.name),esc(g.root_storage),esc(gib(g.allocation)),esc(gib(g.mapped)),esc(gib(g.filesystem?.used)),esc(gib(g.filesystem?.free)),esc(pct(g.filesystem?.percent))+bar(g.filesystem?.percent),badge(g.filesystem_note,tone(g.filesystem?.percent))])))+
  panel("Capacity review",alertList()+'<p class="connection-note">No destructive operations are available. The existing maintenance and manually approved resize utilities remain independent. Pool source: '+esc(p.source||"unavailable")+'.</p>');
}
function applications(){
  return panel("Discovered applications and guests",'<p class="muted-text">LXC/VM names and IPs are read from PVE. IPs are configured addresses, not proof of reachability. HTTP checks apply only to explicitly configured endpoints. Version is unknown unless supplied or read from this dashboard build.</p>'+table(["ID","Application / guest","Guest status","Configured addresses","Dashboard","HTTP result","Version"],guests().map(g=>{const a=g.application;return [esc(g.id),esc(a?.name||g.name),badge(g.status,statusTone(g.status)),esc(g.ips?.join(", ")||"Unknown"),a?.endpoint?safeLink(a.endpoint,a.endpoint):"—",a?.probe?badge(a.probe.state+(a.probe.status?" "+a.probe.status:""),a.probe.state==="responding"?"ok":"warning"):"Not checked",esc(a?.version)];})));
}
function networks(){
  const b=baseline;
  return panel("Physical connections",networkMap())+panel("Logical networks and SSIDs",table(["Network / SSID","VLAN","CIDR","Gateway","Role"],(b?.networks||[]).map(n=>[esc(n.name),esc(n.vlan),esc(n.cidr),esc(n.gateway),esc(n.role)]))+'<p class="connection-note">'+esc(b?.policy||"Policy unavailable")+'</p>')+
  panel("Garage switch · "+(b?.garage?.model||""),'<p class="muted-text">Recovered original wiring, not verified current port state. Unspecified does not mean unused.</p><div class="table-wrap"><div class="ports">'+(b?.garage?.rows||[]).flat().map(n=>{const dest=b.garage.ports.find(p=>p.number===n)?.destination;return '<div class="port '+(dest?"":"unknown")+'"><strong>PORT '+n+'</strong>'+esc(dest||"Unspecified")+'</div>';}).join("")+'</div></div>')+
  panel("PVE network interfaces",table(["Interface","State","Bridge / master","MAC"],(net().interfaces||[]).map(n=>[esc(n.name),esc(n.state),esc(n.master),esc(n.mac)])));
}
function devices(){
  const b=baseline,observed=net().neighbours||[],old=b?.historical_devices||[],historicalByMac=Object.fromEntries(old.map(d=>[d.mac.toLowerCase(),d.name]));
  const match=d=>JSON.stringify(d).toLowerCase().includes(filter.toLowerCase());
  return '<section class="panel section"><div class="panel-heading"><h2>Observed network neighbours</h2><input id="device-search" class="search" placeholder="Filter devices…" aria-label="Filter devices" value="'+esc(filter)+'"></div><p class="connection-note">Passive PVE neighbour-cache observation only; does not establish online state or coverage of every VLAN. Candidate names matched by historical MAC are not confirmed identities.</p>'+table(["Observed address","MAC","Interface","Neighbour state","Historical name candidate"],observed.filter(match).map(n=>[esc(n.ip),esc(n.mac),esc(n.interface),esc(Array.isArray(n.state)?n.state.join(", "):n.state),esc(historicalByMac[(n.mac||"").toLowerCase()])]))+'</section>'+
  panel("Confirmed devices",table(["Device","Details","Address","Verified","Notes"],(b?.confirmed_devices||[]).filter(match).map(n=>[esc(n.name),esc(n.detail),esc(n.address),esc(n.verified),esc(n.note)])))+
  panel("Historical router inventory ("+old.length+" records)",'<p class="muted-text">February 2026 export. Addresses below are historical, not current reservations or online status.</p>'+table(["Label","MAC","Historical reservation","Historical lease","Code"],old.filter(match).map(n=>[esc(n.name),esc(n.mac),esc(n.reserved),esc(n.lease),esc(n.code)])));
}
function router(){
  const r=baseline?.router;
  return panel("Documented router configuration",details([["Model",r?.name],["Firmware",r?.firmware],["Gateway",r?.address],["Internet service",r?.isp],["Verified",r?.verified],["Source",r?.source]]))+
  panel("Firewall and VLAN access",'<p>'+esc(baseline?.policy||"Unavailable")+'</p><p class="muted-text">Live router firmware, WAN state, DHCP leases, connected Wi-Fi clients and firewall changes require a dedicated read-only router collector. No router credentials are installed in v4.0.1.</p>'+sectionLink("View documented networks","networks"));
}
function wireguard(){
  return panel("Documented WireGuard peers",table(["Peer","Tunnel IP","Device / purpose","Live handshake"],(baseline?.wireguard?.peers||[]).map(p=>[...p.map(esc),"Not collected"]))+'<p class="connection-note">From the private master overview. No profiles, private keys or live handshakes are exposed. Router collector pending.</p>');
}
function nas(){
  return panel("Synology NAS",details([["Name",baseline?.nas?.name],["Details",baseline?.nas?.detail],["Capacity",baseline?.nas?.note],["Live NAS volume telemetry","Not yet collected"]]))+
  panel("PVE-visible NAS mounts",table(["Mountpoint","Type","Source"],(net().nas_mounts||[]).map(m=>[esc(m.target),esc(m.type),esc(m.source)]))+'<p class="connection-note">Mounted entries are from PVE mountinfo; this does not prove share responsiveness or NAS volume capacity.</p>');
}
function backups(){
  const b=snapshot?.backups;
  function coverage(g){if(!Array.isArray(b?.jobs))return badge("Not collected");let covered=false,unknown=false;
    for(const j of b.jobs){if(j.enabled===0||j.enabled==="0"||j.enabled===false)continue;if(j.node&&j.node!==host().name)continue;
      const ids=String(j.vmid||"").split(/[\s,]+/),exclude=String(j.exclude||"").split(/[\s,]+/);
      if(j.pool){unknown=true;continue;}
      if(!exclude.includes(String(g.id))&&(ids.includes(String(g.id))||j.all===1||j.all==="1"||j.all===true))covered=true;
    }return covered?badge("Scheduled","ok"):unknown?badge("Pool membership unknown","muted"):badge("No explicit coverage","warning");}
  return panel("Scheduled backup jobs",table(["Job","Enabled","Node","Schedule","Guests","Storage","Mode"],(b?.jobs||[]).map(j=>[esc(j.id),esc(j.enabled===0||j.enabled==="0"||j.enabled===false?"No":"Yes"),esc(j.node||"Any"),esc(j.schedule),esc(j.pool?"Pool: "+j.pool:j.all?"All (exclusions may apply)":j.vmid),esc(j.storage),esc(j.mode)])))+
  panel("Guest backup coverage",table(["ID","Guest","Schedule coverage"],guests().map(g=>[esc(g.id),esc(g.name),coverage(g)]))+
  '<p class="connection-note">Schedule inclusion is not proof of a successful or recoverable backup. Pool membership and complex job selection require follow-up.</p>')+
  panel("Recent PVE backup tasks",table(["ID","Started","Ended","Task status"],(b?.tasks||[]).map(t=>[esc(t.id),esc(date(t.starttime)),esc(date(t.endtime)),badge(t.status||"No final status",t.status==="OK"?"ok":t.status?"warning":"muted")]))+'<p class="connection-note">Recent job-level task results, not complete per-guest archive or restore verification.</p>');
}
function maintenance(){
  const m=snapshot?.maintenance;
  return panel("Existing scheduled maintenance",details([["Cron service",m?m.cron_active?"Active":"Not active or unavailable":"Not collected"],["Log present",m?m.log_present?"Yes":"Not yet":"Not collected"],["Last log update",date(m?.log_modified)],["Latest run header",m?.latest_run],["Completion marker",m?.complete_marker?"Observed (not an exit code)":"Not observed"]])+
  (m?.schedule?.length?'<pre>'+esc(m.schedule.join("\n"))+'</pre>':empty("No matching schedule observed.")))+
  panel("Maintenance log · latest available tail",m?.tail?.length?'<pre>'+esc(m.tail.join("\n"))+'</pre>':empty("No scheduled maintenance log yet, or not collected."))+
  panel("Operation boundaries","<p>Storage audit, trim and cleanup remain governed by your existing installed tools. Disk resizing is a separate manually approved operation. The dashboard never launches maintenance, resizes disks, changes backups or deletes data.</p>");
}
function documentation(){
  const docs=[["Master overview","BlandingsNetwork.md"],["Network addressing and firewall","01-Architecture/Addressing.md · 01-Architecture/Firewall.md"],["Physical topology and port map","02-Hardware/Topology.md · 02-Hardware/GarageSwitch.md"],["Proxmox","03-Services/Proxmox.md"],["Dashboard deployment and recovery","04-Rebuild-Guide/BlandingsNetwork-App.md"],["Existing storage utilities","04-Rebuild-Guide/ProxmoxStorage.md"],["Backup and recovery","05-Disaster-Recovery/Backups.md"],["Evidence and history","06-History/ · 07-Evidence/"]];
  return panel("Private repository documentation",'<p class="muted-text">The authoritative repository remains separate from the public frontend. Refer to these paths in your private repository; no recovery archives or keys are served here.</p>'+table(["Topic","Repository path"],docs.map(d=>d.map(esc))));
}
const views={overview,proxmox,storage,applications,networks,devices,router,wireguard,nas,backups,maintenance,documentation};

function drawChart(data) {
  const canvas=$("history-chart");if(!canvas)return;
  const ctx=canvas.getContext("2d"),w=canvas.clientWidth,h=canvas.clientHeight;if(!w||!h)return;
  const dpr=window.devicePixelRatio||1;canvas.width=w*dpr;canvas.height=h*dpr;ctx.scale(dpr,dpr);
  const style=getComputedStyle(document.documentElement),color=k=>style.getPropertyValue(k).trim();
  const points=data.points||[],left=44,right=w-12,top=12,bottom=h-29, start=Date.now()/1000-data.days*86400,end=Date.now()/1000;
  const vals=points.flatMap(p=>[p.percent,metricKey==="pool"?p.provisioned_percent:null]).filter(num);
  const max=Math.max(100,Math.ceil(Math.max(0,...vals)/25)*25);
  const x=t=>left+(right-left)*(t-start)/(end-start), y=v=>bottom-(bottom-top)*v/max;
  ctx.font="11px system-ui";ctx.textAlign="right";ctx.textBaseline="middle";ctx.strokeStyle=color("--chart-grid");ctx.fillStyle=color("--muted");
  for(let v=0;v<=max;v+=max/4){ctx.beginPath();ctx.moveTo(left,y(v));ctx.lineTo(right,y(v));ctx.stroke();ctx.fillText(Math.round(v)+"%",left-6,y(v));}
  for(const [v,c] of [[75,"#d08a28"],[90,"#ce4253"]]){ctx.setLineDash([4,4]);ctx.strokeStyle=c;ctx.beginPath();ctx.moveTo(left,y(v));ctx.lineTo(right,y(v));ctx.stroke();}
  ctx.setLineDash([]);ctx.textBaseline="top";ctx.textAlign="left";ctx.fillStyle=color("--muted");
  ctx.fillText(new Date(start*1000).toLocaleDateString("en-GB"),left,bottom+7);ctx.textAlign="right";ctx.fillText("Now",right,bottom+7);
  function line(key,c){ctx.strokeStyle=c;ctx.fillStyle=c;ctx.lineWidth=2;let prev=null;const gap=data.interval_seconds?data.interval_seconds*2.1:2700;
    for(const p of points){if(!num(p[key])){prev=null;continue;}const X=x(p.ts),Y=y(p[key]);if(prev&&p.ts-prev.ts<=gap){ctx.beginPath();ctx.moveTo(x(prev.ts),y(prev[key]));ctx.lineTo(X,Y);ctx.stroke();}ctx.beginPath();ctx.arc(X,Y,points.length<10?3:1.6,0,2*Math.PI);ctx.fill();prev=p;}
  }
  line("percent",color("--accent"));if(metricKey==="pool")line("provisioned_percent","#7961d1");
  if(!points.length){ctx.textAlign="center";ctx.fillStyle=color("--muted");ctx.fillText("No samples in the selected period",w/2,h/2);}
  $("chart-caption").textContent=points.length?points.length+" observation"+(points.length===1?"":"s")+" shown · "+(data.interval_seconds?"last observation per "+(data.interval_seconds===86400?"UTC day":"UTC hour"):"raw samples")+" · Last: "+pct(points.at(-1).percent)+" at "+date(points.at(-1).ts):"Historical readings begin after the first successful collection. No fabricated baseline is plotted.";
}
let historyData=null;
async function loadChart(){
  let token=++chartToken;historyData=null;const legend=$("virtual-legend");if(legend)legend.hidden=metricKey!=="pool";
  try{const r=await fetch("api/history?metric="+encodeURIComponent(metricKey)+"&days="+period,{cache:"no-store"});if(!r.ok)throw Error("History unavailable");const data=await r.json();if(token!==chartToken||active!=="storage")return;historyData=data;drawChart(data);}
  catch{if(token===chartToken&&$("chart-caption"))$("chart-caption").textContent="Historical data unavailable. Try refreshing.";}
}
function render(){
  const title=sections.find(s=>s.toLowerCase()===active)||"Overview";$("page-title").textContent=title;
  $("nav").innerHTML=sections.map(s=>'<a href="#'+s.toLowerCase()+'" class="'+(s===title?"active":"")+'"'+(s===title?' aria-current="page"':"")+'>'+esc(s)+'</a>').join("");
  $("version").textContent=state?.version?"v"+state.version:"";
  let msg=failed?"Connection to dashboard lost — displayed readings may be outdated.":!state?"Connecting…":state.state==="waiting"?"Waiting for the first PVE monitoring snapshot.":state.state==="stale"?"Collector data is stale — last reading "+date(state.collected_at)+".":state.state==="partial"?"Partial snapshot — some collectors returned unavailable data.":"Snapshot "+date(state.collected_at);
  $("freshness").textContent=msg;
  $("freshness").className="badge "+(failed||state?.state==="stale"||state?.state==="partial"?"warning":state?.state==="current"?"ok":"muted");
  $("notice").innerHTML=(failed||state?.state==="stale"||state?.state==="waiting"||state?.state==="partial")?'<div class="banner '+(failed||state?.state==="stale"?"warning":"")+'">'+esc(msg)+(snapshot?.errors?.length?'<details><summary>'+snapshot.errors.length+' collector message(s)</summary><pre>'+esc(snapshot.errors.join("\n"))+'</pre></details>':"")+'</div>':"";
  $("content").innerHTML=(views[active]||overview)();
  if(active==="storage"){
    $("metric").addEventListener("change",e=>{metricKey=e.target.value;loadChart();});
    $("period").addEventListener("change",e=>{period=Number(e.target.value);loadChart();});
    loadChart();
  }else{chartToken++;historyData=null;}
  if(active==="devices")$("device-search").addEventListener("input",e=>{let pos=e.target.selectionStart;filter=e.target.value;render();$("device-search").focus();$("device-search").setSelectionRange(pos,pos);});
}
async function refresh(){
  if(refreshing)return;refreshing=true;$("refresh").disabled=true;
  try{
    const r=await Promise.all([fetch("api/status",{cache:"no-store"}),fetch("api/data",{cache:"no-store"}),fetch("api/network",{cache:"no-store"})]);
    if(r.some(x=>!x.ok))throw Error("API unavailable");
    [state,snapshot,baseline]=await Promise.all(r.map(x=>x.json()));failed=false;
  }catch{failed=true;}finally{refreshing=false;$("refresh").disabled=false;render();}
}
function route(){const key=location.hash.slice(1).toLowerCase();active=Object.hasOwn(views,key)?key:"overview";render();}
window.addEventListener("hashchange",route);
window.addEventListener("resize",()=>{if(active==="storage"&&historyData)drawChart(historyData);});
$("refresh").addEventListener("click",refresh);
route();refresh();setInterval(refresh,60000);
