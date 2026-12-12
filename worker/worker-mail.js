// Kismet Career: sends the quiz report by email and (optionally) adds the person to the Kit newsletter.
// Deploy as a separate Cloudflare Worker with the route  kismetcareer.com/api/*
// Secrets/variables (Worker → Settings → Variables and secrets):
//   RESEND_API_KEY  (secret)  your Resend API key
//   FROM            (text)    e.g.  Kismet Career <report@kismetcareer.com>
//   FEEDBACK_TO     (text)    the inbox that should receive visitor feedback
//   KIT_API_KEY     (secret)  Kit v4 API key (Kit → Settings → Developer → API keys)
const KIT_FORM_ID = 10310012;
const KIT_FORM_URL = 'https://app.kit.com/forms/' + KIT_FORM_ID + '/subscriptions';
const ALLOWED_ORIGINS = ['https://kismetcareer.com', 'https://www.kismetcareer.com'];
const MAX_PER_IP_PER_HOUR = 5;
const hits = new Map(); // best-effort, per isolate; add a Cloudflare rate-limit rule for real protection

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Only allow links to O*NET OnLine, so the form cannot be used to send other links from our domain.
const cleanLinks = t => t.replace(/https?:\/\/\S+/g, u => (u.startsWith('https://www.onetonline.org/') ? u : ''));

function json(body, status, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'access-control-allow-origin': origin || ALLOWED_ORIGINS[0],
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
    },
  });
}

function toHtml(text, subscribed) {
  const lines = text.split('\n');
  const body = lines.map(l => {
    if (!l.trim()) return '<div style="height:10px"></div>';
    const linked = esc(l).replace(/(https:\/\/www\.onetonline\.org\/\S+)/g, '<a href="$1" style="color:#2a44d4">details</a>');
    return '<div style="margin:0 0 4px">' + linked + '</div>';
  }).join('');
  return '<div style="font:16px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;color:#17130f;max-width:600px;margin:0 auto;padding:24px">' +
    '<div style="background:#ffcf3a;padding:18px 20px;border-radius:12px;font-weight:800;font-size:22px;margin-bottom:20px">Your Kismet Career report</div>' +
    body +
    '<p style="margin-top:24px"><a href="https://kismetcareer.com" style="color:#2a44d4">Retake the quiz at kismetcareer.com</a></p>' +
    '<p style="font-size:13px;color:#5d574f;border-top:1px solid #e5e2dc;padding-top:14px">You got this email because you asked for your report on kismetcareer.com. This is a self-reflection tool, not professional career advice.' +
    (subscribed ? ' You are also on the weekly Kismet Career newsletter. Every newsletter has an unsubscribe link at the bottom, and you can leave anytime.' : '') + '</p></div>';
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get('origin') || '';
    const okOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : null;
    if (req.method === 'OPTIONS') return json({}, 204, okOrigin);
    const path = url.pathname;
    if ((path !== '/api/report' && path !== '/api/feedback') || req.method !== 'POST') return json({ error: 'not found' }, 404, okOrigin);
    if (!okOrigin) return json({ error: 'forbidden' }, 403);

    const ip = req.headers.get('cf-connecting-ip') || 'x';
    const now = Date.now();
    const recent = (hits.get(ip) || []).filter(t => now - t < 3600e3);
    if (recent.length >= MAX_PER_IP_PER_HOUR) return json({ error: 'too many requests' }, 429, okOrigin);
    recent.push(now); hits.set(ip, recent);

    let data;
    try { data = await req.json(); } catch { return json({ error: 'bad json' }, 400, okOrigin); }
    const email = String(data.email || '').trim();
    const report = cleanLinks(String(data.report || '')).slice(0, 6000);
    const type = String(data.type || 'Your results').slice(0, 80).replace(/[\r\n]/g, ' ');
    if (data.website) return json({ ok: true }, 200, okOrigin); // honeypot field filled = bot

    if (path === '/api/feedback') {
      if (!env.FEEDBACK_TO) return json({ error: 'not configured' }, 500, okOrigin);
      const rating = Math.max(0, Math.min(5, parseInt(data.rating, 10) || 0));
      const off = (Array.isArray(data.off) ? data.off : []).slice(0, 10).map(x => String(x).slice(0, 40));
      const note = String(data.text || '').slice(0, 1500);
      const lines = ['Rating: ' + (rating ? rating + ' of 5' : 'none'), 'Felt off: ' + (off.join(', ') || 'nothing'),
        'Career type: ' + type, 'Recommended move: ' + String(data.rec || '').slice(0, 20), 'Took deep-dive: ' + (data.deep ? 'yes' : 'no'), '', 'Note:', note || '(none)'];
      const fr = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ from: env.FROM || 'Kismet Career <report@kismetcareer.com>', to: [env.FEEDBACK_TO],
          subject: 'Kismet feedback: ' + (rating ? rating + '/5' : 'note') + (off.length ? ' (' + off.length + ' issues)' : ''),
          text: lines.join('\n'), html: '<pre style="font:15px/1.5 sans-serif;white-space:pre-wrap">' + esc(lines.join('\n')) + '</pre>' }),
      });
      return json({ ok: fr.ok }, fr.ok ? 200 : 502, okOrigin);
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return json({ error: 'bad email' }, 400, okOrigin);
    if (!report.startsWith('My Kismet Career report')) return json({ error: 'bad report' }, 400, okOrigin);

    let subscribed = false, kit = 'skipped';
    if (data.subscribe === true) {
      try {
        if (env.KIT_API_KEY) {
          // Kit v4: create (or update) the subscriber, then add them to the form so the form's confirmation email goes out.
          const h = { 'X-Kit-Api-Key': env.KIT_API_KEY, 'content-type': 'application/json', accept: 'application/json' };
          const c = await fetch('https://api.kit.com/v4/subscribers', { method: 'POST', headers: h, body: JSON.stringify({ email_address: email }) });
          const f = await fetch('https://api.kit.com/v4/forms/' + KIT_FORM_ID + '/subscribers', { method: 'POST', headers: h, body: JSON.stringify({ email_address: email, referrer: 'https://kismetcareer.com/' }) });
          kit = 'create ' + c.status + ', form ' + f.status;
          subscribed = f.ok;
        } else {
          const r = await fetch(KIT_FORM_URL, { method: 'POST', body: new URLSearchParams({ email_address: email }) });
          kit = 'form-post ' + r.status;
          subscribed = r.ok;
        }
      } catch (e) { kit = 'error ' + e.message; }
      console.log('kit signup', kit);
    }
    const send = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: env.FROM || 'Kismet Career <report@kismetcareer.com>',
        to: [email],
        subject: 'Your career report: ' + type,
        html: toHtml(report, subscribed),
        text: report,
      }),
    });

    if (!send.ok) { console.log('resend failed', send.status, await send.text()); return json({ error: 'send failed', resend: send.status, subscribed, kit }, 502, okOrigin); }
    return json({ ok: true, subscribed, kit }, 200, okOrigin);
  },
};
