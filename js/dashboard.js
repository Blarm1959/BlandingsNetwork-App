"use strict";
const sections = ["Overview","Physical Network","Proxmox","Storage","Backups","Encryption and Disaster Recovery","Applications","Router","Networks","Devices","WireGuard","NAS","Maintenance","Documentation"];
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
const sectionKey = section => section.toLowerCase().replace(/\s+/g,"-");
const sectionLink = (label,section) => '<a href="#'+sectionKey(section)+'">'+esc(label)+'</a>';
const safeLink = (url,label) => {try {let u=new URL(url);if(!["http:","https:"].includes(u.protocol))return esc(label);return '<a target="_blank" rel="noopener noreferrer" href="'+esc(u.href)+'">'+esc(label)+'</a>';}catch{return esc(label);}};
let snapshot=null, baseline=null, state=null, failed=false, refreshing=false, chartToken=0, active="overview", period=7, metricKey="pool", filter="";
const observedGuests=()=>Array.isArray(snapshot?.guests)?snapshot.guests:[];
// Match the retired LXC identity, never an ID alone: a differently named reused ID remains visible.
const retiredGuests=()=>Array.isArray(baseline?.pve_final_audit?.retired_guests)?baseline.pve_final_audit.retired_guests:[];
const retiredGuest=g=>g?.type==="lxc"&&retiredGuests().some(r=>String(r.id)===String(g.id)&&String(r.name).toLowerCase()===String(g.name).toLowerCase());
const guests=()=>observedGuests().filter(g=>!retiredGuest(g));
const retiredSnapshotNote=()=>observedGuests().some(retiredGuest)?'<p class="connection-note">Matching retired LXC identities in the collector snapshot are excluded from current guest lists and alerts; historical readings are retained. Verify lifecycle if a later live snapshot still reports them.</p>':"";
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
  const note=failed||state?.state==="stale"?'<p class="connection-note">Results below are from the last available snapshot; current conditions are not known.</p>':"";
  return note+(a.length?'<ul class="alert-list">'+a.map(x=>'<li>'+badge(x.p>=90?"Critical":"Warning",tone(x.p))+'<div><strong>'+esc(x.label)+'</strong><div class="muted-text">'+esc(x.sub)+'</div></div><strong>'+esc(pct(x.p))+'</strong></li>').join("")+'</ul>':empty("No measured storage values exceed the warning threshold. Unmonitored parts of the network are not included."));
}
// Draw only topology supplied by the private inventory; an edge is evidence, not a link test.
const list = value => Array.isArray(value) ? value : [];
const nodeName = n => String(n?.label ?? n?.id ?? "Unknown").replace(/\n/g," · ");
function physicalData(){
  const t=baseline?.topology, nodes=list(t?.nodes).filter(n=>n&&typeof n.id==="string"&&n.id);
  const byId=new Map(nodes.map(n=>[n.id,n]));
  return {t,nodes:[...byId.values()],byId,edges:list(t?.edges).filter(e=>e&&byId.has(e.from)&&byId.has(e.to)&&e.from!==e.to)};
}
function topologyLayout(nodes,edges){
  // Layer directed connections without assuming a particular network or hard-coded device name.
  const remaining=new Set(nodes.map(n=>n.id)),layers=[];
  while(remaining.size){
    let row=[...remaining].filter(id=>!edges.some(e=>e.to===id&&remaining.has(e.from)));
    if(!row.length)row=[...remaining]; // Cyclic or incomplete source: retain every node.
    row.forEach(id=>remaining.delete(id));
    layers.push(row);
  }
  const width=Math.max(740,...layers.map(row=>row.length*230+24)), height=layers.length*100+8;
  const positions=new Map();
  layers.forEach((row,i)=>row.forEach((id,j)=>positions.set(id,[row.length===1?width/2:122+j*(width-244)/(row.length-1),i*100+47])));
  return {width,height,positions};
}
let selectedNode=null, selectedPort=null;
function networkMap(interactive=false){
  const {t,nodes,byId,edges}=physicalData();
  if(!nodes.length)return empty("Documented topology unavailable.");
  const {width,height,positions}=topologyLayout(nodes,edges);
  const selected=interactive&&active==="physical-network"?selectedNode:null;
  let html='<div class="map-wrap" aria-label="Network diagram; scroll horizontally on small screens"><svg class="network-map'+(interactive?' interactive-map':'')+'" viewBox="0 0 '+width+' '+height+'" role="'+(interactive?'group':'img')+'" aria-label="Documented physical network topology">';
  for(const e of edges){
    const [x,y]=positions.get(e.from),[x2,y2]=positions.get(e.to),near=selected&&(e.from===selected||e.to===selected);
    const path=y===y2?'M '+x+' '+(y+31)+' V '+(y+43)+' H '+x2+' V '+(y2+31):'M '+x+' '+(y+31)+' L '+x2+' '+(y2-31);
    html+='<path class="map-edge'+(near?' selected-edge':'')+(e.kind==='hosting'?' hosting-edge':'')+'" d="'+path+'"><title>'+esc(nodeName(byId.get(e.from))+' → '+nodeName(byId.get(e.to))+(e.label?' · '+e.label:''))+' (documented; not live)</title></path>';
    if(e.label)html+='<text class="map-port" x="'+((x+x2)/2)+'" y="'+((y+y2)/2-5)+'">'+esc(e.label)+'</text>';
  }
  for(const n of nodes){
    const [x,y]=positions.get(n.id),lines=String(n.label??n.id).split('\n').slice(0,3),label=nodeName(n);
    const attrs=interactive?' class="map-device'+(selected===n.id?' selected':'')+'" data-physical-node="'+esc(n.id)+'" role="button" tabindex="0" aria-label="'+esc('Inspect '+label)+'" aria-pressed="'+(selected===n.id)+'"':' class="map-device"';
    html+='<g'+attrs+'><title>'+esc(label)+'</title><rect class="map-node" x="'+(x-104)+'" y="'+(y-31)+'" width="208" height="62" rx="9"/>';
    lines.forEach((line,i)=>{let text=line.length>28?line.slice(0,27)+'…':line;html+='<text class="map-label" x="'+x+'" y="'+(y+4+(i-(lines.length-1)/2)*16)+'">'+esc(text)+'</text>';});
    html+='</g>';
  }
  return html+'</svg></div>'+ (interactive?'<p class="map-hint">Select a device to inspect its details.</p>':'')+'<p class="connection-note"><span class="dashed-key"></span> Documented wiring, not verified live. '+(edges.some(e=>e.kind==='hosting')?'<span class="solid-key"></span> Logical hosting (not a cable). ':'')+esc(t?.status||'Current wiring unverified.')+'</p>';
}
function observation(available){
  if(failed)return ['Connection lost','warning'];
  if(!snapshot||!state)return ['Awaiting data','muted'];
  if(!available)return ['Not available','muted'];
  if(state.state==='stale')return ['Stale snapshot','warning'];
  if(state.state==='partial')return ['Partial snapshot','warning'];
  return state.state==='current'?['Current snapshot','ok']:['Snapshot','muted'];
}
function monitoringCoverage(){
  const count=list(net().neighbours).length,probes=guests().filter(g=>g.application?.probe).length;
  const live=(label,available,detail,target)=>({label,state:observation(available),detail,target});
  const documented=(label,available,detail,target)=>({label,state:[available?'Documented only':'Not collected','muted'],detail,target});
  const rows=[
    live('Proxmox',!!host().name,'Host and guest metrics','proxmox'),
    live('Storage',!!snapshot?.pool,'Thin pool and root filesystems','storage'),
    live('Network neighbours',net().neighbour_query_ok===true,net().neighbour_query_ok===true?count+' entries in PVE neighbour cache; not a device census':'PVE neighbour query unavailable','devices'),
    live('Applications',probes>0,probes?probes+' configured endpoint check'+(probes===1?'':'s'):'No endpoint checks reported','applications'),
    live('Backups',Array.isArray(snapshot?.backups?.jobs),'Schedules; not restore verification','backups'),
    live('Maintenance',typeof snapshot?.maintenance?.cron_active==='boolean','PVE schedule and log observations','maintenance'),
    documented('Physical network',physicalData().nodes.length>0,'Historical wiring; port status and speeds not collected','physical-network'),
    documented('Router / Internet / Wi-Fi',!!baseline?.router,'WAN, DHCP and Wi-Fi client telemetry pending','router'),
    documented('Router client export',!!baseline?.router_clients?.captured_on,baseline?.router_clients?.captured_on?'Dated snapshot: '+baseline.router_clients.captured_on+'; not live':'No client export installed','devices'),
    documented('NAS',!!baseline?.nas,'Volume capacity and share health not collected','nas'),
    documented('WireGuard',!!baseline?.wireguard,'Live peer handshakes not collected','wireguard')
  ];
  return '<div class="coverage-grid">'+rows.map(r=>'<a class="coverage-tile" href="#'+r.target+'"><strong>'+esc(r.label)+'</strong>'+badge(...r.state)+'<small>'+esc(r.detail)+'</small></a>').join('')+'</div><p class="connection-note">Snapshot: '+esc(date(snapshot?.collected_at))+' · Private inventory recorded: '+esc(baseline?.documented_on||'Unavailable')+' · Database: '+esc(size(state?.db_bytes))+'</p>';
}
function garageRows(){
  const g=baseline?.garage;
  const ports=list(g?.ports).filter(p=>p&&Number.isInteger(p.number));
  const byNumber=new Map(ports.map(p=>[p.number,p]));
  const seen=new Set(),rows=[];
  for(const row of list(g?.rows)){
    const r=[];
    for(const n of list(row))if(Number.isInteger(n)&&!seen.has(n)){seen.add(n);r.push(byNumber.get(n)||{number:n,destination:null});}
    if(r.length)rows.push(r);
  }
  const rest=ports.filter(p=>!seen.has(p.number));if(rest.length)rows.push(rest);
  return rows;
}
function portConnection(port){
  const {edges,byId}=physicalData();
  const e=edges.find(e=>e.from==='Garage'&&String(e.label??'').trim().toLowerCase()==='port '+port.number);
  return e?byId.get(e.to):null;
}
function garagePanel(){
  const g=baseline?.garage,rows=garageRows(),ports=rows.flat();
  if(!ports.length)return panel('Garage switch',empty('No private port inventory available.'));
  if(!ports.some(p=>p.number===selectedPort))selectedPort=null;
  const named=ports.filter(p=>p.destination).length;
  const selected=ports.find(p=>p.number===selectedPort);
  return panel('Garage switch · '+(g?.model||'Documented port map'),
    '<p class="muted-text">'+esc(g?.status||'Historical port assignments; verify current wiring.')+'</p><div class="port-summary">'+badge(named+' named destinations','muted')+badge((ports.length-named)+' unspecified','muted')+badge('Link / PoE status not collected','muted')+'</div>'+
    '<div class="garage-rows">'+rows.map(row=>'<div class="garage-row">'+row.map(p=>'<button type="button" class="port port-button'+(!p.destination?' unknown':'')+(p.number===selectedPort?' chosen':'')+'" data-physical-port="'+p.number+'" aria-pressed="'+(p.number===selectedPort)+'"><strong>PORT '+p.number+'</strong><span>'+esc(p.destination||'Unspecified')+'</span></button>').join('')+'</div>').join('')+'</div>'+
    '<div id="port-detail" class="port-detail" aria-live="polite">'+portDetails(selected)+'</div><p class="connection-note">'+esc(list(g?.notes).join(' ')||'Unspecified does not mean unused.')+'</p>'+'<p class="muted-text source-note">Source: '+esc(g?.source)+' · '+esc(g?.record_path)+'</p>');
}
function portDetails(p){
  if(!p)return '<p class="muted-text">Select a numbered port to inspect its documented assignment.</p>';
  const linked=portConnection(p);
  return '<h3>Port '+p.number+' · '+esc(p.destination||'Unspecified')+'</h3>'+details([['Assignment',p.destination?'Historical record':'Unspecified — not confirmed free'],['Link state / speed','Not collected'],['PoE / downstream port','Not collected']])+(linked?'<div class="jump"><button type="button" data-physical-node="'+esc(linked.id)+'">Show '+esc(nodeName(linked))+' on map</button></div>':'');
}
function physicalNodeDetails(){
  const {t,byId,edges}=physicalData(),n=byId.get(selectedNode);
  if(!n)return empty('Select a device in the map.');
  const connected=edges.filter(e=>e.from===n.id||e.to===n.id), rows=connected.map(e=>{
    const other=byId.get(e.from===n.id?e.to:e.from);
    return ['<button type="button" class="text-button" data-physical-node="'+esc(other.id)+'">'+esc(nodeName(other))+'</button>',esc(e.kind==='hosting'?'Logical hosting (not a physical port)':e.label||'Port not specified'),esc(e.source||'Documented')];
  });
  let specific='';
  if(n.id==='ISP'||n.id==='Router'){
    const r=baseline?.router;
    specific=details(n.id==='ISP'?[['Service (documented)',r?.isp],['WAN connectivity','Not collected']]:[['Firmware (documented)',r?.firmware],['Gateway (documented)',r?.address],['Verified on',r?.verified],['Live router status','Not collected']])+(n.id==='Router'?'<div class="jump">'+sectionLink('Router details','router')+sectionLink('Logical networks','networks')+'</div>':'');
  }else if(n.id==='Garage'){
    const p=garageRows().flat();specific=details([['Recorded ports',p.length||null],['Named destinations',p.filter(x=>x.destination).length],['Live port state / speed / PoE','Not collected']])+'<div class="jump"><a href="#garage-ports" data-physical-jump="garage-ports">Inspect garage ports</a></div>';
  }else if(n.id==='Rooms'){
    // Exclude ports explicitly identified as topology device links. Do not guess unlabelled destinations.
    const p=garageRows().flat().filter(p=>p.destination&&!portConnection(p));
    specific='<h3>Other named garage destinations</h3>'+table(['Port','Documented destination'],p.map(p=>[esc(p.number),esc(p.destination)]))+'<p class="connection-note">Room socket assignments are historical; connected devices have not been verified.</p>';
  }else if(n.id==='Loft'){
    specific=details([['Numbered loft ports','Not documented'],['Live port state / speed','Not collected'],['Management address / firmware','Unverified']]);
  }else if(n.id==='PVE'){
    const h=host(),obs=observation(!!h.name),confirmed=list(baseline?.confirmed_devices).find(d=>d.name&&((n.mac&&String(d.mac||'').toLowerCase()===String(n.mac).toLowerCase())||String(d.name).toLowerCase()===String(h.name||'').toLowerCase()||nodeName(n).toLowerCase().endsWith(' '+String(d.name).toLowerCase())));
    specific='<h3>Host observation '+badge(...obs)+'</h3>'+details([['Host',h.name],['Documented address',confirmed?.address],['Snapshot',date(snapshot?.collected_at)],['CPU',pct(h.cpu_percent)],['Uptime',uptime(h.uptime)],['Physical switch port / speed','Not verified']])+'<div class="jump">'+sectionLink('Proxmox details','proxmox')+'</div>';
  }else if(n.id==='NAS'){
    specific='<h3>PVE mount observations '+badge(...observation(Array.isArray(net().nas_mounts)))+'</h3>'+details([['Inventory name',baseline?.nas?.name],['Capacity / health','Not collected'],['PVE mount observations',list(net().nas_mounts).length||'No entries reported'],['Snapshot',date(snapshot?.collected_at)]])+'<div class="jump">'+sectionLink('NAS details','nas')+'</div><p class="connection-note">PVE mount entries do not prove NAS responsiveness or volume health.</p>';
  }else specific=details([['Live device status','Not collected'],['Link state / speed','Not collected']]);
  const client=list(baseline?.router_clients?.clients).find(c=>n.mac&&macKey(c.mac)===macKey(n.mac));
  const confirmed=list(baseline?.confirmed_devices).find(c=>n.mac&&macKey(c.mac)===macKey(n.mac));
  if(client)specific+='<h3 class="subheading">Router export · '+esc(baseline.router_clients.captured_on)+'</h3>'+details([['Router label',client.name],['MAC',client.mac],['IP at export',client.address],['Status at export',client.status],['Interface (reported)',client.interface],['IP method (reported)',client.ip_method],['Inventory note',confirmed?.note]])+'<div class="jump">'+sectionLink('Router client inventory','devices')+'</div>';
  return '<h2>'+esc(nodeName(n))+'</h2>'+badge(connected.some(e=>e.kind==='hosting')?'Documented topology / hosting':'Documented wiring','muted')+'<h3 class="subheading">Connections</h3>'+table(['Connected device','Connection evidence','Source'],rows)+'<p class="connection-note">Connection records do not establish current wiring or online status.</p><div class="node-specific">'+specific+'</div><p class="muted-text source-note">'+esc(t?.record_path||'Private topology inventory')+'</p>';
}
function physicalNetwork(){
  const {t,nodes,edges,byId}=physicalData();
  if(!byId.has(selectedNode))selectedNode=nodes[0]?.id??null;
  const map=nodes.length?'<div class="panel-heading"><h2>Interactive topology</h2><div class="controls"><label for="physical-select">Device</label><select id="physical-select">'+nodes.map(n=>'<option value="'+esc(n.id)+'"'+(n.id===selectedNode?' selected':'')+'>'+esc(nodeName(n))+'</option>').join('')+'</select></div></div>'+networkMap(true):'<h2>Interactive topology</h2>'+empty('Private topology inventory is unavailable.');
  return '<div class="metrics physical-metrics">'+metric('Documented nodes',nodes.length||'—','Private topology inventory')+metric('Documented connections',nodes.length?edges.length:'—','Historical wiring and logical hosting')+metric('Live switch ports','Not collected','No current switch telemetry')+'</div>'+
    '<div class="physical-layout section"><section class="panel">'+map+'</section><section id="physical-details" class="panel physical-details" aria-live="polite">'+physicalNodeDetails()+'</section></div>'+
    '<div id="garage-ports">'+garagePanel()+'</div>'+panel('Wiring verification','<p>'+esc(t?.source||'No topology source available.')+'</p>'+list(t?.notes).map(note=>'<p class="connection-note">'+esc(note)+'</p>').join('')+'<p>Live switch link status, speeds, PoE, the router uplink and numbered loft ports remain unverified. No active scans or infrastructure changes are performed by this dashboard.</p>');
}
function overview(){
  const p=pool(),h=host(),gs=guests(),neigh=net().neighbours||[];
  return panel("Monitoring coverage",monitoringCoverage())+
  '<div class="metrics">'+metric("PVE CPU",pct(h.cpu_percent),h.cpus? h.cpus+" logical CPUs":"Awaiting host data",h.cpu_percent)+metric("Host RAM",pct(memory(h)),gib(h.mem_used)+" / "+gib(h.mem_total),memory(h))+metric("Physical storage",pct(p.percent),gib(p.free)+" free",p.percent)+metric("Virtual allocation",pct(p.provisioned_percent),gib(p.virtual)+" committed",p.provisioned_percent)+metric("Running LXCs",snapshot?gs.filter(g=>g.type==="lxc"&&g.status==="running").length+" / "+gs.filter(g=>g.type==="lxc").length:"—","PVE guest inventory")+metric("Network neighbours",snapshot&&net().neighbour_query_ok?neigh.length:"—","PVE neighbour cache only")+'</div>'+
  '<div class="grid"><section class="panel"><h2>Issues requiring attention</h2>'+alertList()+'<div class="jump">'+sectionLink("Storage","storage")+sectionLink("Backup coverage","backups")+sectionLink("Maintenance","maintenance")+'</div></section><section class="panel"><h2>Router & network segments</h2>'+details([["Router",baseline?.router?.name],["Firmware (documented)",baseline?.router?.firmware],["WAN service (documented)",baseline?.router?.isp],["LAN",baseline?.networks?.[0]?.cidr],["Logical ranges",list(baseline?.networks).length||null]])+'<div class="jump">'+sectionLink("Router","router")+'</div></section></div>'+
  panel("Whole-network connections",networkMap(true)+'<div class="jump">'+sectionLink("Open interactive physical network","physical-network")+sectionLink("Logical networks","networks")+sectionLink("Device inventory","devices")+'</div>');
}
const pveAudit = () => baseline?.pve_final_audit;
const auditNotice = (a,source=a?.source) => '<p class="connection-note">Verified audit: '+esc(a?.audit_at||a?.verified_on)+' · '+esc(source)+'. Dated baseline, not current live telemetry.</p>';
const earlierHandover = a => a?.maintenance_handover_source||a?.source;
const auditSize = (value,unit) => num(value)?value+' '+unit:null;
const auditPercent = value => num(value)?value.toFixed(2)+"%":"—";
function proxmox(){
  const h=host(),a=pveAudit();
  return '<div class="metrics">'+metric("Host CPU",pct(h.cpu_percent),h.cpus? h.cpus+" CPUs":"Unavailable",h.cpu_percent)+metric("Memory",pct(memory(h)),gib(h.mem_used)+" / "+gib(h.mem_total),memory(h))+metric("Swap",pct(ratio(h.swap_used,h.swap_total)),gib(h.swap_used)+" / "+gib(h.swap_total))+metric("Uptime",uptime(h.uptime),h.name||"Host unavailable")+'</div>'+
  panel("Host",details([["Node",h.name],["PVE version",h.version],["Host root",gib(h.root?.used)+" / "+gib(h.root?.total)],["Root utilisation",pct(h.root?.percent)]]))+
  panel("Live guests",retiredSnapshotNote()+table(["ID","Name","Type","Status","CPU","RAM used / total","Uptime","Configured IPs"],guests().map(g=>[esc(g.id),esc(g.name),esc(g.type.toUpperCase()),badge(g.status,statusTone(g.status)),esc(pct(g.cpu_percent)),esc(gib(g.mem_used)+" / "+gib(g.mem_total)),esc(uptime(g.uptime)),esc((g.ips||[]).join(", ")||"Unknown")])))+
  (a?panel("Verified PVE audit · "+a.verified_on,auditNotice(a)+(a.scope?'<p class="connection-note">'+esc(a.scope)+' Earlier handover: '+esc(earlierHandover(a))+'</p>':"")+details([["Host",a.host?.name],["Address",a.host?.address],["PVE version",a.host?.version],["Kernel",a.host?.kernel],[a.host?.lxc_count_derived?"Active LXCs (derived inventory)":"Running LXCs",a.host?.lxc_running],["VMs",a.host?.vm_count],["Host health checked",a.host?.health_verified_at||a.audit_at||a.verified_on],["Failed systemd services",a.host?.failed_systemd_services],["Package configuration errors",a.host?.outstanding_package_configuration_errors===false?"None reported":"Review"],["Host role",a.host?.role]])+
    '<h3 class="subheading">Guest root allocations · '+esc(auditSize(a.storage?.allocated_root_gib,"GiB"))+'</h3>'+table(["CTID","Guest","Root GiB",a.host?.lxc_count_derived?"Last reported status":"Status at audit"],list(a.guests).map(g=>[esc(g.id),esc(g.name),esc(g.root_gib),badge(g.status,statusTone(g.status))]))+'<h3 class="subheading">Confirmed retired guests</h3>'+table(["CTID","Guest","Lifecycle"],list(a.retired_guests).map(g=>[esc(g.id),esc(g.name),badge("Confirmed retired")]))):""); 
}
function storage(){
  const p=pool(),h=host(),a=pveAudit(),l=guests().filter(g=>g.type==="lxc").sort((a,b)=>(b.filesystem?.percent??-1)-(a.filesystem?.percent??-1));
  const activeIds=new Set(guests().map(g=>String(g.id)));
  const historic=retiredGuests().filter(g=>g.history_retained&&!activeIds.has(String(g.id)));
  const options=[["pool","Physical thin pool"],["host-root","Host root filesystem"],...l.filter(g=>g.filesystem).map(g=>["guest-"+g.id,g.id+" · "+g.name]),...historic.map(g=>["guest-"+g.id,g.id+" · "+g.name+" (retired history)"])];
  if(!options.some(o=>o[0]===metricKey))metricKey="pool";
  return '<div class="metrics">'+metric("Physical used",pct(p.percent),gib(p.used)+" / "+gib(p.total),p.percent)+metric("Physical free",gib(p.free),"Available pool capacity")+metric("Virtual commitment",gib(p.virtual),pct(p.provisioned_percent)+" provisioned",p.provisioned_percent)+metric("Uncommitted virtual",num(p.total)&&num(p.virtual)?((p.total-p.virtual)/1073741824).toFixed(2)+" GiB":"—","Capacity less virtual allocation")+metric("VG reserve",gib(p.reserve),"Unallocated LVM space")+metric("Metadata",pct(p.metadata_percent),"Thin-pool metadata",p.metadata_percent)+'</div>'+
  '<section class="panel section"><div class="panel-heading"><h2>Storage history</h2><div class="controls"><label for="metric">Metric</label><select id="metric">'+options.map(([k,v])=>'<option value="'+esc(k)+'"'+(metricKey===k?" selected":"")+'>'+esc(v)+'</option>').join("")+'</select><label for="period">Period</label><select id="period">'+[1,7,30,90,365].map(d=>'<option value="'+d+'"'+(period===d?" selected":"")+'>'+d+' day'+(d>1?"s":"")+'</option>').join("")+'</select></div></div><div class="legend"><span>Used</span><span class="virtual" id="virtual-legend">Virtual provision</span><span class="threshold">75% warning / 90% critical</span></div><div class="chart-wrap"><canvas id="history-chart" role="img" aria-label="Storage utilisation history"></canvas></div><p class="chart-caption" id="chart-caption">Loading historical observations…</p></section>'+
  panel("Root filesystem usage",'<p class="muted-text">Local-lvm roots only. Non-local, stopped or locked guests are not queried. Mapped thin blocks and filesystem usage measure different things.</p>'+table(["ID","Guest","Root storage","Allocated","Mapped","FS used","FS available","Use","Status"],l.map(g=>[esc(g.id),esc(g.name),esc(g.root_storage),esc(gib(g.allocation)),esc(gib(g.mapped)),esc(gib(g.filesystem?.used)),esc(gib(g.filesystem?.free)),esc(pct(g.filesystem?.percent))+bar(g.filesystem?.percent),badge(g.filesystem_note,tone(g.filesystem?.percent))])))+
  panel("Capacity review",alertList()+'<p class="connection-note">No destructive operations are available. Retired history is preserved by CTID; review attribution before reusing an ID. The existing maintenance and manually approved resize utilities remain independent. Pool source: '+esc(p.source||"unavailable")+'.</p>')+
  (a?.storage?panel("Verified storage audit · "+a.verified_on,auditNotice(a,a.storage.source||a.source)+details([["Thin pool",auditSize(a.storage.thin_pool_gib,"GiB")],["Physical used",(a.storage.physical_used_derived||a.storage.physical_values_approximate?"Approx. ":"")+auditSize(a.storage.used_gib,"GiB")+" ("+auditPercent(a.storage.used_percent)+")"],["Physical free",(a.storage.physical_values_approximate?"Approx. ":"")+auditSize(a.storage.free_gib,"GiB")],["Metadata",auditPercent(a.storage.metadata_percent)],["Root allocations",auditSize(a.storage.allocated_root_gib,"GiB")],["Physical measurement scope",a.storage.physical_measurement_note],["Allocation provenance",a.storage.allocation_note],["VG reserve",auditSize(a.storage.vg_reserve_gib,"GiB")],["Host root (last verified)",auditSize(a.storage.host_root_gib,"GiB")+" ("+pct(a.storage.host_root_used_percent)+" used)"],["Host root checked",a.storage.host_root_verified_at||a.audit_at||a.verified_on],["Thin-pool autoextension",a.storage.autoextension_decision||(a.storage.autoextend_enabled===false?"Disabled; review separately":"Review")],["Resize policy","Manual approval only"]])+(a.storage.recommended_thresholds?'<p class="connection-note">Recommended capacity thresholds: '+esc(a.storage.recommended_thresholds.review)+'% review / '+esc(a.storage.recommended_thresholds.warning)+'% warning / '+esc(a.storage.recommended_thresholds.critical)+'% critical. Recommendations only — existing live alerts unchanged.</p>':"")):"")+
  immichStorage(a);


}
function immichStorage(a){
  const r=a?.immich_review;
  if(!r)return "";
  // The public dashboard must also render private baselines from before this update.
  if(!r.updater)return (a?.immich_review?panel("Immich storage comparison · "+a.verified_on,auditNotice(a)+table(["CTID","Application","Version","Root GiB","Filesystem used","Free GiB","Thin mapped","Upload GiB","Thumbnails GiB","DB backups MiB","PostgreSQL MiB"],list(a.immich_review.guests).map(g=>[esc(g.id),esc(g.name),esc(g.version),esc(g.root_gib),esc(pct(g.filesystem_percent)),esc(g.free_gib),esc(pct(g.mapped_percent)),esc(g.upload_gib),esc(g.thumbnails_gib),esc(g.database_backups_mib),esc(g.postgresql_mib)]))+details([["Review",a.immich_review.status],["Decision",a.immich_review.decision],["Proposal",a.immich_review.proposal]])):"");
  return panel("Immich storage comparison · "+a.verified_on,auditNotice(a,r.source||a.source)+
    '<p class="connection-note">Reported filesystem readings; not thin-pool mapped-block usage. Sizes are rounded.</p>'+
    table(["CTID","Application","Version","Root GiB","Used GiB","Free GiB","Filesystem used"],list(r.guests).map(g=>[esc(g.id),esc(g.name),esc(g.version),esc(g.root_gib),esc(g.used_gib),esc(g.free_gib),esc(pct(g.filesystem_percent))+bar(g.filesystem_percent)]))+
    details([["Review",r.status],["Resize decision",r.resize_decision],["Decision",r.decision]])+
    '<h3 class="subheading">Storage investigation</h3>'+
    table(["Component","Unit",...list(r.guests).map(g=>esc("CT "+g.id))],list(r.components).map(c=>[esc(c.name),esc(c.unit),...list(c.values).map(esc)]))+
    '<p class="connection-note">'+esc(r.storage_note)+'</p>');
}
function immichTechnical(a){
  const r=a?.immich_review;
  if(!r?.updater)return "";
  return panel("Immich technical checks · "+a.verified_on,auditNotice(a,r.source||a.source)+
    table(["CTID","Application","Address","Previous version","Current version","Active services","Failed services","Recent warnings/errors"],list(r.guests).map(g=>[esc(g.id),esc(g.name),esc(g.address),esc(g.previous_version),esc(g.version),esc(g.active_services+"/"+g.expected_services),esc(g.failed_services),esc(g.recent_warnings_errors)]))+
    details([["Updater",r.updater],["Technical/API checks",r.technical_health_passed?"Passed":"Review"],["Functional web verification",r.functional_verification_complete?"Complete":"Outstanding"],["Active services",list(r.active_services).join(", ")],["External photo libraries",r.external_libraries_read_only?"Read-only NAS mounts retained":"Review"],["Upgrade log (retained on host)",r.upgrade_log],["Review",r.status]]));
}
function applications(){
  return panel("Discovered applications and guests",retiredSnapshotNote()+'<p class="muted-text">LXC/VM names and IPs are read from PVE. IPs are configured addresses, not proof of reachability. HTTP checks apply only to explicitly configured endpoints. Version is unknown unless supplied or read from this dashboard build.</p>'+table(["ID","Application / guest","Guest status","Configured addresses","Dashboard","HTTP result","Version"],guests().map(g=>{const a=g.application;return [esc(g.id),esc(a?.name||g.name),badge(g.status,statusTone(g.status)),esc(g.ips?.join(", ")||"Unknown"),a?.endpoint?safeLink(a.endpoint,a.endpoint):"—",a?.probe?badge(a.probe.state+(a.probe.status?" "+a.probe.status:""),a.probe.state==="responding"?"ok":"warning"):"Not checked",esc(a?.version)];})))+immichTechnical(pveAudit());
}
function networks(){
  const b=baseline;
  return panel("Physical connections",networkMap(true)+'<div class="jump">'+sectionLink("Inspect topology and garage / loft ports","physical-network")+'</div>')+panel("Logical networks and SSIDs",table(["Network / SSID","VLAN","CIDR","Gateway","Role"],(b?.networks||[]).map(n=>[esc(n.name),esc(n.vlan),esc(n.cidr),esc(n.gateway),esc(n.role)]))+'<p class="connection-note">'+esc(b?.policy||"Policy unavailable")+'</p>')+
  panel("PVE network interfaces",table(["Interface","State","Bridge / master","MAC"],(net().interfaces||[]).map(n=>[esc(n.name),esc(n.state),esc(n.master),esc(n.mac)])));
}
const macKey = value => String(value||'').toUpperCase();
function exportBadge(client){
  return client?.status==='online'?badge('Online at export','ok'):client?.status==='offline'?badge('Offline at export'):badge('Not listed');
}
function devices(){
  const b=baseline,observed=list(net().neighbours),old=list(b?.historical_devices),exported=b?.router_clients,clients=list(exported?.clients),retired=list(b?.retired_devices);
  const oldByMac=new Map(old.map(d=>[macKey(d.mac),d])),byMac=new Map(clients.map(d=>[macKey(d.mac),d])),retiredByMac=new Map(retired.flatMap(d=>[d.mac,...list(d.mac_aliases)].filter(Boolean).map(mac=>[macKey(mac),d])));
  const match=(...data)=>JSON.stringify(data).toLowerCase().includes(filter.toLowerCase());
  const online=clients.filter(c=>c.status==='online').length,offline=clients.filter(c=>c.status==='offline').length;
  const routerTable=exported?.captured_on?'<p class="connection-note">Captured '+esc(exported.captured_on)+' · '+esc(exported.source)+'. Offline records have no current IP; not listed is not offline. Only an explicitly confirmed retirement is marked retired; a later retirement can coexist with online status at export. Interface and IP method are as reported, not verified while offline.</p>'+
    '<div class="port-summary">'+badge(clients.length+' MAC records')+badge(online+' online at export','ok')+badge(offline+' offline at export')+'</div>'+
    table(['Client label','MAC','IP at export','Status at export','Interface (reported)','IP method (reported)','Historical MAC match','Lifecycle'],clients.filter(c=>match(c,oldByMac.get(macKey(c.mac)),retiredByMac.get(macKey(c.mac)))).map(c=>[esc(c.name),esc(c.mac),esc(c.address),exportBadge(c),esc(c.interface),esc(c.ip_method),esc(oldByMac.get(macKey(c.mac))?.name),retiredByMac.has(macKey(c.mac))?badge('Confirmed retired'):esc(null)])):empty('No dated router client export installed.');
  return '<section class="panel section"><div class="panel-heading"><h2>Router client inventory</h2><input id="device-search" class="search" placeholder="Filter devices…" aria-label="Filter devices" value="'+esc(filter)+'"></div>'+routerTable+'</section>'+
  panel("Confirmed devices",table(["Device","Details","Address","MAC","Verified","Notes"],list(b?.confirmed_devices).filter(d=>match(d)).map(n=>[esc(n.name),esc(n.detail),esc(n.address),esc(n.mac),esc(n.verified),esc(n.note)])))+
  (retired.length?panel("Confirmed retirements",'<p class="connection-note">Explicit user confirmation, independent of router offline status.</p>'+table(["Device","Historical router label","MAC","Former address","Address reuse","Confirmed","Notes"],retired.filter(d=>match(d)).map(n=>[esc(n.name),esc(n.router_label),esc([n.mac,...list(n.mac_aliases)].filter(Boolean).join(", ")),esc(n.former_address),esc(n.allocation_status),esc(n.verified),esc(n.note)]))):'')+
  panel("Observed network neighbours",'<p class="connection-note">Passive PVE neighbour-cache observation only; does not establish online state or coverage of every VLAN. Labels matched by exact MAC are candidates.</p>'+table(["Observed address","MAC","Interface","Neighbour state","Router / historical label candidate","Lifecycle"],observed.filter(n=>match(n,byMac.get(macKey(n.mac)),oldByMac.get(macKey(n.mac)))).map(n=>[esc(n.ip),esc(n.mac),esc(n.interface),esc(Array.isArray(n.state)?n.state.join(", "):n.state),esc(byMac.get(macKey(n.mac))?.name||oldByMac.get(macKey(n.mac))?.name),retiredByMac.has(macKey(n.mac))?badge("Confirmed retired · cached observation"):esc(null)])))+
  panel("Historical router inventory ("+old.length+" records)",'<p class="muted-text">February 2026 export. Historical addresses are not current reservations. The dated reconciliation matches exact MACs only; names alone are not identities.</p>'+table(["Historical label","MAC","Historical reservation","Historical lease","Code","Latest export label","IP at export","Status at export"],old.filter(n=>match(n,byMac.get(macKey(n.mac)))).map(n=>{const c=byMac.get(macKey(n.mac));return [esc(n.name),esc(n.mac),esc(n.reserved),esc(n.lease),esc(n.code),esc(c?.name),esc(c?.address),exported?.captured_on?exportBadge(c):badge('No export')];})));
}
function router(){
  const r=baseline?.router;
  return panel("Documented router configuration",details([["Model",r?.name],["Firmware",r?.firmware],["Gateway",r?.address],["Internet service",r?.isp],["Verified",r?.verified],["Source",r?.source]]))+
  panel("Firewall and VLAN access",'<p>'+esc(baseline?.policy||"Unavailable")+'</p><p class="muted-text">Live router firmware, WAN state, DHCP leases, connected Wi-Fi clients and firewall changes require a dedicated read-only router collector. No live router credentials or telemetry are required for the documented view.</p>'+sectionLink("View documented networks","networks")+'<div class="jump">'+sectionLink("Dated router client inventory","devices")+'</div>');
}
function wireguard(){
  return panel("Documented WireGuard peers",table(["Peer","Tunnel IP","Device / purpose","Live handshake"],(baseline?.wireguard?.peers||[]).map(p=>[...p.map(esc),"Not collected"]))+'<p class="connection-note">From the private master overview. No profiles, private keys or live handshakes are exposed. Router collector pending.</p>');
}
function nasFollowUp(n){
  if(!list(n?.follow_up).length)return "";
  return panel("NAS follow-up · outstanding",'<p class="connection-note">Documented tasks, not live alerts or automated actions.</p>'+list(n.follow_up).map(g=>'<h3 class="subheading">'+esc(g.category)+'</h3><ul>'+list(g.tasks).map(t=>'<li>'+esc(t)+'</li>').join("")+'</ul>').join(""));
}
function nasSoftwareReview(r){
  if(!r?.verified_on)return "";
  const b=r.backrest,t=r.restic,root=r.root_filesystem,data=r.data_filesystem;
  const packageVersions=items=>table(["Package","Installed version"],list(items).map(p=>[esc(p.name),esc(p.version)]));
  return panel("Documented NAS software review · "+r.verified_on,
    '<p class="connection-note">'+esc(r.scope)+'</p>'+
    table(["Component","Installed version / observation","Status"],list(r.components).map(c=>[esc(c.name),esc(c.version),esc(c.status)]))+
    details([["Root filesystem used",pct(root?.used_percent)],["Root free",root?.available],["Data filesystem used",pct(data?.used_percent)],["Data free",data?.available],["Source",r.source]])+
    (b?details([["Backrest web access after rollback",b.web_confirmed_after_rollback===true?"Confirmed":"Not confirmed"],["Backup plans",b.backup_plans],["Repositories",b.repositories],["Automatic pruning",b.automatic_pruning_disabled===true?"Disabled":"Review"],["Structural check schedule",b.structural_check_cron]])+'<p class="connection-note">'+esc(b.note)+'</p>':"")+
    (t?details([["Archive snapshots",t.snapshot_count],["Snapshot IDs match",t.snapshot_ids_match===true?"Yes":"Review"],["Annual archive dry-run",t.annual_dry_run_passed===true?"Passed":"Review"],["Tags changed",t.tag_changed===false?"No":"Review"],["Full data check during upgrade",t.full_check_run===false?"Not run":"Review"],["First actual annual run",t.first_actual_run]]):"")+
    '<details><summary>Package Center versions</summary>'+packageVersions(r.packages)+'</details>'+
    '<details><summary>Entware versions</summary>'+packageVersions(r.entware_packages)+'</details>'+
    '<p class="connection-note">'+esc(r.follow_up_note)+'</p>')+
  panel("Post-reboot disk observations · "+r.verified_on,
    '<p class="connection-note">Serial is the drive identity; device paths are observations at audit time. SMART overall health does not establish disk reliability.</p>'+
    table(["Array","Membership"],list(r.post_reboot_arrays).map(a=>[esc(a.name),esc(a.status)]))+
    table(["Device at audit","Serial","Firmware","SMART","Power-on hours","Temperature (°C)","Raw read errors","Seek errors","Multi-zone errors"],list(r.drives).map(d=>[esc(d.device_at_audit),esc(d.serial),esc(d.firmware),esc(d.smart_overall),esc(d.power_on_hours),esc(d.temperature_c),esc(d.raw_read_error_rate),esc(d.seek_error_rate),esc(d.multi_zone_error_rate)]))+
    '<details><summary>Additional SMART counters</summary>'+table(["Serial","Reallocated sectors","Reallocation events","Pending sectors","Offline uncorrectable","CRC errors","Spin retries"],list(r.drives).map(d=>[esc(d.serial),esc(d.reallocated_sectors),esc(d.reallocated_events),esc(d.pending_sectors),esc(d.offline_uncorrectable),esc(d.udma_crc_errors),esc(d.spin_retry_count)]))+'</details>'+
    '<p class="connection-note">'+esc(r.disk_error_note)+'</p>');
}
function nas(){
  const n=baseline?.nas,h=n?.health,d=h?.drive,b=n?.backup_review,u=b?.nas_usb,k=n?.housekeeping;
  return panel("Synology NAS",details([["Name",n?.name],["Details",n?.detail],["Documented address",n?.address],["MAC",n?.mac],["Capacity",n?.note],["Filesystem",n?.filesystem],["RAID configuration",n?.raid],["Drives",n?.drive_count? n.drive_count+" × "+(n.drive_description||""):null],["Drive model",n?.drive_model],["Baseline date",n?.verified_on],["Live NAS volume / RAID / SMART telemetry","Not yet collected"]]))+
  nasSoftwareReview(n?.software_review)+
  (h?panel("Documented RAID recovery · "+h.verified_on,'<p class="connection-note">'+esc(h.monitoring_scope)+'</p>'+details([["DSM status at recovery",h.dsm_status],["RAID redundancy",h.raid_restored===true?"Restored":"Review recorded evidence"],["Incident dates",h.incident_start+" to "+h.incident_end],["Previous state",h.previous_array_state],["Original incident",h.incident_summary],["Rebuild duration",h.rebuild_duration],["Replacement drive required",h.replacement_drive_required===false?"No":"Review"],["Data loss reported",h.data_loss_reported===false?"None reported":"Review"],["Root cause / reliability",h.root_cause],["Source",h.source]])+table(["Array","Purpose","RAID","Membership at recovery"],list(h.arrays).map(a=>[esc(a.name),esc(a.purpose),esc(a.raid),esc(a.status)]))+'<p class="connection-note">'+esc(h.safety)+'</p>'):"")+
  (d?panel("Affected drive · post-rebuild SMART",details([["Bay",d.bay],["Linux device at incident",d.device],["Serial",d.serial],["Model",d.model],["Selective test",d.selective_test],["Selective LBA range",d.selective_test_lba_start+"–"+d.selective_test_lba_end],["Extended test",d.extended_test],["Secure Erase",d.secure_erase],["ATA security after investigation",d.ata_security_after],["Error counters increased during rebuild",d.error_counters_increased===false?"No":"Review"],["New I/O errors in supplied recovery logs",d.new_io_errors_in_supplied_logs===false?"None identified":"Review"]])+'<p class="connection-note">'+esc(d.smart_scope)+'</p>'+table(["SMART attribute","Raw value"],list(d.smart_attributes).map(a=>[esc(a.name),esc(a.raw)]))):"")+
  (b?panel("Independent NAS backup",'<p>'+badge(b.status||"Not verified","warning")+'</p>'+details([["Macrium USB",b.macrium_usb],["OneDrive-backed shares",b.onedrive_shares],["PhotosTidy / Immich",b.photostidy],["NAS-attached USB",u?.capacity_label],["USB mountpoint",u?.path],["Available at inspection",num(u?.available_gib_approx)?"Approx. "+auditSize(u.available_gib_approx,"GiB"):null],["USB backup verified complete",u?.verified_backup_complete===false?"No; outstanding":"Review"]])):"")+
  (k?panel("Synology Drive housekeeping",details([["Version retention",k.synology_drive_version_retention],["Version storage",k.version_storage_path],["Space occupied",num(k.version_storage_gib_approx)?"Approx. "+auditSize(k.version_storage_gib_approx,"GiB"):null]])+'<p class="connection-note">'+esc(k.safety)+'</p>'):"")+
  panel("PVE-visible NAS mounts",table(["Mountpoint","Type","Source"],list(net().nas_mounts).map(m=>[esc(m.target),esc(m.type),esc(m.source)]))+'<p class="connection-note">Mounted entries are from PVE mountinfo; this does not prove share responsiveness or NAS volume capacity.</p>')+
  nasFollowUp(n);
}
function backups(){
  const b=snapshot?.backups,a=pveAudit(),l=a?.lxc_backup,hb=a?.host_backup;
  function coverage(g){if(!Array.isArray(b?.jobs))return badge("Not collected");let covered=false,unknown=false;
    for(const j of b.jobs){if(j.enabled===0||j.enabled==="0"||j.enabled===false)continue;if(j.node&&j.node!==host().name)continue;
      const ids=String(j.vmid||"").split(/[\s,]+/),exclude=String(j.exclude||"").split(/[\s,]+/);
      if(j.pool){unknown=true;continue;}
      if(!exclude.includes(String(g.id))&&(ids.includes(String(g.id))||j.all===1||j.all==="1"||j.all===true))covered=true;
    }return covered?badge("Scheduled","ok"):unknown?badge("Pool membership unknown","muted"):badge("No explicit coverage","warning");}
  return panel("Recovery assurance",'<p>Check encryption, independent recovery credentials and verified restore evidence in '+sectionLink("Encryption and Disaster Recovery","Encryption and Disaster Recovery")+'.</p>')+panel("Scheduled backup jobs",table(["Job","Enabled","Node","Schedule","Guests","Storage","Mode"],(b?.jobs||[]).map(j=>[esc(j.id),esc(j.enabled===0||j.enabled==="0"||j.enabled===false?"No":"Yes"),esc(j.node||"Any"),esc(j.schedule),esc(j.pool?"Pool: "+j.pool:j.all?"All (exclusions may apply)":j.vmid),esc(j.storage),esc(j.mode)])))+
  panel("Guest backup coverage",table(["ID","Guest","Schedule coverage"],guests().map(g=>[esc(g.id),esc(g.name),coverage(g)]))+
  '<p class="connection-note">Schedule inclusion is not proof of a successful or recoverable backup. Pool membership and complex job selection require follow-up.</p>')+
  panel("Recent PVE backup tasks",table(["ID","Started","Ended","Task status"],(b?.tasks||[]).map(t=>[esc(t.id),esc(date(t.starttime)),esc(date(t.endtime)),badge(t.status||"No final status",t.status==="OK"?"ok":t.status?"warning":"muted")]))+'<p class="connection-note">Recent job-level task results, not complete per-guest archive or restore verification.</p>')+
  (l?panel("Verified LXC backup audit · "+a.verified_on,auditNotice(a,earlierHandover(a))+details([["Job",l.job_id],["Destination",l.nas+" / "+l.destination],["Schedule",l.schedule],["Selection",l.selection],["Mode / compression",l.mode+" / "+l.compression],["Keep last per guest",l.keep_last],["Protected archives",l.protected_count],[l.retirement_note?"Recorded retained archives":"Verified archives",l.archive_count],["Archive total",auditSize(l.archive_total_gib,"GiB")],["Archive total provenance",l.archive_total_note||"Dated audit"],["Retention rule",l.retention_rule],["Integrity",l.integrity],["Pre-upgrade recovery points",l.pre_upgrade_note],["Retirement update",l.retirement_note],["External NAS data",l.external_bind_mounts_included===false?"Not included; separate protection required":"Review"]])+table(["CTID","Archive","Size"],list(l.archives).map(x=>[esc(x.id),esc(x.archive),esc(gib(x.bytes))]))):"")+
  (hb?panel("Verified host configuration backup audit",auditNotice(a,earlierHandover(a))+details([["Utility",hb.utility],["Service",hb.service],["Timer",hb.timer],["Schedule",hb.schedule],["Destination",hb.destination],["Retention",hb.keep_last],["Verified sets",hb.verified_sets],["Encryption",hb.encrypted===false?"Unencrypted by user preference":"Review"],["Permissions","Directories "+hb.directory_mode+" / files "+hb.file_mode],["Historical archives",list(hb.historical_archives).length+" retained"+(list(hb.removed_historical_archives).length?"; "+list(hb.removed_historical_archives).length+" removed after verification":"; mode "+hb.historical_mode)],["Obsolete modern sets removed",hb.removed_modern_sets],["Latest retained set",hb.latest_set],["Archive bytes",hb.archive_bytes],["Utility mode / owner",hb.script_mode?hb.script_mode+" / "+hb.script_owner:null],["Operational restore",hb.restore_tested===false?"Outstanding":"Review"]])+
    (hb.extraction_test?'<h3 class="subheading">Isolated extraction test</h3>'+details([["Result",hb.extraction_test.status],["Archive entries",hb.extraction_test.entries],["Regular files extracted",hb.extraction_test.files],["Directories extracted",hb.extraction_test.directories],["Links recorded (not recreated)",hb.extraction_test.links_recorded],["Unsupported entries",hb.extraction_test.unsupported_entries],["Extracted size",auditSize(hb.extraction_test.extracted_mib,"MiB")],["Operational configuration DB recovery",hb.extraction_test.operational_config_db_restore_tested===false?"Not tested":"Review"]]):"")+
    (hb.archive_precedes_retirement_and_retention_change?'<p class="connection-note">Retained set predates latest guest retirement and retention change. '+(hb.archive_precedes_immich_resize?"It also predates the approved guest disk expansion. ":"")+(hb.archive_precedes_media_retirements?"It also predates subsequent guest retirements. ":"")+'Verify next successful scheduled host backup captures the current configuration.</p>':"")):"");

}
// Private assessments are dated evidence, not live encryption or recovery measurements.
let selectedRecoveryDevice=null;
const recoverySecurityLabels={not_verified:["Not verified","muted"],known_gap:["Protection gap","warning"],partly_evidenced:["Protection partly evidenced","muted"]};
const recoverabilityLabels={not_assessed:["Not assessed","muted"],gap_identified:["Recovery gap","warning"],backup_evidenced:["Backup evidenced; restore unverified","warning"],partial_recovery:["Limited recovery tested","muted"]};
const recoveryBadge=(status,labels)=>{const pair=Object.hasOwn(labels,status)?labels[status]:["Not assessed","muted"];return badge(pair[0],pair[1]);};
const recoveryDate=value=>typeof value==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(value)?value:"Not verified";
const recoveryRecords=()=>list(baseline?.encryption_recovery?.assessments).filter(r=>r&&typeof r.id==="string"&&r.id);
function encryptionRecovery(){
  const review=baseline?.encryption_recovery,records=recoveryRecords();
  const diagram="assets/Encryption-Recovery-BitLocker-vs-Android.svg";
  const intro=panel("Encrypted storage: access vs recovery",
    '<p><strong>Data security and data recoverability must be assessed separately.</strong> A backup does not necessarily mean the data is recoverable.</p>'+
    '<figure class="recovery-diagram"><a href="'+diagram+'" target="_blank" rel="noopener noreferrer"><img src="'+diagram+'" alt="BitLocker can use a matching independently stored recovery password to unlock surviving encrypted data on another computer; hardware-bound Android encryption normally requires the original device keys."></a><figcaption><a href="'+diagram+'" target="_blank" rel="noopener noreferrer">Open full-size diagram</a></figcaption></figure>'+
    '<p>BitLocker recovery requires the matching protector and readable data and metadata. Hardware-bound Android encryption normally has no equivalent portable recovery key; a known PIN alone does not establish independent recovery. Verify each actual device and its backup coverage.</p>');
  if(!records.length)return intro+panel("Private recovery assessments",empty("No private encryption and recovery baseline installed. Refresh the private inventory to see the dated device assessments."));
  const selected=records.find(r=>r.id===selectedRecoveryDevice)||records[0];
  const text=v=>typeof v==="string"&&v?v:"Not verified";
  const rowStatus=(r)=>recoveryBadge(r.security_status,recoverySecurityLabels)+recoveryBadge(r.recoverability_status,recoverabilityLabels);
  return intro+panel("Device assessment · "+(review?.reviewed_on||"Date not recorded"),
    '<p class="connection-note">'+esc(review.scope)+'</p><p class="muted-text">'+esc(review.method)+'</p>'+
    table(["Device / recovery set","Data security","Data recoverability","Last successful backup","Last verified recovery test"],records.map(r=>[esc(r.name),recoveryBadge(r.security_status,recoverySecurityLabels),recoveryBadge(r.recoverability_status,recoverabilityLabels),esc(recoveryDate(r.last_successful_backup)),esc(recoveryDate(r.last_verified_recovery_test))]))+
    '<p class="muted-text">Dates reflect documented evidence only. A copy, integrity check, partial extraction or sample restore proves only its own scope. Select a device to review the evidence and improvements.</p>')+
    panel("Assessment details",'<div class="recovery-selector"><label for="recovery-device-select">Device / recovery set</label><select id="recovery-device-select">'+records.map(r=>'<option value="'+esc(r.id)+'"'+(r.id===selected.id?' selected':'')+'>'+esc(r.name)+'</option>').join("")+'</select></div>'+
    '<div class="recovery-status">'+rowStatus(selected)+'</div>'+
    details([["Scope",text(selected.scope)],["Encryption method",text(selected.encryption_method)],["Independent recovery key",text(selected.independent_recovery_key)],["Dependence on original hardware",text(selected.hardware_dependency)],["File-level backups",text(selected.file_level_backups)],["System / disk-image backups",text(selected.system_disk_image_backups)],["Hardware failure recovery",text(selected.hardware_failure_recovery)],["Last successful backup",recoveryDate(selected.last_successful_backup)],["Backup evidence",text(selected.backup_evidence)],["Last verified recovery test",recoveryDate(selected.last_verified_recovery_test)],["Recovery test evidence",text(selected.recovery_test_evidence)]])+
    '<h3 class="subheading">Recommended improvements</h3>'+(list(selected.recommended_improvements).length?'<ul>'+list(selected.recommended_improvements).map(v=>'<li>'+esc(v)+'</li>').join("")+'</ul>':empty("Not yet assessed."))+
    '<h3 class="subheading">Private repository evidence</h3><ul>'+list(selected.evidence).map(v=>'<li>'+esc(v)+'</li>').join("")+'</ul>'+
    '<p class="muted-text">Read-only assessment. No recovery keys, PINs or passwords are collected. See '+esc(review.source)+' in the private repository.</p>');
}
function maintenance(){
  const m=snapshot?.maintenance,a=pveAudit();
  return panel("Existing scheduled maintenance",details([["Cron service",m?m.cron_active?"Active":"Not active or unavailable":"Not collected"],["Log present",m?m.log_present?"Yes":"Not yet":"Not collected"],["Last log update",date(m?.log_modified)],["Latest run header",m?.latest_run],["Completion marker",m?.complete_marker?"Observed (not an exit code)":"Not observed"]])+
  (m?.schedule?.length?'<pre>'+esc(m.schedule.join("\n"))+'</pre>':empty("No matching schedule observed.")))+
  panel("Maintenance log · latest available tail",m?.tail?.length?'<pre>'+esc(m.tail.join("\n"))+'</pre>':empty("No scheduled maintenance log yet, or not collected."))+
  panel("Operation boundaries","<p>Storage audit, trim and cleanup remain governed by your existing installed tools. Disk resizing is a separate manually approved operation. The dashboard never launches maintenance, resizes disks, changes backups or deletes data.</p>")+
  (a?panel("Verified schedules and follow-up · "+a.verified_on,auditNotice(a)+(a.maintenance_handover_source?'<p class="connection-note">Schedules and prior maintenance decisions carried forward from '+esc(earlierHandover(a))+'.</p>':"")+table(["Routine","Schedule","Log"],list(a.maintenance).map(m=>[esc(m.task),esc(m.schedule),esc(m.log)]))+(list(a.completed).length?'<h3 class="subheading">Completed maintenance decisions</h3><ul>'+list(a.completed).map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul>':'')+'<h3 class="subheading">Outstanding decisions and recovery checks</h3><ul>'+list(a.outstanding).map(x=>'<li>'+esc(x)+'</li>').join("")+'</ul>'):"")+nasFollowUp(baseline?.nas);
}
function documentation(){
  const docs=[["Master overview","BlandingsNetwork.md"],["Network addressing and firewall","01-Architecture/Addressing.md · 01-Architecture/Firewall.md"],["Physical topology and port map","02-Hardware/Topology.md · 02-Hardware/GarageSwitch.md"],["Proxmox","03-Services/Proxmox.md"],["Dashboard deployment and recovery","04-Rebuild-Guide/BlandingsNetwork-App.md"],["Existing storage utilities","04-Rebuild-Guide/ProxmoxStorage.md"],["Backup and recovery","05-Disaster-Recovery/Backups.md · 05-Disaster-Recovery/PVEHostAndLXC.md"],["Encryption and disaster recovery","05-Disaster-Recovery/EncryptionAndDisasterRecovery.md"],["PVE audit and maintenance handover","07-Evidence/PVEFinalAudit-2026-12-28.md · 07-Evidence/PVEMaintenanceHandover-2026-12-28.md"],["NAS incident history and outstanding tasks","05-Disaster-Recovery/Incidents.md · 07-Evidence/Verification.md"],["Evidence and history","06-History/ · 07-Evidence/"]];
  return panel("Private repository documentation",'<p class="muted-text">The authoritative repository remains separate from the public frontend. Refer to these paths in your private repository; no recovery archives or keys are served here.</p>'+table(["Topic","Repository path"],docs.map(d=>d.map(esc))));
}
const views={overview,"physical-network":physicalNetwork,proxmox,storage,applications,networks,devices,router,wireguard,nas,backups,"encryption-and-disaster-recovery":encryptionRecovery,maintenance,documentation};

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
  const title=sections.find(s=>sectionKey(s)===active)||"Overview";$("page-title").textContent=title;
  $("nav").innerHTML=sections.map(s=>'<a href="#'+sectionKey(s)+'" class="'+(s===title?"active":"")+'"'+(s===title?' aria-current="page"':"")+'>'+esc(s)+'</a>').join("");
  $("version").textContent=state?.version?(failed?"Last seen v":"v")+state.version:"Version unavailable";
  let msg=failed?"Connection to dashboard lost — displayed readings may be outdated.":!state?"Connecting…":state.state==="waiting"?"Waiting for the first PVE monitoring snapshot.":state.state==="stale"?"Collector data is stale — last reading "+date(state.collected_at)+".":state.state==="partial"?"Partial snapshot — some collectors returned unavailable data.":"Snapshot "+date(state.collected_at);
  $("freshness").textContent=msg;
  $("freshness").className="badge "+(failed||state?.state==="stale"||state?.state==="partial"?"warning":state?.state==="current"?"ok":"muted");
  $("notice").innerHTML=(failed||state?.state==="stale"||state?.state==="waiting"||state?.state==="partial")?'<div class="banner '+(failed||state?.state==="stale"?"warning":"")+'">'+esc(msg)+(snapshot?.errors?.length?'<details><summary>'+snapshot.errors.length+' collector message(s)</summary><pre>'+esc(snapshot.errors.join("\n"))+'</pre></details>':"")+'</div>':"";
  const content=$("content"),oldMap=active==="physical-network"?content.querySelector(".map-wrap"):null;
  const oldPorts=active==="physical-network"?content.querySelector(".garage-rows"):null;
  const mapScroll=oldMap?.scrollLeft||0,portScroll=oldPorts?.scrollLeft||0,previousFocus=document.activeElement;
  const focusNode=oldMap&&previousFocus?.closest(".map-device")?.dataset.physicalNode;
  const focusPort=oldPorts&&previousFocus?.dataset.physicalPort;
  const focusSelect=active==="physical-network"&&previousFocus?.id==="physical-select";
  content.innerHTML=(views[active]||overview)();
  if(active==="physical-network"){
    const newMap=content.querySelector(".map-wrap"),newPorts=content.querySelector(".garage-rows");
    if(newMap)newMap.scrollLeft=mapScroll;if(newPorts)newPorts.scrollLeft=portScroll;
    if(focusSelect)$("physical-select")?.focus({preventScroll:true});
    else if(focusNode)[...content.querySelectorAll(".map-device")].find(el=>el.dataset.physicalNode===focusNode)?.focus({preventScroll:true});
    else if(focusPort)[...content.querySelectorAll("[data-physical-port]")].find(el=>el.dataset.physicalPort===focusPort)?.focus({preventScroll:true});
  }
  if(active==="encryption-and-disaster-recovery"&&previousFocus?.id==="recovery-device-select")$("recovery-device-select")?.focus({preventScroll:true});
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
function selectPhysicalNode(id,focusMap=false){
  if(!physicalData().byId.has(id))return;
  selectedNode=id;
  if(active!=="physical-network"){location.hash="physical-network";return;}
  // Update just the selected node/details, preserving map scroll and port selection.
  for(const el of $("content").querySelectorAll(".map-device[data-physical-node]")){
    const match=el.dataset.physicalNode===id;el.classList.toggle("selected",match);el.setAttribute("aria-pressed",String(match));
    if(match&&focusMap)el.focus({preventScroll:true});
  }
  const map=$("content").querySelector(".interactive-map");
  if(map){
    const {edges}=physicalData();
    map.querySelectorAll(".map-edge").forEach((edge,i)=>edge.classList.toggle("selected-edge",edges[i]?.from===id||edges[i]?.to===id));
  }
  if($("physical-select"))$("physical-select").value=id;
  $("physical-details").innerHTML=physicalNodeDetails();
}
$("content").addEventListener("click",event=>{
  const jump=event.target.closest("[data-physical-jump]");
  if(jump){event.preventDefault();$(jump.dataset.physicalJump)?.scrollIntoView({block:"start",behavior:"smooth"});return;}
  const node=event.target.closest("[data-physical-node]");
  if(node){const fromMap=node.classList.contains("map-device");selectPhysicalNode(node.dataset.physicalNode,!fromMap);if(!fromMap&&node.closest("#port-detail"))$("physical-details")?.scrollIntoView({block:"nearest",behavior:"smooth"});return;}
  const port=event.target.closest("[data-physical-port]");
  if(port){selectedPort=Number(port.dataset.physicalPort);const p=garageRows().flat().find(p=>p.number===selectedPort);if(!p)return;
    $("content").querySelectorAll("[data-physical-port]").forEach(el=>{const match=Number(el.dataset.physicalPort)===selectedPort;el.classList.toggle("chosen",match);el.setAttribute("aria-pressed",String(match));});
    $("port-detail").innerHTML=portDetails(p);
  }
});
$("content").addEventListener("keydown",event=>{
  if((event.key==="Enter"||event.key===" ")&&event.target.matches(".map-device[data-physical-node]")){event.preventDefault();selectPhysicalNode(event.target.dataset.physicalNode);}
});
$("content").addEventListener("change",event=>{if(event.target.id==="physical-select")selectPhysicalNode(event.target.value);
  if(event.target.id==="recovery-device-select"&&recoveryRecords().some(r=>r.id===event.target.value)){selectedRecoveryDevice=event.target.value;render();$("recovery-device-select")?.focus({preventScroll:true});}});
function route(){const key=location.hash.slice(1).toLowerCase();active=Object.hasOwn(views,key)?key:"overview";render();}
window.addEventListener("hashchange",route);
window.addEventListener("resize",()=>{if(active==="storage"&&historyData)drawChart(historyData);});
$("refresh").addEventListener("click",refresh);
route();refresh();setInterval(refresh,60000);
