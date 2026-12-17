
import http from 'node:http';
import {createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {mkdir, readFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {D1} from './d1.mjs';
import {handleIdentityApi, IDENTITY_ISSUER} from './polaris-identity-api.mjs';
import {handleIdentitySite} from './polaris-identity-ui.mjs';
import {accountPasskey} from './account-passkey.mjs';

const origin = new URL(IDENTITY_ISSUER);
const local = origin.hostname === 'localhost' || origin.hostname === '127.0.0.1' || origin.hostname === '[::1]';
if (origin.protocol !== 'https:' && !(local && origin.protocol === 'http:')) throw new Error('PUBLIC_ORIGIN must be HTTPS except on loopback.');
const dbPath=process.env.AUTH_DB || resolve('data','auth.sqlite');
await mkdir(dirname(dbPath),{recursive:true,mode:0o700});
await mkdir(dirname(resolve(process.env.OIDC_JWK_FILE || 'data/oidc-jwk.json')),{recursive:true,mode:0o700});
const db = new D1(dbPath);
const AUTH_SECRET = process.env.AUTH_SECRET;
if (!AUTH_SECRET || !/^[a-f0-9]{64}$/i.test(AUTH_SECRET)) throw new Error('AUTH_SECRET must be 32 random bytes encoded as hex.');
const mailOn = Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
const env={AUTH_SECRET,RESEND_API_KEY:mailOn?process.env.RESEND_API_KEY:undefined,EMAIL_FROM:mailOn?process.env.EMAIL_FROM:undefined};
const scryptAsync=promisify(scrypt);
const tok=()=>randomBytes(32).toString('base64url');
const hash=x=>createHash('sha256').update(x).digest('hex');
const now=()=>Math.floor(Date.now()/1000);
const sessionCookie='__Host-polaris_session';
const one=(_e,s,...p)=>db.prepare(s).bind(...p).first();
const many=async(_e,s,...p)=>(await db.prepare(s).bind(...p).all()).results;
const run=(_e,s,...p)=>db.prepare(s).bind(...p).run();
const json=(value,status=200,headers={})=>Response.json(value,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});
class Fault extends Error { constructor(status,message){super(message);this.status=status;} }
const fail=(status,message)=>{throw new Fault(status,message)};
db.db.exec(`
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, username TEXT NOT NULL, username_lower TEXT NOT NULL UNIQUE, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, email_verified_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS web_sessions(token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, csrf_token TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS web_session_exp ON web_sessions(expires_at);
CREATE TABLE IF NOT EXISTS polaris_web_passkeys(credential_id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,public_key TEXT NOT NULL,counter INTEGER NOT NULL,transports TEXT NOT NULL,created_at INTEGER NOT NULL);
`);
const sameOrigin=req=>{if(req.headers.get('origin')!==origin.origin)fail(403,'Invalid request origin.');};
const body=async req=>{
 if(req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')fail(415,'JSON required.');
 try { const v=await req.json(); if(v===null||typeof v!=='object'||Array.isArray(v))throw Error(); return v; } catch {fail(400,'Invalid JSON.');}
};
async function passwordDigest(password,salt){
 const pepper=createHmac('sha256',Buffer.from(AUTH_SECRET,'hex')).update('polaris-open-password-v1\0').update(password).digest();
 return scryptAsync(pepper,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
}
const dummySalt=Buffer.alloc(16);
const recheck=async(_e,u,password)=>{
 if(typeof password!=='string'||password.length<1||password.length>256) return false;
 const m=/^scrypt-v1:([0-9a-f]{32}):([0-9a-f]{64})$/.exec(u?.password_hash??'');
 const out=await passwordDigest(password,m?Buffer.from(m[1],'hex'):dummySalt);
 return Boolean(m && timingSafeEqual(out,Buffer.from(m[2],'hex')));
};
export async function provision(username,email,password){
 if(!/^[a-z0-9][a-z0-9_.-]{2,47}$/i.test(username)||!/^[^\s@]{1,64}@[^\s@.]+\.[^\s@]{2,}$/.test(email)||email.length>254)throw Error('Invalid username or email.');
 if(password.length<14||password.length>256)throw Error('Use a password of 14 to 256 characters.');
 const salt=randomBytes(16), digest=await passwordDigest(password,salt);
 const t=now(), id=randomUUID();
 await run(env,'INSERT INTO users VALUES(?,?,?,?,?,?,?)',id,username,username.toLowerCase(),email.toLowerCase(), 'scrypt-v1:'+salt.toString('hex')+':'+digest.toString('hex'),t,t);
 return id;
}
const findUser=(e,id)=>one(e,'SELECT * FROM users WHERE id=?',id);
const findUserByIdentifier=(e,id)=>id.includes('@')?one(e,'SELECT * FROM users WHERE email=?',id):one(e,'SELECT * FROM users WHERE username_lower=?',id);
const preLogin=(_e,u)=>{if(!u.email_verified_at)fail(403,'Email verification required.');};
async function issue(e,u,remember){
 const token=tok(),csrf=tok(), ttl=remember ? 7*86400 : 12*3600;
 await run(e,'DELETE FROM web_sessions WHERE expires_at<=?',now());
 await run(e,'INSERT INTO web_sessions VALUES(?,?,?,?)',hash(token),u.id,csrf,now()+ttl);
 return json({ok:true,authenticated:true,csrf,user:{id:u.id,username:u.username,email:u.email}},200,{'Set-Cookie':sessionCookie+'='+token+'; Path=/; Secure; HttpOnly; SameSite=Lax'+(remember?'; Max-Age='+ttl:'')});
}
async function webUser(req,e,csrf=false) {
 const c=req.headers.get('cookie')||'';
 const raw=c.split(';').map(x=>x.trim()).find(x=>x.startsWith(sessionCookie+'='))?.slice(sessionCookie.length+1);
 if(!raw||!/^[\w-]{43}$/.test(raw))fail(401,'Sign in first.');
 const u=await one(e,'SELECT users.*, web_sessions.token_hash AS session_hash, web_sessions.csrf_token FROM web_sessions JOIN users ON users.id=web_sessions.user_id WHERE token_hash=? AND expires_at>?',hash(raw),now());
 if(!u)fail(401,'Session expired.');
 if(csrf){
  sameOrigin(req);
  const got=req.headers.get('x-csrf-token')||'';
  if(got.length!==u.csrf_token.length||!timingSafeEqual(Buffer.from(got),Buffer.from(u.csrf_token)))fail(403,'Invalid CSRF token.');
 }
 return u;
}
const limits=new Map();
function rate(_e,req,bucket,max,window,subject=''){
 const nowMs=Date.now();
 if(limits.size>10000)for(const [k,v] of limits)if(v.end<=nowMs)limits.delete(k);
 if(limits.size>20000)fail(429,'Try again shortly.');
 const key=bucket+'|'+(subject||req.headers.get('CF-Connecting-IP')||'local');
 let slot=limits.get(key);
 if(!slot||slot.end<=nowMs){slot={hits:0,end:nowMs+window*1000};limits.set(key,slot);}
 if(++slot.hits>max)fail(429,'Too many requests.');
}
const dep={body, fail, json, one, many, run, rate, webUser, sameOrigin, recheck, findUser, findUserByIdentifier, issue, preLogin};
const noStandalone=/^(?:\/api\/web\/(?:register|verify|vault-sso)|\/api\/id\/(?:subscribe(?:\/|$)|dev\/sub-links(?:\/|$)|session-from-token)|\/subscribe\/)/;
export async function handle(req){
 try {
  const p=new URL(req.url).pathname;
  if(noStandalone.test(p))fail(404,'This deployment uses operator-managed accounts and excludes private integrations.');
  if(!mailOn&&/^\/api\/id\/login\/(?:email-otp\/|magic)/.test(p))fail(503,'Email login is disabled until Resend is configured.');
  if(p==='/_polaris-webauthn.js' && ['GET','HEAD'].includes(req.method)){
   const bundle=await readFile(new URL('./node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js',import.meta.url));
   return new Response(req.method==='HEAD'?null:bundle,{headers:{'Content-Type':'application/javascript; charset=utf-8','X-Content-Type-Options':'nosniff'}});
  }
  if(p.startsWith('/api/web/passkey/')){
   sameOrigin(req);
   return await accountPasskey(req,env,p,dep);
  }
  if(p.startsWith('/api/id/')||p.startsWith('/oauth/')||p.startsWith('/.well-known/')){
   const response=await handleIdentityApi(req,env,p,dep);
   if(response)return response;
  }
  return await handleIdentitySite(req) || json({error:'not_found'},404);
 } catch (err){
  if(err instanceof Fault)return json({ok:false,error:err.message,message:err.message},err.status);
  console.error('Auth request failure:',err?.code||err?.name||'unexpected');
  return json({ok:false,error:'Internal server error'},500);
 }
}
export function start(port, host='127.0.0.1'){
 const srv=http.createServer(async (req,res)=>{
  try {
   const path=req.url;
   if(!path?.startsWith('/')||path.startsWith('//')||path.includes(String.fromCharCode(92))){res.writeHead(400).end();return;}
   const chunks=[];let size=0;
   for await(const chunk of req){size+=chunk.length;if(size>384*1024){res.writeHead(413).end();return;}chunks.push(chunk);}
   const headers=new Headers();
   for(const [k,v] of Object.entries(req.headers)){if(v!=null)headers.set(k,Array.isArray(v)?v.join(', '):v);}
   for(const k of ['CF-Connecting-IP','CF-IPCountry','X-Country-Code','Forwarded','X-Forwarded-For'])headers.delete(k);
   headers.set('CF-Connecting-IP',req.socket.remoteAddress||'loopback');
   const request=new Request(origin.origin+path,{headers,method:req.method,body:['GET','HEAD'].includes(req.method)?undefined:Buffer.concat(chunks)});
   const r=await handle(request);res.writeHead(r.status,Object.fromEntries(r.headers.entries()));res.end(Buffer.from(await r.arrayBuffer()));
  } catch {if(!res.headersSent)res.writeHead(400);res.end();}
 });
 srv.requestTimeout=20_000;
 srv.headersTimeout=10_000;
 return srv.listen(port,host);
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 if(process.argv[2]==='provision'){
  if(process.stdin.isTTY)throw Error('Pass the new password over stdin using a trusted local password manager; never use a command-line argument.');
  let input=''; for await(const chunk of process.stdin){input+=chunk;if(input.length>258)throw Error('Password too long.');}
  const id=await provision(process.argv[3]||'',process.argv[4]||'',input.replace(/\r?\n$/,''));
  console.log('Provisioned user '+id);
 } else {
  const port=Number(process.env.PORT||8787);
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid PORT');
  start(port).on('listening',()=>console.log('Polaris Auth listening on 127.0.0.1:'+port));
 }
}

