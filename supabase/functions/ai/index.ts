// Supabase Edge Function "ai" (code that runs on the server, not in the browser).
// 1. Deletes an account when its owner asks.
// 2. Only when GROQ_API_KEY is set: answers and hears for signed-in people with the app's own Groq key, within daily limits.
// 3. Only when GEMINI_API_KEY is set: gives a signed-in person a short-lived pass for one spoken interview, and writes the notes afterwards.
// The browser never sees a secret key. Every request must carry a valid sign-in.
import { createClient } from 'npm:@supabase/supabase-js@2';

const env = (name: string) => Deno.env.get(name) ?? '';
const GROQ = 'https://api.groq.com/openai/v1';
const CHAT_MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'];
const STT_MODELS = ['whisper-large-v3', 'whisper-large-v3-turbo'];
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
const LIVE_MODELS = ['gemini-live-1', 'gemini-4-live'];
const TEXT_MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite'];
type Kind = 'answer' | 'voice' | 'helper' | 'interview' | 'review';
const LIMITS: Record<string, Record<Kind | 'audio', number>> = {
  free: { answer: 10, voice: 20, helper: 80, audio: 1500, interview: 1, review: 3 },
  pro: { answer: 400, voice: 400, helper: 1600, audio: 14400, interview: 10, review: 30 },
};
const ALL_DAY = Number(env('DAILY_TOTAL')) || 2000; // the most AI requests the whole app may make in a day
const MAX_AUDIO = 10 * 1024 * 1024;

const cors = {
  'Access-Control-Allow-Origin': env('ALLOWED_ORIGIN') || 'https://edwagge-studio.edwagge-studio.workers.dev',
  'Access-Control-Allow-Headers': 'authorization, content-type, x-client-info, apikey',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Vary': 'Origin',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } });

// Supabase is replacing its old server key with new ones; this accepts whichever the project has.
function serverKey() {
  try { const k = JSON.parse(env('SUPABASE_SECRET_KEYS')).default; if (k) return k; } catch { /* older project */ }
  return env('SUPABASE_SERVICE_ROLE_KEY');
}

// Only the fields we expect are passed on, each within a sensible size.
function cleanChat(b: any, helper: boolean) {
  if (!Array.isArray(b?.messages) || !b.messages.length || b.messages.length > 40) return null;
  const messages = [];
  let size = 0;
  for (const m of b.messages) {
    if (!['system', 'user', 'assistant'].includes(m?.role) || typeof m.content !== 'string') return null;
    size += m.content.length;
    messages.push({ role: m.role, content: m.content });
  }
  if (size > (helper ? 12000 : 60000)) return null;
  const out: Record<string, unknown> = {
    model: helper ? CHAT_MODELS[1] : CHAT_MODELS.includes(b.model) ? b.model : CHAT_MODELS[0],
    messages,
    temperature: Math.min(1, Math.max(0, Number(b.temperature) || 0)),
    reasoning_effort: 'low',
    max_completion_tokens: helper ? 1200 : 2500,
  };
  if (b.stream === true && !helper) out.stream = true;
  if (b.response_format?.type === 'json_object') out.response_format = { type: 'json_object' };
  return out;
}

// A pass that works for one interview only and then stops by itself. The real key never leaves the server.
async function interviewPass(key: string, b: any) {
  const mins = Math.min(30, Math.max(5, Number(b?.mins) || 10));
  const model = LIVE_MODELS.includes(b?.model) ? b.model : LIVE_MODELS[0];
  const until = new Date(Date.now() + (mins + 5) * 60000).toISOString();
  const r = await fetch(GEMINI + '/auth_tokens', { method: 'POST', headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ uses: 5, expireTime: until, newSessionExpireTime: until, bidiGenerateContentSetup: { model: 'models/' + model }, fieldMask: 'model' }) }); // a few uses, so a dropped line can be picked up
  if (!r.ok) { console.error('gemini pass', r.status, (await r.text()).slice(0, 300)); return { status: r.status }; }
  return { status: 200, token: (await r.json()).name, model };
}

async function interviewNotes(key: string, system: string, user: string) {
  let status = 502;
  for (const model of TEXT_MODELS) {
    const r = await fetch(`${GEMINI}/models/${model}:generateContent`, { method: 'POST', headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }] }) });
    if (r.ok) {
      const parts = (await r.json()).candidates?.[0]?.content?.parts ?? [];
      const text = parts.filter((p: any) => !p.thought).map((p: any) => p.text ?? '').join('').trim();
      if (text) return { status: 200, text };
    } else { status = r.status; console.error('gemini notes', model, r.status, (await r.text()).slice(0, 300)); }
  }
  return { status };
}

async function handle(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Not allowed.' }, 405);
  const admin = createClient(env('SUPABASE_URL'), serverKey(), { auth: { persistSession: false, autoRefreshToken: false } });

  // who is asking?
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data } = token ? await admin.auth.getUser(token) : { data: { user: null } };
  const user = data?.user;
  if (!user) return json({ error: 'Please sign in again.' }, 401);

  const kind = new URL(req.url).searchParams.get('kind') ?? '';

  if (kind === 'delete-account') {
    const body = await req.json().catch(() => ({}));
    if (body?.confirm !== 'DELETE') return json({ error: 'Not confirmed.' }, 400);
    const { error } = await admin.auth.admin.deleteUser(user.id); // their CV, notes, answers and usage go with it
    return error ? json({ error: 'Could not delete the account. Please try again.' }, 500) : json({ ok: true });
  }

  // the interview never connected, so it should not count (the database allows this a few times a day)
  if (kind === 'interview-failed') { await admin.rpc('refund_interview', { p_user: user.id }); return json({ ok: true }); }

  const use = new Map<string, Kind>([['chat', 'answer'], ['assist', 'helper'], ['stt', 'voice'], ['stt-part', 'helper'], ['interview', 'interview'], ['review', 'review']]).get(kind);
  if (!use) return json({ error: 'Unknown request.' }, 400);

  if (use === 'interview' || use === 'review') {
    const key = env('GEMINI_API_KEY');
    if (!key) return json({ error: 'Interviews are not switched on yet.' }, 503);
    const b = await req.json().catch(() => null);
    const system = String(b?.system ?? ''), text = String(b?.user ?? '');
    if (use === 'review' && (!system || !text || system.length > 5000 || text.length > 190000)) return json({ error: 'That interview is too long to review.' }, 413);
    const { data: who } = await admin.from('profiles').select('plan').eq('id', user.id).maybeSingle();
    const most = (LIMITS[who?.plan ?? 'free'] ?? LIMITS.free)[use];
    const { data: ok, error: bad } = await admin.rpc('reserve_usage', { p_user: user.id, p_kind: use, p_limit: most, p_total: ALL_DAY });
    if (bad) return json({ error: 'Something went wrong. Please try again.' }, 500);
    if (ok === 'limit') return json({ error: use === 'interview' ? 'You have had today\'s interview. You can have another one tomorrow.' : 'You have used today\'s interview notes. They reset tomorrow.' }, 429);
    if (ok !== 'ok') return json({ error: 'The app is very busy today. Please try again tomorrow.' }, 429);
    const out: any = await (use === 'interview' ? interviewPass(key, b) : interviewNotes(key, system, text)).catch((e) => { console.error(e); return { status: 502 }; });
    if (out.status === 200) return json(out);
    await admin.rpc('release_usage', { p_user: user.id, p_kind: use });
    return json({ error: out.status === 429 ? 'Interviews are fully booked for now. Please try again later or tomorrow.' : 'The interview service had a problem. Please try again.' }, out.status === 429 ? 429 : 502);
  }

  const groqKey = env('GROQ_API_KEY');
  if (!groqKey) return json({ error: 'The shared AI is not switched on.' }, 503);

  // check the request before counting it
  const audio = kind.startsWith('stt');
  let send: BodyInit;
  const headers: Record<string, string> = { Authorization: `Bearer ${groqKey}` };
  if (audio) {
    if (Number(req.headers.get('content-length') ?? 0) > MAX_AUDIO + 20000) return json({ error: 'That recording is too long. Please use a shorter one.' }, 413);
    const form = await req.formData().catch(() => null);
    const file = form?.get('file');
    if (!(file instanceof File) || !file.size) return json({ error: 'No sound arrived. Please try again.' }, 400);
    if (file.size > MAX_AUDIO) return json({ error: 'That recording is too long. Please use a shorter one.' }, 413);
    const clean = new FormData();
    const model = String(form!.get('model'));
    clean.set('file', file, file.name || 'clip.webm');
    clean.set('model', STT_MODELS.includes(model) ? model : STT_MODELS[0]);
    clean.set('language', 'en');
    clean.set('temperature', '0');
    clean.set('response_format', 'verbose_json');
    clean.set('prompt', String(form!.get('prompt') ?? '').slice(0, 900));
    send = clean;
  } else {
    const body = cleanChat(await req.json().catch(() => null), kind === 'assist');
    if (!body) return json({ error: 'That is too long. Please shorten your CV or About you.' }, 413);
    headers['content-type'] = 'application/json';
    send = JSON.stringify(body);
  }

  // what does their plan allow today?
  const { data: profile } = await admin.from('profiles').select('plan').eq('id', user.id).maybeSingle();
  const limit = LIMITS[profile?.plan ?? 'free'] ?? LIMITS.free;
  if (audio) {
    const { data: today } = await admin.from('usage').select('audio_seconds').eq('user_id', user.id).eq('day', new Date().toISOString().slice(0, 10)).maybeSingle();
    if ((today?.audio_seconds ?? 0) >= limit.audio) return json({ error: 'You have used today\'s recording time. It resets tomorrow.' }, 429);
  }
  const { data: turn, error: countError } = await admin.rpc('reserve_usage', { p_user: user.id, p_kind: use, p_limit: limit[use], p_total: ALL_DAY });
  if (countError) return json({ error: 'Something went wrong. Please try again.' }, 500); // if we cannot count, we do not spend
  if (turn === 'limit') return json({ error: use === 'voice' ? 'You have used today\'s spoken questions. You can still type.' : 'You have used today\'s answers. They reset tomorrow.' }, 429);
  if (turn !== 'ok') return json({ error: 'The app is very busy today. Please try again tomorrow.' }, 429);
  const giveBack = () => admin.rpc('release_usage', { p_user: user.id, p_kind: use });

  let r: Response;
  try {
    r = await fetch(GROQ + (audio ? '/audio/transcriptions' : '/chat/completions'), { method: 'POST', headers, body: send });
  } catch {
    await giveBack();
    return json({ error: 'The AI service did not answer. Please try again.' }, 502);
  }
  if (!r.ok) {
    console.error('groq', r.status, (await r.text()).slice(0, 300)); // for us, in the server log; never shown to users
    await giveBack();
    return json({ error: r.status === 429 ? 'The app is busy right now. Wait a minute, then try again.' : 'The AI service had a problem. Please try again.' }, r.status === 429 ? 429 : 502);
  }
  if (audio) {
    const out = await r.json();
    await admin.rpc('add_audio', { p_user: user.id, p_seconds: Math.ceil(Number(out.duration) || 0) });
    return json(out);
  }
  // passed straight through, so the answer appears word by word
  return new Response(r.body, { status: 200, headers: { ...cors, 'content-type': r.headers.get('content-type') ?? 'application/json' } });
}

Deno.serve(async (req: Request) => {
  try { return await handle(req); } catch (e) { console.error(e); return json({ error: 'Something went wrong. Please try again.' }, 500); }
});
