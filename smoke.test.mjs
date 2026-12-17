
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,createHmac,createPublicKey,verify,randomBytes} from 'node:crypto';
import {once} from 'node:events';
const tmp=await mkdtemp(join(tmpdir(),'polaris-auth-smoke-'));
const secret=Buffer.alloc(32,3).toString('hex');
Object.assign(process.env,{AUTH_DB:join(tmp,'test.sqlite'),OIDC_JWK_FILE:join(tmp,'jwk.json'),AUTH_SECRET:secret,PUBLIC_ORIGIN:'http://localhost:8787',RESEND_API_KEY:'',EMAIL_FROM:''});
const {provision,start}=await import('./app.mjs');
const origin=process.env.PUBLIC_ORIGIN;
const password='For automated test only ! 066';
function totp(secret){
 let acc=0,bits=0;const bytes=[];for(const ch of secret){acc=(acc<<5)|'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(ch);bits+=5;if(bits>=8){bits-=8;bytes.push((acc>>bits)&255);}}
 const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
 const d=createHmac('sha1',Buffer.from(bytes)).update(counter).digest(), off=d.at(-1)&15;return String((d.readUInt32BE(off)&0x7fffffff)%1000000).padStart(6,'0');
}
test('HTTP login, CSRF, Passkey challenge, TOTP enrollment and protected routes, OAuth/OIDC PKCE and signing',async(t)=>{
 await provision('testuser','testuser@example.test',password);
 const app=start(0);t.after(()=>new Promise(r=>app.close(r)));await once(app,'listening');
 const base='http://127.0.0.1:'+app.address().port;
 const get=async(p,headers={})=>fetch(base+p,{headers,redirect:'manual'});
 const post=async(p,body,headers={})=>fetch(base+p,{method:'POST',headers:{origin,'content-type':'application/json',...headers},body:JSON.stringify(body),redirect:'manual'});
 const must=async(r,status)=>{const v=await r.text();assert.equal(r.status,status,v.slice(0,260));return JSON.parse(v);};
 assert.equal((await get('/signin')).status,200);
 assert.equal((await get('/oauth/authorize')).status,200);
 assert.equal((await get('/identity-assets/identity.js')).status,200);
 assert.equal((await get('/_polaris-webauthn.js')).status,200);
 assert.equal((await must(await get('/.well-known/openid-configuration'),200)).issuer,origin);
 const keys=(await must(await get('/.well-known/jwks.json'),200)).keys; assert.equal(keys[0].kty,'EC');assert.equal(keys[0].d,undefined);
 const loggedOut=await must(await get('/api/id/me'),200);assert.equal(loggedOut.authenticated,false);
 await must(await post('/api/id/login/password',{identifier:'testuser',password},{origin:'https://example.invalid'}),403);
 const lp=await post('/api/id/login/password',{identifier:'testuser',password});
 const cookie=lp.headers.get('set-cookie').split(';')[0], v=await must(lp,200);assert.ok(v.authenticated);
 const auth={cookie,'x-csrf-token':v.csrf};
 await must(await post('/api/id/2fa/setup',{}, {cookie}),403);
 assert.equal((await must(await get('/api/id/me',{cookie}),200)).user.username,'testuser');
 assert.ok((await must(await post('/api/web/passkey/authenticate',{}),200)).options.challenge);
 const reg=await must(await post('/api/web/passkey/register',{password},auth),200);
 assert.equal(reg.options.rp.id,'localhost');
 const otp=await must(await post('/api/id/2fa/setup',{},auth),200);
 await must(await post('/api/id/2fa/enable',{code:totp(otp.secret)},auth),200);
 const multi=await must(await post('/api/id/login/password',{identifier:'testuser',password}),200);
 assert.equal(multi.requires_2fa,true);
 await must(await post('/api/id/login/2fa/verify',{challenge_id:multi.challenge_id,code:totp(otp.secret),method:'totp'}),200);
 const client=(await must(await post('/api/id/dev/apps',{name:'Test app',redirect_uris:['http://localhost:8899/callback'],app_type:'spa',bot_protection:'off',scopes:['openid','profile','email']},auth),201)).app;
 const state='synthetic-state',nonce='synthetic-nonce',redirect_uri='http://localhost:8899/callback';
 const verifier=randomBytes(32).toString('base64url');
 const approved=await must(await post('/api/id/oauth/approve',{client_id:client.client_id,redirect_uri,state,nonce,scope:'openid profile email',code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'},auth),200);
 const redirect=new URL(approved.redirect_to);assert.equal(redirect.searchParams.get('state'),state);
 const tokenReq={grant_type:'authorization_code',client_id:client.client_id,code:redirect.searchParams.get('code'),redirect_uri,code_verifier:verifier};
 const token=await must(await post('/oauth/token',tokenReq),200);
 assert.equal(token.token_type.toLowerCase(),'bearer');
 const [h,p,s]=token.id_token.split('.');
 assert.equal(verify('sha256',Buffer.from(h+'.'+p),{key:createPublicKey({key:keys[0],format:'jwk'}),dsaEncoding:'ieee-p1363'},Buffer.from(s,'base64url')),true);
 const claims=JSON.parse(Buffer.from(p,'base64url'));
 assert.equal(claims.iss,origin); assert.equal(claims.aud,client.client_id);assert.equal(claims.nonce,nonce);
 assert.equal((await must(await get('/oauth/userinfo',{authorization:'Bearer '+token.access_token}),200)).preferred_username,'testuser');
 await must(await post('/oauth/token',tokenReq),400);
 await must(await post('/api/id/logout',{},auth),200);
 assert.equal((await must(await get('/api/id/me',{cookie}),200)).authenticated,false);
 await must(await post('/api/id/login/email-otp/send',{email:'testuser@example.test'}),503);
 await must(await post('/api/id/session-from-token',{}),404);
});

