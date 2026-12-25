async function fetchRetry(url,opt={},tries=3){let e;for(let i=0;i<tries;i++){try{const c=new AbortController();const t=setTimeout(()=>c.abort(),8000);const r=await fetch(url,{...opt,signal:c.signal});clearTimeout(t);if(r.ok||i===tries-1)return r;e=new Error("HTTP "+r.status);}catch(err){e=err;}await new Promise(r=>setTimeout(r,1000*(i+1)));}throw e;}
function detectZones(candles) {
  const points = [];
  for (let i = 2; i < candles.length - 1; i++) {
    const c = candles[i];
    const body = Math.abs(c.close - c.open) || 0.01;
    const upperWick = c.high - Math.max(c.open, c.close);
    const lowerWick = Math.min(c.open, c.close) - c.low;
    if (upperWick > body * 1.2) points.push({ price: c.high, type: 'resistance' });
    if (lowerWick > body * 1.2) points.push({ price: c.low, type: 'support' });
  }
  const tol = 3, zones = [];
  for (const p of points) {
    let z = zones.find(z => Math.abs(z.price - p.price) <= tol && z.type === p.type);
    if (z) { z.touches++; z.price = (z.price + p.price) / 2; }
    else zones.push({ price: p.price, type: p.type, touches: 1 });
  }
  return zones.filter(z => z.touches >= 3);
}
function zoneBreakSignal(candles, ema) {
  const zones = detectZones(candles.slice(0, -1));
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const body = Math.abs(last.close - last.open);
  const avgBody = candles.slice(-20).reduce((s,c) => s + Math.abs(c.close - c.open), 0) / 20;
  const strongBody = body > avgBody * 1.2;
  const upperWick = last.high - Math.max(last.open, last.close);
  const lowerWick = Math.min(last.open, last.close) - last.low;
  const cleanBuyClose = upperWick < body * 0.3;
  const cleanSellClose = lowerWick < body * 0.3;
  const bullishEngulf = last.close > prev.open && last.open <= prev.close;
  const bearishEngulf = last.close < prev.open && last.open >= prev.close;
  for (const z of zones) {
    if (z.type === 'resistance' && prev.close <= z.price && last.close > z.price && strongBody && cleanBuyClose && last.close > ema && (bullishEngulf || last.close > prev.high))
      return { signal: 'BUY', reason: `Broke resistance ${z.price.toFixed(2)} (${z.touches} rejections), strong clean close` };
    if (z.type === 'support' && prev.close >= z.price && last.close < z.price && strongBody && cleanSellClose && last.close < ema && (bearishEngulf || last.close < prev.low))
      return { signal: 'SELL', reason: `Broke support ${z.price.toFixed(2)} (${z.touches} rejections), strong clean close` };
  }
  return null;
} async function sendTelegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  return fetchRetry(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text })
  });
}
let lastSignalSent = "";
async function loadSignal(){try{const r=await fetch(process.env.KV_REST_API_URL+"/get/lastSignalSent",{headers:{Authorization:"Bearer "+process.env.KV_REST_API_TOKEN}});const d=await r.json();return d.result||lastSignalSent;}catch(e){return lastSignalSent;}}
async function saveSignal(v){lastSignalSent=v;try{await fetch(process.env.KV_REST_API_URL+"/set/lastSignalSent/"+encodeURIComponent(v),{headers:{Authorization:"Bearer "+process.env.KV_REST_API_TOKEN}});}catch(e){}}
export default async function handler(req, res) {
  
const key = process.env.TWELVEDATA_API_KEY;lastSignalSent = await loadSignal();

  const url = `https://api.twelvedata.com/time_series?symbol=XAU/USD&interval=30min&outputsize=2000&apikey=${key}`;
  let data;try{data=await(await fetchRetry(url)).json();}catch(e){await sendTelegram("⚠️ QUARTZ DATA FAILED after 3 retries: "+e.message+" No signal, do not trade blind.");return res.status(200).json({sent:true});}
  if(!data.values||data.values.length<60){await sendTelegram("⚠️ QUARTZ NO DATA: "+(data.message||"No data")+" No signal this candle.");return res.status(200).json({sent:true});}
  const all = data.values.reverse().map(v => ({
    time: v.datetime, open: +v.open, high: +v.high, low: +v.low, close: +v.close
  }));
  const periodStart = Math.floor(new Date().getUTCMinutes() / 30) * 30;
const lastMinute = +all[all.length - 1].time.slice(14, 16);
const candles = lastMinute === periodStart ? all.slice(0, -1) : all;
  const closes = candles.map(c => c.close);
  const last = candles[candles.length - 1];
  let live={};try{live=await(await fetchRetry(`https://api.twelvedata.com/price?symbol=XAU/USD&apikey=${key}`)).json();}catch(e){}
const price = last.close;
const livePrice = +live.price || price;
  let ema = closes.slice(0, 50).reduce((a, b) => a + b, 0) / 50;
  const k = 2 / 51;
  for (let i = 50; i < closes.length; i++) ema = closes[i] * k + ema * (1 - k);

  let gain = 0, loss = 0;
  for (let i = 1; i <= 14; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d; else loss -= d;
  }
  gain /= 14; loss /= 14;
  for (let i = 15; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * 13 + Math.max(d, 0)) / 14;
    loss = (loss * 13 + Math.max(-d, 0)) / 14;
  }
  const rsi = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);

  let atr = 0;
  for (let i = candles.length - 14; i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1];
    atr += Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
  }
  atr /= 14;

  const recent = candles.slice(-48);
  let resistance = Math.max(...recent.map(c => c.high));
  let support = Math.min(...recent.map(c => c.low));
  const highs = [], lows = [];
  for (let i = 2; i < recent.length - 2; i++) {
    const c = recent[i];
    if (c.high > recent[i-1].high && c.high > recent[i-2].high && c.high > recent[i+1].high && c.high > recent[i+2].high) highs.push(c.high);
    if (c.low < recent[i-1].low && c.low < recent[i-2].low && c.low < recent[i+1].low && c.low < recent[i+2].low) lows.push(c.low);
  }
  const above = highs.filter(h => h > price + atr * 0.02);
  const below = lows.filter(l => l < price - atr * 0.02);
  if (above.length) resistance = Math.min(...above);
  if (below.length) support = Math.max(...below);
  let triggerHigh = resistance;
let triggerLow = support;
const majorHigh = Math.max(...recent.map(c => c.high));
const majorLow = Math.min(...recent.map(c => c.low));
const levelSignal = price>triggerHigh ? 'BUY BREAKOUT' : price<triggerLow ? 'SELL BREAKOUT' : 'WAIT BETWEEN LEVELS';

  const bull = last.close > last.open;
  const bear = last.close < last.open;
  let signal = "NO SETUP", plan = null;

  if (price > ema && rsi >= 50 && rsi <= 65) signal = bull ? "BUY SETUP" : "WAIT";
  if (price < ema && rsi <= 50 && rsi >= 35) signal = bear ? "SELL SETUP" : "WAIT";
const zb = zoneBreakSignal(candles, ema);
console.log('Zone check:', zb);
if (zb) signal = zb.signal + " SETUP"; // BUY SETUP / SELL SETUP
  if (signal === "BUY SETUP" || signal === "SELL SETUP") {
    const buy = signal.startsWith("BUY");
    const risk = atr * 1.2;
    const levelDist = buy ? resistance - price : price - support;
    if (levelDist < risk * 0.8) {
      signal = buy ? "WAIT" : "WAIT";
    } else {
      const tpDist = Math.min(levelDist, risk * 2.5);
      plan = {
        entry: price,
        sl: buy ? price - risk : price + risk,
        tp: buy ? price + tpDist : price - tpDist,
        
        rr: tpDist / risk
      };
    }
  }const body = Math.abs(last.close - last.open);
const upperWick = last.high - Math.max(last.open, last.close);
const lowerWick = Math.min(last.open, last.close) - last.low;
async function fetchRetry(url,opt={},tries=3){let e;for(let i=0;i<tries;i++){try{const c=new AbortController();const t=setTimeout(()=>c.abort(),8000);const r=await fetch(url,{...opt,signal:c.signal});clearTimeout(t);if(r.ok||i===tries-1)return r;e=new Error("HTTP "+r.status);}catch(err){e=err;}await new Promise(r=>setTimeout(r,1000*(i+1)));}throw e;}
function emaCalc(closes,p){if(closes.length<p)return closes[closes.length-1]||0;let e=closes.slice(0,p).reduce((a,b)=>a+b,0)/p;const k=2/(p+1);for(let i=p;i<closes.length;i++)e=closes[i]*k+e*(1-k);return e;}
function rsiCalc(closes){if(closes.length<15)return 50;let g=0,l=0;for(let i=1;i<=14;i++){const d=closes[i]-closes[i-1];if(d>0)g+=d;else l-=d;}g/=14;l/=14;for(let i=15;i<closes.length;i++){const d=closes[i]-closes[i-1];g=(g*13+Math.max(d,0))/14;l=(l*13+Math.max(-d,0))/14;}return l===0?100:100-100/(1+g/l);}
function atrCalc(candles){let a=0,n=Math.min(14,candles.length-1);for(let i=candles.length-n;i<candles.length;i++){const c=candles[i],p=candles[i-1];a+=Math.max(c.high-c.low,Math.abs(c.high-p.close),Math.abs(c.low-p.close));}return a/n||1;}
function aggregate(candles,n){const out=[];for(let i=0;i<candles.length;i+=n){const g=candles.slice(i,i+n);if(!g.length)continue;out.push({time:g[0].time,open:g[0].open,high:Math.max(...g.map(c=>c.high)),low:Math.min(...g.map(c=>c.low)),close:g[g.length-1].close});}return out;}
function dailyCandles(candles){const m={};for(const c of candles){const d=c.time.slice(0,10);if(!m[d])m[d]={time:d,open:c.open,high:c.high,low:c.low,close:c.close};else{m[d].high=Math.max(m[d].high,c.high);m[d].low=Math.min(m[d].low,c.low);m[d].close=c.close;}}return Object.values(m);}
function trendOf(candles){if(candles.length<55)return"NO TRADE";const cl=candles.map(c=>c.close),last=cl[cl.length-1],e20=emaCalc(cl,20),e50=emaCalc(cl,50);if(last>e20&&e20>e50)return"BUY";if(last<e20&&e20<e50)return"SELL";return"NO TRADE";}
function detectZones(candles){const points=[];for(let i=2;i<candles.length-1;i++){const c=candles[i],body=Math.abs(c.close-c.open)||0.01,uw=c.high-Math.max(c.open,c.close),lw=Math.min(c.open,c.close)-c.low;if(uw>body*1.2)points.push({price:c.high,type:'resistance'});if(lw>body*1.2)points.push({price:c.low,type:'support'});}const tol=3,zones=[];for(const p of points){let z=zones.find(z=>Math.abs(z.price-p.price)<=tol&&z.type===p.type);if(z){z.touches++;z.price=(z.price+p.price)/2;}else zones.push({price:p.price,type:p.type,touches:1});}return zones.filter(z=>z.touches>=3);}
function zoneBreakSignal(candles,ema){const zones=detectZones(candles.slice(0,-1)),last=candles[candles.length-1],prev=candles[candles.length-2],body=Math.abs(last.close-last.open),avgBody=candles.slice(-20).reduce((s,c)=>s+Math.abs(c.close-c.open),0)/20,strongBody=body>avgBody*1.2,uw=last.high-Math.max(last.open,last.close),lw=Math.min(last.open,last.close)-last.low,cleanBuy=uw<body*0.3,cleanSell=lw<body*0.3,bullEng=last.close>prev.open&&last.open<=prev.close,bearEng=last.close<prev.open&&last.open>=prev.close;for(const z of zones){if(z.type==='resistance'&&prev.close<=z.price&&last.close>z.price&&strongBody&&cleanBuy&&last.close>ema&&(bullEng||last.close>prev.high))return{signal:'BUY',reason:`Broke resistance ${z.price.toFixed(2)} (${z.touches} rejections), strong clean close`};if(z.type==='support'&&prev.close>=z.price&&last.close<z.price&&strongBody&&cleanSell&&last.close<ema&&(bearEng||last.close<prev.low))return{signal:'SELL',reason:`Broke support ${z.price.toFixed(2)} (${z.touches} rejections), strong clean close`};}return null;}
function candleSequence(candles,atr){let buy=0,sell=0;const s=candles.slice(-5);for(let i=0;i<s.length;i++){const c=s[i],p=s[i-1],body=Math.abs(c.close-c.open),uw=c.high-Math.max(c.open,c.close),lw=Math.min(c.open,c.close)-c.low,range=c.high-c.low||0.01,closePos=(c.close-c.low)/range;if(c.close>c.open)buy+=body>=atr*0.35?2:1;else sell+=body>=atr*0.35?2:1;if(lw>body*1.2)buy+=2;if(uw>body*1.2)sell+=2;if(closePos>0.75)buy+=1;if(closePos<0.25)sell+=1;if(p&&c.close>c.open&&p.close<p.open&&c.close>p.open)buy+=2;if(p&&c.close<c.open&&p.close>p.open&&c.close<p.open)sell+=2;if(body>=atr*0.8){if(c.close>c.open)buy+=2;else sell+=2;}}const last3=s.slice(-3);if(last3.every(c=>c.close>c.open))buy+=2;if(last3.every(c=>c.close<c.open))sell+=2;return{buy,sell,verdict:buy>=sell+4?"BUY SEQUENCE":sell>=buy+4?"SELL SEQUENCE":"MIXED / FIGHT"};}
function memoryCompare(candles,atr,dir){if(!dir)return{seen:0,wins:0,rate:null};const last=candles[candles.length-1],body=Math.abs(last.close-last.open),strong=body>=atr*0.35;let seen=0,wins=0;for(let i=60;i<candles.length-7;i++){const c=candles[i],b=Math.abs(c.close-c.open),sameDir=dir==="BUY"?c.close>c.open:c.close<c.open,sameStrength=(b>=atr*0.35)===strong;if(!sameDir||!sameStrength)continue;const prior=candles.slice(i-48,i),hi=Math.max(...prior.map(x=>x.high)),lo=Math.min(...prior.map(x=>x.low)),nearZone=dir==="BUY"?(c.close-lo<=atr*1.2||c.close>hi-atr*0.3):(hi-c.close<=atr*1.2||c.close<lo+atr*0.3);if(!nearZone)continue;seen++;const future=candles.slice(i+1,i+7),move=dir==="BUY"?Math.max(...future.map(x=>x.high))-c.close:c.close-Math.min(...future.map(x=>x.low)),against=dir==="BUY"?c.close-Math.min(...future.map(x=>x.low)):Math.max(...future.map(x=>x.high))-c.close;if(move>atr&&move>against)wins++;}return{seen,wins,rate:seen?Math.round(wins/seen*100):null};}
async function sendTelegram(text){const token=process.env.TELEGRAM_BOT_TOKEN,chatId=process.env.TELEGRAM_CHAT_ID;return fetchRetry(`https://api.telegram.org/bot${token}/sendMessage`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:chatId,text})});}
let lastSignalSent="";
async function loadSignal(){try{const r=await fetch(process.env.KV_REST_API_URL+"/get/lastSignalSent",{headers:{Authorization:"Bearer "+process.env.KV_REST_API_TOKEN}});const d=await r.json();return d.result||lastSignalSent;}catch(e){return lastSignalSent;}}
async function saveSignal(v){lastSignalSent=v;try{await fetch(process.env.KV_REST_API_URL+"/set/lastSignalSent/"+encodeURIComponent(v),{headers:{Authorization:"Bearer "+process.env.KV_REST_API_TOKEN}});}catch(e){}}
export default async function handler(req,res){
const key=process.env.TWELVEDATA_API_KEY;lastSignalSent=await loadSignal();
const url=`https://api.twelvedata.com/time_series?symbol=XAU/USD&interval=30min&outputsize=2000&apikey=${key}`;
let data;try{data=await(await fetchRetry(url)).json();}catch(e){await sendTelegram("⚠️ QUARTZ DATA FAILED after 3 retries: "+e.message+" No signal, do not trade blind.");return res.status(200).json({sent:true});}
if(!data.values||data.values.length<60){await sendTelegram("⚠️ QUARTZ NO DATA: "+(data.message||"No data")+" No signal this candle.");return res.status(200).json({sent:true});}
const all=data.values.reverse().map(v=>({time:v.datetime,open:+v.open,high:+v.high,low:+v.low,close:+v.close}));
const periodStart=Math.floor(new Date().getUTCMinutes()/30)*30,lastMinute=+all[all.length-1].time.slice(14,16),liveCandle=lastMinute===periodStart?all[all.length-1]:null,candles=liveCandle?all.slice(0,-1):all;
let m5Trend="NO DATA",m15Trend="NO DATA";try{const d5=await(await fetchRetry(`https://api.twelvedata.com/time_series?symbol=XAU/USD&interval=5min&outputsize=300&apikey=${key}`)).json();if(d5.values){const c5=d5.values.reverse().map(v=>({time:v.datetime,open:+v.open,high:+v.high,low:+v.low,close:+v.close}));m5Trend=trendOf(c5);m15Trend=trendOf(aggregate(c5,3));}}catch(e){}
const closes=candles.map(c=>c.close),last=candles[candles.length-1],prev=candles[candles.length-2];
let live={};try{live=await(await fetchRetry(`https://api.twelvedata.com/price?symbol=XAU/USD&apikey=${key}`)).json();}catch(e){}
const price=last.close,livePrice=+live.price||price,ema=emaCalc(closes,50),rsi=rsiCalc(closes),atr=atrCalc(candles);
const daily=dailyCandles(candles),dailyTrend=trendOf(daily),h4Trend=trendOf(aggregate(candles,8)),h1Trend=trendOf(aggregate(candles,2)),m30Trend=trendOf(candles);
const seq=candleSequence(candles,atr);
const recent=candles.slice(-48);let resistance=Math.max(...recent.map(c=>c.high)),support=Math.min(...recent.map(c=>c.low));const highs=[],lows=[];
for(let i=2;i<recent.length-2;i++){const c=recent[i];if(c.high>recent[i-1].high&&c.high>recent[i-2].high&&c.high>recent[i+1].high&&c.high>recent[i+2].high)highs.push(c.high);if(c.low<recent[i-1].low&&c.low<recent[i-2].low&&c.low<recent[i+1].low&&c.low<recent[i+2].low)lows.push(c.low);}
const above=highs.filter(h=>h>price+atr*0.02),below=lows.filter(l=>l<price-atr*0.02);if(above.length)resistance=Math.min(...above);if(below.length)support=Math.max(...below);
let triggerHigh=resistance,triggerLow=support;const majorHigh=Math.max(...recent.map(c=>c.high)),majorLow=Math.min(...recent.map(c=>c.low)),levelSignal=price>triggerHigh?'BUY BREAKOUT':price<triggerLow?'SELL BREAKOUT':'WAIT BETWEEN LEVELS';
const bull=last.close>last.open,bear=last.close<last.open;let signal="NO SETUP",plan=null;
if(price>ema&&rsi>=50&&rsi<=65)signal=bull?"BUY SETUP":"WAIT";
if(price<ema&&rsi<=50&&rsi>=35)signal=bear?"SELL SETUP":"WAIT";
const zb=zoneBreakSignal(candles,ema);if(zb)signal=zb.signal+" SETUP";
if(signal==="BUY SETUP"||signal==="SELL SETUP"){const buy=signal.startsWith("BUY"),risk=atr*1.2,levelDist=buy?resistance-price:price-support;if(levelDist<risk*0.8)signal="WAIT";else{const tpDist=Math.min(levelDist,risk*2.5);plan={side:buy?"BUY":"SELL",entry:price,sl:buy?price-risk:price+risk,tp:buy?price+tpDist:price-tpDist,rr:tpDist/risk};}}
const body=Math.abs(last.close-last.open),upperWick=last.high-Math.max(last.open,last.close),lowerWick=Math.min(last.open,last.close)-last.low,strongBody=body>=atr*0.35,weakBuy=upperWick>body*0.8,weakSell=lowerWick>body*0.8,buy=signal.startsWith("BUY");
if(plan&&buy&&(weakBuy||!strongBody)){signal="NO TRADE - WEAK BUY";plan=null;}else if(plan&&!buy&&(weakSell||!strongBody)){signal="NO TRADE - WEAK SELL";plan=null;}else if(plan&&buy)signal="BUY BIAS";
const engulfBuy=last.close>last.open&&prev.close<prev.open&&last.close>prev.open,engulfSell=last.close<last.open&&prev.close>prev.open&&last.close<prev.open;
const zAll2=detectZones(candles),zRes=zAll2.filter(z=>z.type==="resistance"&&z.price>=price-atr*0.3).sort((a,b)=>a.price-b.price)[0],resNear=zRes?zRes.price:resistance,zSup=zAll2.filter(z=>z.type==="support"&&z.price<=price+atr*0.3).sort((a,b)=>b.price-a.price)[0],supNear=zSup?zSup.price:support;
const rejectSell=upperWick>body*1.2&&upperWick>=atr*0.35&&last.high>=resNear&&last.close<resNear,rejectBuy=lowerWick>body*1.2&&lowerWick>=atr*0.35&&last.low<=supNear&&last.close>supNear;
if(resNear<resistance)triggerHigh=resNear;if(supNear>support)triggerLow=supNear;
const nearSupport=price-supNear<=atr*0.9,nearResistance=resNear-price<=atr*0.9;
if((!plan||!buy)&&nearSupport&&last.close>last.open&&last.close>prev.open){signal="BUY NOW - REVERSAL";plan={side:"BUY",entry:price,sl:last.low-1,tp:price+Math.max(price-(last.low-1),atr*0.9)*2,rr:2};}
if(!plan&&nearSupport&&prev.close>prev.open&&(Math.min(prev.open,prev.close)-prev.low)>Math.abs(prev.close-prev.open)*2&&last.close>=prev.close&&rsi<45){signal="BUY NOW - REVERSAL";const risk=Math.max(price-(prev.low-1),atr*0.9);plan={side:"BUY",entry:price,sl:prev.low-1,tp:price+risk*2,rr:2};}
if(!plan&&nearSupport&&last.close>last.open&&lowerWick>body*2&&rsi<45){signal="BUY NOW - REVERSAL";const risk=Math.max(price-last.low,atr*0.9);plan={side:"BUY",entry:price,sl:price-risk,tp:price+risk*2,rr:2};}
if(!plan&&engulfBuy&&nearSupport&&strongBody&&!weakBuy){const risk=Math.max(price-(last.low-1),2),tp=Math.min(resistance,price+risk*2);signal="BUY NOW - REVERSAL";plan={side:"BUY",entry:price,sl:last.low-1,tp,rr:(tp-price)/risk};}
else if(!plan&&engulfSell&&nearResistance&&strongBody&&!weakSell){const risk=Math.max((last.high+1)-price,2),tp=Math.max(support,price-risk*2);signal="SELL NOW - REVERSAL";plan={side:"SELL",entry:price,sl:last.high+1,tp,rr:(price-tp)/risk};}
else if(plan&&!buy)signal="SELL BIAS";
if(rejectSell&&nearResistance){signal="SELL NOW - REJECTION";const risk=Math.max((last.high+1)-price,2),tp=Math.max(support,price-risk*2);plan={side:"SELL",entry:price,sl:last.high+1,tp,rr:(price-tp)/risk};}
if(rejectBuy&&nearSupport){signal="BUY NOW - REJECTION";const risk=Math.max(price-(last.low-1),2),tp=Math.min(resistance,price+risk*2);plan={side:"BUY",entry:price,sl:last.low-1,tp,rr:(tp-price)/risk};}
const isRej=signal.includes("REJECTION");let buyScore=0,sellScore=0;
if(price>ema)buyScore+=2;else sellScore+=2;
if(last.close>last.open)buyScore+=strongBody?2:1;else sellScore+=strongBody?2:1;
if(lowerWick>body)buyScore+=1;if(upperWick>body)sellScore+=1;
if(nearSupport)buyScore+=1;if(nearResistance)sellScore+=1;
if(rsi>55)buyScore+=1;if(rsi<45)sellScore+=1;
if(dailyTrend==="BUY")buyScore+=1;if(dailyTrend==="SELL")sellScore+=1;
if(signal==="BUY BIAS"&&!zb&&buyScore<sellScore+2){signal="WAIT";plan=null;}
if(signal==="SELL BIAS"&&!zb&&sellScore<buyScore+2){signal="WAIT";plan=null;}
const zonesAll=detectZones(candles),accA=zonesAll.filter(z=>z.price>price).sort((a,b)=>a.price-b.price)[0],accB=zonesAll.filter(z=>z.price<price).sort((a,b)=>b.price-a.price)[0],prevC=prev;
const brUp=zonesAll.find(z=>z.touches>=8&&prevC.close<z.price&&last.close>z.price),brDn=zonesAll.find(z=>z.touches>=8&&prevC.close>z.price&&last.close<z.price);
const retestBuy=signal==="BUY BIAS"&&zonesAll.some(z=>z.type==="resistance"&&prevC.close>z.price&&last.low<=z.price+atr*0.5&&last.close>z.price&&last.close>last.open);
const retestSell=signal==="SELL BIAS"&&zonesAll.some(z=>z.type==="support"&&prevC.close<z.price&&last.high>=z.price-atr*0.5&&last.close<z.price&&last.close<last.open);
if(retestBuy)signal="BUY NOW - RETEST CONFIRMED";else if(retestSell)signal="SELL NOW - RETEST CONFIRMED";
const side=signal.startsWith("BUY")?"BUY":signal.startsWith("SELL")?"SELL":null,memory=memoryCompare(candles,atr,side);
let sniperNote="";const zoneFight=nearSupport&&nearResistance;
if(signal.includes("NOW")&&side){const againstDaily=dailyTrend!=="NO TRADE"&&dailyTrend!==side,seqAgainst=side==="BUY"?seq.sell>=seq.buy+4:seq.buy>=seq.sell+4,badMemory=memory.seen>=5&&memory.rate<40;if(againstDaily||seqAgainst||badMemory||zoneFight){sniperNote=`\n🛡️ SNIPER BLOCKED: ${againstDaily?"against daily trend ":''}${seqAgainst?"candle sequence against ":''}${badMemory?"memory saw this fail ":''}${zoneFight?"zone fight":''} - NO TRADE`;signal="WAIT - SNIPER BLOCKED";plan=null;}else sniperNote="\n🎯 SNIPER: trend + zone + sequence + memory agree";}
const scoreText=`Score BUY ${buyScore}/8 | SELL ${sellScore}/8`,f=n=>n.toFixed(2);
let msg=`QUARTZ GOLD - ${signal}\nPrice:${f(livePrice)}\nClose: ${f(price)} (${last.time}) | RSI ${rsi.toFixed(1)} | EMA50 ${f(ema)}\nDaily: ${dailyTrend} | H4: ${h4Trend} | H1: ${h1Trend} | M30: ${m30Trend} | M15: ${m15Trend} | M5: ${m5Trend}\nCandle Sequence: ${seq.verdict} (BUY ${seq.buy} | SELL ${seq.sell})\nMemory: ${memory.seen?`saw this ${memory.seen}x before, worked ${memory.rate}%`:"no similar setup in memory"}`;
if(liveCandle)msg+=`\nLive Candle: O ${f(liveCandle.open)} H ${f(liveCandle.high)} L ${f(liveCandle.low)} C ${f(liveCandle.close)} ${liveCandle.high-Math.max(liveCandle.open,liveCandle.close)>Math.abs(liveCandle.close-liveCandle.open)*1.2?"upper rejection forming":Math.min(liveCandle.open,liveCandle.close)-liveCandle.low>Math.abs(liveCandle.close-liveCandle.open)*1.2?"lower rejection forming":""}`;
msg+=sniperNote;
msg+=`\n\nAccumulation above: ${accA?f(accA.price)+' ('+accA.touches+' touches)':'none'}\nAccumulation below: ${accB?f(accB.price)+' ('+accB.touches+' touches)':'none'}`;
if((accA&&accA.touches>=10)||(accB&&accB.touches>=10))msg+=`\n⚠️ STRONG ACCUMULATION - break coming, watch closely`;
if(brUp&&!isRej)msg+=`\n🚀 BREAKOUT UP through ${f(brUp.price)} (${brUp.touches} touches)`;if(brDn&&!isRej)msg+=`\n🔻 BREAKOUT DOWN through ${f(brDn.price)} (${brDn.touches} touches)`;
if((brUp||brDn)&&!isRej&&!signal.includes("RETEST CONFIRMED"))msg+=`\n⏳ Waiting retest, no entry yet`;
if(signal.includes("RETEST CONFIRMED"))msg+=`\n✅ Retest confirmed entry at: ${f(price)}`;
const missed=zonesAll.find(z=>{if(z.touches<8||Math.abs(price-z.price)<15)return false;for(let i=candles.length-1;i>Math.max(0,candles.length-13);i--){let a=candles[i-1],b=candles[i];if((a.close<z.price&&b.close>z.price)||(a.close>z.price&&b.close<z.price))return!candles.slice(i+1).some(c=>c.low<=z.price&&c.high>=z.price);}return false;});if(missed&&!isRej)msg+=`\n🏃 MISSED ${f(missed.price)}, DO NOT CHASE`;
const c3=candles[candles.length-3],momUp=zonesAll.find(z=>z.touches>=8&&c3.close<z.price&&prevC.close>z.price&&last.close>prevC.close&&last.close-last.open>atr*0.7&&rsi<70&&price-z.price<15),momDn=zonesAll.find(z=>z.touches>=8&&c3.close>z.price&&prevC.close<z.price&&last.close<prevC.close&&last.open-last.close>atr*0.7&&rsi>30&&z.price-price<15);
if(momUp&&!isRej)msg+=`\n🔥 MOMENTUM BUY confirmed through ${f(momUp.price)}`;if(momDn&&!isRej)msg+=`\n🔥 MOMENTUM SELL confirmed through ${f(momDn.price)}`;
msg+=`\n${scoreText}`;
if(!plan)msg+=`\nBuy only if m30 closes above: ${f(triggerHigh)}\nSell only if m30 closes below: ${f(triggerLow)}\nLevel: ${levelSignal}\nInvalidation BUY below: ${f(triggerLow)} | SELL above: ${f(triggerHigh)}`;
if(plan)msg+=`\n\nEntry Zone: ${f(plan.entry-(isRej?0.5:atr*0.25))} - ${f(plan.entry+(isRej?0.5:atr*0.25))}\nStop Loss Zone: ${f(plan.sl-atr*0.2)} - ${f(plan.sl+atr*0.2)}\nTP1 Zone: ${f(plan.entry+(plan.tp-plan.entry)*0.5-atr*0.2)} - ${f(plan.entry+(plan.tp-plan.entry)*0.5+atr*0.2)}\nTP2 Zone: ${f(plan.tp-atr*0.2)} - ${f(plan.tp+atr*0.2)}\nRisk:Reward: 1:${plan.rr.toFixed(2)}\nLot: 0.01 protect capital`;
msg+=`\nMajor above: ${f(majorHigh)}\nMajor below: ${f(majorLow)}`;
let tradeAlert="";
if(lastSignalSent==="BUY"&&signal.startsWith("SELL NOW"))tradeAlert=`⚠️ CLOSE BUY\nSell reversal confirmed against your buy.\nClose buy. Do not chase sell if entry zone passed.`;
else if(lastSignalSent==="SELL"&&signal.startsWith("BUY NOW"))tradeAlert=`⚠️ CLOSE SELL\nBuy reversal confirmed against your sell.\nClose sell. Do not chase buy if entry zone passed.`;
else if(lastSignalSent==="BUY"&&sellScore>buyScore&&price<support)tradeAlert=`⚠️ CLOSE BUY\nSellers winning ${sellScore}-${buyScore} and support broken.\nThis is reversal, not pullback.`;
else if(lastSignalSent==="SELL"&&buyScore>sellScore&&price>resistance)tradeAlert=`⚠️ CLOSE SELL\nBuyers winning ${buyScore}-${sellScore} and resistance broken.\nThis is reversal, not pullback.`;
else if(lastSignalSent==="BUY"&&sellScore>buyScore)tradeAlert=`⚠️ BUY DANGER\nDirection changing against buy, but support still holds.\nPullback or early reversal: hold, move SL to breakeven if in profit. Do not close yet.`;
else if(lastSignalSent==="SELL"&&buyScore>sellScore)tradeAlert=`⚠️ SELL DANGER\nDirection changing against sell, but resistance still holds.\nPullback or early reversal: hold, move SL to breakeven if in profit. Do not close yet.`;
if(tradeAlert)msg=tradeAlert+"\n\n"+msg;
if(zb)msg="🔥 ZONE BREAK: "+zb.reason+"\n\n"+msg;
const now=new Date(),day=now.getUTCDay(),hr=now.getUTCHours(),marketOpen=!(day===6||(day===0&&hr<22)||(day===5&&hr>=21)||hr===21),min=now.getUTCMinutes();
if(!((min>=0&&min<=2)||(min>=30&&min<=32))&&!req.query.manual)return res.status(200).json({skipped:true,min});
const tg=await sendTelegram(msg),sent=tg.ok;console.log("Telegram result",JSON.stringify(tg));
if(sent&&signal.includes("NOW"))await saveSignal(signal.startsWith("BUY")?"BUY":"SELL");
return res.status(200).json({signal,price,ema,rsi,atr,support,resistance,plan,dailyTrend,seq,memory,sent,marketOpen,hr,min,candle:last.time});
}
