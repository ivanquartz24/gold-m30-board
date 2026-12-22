export default async function handler(req, res) {
  const tdKey = process.env.TWELVEDATA_API_KEY;
  const tgToken = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;

  async function sendTelegram(text) {
    const r = await fetch(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text })
    });
    return r.json();
  }

  if (req.query.test === "1") {
    const tg = await sendTelegram("Gold M30 Board test OK. Telegram alerts connected.");
    return res.status(200).json({ test: true, telegram: tg.ok });
  }

  const url = `https://api.twelvedata.com/time_series?symbol=XAU/USD&interval=30min&outputsize=100&apikey=${tdKey}`;
  const data = await (await fetch(url)).json();
  if (!data.values) return res.status(500).json(data);

  const candles = data.values.reverse().map(v => ({
    time: v.datetime,
    open: +v.open, high: +v.high, low: +v.low, close: +v.close
  }));
  const closes = candles.map(c => c.close);

  let ema = closes[0];
  const k = 2 / (50 + 1);
  for (const c of closes) ema = c * k + ema * (1 - k);

  let gains = 0, losses = 0;
  for (let i = closes.length - 14; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gains += d; else losses -= d;
  }
  const rsi = losses === 0 ? 100 : 100 - 100 / (1 + gains / losses);

  const last = candles[candles.length - 2];
  const price = last.close;
  let signal = "NO SETUP";
  if (price > ema && rsi >= 50 && rsi <= 65 && last.close > last.open) signal = "BUY WATCH";
  if (price < ema && rsi <= 50 && rsi >= 35 && last.close < last.open) signal = "SELL WATCH";

  const msg = `GOLD M30 ${signal}\nPrice: ${price.toFixed(2)}\nEMA50: ${ema.toFixed(2)}\nRSI14: ${rsi.toFixed(1)}\nCandle: ${last.time}`;
  let sent = false;
  if (signal !== "NO SETUP" || req.query.force === "1") {
    const tg = await sendTelegram(msg);
    sent = tg.ok;
  }
  return res.status(200).json({ signal, price, ema, rsi, sent });
}
