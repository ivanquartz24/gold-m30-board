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
  const tol = 7, zones = [];
  for (const p of points) {
    let z = zones.find(z => Math.abs(z.price - p.price) <= tol && z.type === p.type);
    if (z) { z.touches++; z.price = (z.price + p.price) / 2; }
    else zones.push({ price: p.price, type: p.type, touches: 1 });
  }
  return zones.filter(z => z.touches >= 3);
}
function decideSignal(m30Close, support, reclaim) {
  if (reclaim <= support) return "WAIT";
  if (m30Close < support) return "SELL";
  if (m30Close > reclaim) return "BUY";
  return "WAIT";
}

function makeZones(signal, entryLow, entryHigh) {
  let slLow, slHigh, tp1Low, tp1High, tp2Low, tp2High;

  if (signal === "SELL") {
    slLow = entryHigh;
    slHigh = entryHigh + 3.23;
    tp1Low = entryLow - 7.66;
    tp1High = entryLow - 4.03;
    tp2Low = entryLow - 14.00;
    tp2High = entryLow - 10.00;
  } else if (signal === "BUY") {
    slLow = entryLow - 3.23;
    slHigh = entryLow;
    tp1Low = entryHigh + 4.03;
    tp1High = entryHigh + 7.66;
    tp2Low = entryHigh + 10.00;
    tp2High = entryHigh + 14.00;
  } else {
    return null;
  }

  const mid = (entryLow + entryHigh) / 2;
  if (signal === "SELL" && !(slLow > mid && tp1High < mid)) return null;
  if (signal === "BUY" && !(slHigh < mid && tp1Low > mid)) return null;

  const risk = Math.abs(mid - ((slLow + slHigh) / 2));
  const reward = Math.abs(((tp1Low + tp1High) / 2) - mid);
  if (risk === 0 || reward / risk < 1.0) return null;

  return { entryLow, entryHigh, slLow, slHigh, tp1Low, tp1High, tp2Low, tp2High, rr: (reward / risk).toFixed(2) };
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

async function fetchTF(interval, size, key){
      const u = `https://api.twelvedata.com/time_series?symbol=XAU/USD&interval=${interval}&outputsize=${size}&timezone=Africa/Nairobi&apikey=${key}`;
  const d = await (await fetchRetry(u)).json();
  if(!d.values) return [];
  return d.values.slice().reverse().map(v=>({
    open:+v.open, high:+v.high, low:+v.low, close:+v.close
  }));
}

function readTF(c){
  if(c.length < 10) return {label:'NO DATA', buy:0, sell:0, flow:''};
  let buy=0, sell=0;
  const last=c[c.length-1], prev=c[c.length-2], prev2=c[c.length-3];
  const body=Math.abs(last.close-last.open);
  const range=last.high-last.low || 0.0001;
  const upper=last.high-Math.max(last.open,last.close);
  const lower=Math.min(last.open,last.close)-last.low;
  const closePos=(last.close-last.low)/range;

  // 1 Body vs wick + 2 Close position
  if(body/range > 0.6 && last.close>last.open) buy+=2;
  if(body/range > 0.6 && last.close<last.open) sell+=2;
  if(upper > body && upper/range > 0.4) sell+=2;
  if(lower > body && lower/range > 0.4) buy+=2;
  if(closePos > 0.75) buy+=1;
  if(closePos < 0.25) sell+=1;

  // 3 Engulfing
  if(last.close>last.open && prev.close<prev.open && last.close>prev.open && last.open<prev.close) buy+=2;
  if(last.close<last.open && prev.close>prev.open && last.close<prev.open && last.open>prev.close) sell+=2;

  // 4 Consecutive closes / structure
  if(last.close>prev.high && prev.close>prev2.high) buy+=2;
  else if(last.close>prev.high) buy+=1;
  if(last.close<prev.low && prev.close<prev2.low) sell+=2;
  else if(last.close<prev.low) sell+=1;

  // 5 Displacement vs small consolidation
  const avgRange=c.slice(-10).reduce((s,x)=>s+(x.high-x.low),0)/10;
  if(range > avgRange*1.5 && last.close>last.open) buy+=1;
  if(range > avgRange*1.5 && last.close<last.open) sell+=1;

    const flow='';
  const label=buy>=sell+3?'UPTREND':sell>=buy+3?'DOWNTREND':'NO TRADE';
  return {label, buy, sell, flow};
}
function pressure(c){
  const x=c.slice(0,-1).slice(-6); // closed M5 candles
  if(x.length<6) return null;
  const bear=x.filter(v=>v.close<v.open).length;
  const bull=x.filter(v=>v.close>v.open).length;
  const drop=x[0].open-x[5].close;
  const rise=x[5].close-x[0].open;
  const last=x[5], prev=x[4];
  const body=Math.abs(last.close-last.open)||0.01;
  const upper=last.high-Math.max(last.open,last.close);
  const lower=Math.min(last.open,last.close)-last.low;
  const lowerHighs=x[5].high<x[3].high && x[3].high<x[1].high;
  const higherLows=x[5].low>x[3].low && x[3].low>x[1].low;
  return {bear,bull,drop,rise,last,prev,body,upper,lower,lowerHighs,higherLows,
    high:Math.max(...x.map(v=>v.high)), low:Math.min(...x.map(v=>v.low))};
} export default async function handler(req, res) {
  const day = new Date().toLocaleString('en-US', { timeZone: 'Africa/Nairobi', weekday: 'short' });
if (day === 'Sat' || day === 'Sun') {
  return res.status(200).json({ ok: true, weekend: true });
}
const key = process.env.TWELVEDATA_API_KEY;lastSignalSent = await loadSignal();

    const url = `https://api.twelvedata.com/time_series?symbol=XAU/USD&interval=30min&outputsize=2000&timezone=Africa/Nairobi&apikey=${key}`;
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

  const [c5,c15] = await Promise.all([
  fetchTF('5min',100,key),
  fetchTF('15min',100,key)
]);
const c10=[];
for(let i=0;i+1<c5.length;i+=2){
  const a=c5[i], b=c5[i+1];
  c10.push({open:a.open, high:Math.max(a.high,b.high), low:Math.min(a.low,b.low), close:b.close});
}
const tf5=readTF(c5), tf10=readTF(c10), tf15=readTF(c15), tf30=readTF(candles);
const tfText =
`M5: ${tf5.label} ${tf5.buy}/${tf5.sell} ${tf5.flow}\n`+
`M10: ${tf10.label} ${tf10.buy}/${tf10.sell} ${tf10.flow}\n`+
`M15: ${tf15.label} ${tf15.buy}/${tf15.sell} ${tf15.flow}\n`+
`M30: ${tf30.label} ${tf30.buy}/${tf30.sell} ${tf30.flow}`;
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
const strongBody = body >= atr * 0.35;
const weakBuy = upperWick > body * 0.8;
const weakSell = lowerWick > body * 0.8;
  const buy = signal.startsWith("BUY");
if (plan && buy && (weakBuy || !strongBody)) { signal = "NO TRADE - WEAK BUY"; plan = null; }
else if (plan && !buy && (weakSell || !strongBody)) { signal = "NO TRADE - WEAK SELL"; plan = null; }
else if (plan && buy) signal = "BUY BIAS";
  const prev = candles[candles.length - 2]; const engulfBuy = last.close > last.open && prev.close < prev.open && last.close > prev.open;
const engulfSell = last.close < last.open && prev.close > prev.open && last.close < prev.open;
  const zAll2=detectZones(candles);
const zRes=zAll2.filter(z=>z.type==="resistance"&&z.price>=price-atr*0.3).sort((a,b)=>a.price-b.price)[0];
const resNear=zRes?zRes.price:resistance;
const zSup=zAll2.filter(z=>z.type==="support"&&z.price<=price+atr*0.3).sort((a,b)=>b.price-a.price)[0];
const supNear=zSup?zSup.price:support;
const rejectSell=upperWick>body*1.2&&upperWick>=atr*0.35&&last.high>=resNear&&last.close<resNear;
const rejectBuy=lowerWick>body*1.2&&lowerWick>=atr*0.35&&last.low<=supNear&&last.close>supNear;
  if(resNear<resistance)triggerHigh=resNear;
if(supNear>support)triggerLow=supNear;
const nearSupport = price - supNear <= atr * 0.9;
const nearResistance = resNear - price <= atr * 0.9;
if ((!plan || !buy) && nearSupport && last.close > last.open && last.close > prev.open) { signal = "BUY NOW - REVERSAL"; plan = { side: "BUY", entry: price, sl: last.low - 1, tp: price + Math.max(price - (last.low - 1), atr * 0.9) * 2, rr: 2 };; } if (!plan && nearSupport && prev.close > prev.open && (Math.min(prev.open, prev.close) - prev.low) > Math.abs(prev.close - prev.open) * 2 && last.close >= prev.close && rsi < 45) { signal = "BUY NOW - REVERSAL"; const risk = Math.max(price - (prev.low - 1), atr * 0.9); const tp = price + risk * 2; plan = { side: "BUY", entry: price, sl: prev.low - 1, tp, rr: (tp - price) / risk }; } if (!plan && nearSupport && last.close > last.open && lowerWick > body * 2 && rsi < 45) { signal = "BUY NOW - REVERSAL"; const risk = Math.max(price - last.low, atr * 0.9); const tp = price + risk * 2; plan = { side: "BUY", entry: price, sl: price - risk, tp, rr: (tp - price) / risk }; } if (!plan && engulfBuy && nearSupport && strongBody && !weakBuy) {
  const risk = Math.max(price - (last.low - 1), 2);
  const tp = Math.min(resistance, price + risk * 2);
  signal = "BUY NOW - REVERSAL";
  plan = { entry: price, sl: last.low - 1, tp, rr: (tp - price) / risk };
}
else if (!plan && engulfSell && nearResistance && strongBody && !weakSell) {
  const risk = Math.max((last.high + 1) - price, 2);
  const tp = Math.max(support, price - risk * 2);
  signal = "SELL NOW - REVERSAL";
          plan = { side: "SELL", entry: price, sl: last.high + 1, tp, rr: (price - tp) / risk };
}
else if (plan && !buy) signal = "SELL BIAS";
  if(rejectSell&&nearResistance){signal="SELL NOW - REJECTION";const risk=Math.max((last.high+1)-price,2);const tp=Math.max(support,price-risk*2);plan={side:"SELL",entry:price,sl:last.high+1,tp,rr:(price-tp)/risk};}
if(rejectBuy&&nearSupport){signal="BUY NOW - REJECTION";const risk=Math.max(price-(last.low-1),2);const tp=Math.min(resistance,price+risk*2);plan={side:"BUY",entry:price,sl:last.low-1,tp,rr:(tp-price)/risk};}
 const p=pressure(c5);
if(p && p.bear>=4 && p.drop>atr*0.9 && p.lowerHighs &&
   p.last.close<p.prev.low && p.lower<p.body*0.6 && price<ema){
  const risk=Math.min(Math.max(p.prev.high+1-price,atr*0.6),atr*1.4);
  signal="SELL NOW - MOMENTUM";
  plan={side:"SELL",entry:price,sl:price+risk,tp:price-risk*2,rr:2};
}
else if(p && p.bull>=4 && p.rise>atr*0.9 && p.higherLows &&
   p.last.close>p.prev.high && p.upper<p.body*0.6 && price>ema){
  const risk=Math.min(Math.max(price-(p.prev.low-1),atr*0.6),atr*1.4);
  signal="BUY NOW - MOMENTUM";
  plan={side:"BUY",entry:price,sl:price-risk,tp:price+risk*2,rr:2};
} const isRej=signal.includes("REJECTION");
let buyScore = 0, sellScore = 0;
const scoreBody = Math.abs(last.close - last.open);
const scoreUpper = last.high - Math.max(last.open, last.close);
const scoreLower = Math.min(last.open, last.close) - last.low;
if (price > ema) buyScore += 2; else sellScore += 2;
if (last.close > last.open) buyScore += strongBody ? 2 : 1;
else sellScore += strongBody ? 2 : 1;
if (scoreLower > scoreBody) buyScore += 1;
if (scoreUpper > scoreBody) sellScore += 1;
if (nearSupport) buyScore += 1;
if (nearResistance) sellScore += 1;
if (rsi > 55) buyScore += 1;
if (rsi < 45) sellScore += 1;
if (signal === "BUY BIAS" && !zb && buyScore < sellScore + 2) { signal = "WAIT"; plan = null; }
if (signal === "SELL BIAS" && !zb && sellScore < buyScore + 2) { signal = "WAIT"; plan = null; }
  const scoreText = `Score BUY ${buyScore}/7 | SELL ${sellScore}/7`;
  const f = n => n.toFixed(2);
  const zonesAll=detectZones(candles);const accA=zonesAll.filter(z=>z.price>price).sort((a,b)=>a.price-b.price)[0];const accB=zonesAll.filter(z=>z.price<price).sort((a,b)=>b.price-a.price)[0];
  let msg=`QUARTZ GOLD - ${signal.replace("NOW","BIAS")}\nPrice:${f(livePrice)}\nClose: ${f(price)} (${last.time}) | RSI ${rsi.toFixed(1)} | EMA50 ${f(ema)}\n`;
  msg+=`\nAccumulation above: ${accA?f(accA.price)+' ('+accA.touches+' touches)':'none'}\nAccumulation below: ${accB?f(accB.price)+' ('+accB.touches+' touches)':'none'}`;
  if((accA&&accA.touches>=10)||(accB&&accB.touches>=10)) msg+=`\n⚠️ STRONG ACCUMULATION - break coming, watch closely`;
  const prevC=candles[candles.length-2];const brUp=zonesAll.find(z=>z.touches>=8&&prevC.close<z.price&&last.close>z.price);const brDn=zonesAll.find(z=>z.touches>=8&&prevC.close>z.price&&last.close<z.price);if(brUp&&!isRej)msg+=`\n🚀 BREAKOUT UP through ${f(brUp.price)} (${brUp.touches} touches)`;if(brDn&&!isRej)msg+=`\n🔻 BREAKOUT DOWN through ${f(brDn.price)} (${brDn.touches} touches)`;
  if((brUp||brDn)&&!isRej)msg+=`\n⏳ Waiting retest, no entry yet`;
    const confUp=zonesAll.some(z=>z.type==="resistance"&&candles[candles.length-3].close<z.price&&prevC.close>z.price&&last.close>z.price);
  const confDn=zonesAll.some(z=>z.type==="support"&&candles[candles.length-3].close>z.price&&prevC.close<z.price&&last.close<z.price);
  if(confUp&&buyScore>sellScore&&!isRej){signal="BUY NOW - CONFIRMED";msg=msg.replace("BUY BIAS - NO TRADE YET",signal).replace("WAIT - NO TRADE",signal);}
  if(confDn&&sellScore>buyScore&&!isRej){signal="SELL NOW - CONFIRMED";msg=msg.replace("SELL BIAS - NO TRADE YET",signal).replace("WAIT - NO TRADE",signal);}
  if(signal==="BUY BIAS"&&zonesAll.some(z=>z.type==="resistance"&&prevC.close>z.price&&last.low<=z.price+atr*0.5&&last.close>z.price)){signal="BUY NOW - RETEST CONFIRMED";msg=msg.replace("BUY BIAS",signal);}
if(signal==="SELL BIAS"&&zonesAll.some(z=>z.type==="support"&&prevC.close<z.price&&last.high>=z.price-atr*0.5&&last.close<z.price)){signal="SELL NOW - RETEST CONFIRMED";msg=msg.replace("SELL BIAS",signal);}
  const missed=zonesAll.find(z=>{if(z.touches<8||Math.abs(price-z.price)<15)return false;for(let i=candles.length-1;i>Math.max(0,candles.length-13);i--){let a=candles[i-1],b=candles[i];if((a.close<z.price&&b.close>z.price)||(a.close>z.price&&b.close<z.price)){return !candles.slice(i+1).some(c=>c.low<=z.price&&c.high>=z.price)}}return false});if(missed&&!isRej)msg+=`\n🏃 MISSED ${f(missed.price)}, DO NOT CHASE`;
  const c3=candles[candles.length-3];const momUp=zonesAll.find(z=>z.touches>=8&&c3.close<z.price&&prevC.close>z.price&&last.close>prevC.close&&last.close-last.open>atr*0.7&&rsi<70&&price-z.price<15);const momDn=zonesAll.find(z=>z.touches>=8&&c3.close>z.price&&prevC.close<z.price&&last.close<prevC.close&&last.open-last.close>atr*0.7&&rsi>30&&z.price-price<15);if(momUp&&!isRej)msg+=`\n🔥 MOMENTUM BUY confirmed through ${f(momUp.price)}`;if(momDn&&!isRej)msg+=`\n🔥 MOMENTUM SELL confirmed through ${f(momDn.price)}`;
  if(!isRej&&(brUp||brDn||momUp||momDn))msg+=`\nAdjusted Score BUY ${buyScore+(brUp?2:0)+(momUp?3:0)}/7 | SELL ${sellScore+(brDn?2:0)+(momDn?3:0)}/7`;
       msg += `\n${scoreText}`; if(!plan || plan.rr < 1.2) msg += `\nBuy only if m30 closes above: ${f(triggerHigh)}\nSell only if m30 closes below: ${f(triggerLow)}\nLevel: ${levelSignal}`; if (plan && plan.rr >= 1.2) msg += `\n\nEntry Zone: ${f(plan.entry-(isRej?0.5:atr*0.25))} - ${f(plan.entry+(isRej?0.5:atr*0.25))}\nStop Loss Zone: ${f(plan.sl-atr*0.2)} - ${f(plan.sl+atr*0.2)}\nTP1 Zone: ${f(plan.entry+(plan.tp-plan.entry)*0.5-atr*0.2)} - ${f(plan.entry+(plan.tp-plan.entry)*0.5+atr*0.2)}\nTP2 Zone: ${f(plan.tp-atr*0.2)} - ${f(plan.tp+atr*0.2)}\nRisk:Reward: 1:${plan.rr.toFixed(2)}`;
  
  else if (signal.includes("WAIT")) { const d = signal.startsWith("BUY") ? 1 : -1; const r = atr * 1.2; msg += `\n\nPreview Zones - No entry yet\nEntry Zone: ${f(price-atr*0.25)} - ${f(price+atr*0.25)}\nStop Loss Zone: ${f(price-d*r-atr*0.2)} - ${f(price-d*r+atr*0.2)}\nTP1 Zone: ${f(price+d*r*1.25-atr*0.2)} - ${f(price+d*r*1.25+atr*0.2)}\nTP2 Zone: ${f(price+d*r*2.5-atr*0.2)} - ${f(price+d*r*2.5+atr*0.2)}`; }
  msg += `\nMajor above: ${f(majorHigh)}\nMajor below: ${f(majorLow)}`;
  msg += `\n${tfText}`;
 let tradeAlert = "";
if (lastSignalSent === "BUY" && signal.startsWith("SELL")) tradeAlert = `⚠️ CLOSE BUY\nSell reversal confirmed against your buy.\nClose buy. Do not chase sell if entry zone passed.`;
else if (lastSignalSent === "SELL" && signal.startsWith("BUY")) tradeAlert = `⚠️ CLOSE SELL\nBuy reversal confirmed against your sell.\nClose sell. Do not chase buy if entry zone passed.`;
else if (lastSignalSent === "BUY" && sellScore > buyScore && price < support) tradeAlert = `⚠️ CLOSE BUY\nSellers winning ${sellScore}-${buyScore} and support broken.\nThis is reversal, not pullback.`;
else if (lastSignalSent === "SELL" && buyScore > sellScore && price > resistance) tradeAlert = `⚠️ CLOSE SELL\nBuyers winning ${buyScore}-${sellScore} and resistance broken.\nThis is reversal, not pullback.`;
else if (lastSignalSent === "BUY" && sellScore > buyScore) { tradeAlert = `⚠️ BUY DANGER\nDirection changing against buy, but support still holds.\nPullback or early reversal: hold, move SL to breakeven if in profit. Do not close yet.`; signal = "BUY NOW"; req.query.force = "1"; }
else if (lastSignalSent === "SELL" && buyScore > sellScore) { tradeAlert = `⚠️ SELL DANGER\nDirection changing against sell, but resistance still holds.\nPullback or early reversal: hold, move SL to breakeven if in profit. Do not close yet.`; signal = "SELL NOW"; req.query.force = "1"; }
if (tradeAlert) msg = tradeAlert + "\n\n" + msg; let sent = false;
  if (zb) { req.query.force = "1"; msg = "🔥 ZONE BREAK: " + zb.reason + "\n\n" + msg; }
    const base=candles.slice(-12,-2);const hi8=Math.max(...base.map(c=>c.high));const lo8=Math.min(...base.map(c=>c.low));let flips=0;for(let i=1;i<base.length;i++){if((base[i].close>base[i].open)!==(base[i-1].close>base[i-1].open))flips++}const wasChoppy=(hi8-lo8)<atr*2.8&&flips>=5&&Math.abs(base[base.length-1].close-base[0].close)<atr*1.2;
  let trapUp=0,realUp=0,trapDn=0,realDn=0;for(let i=15;i<candles.length-5;i++){const b=candles.slice(i-10,i);const h=Math.max(...b.map(c=>c.high));const l=Math.min(...b.map(c=>c.low));if(h-l>atr*2.8)continue;const c=candles[i];const nxt=candles.slice(i+1,i+4);if(c.close>h){if(nxt.some(x=>x.close<h))trapUp++;else realUp++;i+=3;}else if(c.close<l){if(nxt.some(x=>x.close>l))trapDn++;else realDn++;i+=3;}}
  const nextSup=zonesAll.filter(z=>z.type==="support"&&z.price<lo8).sort((a,b)=>b.price-a.price)[0];const nextRes=zonesAll.filter(z=>z.type==="resistance"&&z.price>hi8).sort((a,b)=>a.price-b.price)[0];
  if(wasChoppy&&last.close<=hi8&&last.close>=lo8){signal="WAIT";msg=`🌀 CHOPPY MARKET\n${f(lo8)} - ${f(hi8)}\n⏳ WAIT breakout close above ${f(hi8)} or below ${f(lo8)}`;}
  if(wasChoppy&&prevC.close<=hi8&&last.close>hi8){signal="WAIT";msg=`🚀 CHOPPY ZONE BROKEN UP\n${f(lo8)} - ${f(hi8)}\nPast up breaks: ${trapUp} traps / ${realUp} real\n👀 BUY bias, wait confirmation close above ${f(hi8)}`;}
  if(wasChoppy&&prevC.close>=lo8&&last.close<lo8){signal="WAIT";msg=`🔻 CHOPPY ZONE BROKEN DOWN\n${f(lo8)} - ${f(hi8)}\nPast down breaks: ${trapDn} traps / ${realDn} real\n👀 SELL bias, wait confirmation close below ${f(lo8)}`;}
  if(wasChoppy&&last.high>hi8&&last.close<hi8){signal="WAIT";msg=`⚠️ FALSE BREAK UP\nBack inside ${f(lo8)} - ${f(hi8)}\nPast up breaks: ${trapUp} traps / ${realUp} real\n❌ NO BUY, wait SELL confirmation`;}
  if(wasChoppy&&last.low<lo8&&last.close>lo8){signal="WAIT";msg=`⚠️ FALSE BREAK DOWN\nBack inside ${f(lo8)} - ${f(hi8)}\nPast down breaks: ${trapDn} traps / ${realDn} real\n❌ NO SELL, wait BUY confirmation`;}
  if(wasChoppy&&prevC.close>hi8&&last.close>hi8&&buyScore>sellScore){signal="BUY NOW";msg=`✅ BUY NOW\nChoppy zone ${f(lo8)} - ${f(hi8)} broken UP confirmed\n🎯 Target ${nextRes?f(nextRes.price):f(hi8+(hi8-lo8))}`;}
  if(wasChoppy&&prevC.close<lo8&&last.close<lo8&&sellScore>buyScore){signal="SELL NOW";msg=`✅ SELL NOW\nChoppy zone ${f(lo8)} - ${f(hi8)} broken DOWN confirmed\n🎯 Target ${nextSup?f(nextSup.price):f(lo8-(hi8-lo8))}`;}
    if(wasChoppy&&(hi8-lo8)>atr*1.2&&last.high>=hi8-atr*0.3&&last.close<hi8&&last.close<last.open&&last.high-Math.max(last.open,last.close)>Math.abs(last.close-last.open)*0.5){signal="SELL NOW";msg=`🔻 SELL RANGE - TOP OF CHOPPY\nEntry ${f(price)}\n🎯 TP1 ${f((hi8+lo8)/2)}  TP2 ${f(lo8)}\n🛑 SL ${f(hi8+atr*0.5)}`;}
  if(wasChoppy&&(hi8-lo8)>atr*1.2&&last.low<=lo8+atr*0.3&&last.close>lo8&&last.close>last.open&&Math.min(last.open,last.close)-last.low>Math.abs(last.close-last.open)*0.5){signal="BUY NOW";msg=`🚀 BUY RANGE - BOTTOM OF CHOPPY\nEntry ${f(price)}\n🎯 TP1 ${f((hi8+lo8)/2)}  TP2 ${f(hi8)}\n🛑 SL ${f(lo8-atr*0.5)}`;}   if(prevC.close<prevC.open&&last.close>last.open&&last.open<=prevC.close&&last.close>=prevC.open&&(wasChoppy?last.low<=lo8+atr*0.5:zonesAll.some(z=>z.type==="support"&&Math.abs(price-z.price)<atr))){signal="BUY NOW";msg=`🚀 BUY NOW - BULLISH ENGULFING\nSellers defeated at ${f(prevC.low)}\nEntry ${f(price)}\n🎯 TP ${wasChoppy?f(hi8):nextRes?f(nextRes.price):f(price+atr*2)}\n🛑 SL ${f(Math.min(prevC.low,last.low)-atr*0.3)}`;}
  if(prevC.close>prevC.open&&last.close<last.open&&last.open>=prevC.close&&last.close<=prevC.open&&(wasChoppy?last.high>=hi8-atr*0.5:zonesAll.some(z=>z.type==="resistance"&&Math.abs(price-z.price)<atr))){signal="SELL NOW";msg=`🔻 SELL NOW - BEARISH ENGULFING\nBuyers defeated at ${f(prevC.high)}\nEntry ${f(price)}\n🎯 TP ${wasChoppy?f(lo8):nextSup?f(nextSup.price):f(price-atr*2)}\n🛑 SL ${f(Math.max(prevC.high,last.high)+atr*0.3)}`;}
  if(wasChoppy&&prevC.high>hi8&&prevC.close<hi8&&last.close<last.open&&last.close<prevC.low){signal="SELL NOW";msg=`🔻 SELL NOW - FALSE BREAK UP\nBuyers trapped above ${f(hi8)}\n🎯 Target ${f(lo8)}${nextSup?" then "+f(nextSup.price):""}`;}
  if(wasChoppy&&prevC.low<lo8&&prevC.close>lo8&&last.close>last.open&&last.close>prevC.high){signal="BUY NOW";msg=`🚀 BUY NOW - FALSE BREAK DOWN\nSellers trapped below ${f(lo8)}\n🎯 Target ${f(hi8)}${nextRes?" then "+f(nextRes.price):""}`;}
  const now = new Date(), dayNum = now.getUTCDay(), hr = now.getUTCHours();
const marketOpen = !(dayNum === 6 || (dayNum === 0 && hr < 22));
  
  const min=new Date().getUTCMinutes();if(!((min>=0&&min<=2)||(min>=30&&min<=32))&&!req.query.manual)return res.status(200).json({skipped:true,min});const tg=await sendTelegram(msg);
    sent = tg.ok; console.log("Telegram result", JSON.stringify(tg));
 if (sent) await saveSignal(signal);  
  return res.status(200).json({ signal, price, ema, rsi, atr, support, resistance, plan,debug: { prev, last, nearSupport, body, lowerWick, buyScore, sellScore }, sent, force: req.query.force, marketOpen, hr, min: now.getUTCMinutes(), candle: last.time });
}
