// レシート画像を Claude で読み直して JSON を返す、Cloudflare Workers 用の小さな中継サーバー。
// API キーはここ(環境変数)に置き、アプリには持たせない。
// 必要な設定(Cloudflare の Variables and Secrets):
//   ANTHROPIC_API_KEY  (Secret)  Anthropic の API キー
//   ACCESS_TOKEN       (Secret)  アプリの設定画面に入れる合言葉。他人に使われないために必ず設定する
//   ALLOWED_ORIGIN     (任意)    例: https://nannatk29.github.io (CORS を絞る)
const MODEL = 'claude-haiku-5-5';

const PROMPT = `これはレシートの写真です。書かれている内容を読み取り、次の JSON だけを出力してください(説明文やコードブロックは不要)。
{
  "store": "店名(ロゴではなく印字された店名。不明なら空文字)",
  "date": "YYYY-MM-DD(不明なら空文字)",
  "total": 支払った合計金額の整数(円。外税の場合は税込の合計),
  "items": [{"name": "品名", "price": 金額の整数。値引き・クーポンは負の数}],
  "payment": {"type": "cash|credit|debit|emoney|qr|other", "service": "PayPay や Suica などのサービス名(なければ空)", "brand": "VISA|Mastercard|JCB|American Express|Diners Club(なければ空)", "last4": "カード番号の下4桁(なければ空)"}
}
ルール:
- 品目は商品の行だけ。小計・合計・税の内訳・預り金・お釣り・ポイント・日付・店舗の住所や電話番号・端末番号・従業員番号は品目にしない。
- 数量×単価の行(「2コ×単85 ¥170」など)は、1つの品目として行の金額(¥170)を使う。ガソリンなどの「数量」「単価」の行は品目にしない。
- 金額は印字どおりに。読み取れない桁を推測で補わない。
- 英語など日本語以外のレシートも同じ形式で返す。金額は円の整数。`;

const cors = (env) => ({
  'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
  'Access-Control-Allow-Headers': 'Content-Type, X-Access-Token',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
});
const json = (env, obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', ...cors(env) } });

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors(env) });
    if (request.method !== 'POST') return json(env, { error: 'POST only' }, 405);
    if (!env.ACCESS_TOKEN || request.headers.get('X-Access-Token') !== env.ACCESS_TOKEN) return json(env, { error: '合言葉が違います' }, 401);

    const buf = await request.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > 4_000_000) return json(env, { error: '画像のサイズが不正です' }, 400);
    let bin = '';
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 2000,
        messages: [{ role: 'user', content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: btoa(bin) } },
          { type: 'text', text: PROMPT },
        ] }],
      }),
    });
    if (!res.ok) return json(env, { error: `AI の呼び出しに失敗しました (${res.status})` }, 502);
    const data = await res.json();
    const text = (data.content || []).map((c) => c.text || '').join('');
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return json(env, { error: 'AI の返答を読めませんでした' }, 502);
    try { return json(env, JSON.parse(m[0])); } catch { return json(env, { error: 'AI の返答を読めませんでした' }, 502); }
  },
};
