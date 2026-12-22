'use strict';
/* UAE Insurance Portal server. Node 18+, no npm packages.
   - public site at /            - admin at /admin/ (or /<ADMIN_PATH>/), not linked anywhere
   - secrets (Stripe keys, password hash) never reach the browser */
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const ROOT=__dirname;
try{for(const l of fs.readFileSync(path.join(ROOT,'.env'),'utf8').split(/\r?\n/)){const m=/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(l);if(m&&!(m[1] in process.env))process.env[m[1]]=m[2].replace(/^["']|["']$/g,'')}}catch{}
const E=process.env,PORT=+E.PORT||3000,DATA=E.DATA_DIR||path.join(ROOT,'data');
const SAPI=E.STRIPE_API||'https://api.stripe.com',SCON=E.STRIPE_CONNECT||'https://connect.stripe.com';
fs.mkdirSync(DATA,{recursive:true});
const rd=f=>{try{return JSON.parse(fs.readFileSync(path.join(DATA,f),'utf8'))}catch{return null}};
const wr=(f,o)=>{const p=path.join(DATA,f);fs.writeFileSync(p+'.tmp',JSON.stringify(o));fs.renameSync(p+'.tmp',p)};
const rnd=n=>crypto.randomBytes(n).toString('hex');
const hashPw=(pw,salt=rnd(16))=>salt+':'+crypto.scryptSync(pw,salt,64).toString('hex');
const okPw=(pw,h)=>{const[s,x]=h.split(':'),a=Buffer.from(x,'hex'),b=crypto.scryptSync(pw,s,64);return a.length===b.length&&crypto.timingSafeEqual(a,b)};
const same=(a,b)=>{a=Buffer.from(String(a));b=Buffer.from(String(b));return a.length===b.length&&crypto.timingSafeEqual(a,b)};

/* ---------- config: secret admin path, password hash, signing secret ---------- */
const C=rd('config.json')||{};let first=null;
if(!C.secret)C.secret=rnd(32);
C.path=E.ADMIN_PATH||'admin';
if(!/^[A-Za-z0-9_-]{3,64}$/.test(C.path)){console.error('ADMIN_PATH must be 3-64 letters, digits, - or _');process.exit(1)}
C.user=(E.ADMIN_USER||C.user||'admin').trim();
if(E.ADMIN_PASSWORD){if(!C.pw||!okPw(E.ADMIN_PASSWORD,C.pw)){C.pw=hashPw(E.ADMIN_PASSWORD);C.secret=rnd(32)}}
else if(!C.pw){first=rnd(8);C.pw=hashPw(first)}
wr('config.json',C);
let DB=rd('db.json')||{state:{},orders:[],stripe:null};
const persist=()=>wr('db.json',DB);
const PUB=fs.readFileSync(path.join(ROOT,'public','index.html'),'utf8');
const LOGIN=`<!DOCTYPE html><meta charset=utf-8><meta name=robots content="noindex,nofollow"><meta name=viewport content="width=device-width,initial-scale=1"><title>Sign in</title><body style="font:16px system-ui;background:#0b0b0b;color:#fff;display:grid;place-items:center;min-height:100vh;margin:0"><form id=f style="width:min(340px,90vw)"><h2>Admin sign in</h2><input id=u autocomplete=username placeholder=Username style="width:100%;padding:12px;margin-bottom:10px;border-radius:8px;border:1px solid #444;background:#1a1a1a;color:#fff;box-sizing:border-box"><input id=p type=password autocomplete=current-password placeholder=Password style="width:100%;padding:12px;border-radius:8px;border:1px solid #444;background:#1a1a1a;color:#fff;box-sizing:border-box"><button style="width:100%;margin-top:12px;padding:12px;border:0;border-radius:8px;background:#e0a526;font-weight:700">Sign in</button><p id=e style="color:#ff8a80"></p></form><script>f.onsubmit=async e=>{e.preventDefault();const r=await fetch(location.pathname+'api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({user:u.value,password:p.value})});if(r.ok)location.reload();else e.textContent=(await r.json().catch(()=>({}))).error||'Error'}</script>`.replace('e.textContent','document.getElementById("e").textContent');

/* ---------- pricing (mirror of the site engine, so totals cannot be tampered with) ---------- */
const DEFPR={cut:2015,maxY:2026,vat:0,addon:{min:400,max:600},personal:{tpl:{old:580,min:630,max:630,sal:1},comp:{old:1320,min:1320,max:2500},prem:{old:2500,min:2500,max:4000}},company:{tpl:{old:750,min:750,max:1150},comp:{old:1550,min:1550,max:2400},prem:{old:3000,min:3000,max:5000}}};
const DEFPK={tpl:{n:'TPL Insurance',on:1},comp:{n:'Comprehensive',on:1},prem:{n:'Premium',on:1}};
const cfgPr=()=>({pr:DB.state.pr||DEFPR,pk:DB.state.pk||DEFPK});
function price({pr},c,k,y,body,rep){const sc=(a,b)=>Math.round(a+(b-a)*Math.min(1,Math.max(0,(y-pr.cut)/Math.max(1,pr.maxY-pr.cut))));
 const r=pr[c][k],old=y<pr.cut,base=old&&(!r.sal||body==='Saloon')?r.old:sc(r.min,r.max);
 const add=rep&&k!=='tpl'?(old?pr.addon.min:sc(pr.addon.min,pr.addon.max)):0,vat=Math.round((base+add)*(pr.vat||0)/100);
 return{base,rep:add,vat,total:base+add+vat}}

/* ---------- helpers ---------- */
const clip=(v,n=300)=>String(v??'').slice(0,n);
const clean=o=>{const r={};if(o&&typeof o==='object')for(const k of Object.keys(o).slice(0,40))r[clip(k,40)]=clip(o[k]);return r};
const FILE=/^data:(image\/(jpeg|png|webp)|application\/pdf);base64,[A-Za-z0-9+/=]+$/;
function mkOrder(b){const{pk}=cfgPr();const kind=clip(b&&b.kind,60);if(!kind)return null;
 const o={id:'GS'+Date.now().toString().slice(-7)+rnd(2).toUpperCase(),ts:new Date().toISOString(),kind,cust:clean(b.cust)};
 if(!o.cust.name)return null;
 if(kind==='Car'){const v=clean(b.veh),k=b.pkgKey,y=+v.year;
  if(!['Personal','Company'].includes(o.cust.type)||!pk[k]||!pk[k].on||!(y>1980&&y<2100))return null;
  const p=price(cfgPr(),o.cust.type.toLowerCase(),k,y,v.body,!!b.rep);
  Object.assign(o,{veh:v,pkg:clip(pk[k].n,80),rep:!!p.rep,vat:p.vat,total:p.total,files:{}});
  for(const f of Object.keys(b.files||{}).slice(0,6)){const x=b.files[f];if(x&&typeof x.data==='string'&&x.data.length<900000&&(x.data===''||FILE.test(x.data)))o.files[clip(f,20)]={name:clip(x.name,100),type:clip(x.type,40),data:x.data}}
  o.pay=((DB.state.pay||{}).mode||'demo')==='demo'?'Paid (demo)':'Pending payment'}
 else o.pay='Enquiry';
 return o}
const pubState=()=>{const s={...DB.state},p=s.pay||{};for(const k of['orders','ph','stripe','env','stripeReady'])delete s[k];s.pay={mode:p.mode||'demo',link:p.link||''};return s};
const secure=req=>E.COOKIE_SECURE==='1'||req.headers['x-forwarded-proto']==='https';
const ip=req=>((E.TRUST_PROXY==='1'||!!E.RENDER)&&(req.headers['x-forwarded-for']||'').split(',')[0].trim())||req.socket.remoteAddress;
const sign=v=>crypto.createHmac('sha256',C.secret).update(v).digest('hex');
const cookie=req=>{const x=Date.now()+8*3600e3;return`gs_admin=${x}.${sign('s'+x)}; HttpOnly; SameSite=Lax; Path=/${C.path}; Max-Age=28800${secure(req)?'; Secure':''}`};
const authed=req=>{const m=/(?:^|;\s*)gs_admin=(\d+)\.([0-9a-f]+)/.exec(req.headers.cookie||'');return!!m&&+m[1]>Date.now()&&same(m[2],sign('s'+m[1]))};
const fails=new Map(),hits=new Map(),gf=[];
const limited=(k,n,ms)=>{const t=Date.now(),a=(hits.get(k)||[]).filter(x=>t-x<ms);a.push(t);hits.set(k,a);return a.length>n};
const body=(req,max)=>new Promise((ok,no)=>{let n=0;const a=[];req.on('data',c=>{n+=c.length;if(n>max){no(new Error('big'));req.destroy()}else a.push(c)});req.on('end',()=>ok(Buffer.concat(a)));req.on('error',no)});
const json=async(req,max=1e6)=>{try{return JSON.parse((await body(req,max)).toString()||'{}')}catch(e){if(e.message==='big')throw e;return null}};
const send=(res,code,o,h={})=>{const s=typeof o==='string';res.writeHead(code,{'Content-Type':s?'text/html; charset=utf-8':'application/json','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'SAMEORIGIN',...h});res.end(s?o:JSON.stringify(o))};
const redir=(res,l,h={})=>{res.writeHead(302,{Location:l,...h});res.end()};
const form=(o,p='',a=[])=>{for(const k in o){const v=o[k],kk=p?`${p}[${k}]`:k;if(v&&typeof v==='object')form(v,kk,a);else if(v!==undefined&&v!=='')a.push(encodeURIComponent(kk)+'='+encodeURIComponent(v))}return a};
async function stripe(p,params,hdr={},base=SAPI){const r=await fetch(base+p,{method:'POST',headers:{Authorization:'Bearer '+E.STRIPE_SECRET_KEY,'Content-Type':'application/x-www-form-urlencoded',...hdr},body:form(params).join('&')});
 const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error('stripe '+r.status+' '+((j.error&&(j.error.message||j.error))||''));return j}
const baseUrl=req=>E.PUBLIC_URL||('http://'+req.headers.host);

/* ---------- admin routes (only under the secret path) ---------- */
async function admin(req,res,sub){
 const NS={'Cache-Control':'no-store','X-Robots-Tag':'noindex'},m=req.method,rt=m+' '+sub;
 if(E.ADMIN_IPS&&!E.ADMIN_IPS.split(',').map(x=>x.trim()).includes(ip(req)))return send(res,404,'Not found');
 const sf=req.headers['sec-fetch-site'];
 if(m!=='GET'&&((sf&&!['same-origin','none'].includes(sf))||!/application\/json/.test(req.headers['content-type']||'')))return send(res,403,{error:'forbidden'},NS);
 if(rt==='POST api/login'){const k=ip(req),f=fails.get(k)||{n:0,t:Date.now()};if(Date.now()-f.t>9e5){f.n=0;f.t=Date.now()}
  while(gf.length&&Date.now()-gf[0]>9e5)gf.shift();if(f.n>=5||gf.length>=40)return send(res,429,{error:'Too many attempts. Try again in 15 minutes.'},NS);
  const b=await json(req,1e4);
  const pwOk=!!b&&typeof b.password==='string'&&okPw(b.password,C.pw),usOk=!!b&&typeof b.user==='string'&&same(b.user.trim(),C.user);
  if(!(pwOk&&usOk)){f.n++;fails.set(k,f);gf.push(Date.now());await new Promise(r=>setTimeout(r,800));return send(res,401,{error:'Wrong username or password'},NS)}
  fails.delete(k);return send(res,200,{ok:true},{...NS,'Set-Cookie':cookie(req)})}
 if(!authed(req)){if(m==='GET'&&sub==='')return send(res,200,LOGIN,NS);return m==='GET'&&!sub.startsWith('api/')?send(res,404,'Not found'):send(res,401,{error:'login'},NS)}
 if(rt==='GET ')return send(res,200,fs.readFileSync(path.join(ROOT,'private','admin.html'),'utf8'),NS);
 if(rt==='POST api/logout')return send(res,200,{ok:true},{...NS,'Set-Cookie':`gs_admin=; HttpOnly; Path=/${C.path}; Max-Age=0`});
 if(rt==='GET api/state')return send(res,200,{state:DB.state,orders:DB.orders,stripe:DB.stripe,env:{stripe:!!(E.STRIPE_CLIENT_ID&&E.STRIPE_SECRET_KEY)}},NS);
 if(rt==='PUT api/state'){const b=await json(req,12e6);if(!b||typeof b!=='object'||Array.isArray(b))return send(res,400,{error:'bad'},NS);
  for(const k of['orders','ph','stripe','env','stripeReady'])delete b[k];DB.state=b;persist();return send(res,200,{ok:true},NS)}
 let mm=/^api\/orders\/([A-Za-z0-9]+)$/.exec(sub);
 if(mm&&m==='PATCH'){const b=await json(req,1e4),o=DB.orders.find(x=>x.id===mm[1]);if(!o||!b||typeof b.pay!=='string')return send(res,404,{error:'no'},NS);o.pay=clip(b.pay,40);persist();return send(res,200,{ok:true},NS)}
 if(mm&&m==='DELETE'){DB.orders=DB.orders.filter(x=>x.id!==mm[1]);persist();return send(res,200,{ok:true},NS)}
 if(rt==='GET api/backup')return send(res,200,{state:DB.state,orders:DB.orders},{...NS,'Content-Disposition':'attachment; filename=portal-backup.json'});
 if(rt==='POST api/password'){const b=await json(req,1e4);if(!b||typeof b.current!=='string'||!okPw(b.current,C.pw))return send(res,403,{error:'Wrong password'},NS);
  if(typeof b.next!=='string'||b.next.length<10)return send(res,400,{error:'Too short'},NS);
  C.pw=hashPw(b.next);C.secret=rnd(32);wr('config.json',C);return send(res,200,{ok:true},{...NS,'Set-Cookie':cookie(req)})}
 if(rt==='GET api/stripe/connect'){if(!E.STRIPE_CLIENT_ID||!E.STRIPE_SECRET_KEY)return send(res,400,{error:'Stripe platform keys missing on the server'},NS);
  const st=rnd(16);return redir(res,`${SCON}/oauth/authorize?`+new URLSearchParams({response_type:'code',client_id:E.STRIPE_CLIENT_ID,scope:'read_write',state:st+'.'+sign('o'+st),redirect_uri:`${baseUrl(req)}/${C.path}/api/stripe/callback`}),NS)}
 if(sub.startsWith('api/stripe/callback')){const q=new URL(req.url,'http://x').searchParams,[st,sg]=(q.get('state')||'').split('.');
  try{if(!st||!sg||!same(sg,sign('o'+st))||!q.get('code'))throw new Error('state');
   const t=await stripe('/oauth/token',{grant_type:'authorization_code',code:q.get('code')},{},SCON);DB.stripe={acct:t.stripe_user_id,live:!!t.livemode};persist();return redir(res,`/${C.path}/?stripe=connected`,NS)}
  catch(e){console.error('stripe connect:',e.message);return redir(res,`/${C.path}/?stripe=error`,NS)}}
 if(rt==='POST api/stripe/disconnect'){const a=DB.stripe;DB.stripe=null;persist();
  if(a&&E.STRIPE_CLIENT_ID)stripe('/oauth/deauthorize',{client_id:E.STRIPE_CLIENT_ID,stripe_user_id:a.acct},{},SCON).catch(e=>console.error('deauthorize:',e.message));return send(res,200,{ok:true},NS)}
 return send(res,404,'Not found')}

/* ---------- server ---------- */
http.createServer(async(req,res)=>{try{
 const p=new URL(req.url,'http://x').pathname,m=req.method,rt=m+' '+p;
 if(m==='GET'&&(p==='/'||p==='/index.html'))return send(res,200,PUB);
 if(rt==='GET /api/state')return send(res,200,{state:pubState(),stripeReady:!!DB.stripe&&(DB.state.pay||{}).mode==='stripe'});
 if(rt==='POST /api/orders'){if(limited('o'+ip(req),+E.ORDER_RATE||20,6e4)||DB.orders.length>20000)return send(res,429,{error:'busy'});
  const o=mkOrder(await json(req,12e6));if(!o)return send(res,400,{error:'invalid order'});DB.orders.unshift(o);persist();return send(res,200,{id:o.id})}
 if(rt==='POST /api/checkout'){if(limited('c'+ip(req),20,6e4))return send(res,429,{error:'busy'});
  const b=await json(req,1e4),o=b&&DB.orders.find(x=>x.id===b.id);
  if(!o||o.kind!=='Car'||o.pay!=='Pending payment'||(DB.state.pay||{}).mode!=='stripe'||!DB.stripe)return send(res,400,{error:'not available'});
  try{const u=baseUrl(req),s=await stripe('/v1/checkout/sessions',{mode:'payment',success_url:u+'/?paid='+o.id,cancel_url:u+'/?cancel=1',client_reference_id:o.id,customer_email:o.cust.email,line_items:{0:{quantity:1,price_data:{currency:'aed',unit_amount:Math.round(o.total*100),product_data:{name:o.pkg+' car insurance'}}}}},{'Stripe-Account':DB.stripe.acct});
   o.session=s.id;persist();return send(res,200,{url:s.url})}catch(e){console.error('checkout:',e.message);return send(res,502,{error:'payment unavailable'})}}
 if(rt==='POST /api/stripe/webhook'){const raw=await body(req,1e6),sig=req.headers['stripe-signature']||'',t=(/t=(\d+)/.exec(sig)||[])[1],v=[...sig.matchAll(/v1=([0-9a-f]+)/g)].map(x=>x[1]);
  const exp=crypto.createHmac('sha256',E.STRIPE_WEBHOOK_SECRET||'').update(t+'.'+raw).digest('hex');
  if(!E.STRIPE_WEBHOOK_SECRET||!t||Math.abs(Date.now()/1e3-t)>300||!v.some(x=>same(x,exp)))return send(res,400,{error:'bad signature'});
  const ev=JSON.parse(raw);if(ev.type==='checkout.session.completed'){const so=ev.data.object,o=DB.orders.find(x=>x.id===so.client_reference_id);if(o&&so.payment_status==='paid'){o.pay='Paid (Stripe)';persist()}}
  return send(res,200,{ok:true})}
 if(p===`/${C.path}`&&m==='GET')return redir(res,`/${C.path}/`);
 if(p.startsWith(`/${C.path}/`))return await admin(req,res,p.slice(C.path.length+2));
 send(res,404,'Not found')
}catch(e){console.error(e.message);try{send(res,e.message==='big'?413:500,{error:'error'})}catch{}}}).listen(PORT,()=>{
 console.log(`Public site : ${E.PUBLIC_URL||'http://localhost:'+PORT}/`);console.log(`Admin sign-in: ${E.PUBLIC_URL||'http://localhost:'+PORT}/${C.path}/   (username: ${C.user})`);
 if(first)console.log(`Admin password (shown once, save it now): ${first}`)});
