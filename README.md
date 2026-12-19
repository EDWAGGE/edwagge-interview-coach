# Edwagge: practise your job interview out loud

![Edwagge sign-in screen](docs/app-screenshot.png)

**Live app:** https://edwagge-studio.edwagge-studio.workers.dev

Edwagge helps people prepare for job interviews. You upload your CV, then either ask the questions yourself and hear answers written from your own background, or let the app interview you and give feedback afterwards.

## What it does

- **Profile:** upload your CV (PDF or text) and add notes about yourself. Everything is kept private to your account.
- **Practise:** ask a question out loud or by typing. The app writes an answer in the first person, using your CV, and you can ask for it shorter, simpler or with more detail.
- **Interview:** a spoken conversation with an AI interviewer. It listens while you talk, remembers what was said, and gives you feedback at the end.
- **Saved:** every answer and interview is kept so you can review it later.

## The hard problems

- **Hearing a candidate in real time.** The app decides when someone has stopped speaking, by listening to the sound level rather than waiting for a fixed silence. It is tuned to catch whispers, and it ignores the interviewer's voice so it does not hear itself.
- **Keeping the conversation coherent.** Every answer is built from the CV, the "About you" notes and everything said so far, so follow-up questions still make sense.
- **Keeping answers private.** The AI keys stay on the server. Each user's CV and answers are only visible to that user.
- **Keeping it free to run.** Daily limits per user stop one person using up the shared AI budget.

## How it is built

- **Front end:** plain HTML, CSS and JavaScript, with no build step.
- **Accounts and database:** [Supabase](https://supabase.com) (sign-in, saved data and daily usage limits). The database rules are in `supabase/schema.sql`.
- **AI server:** a Supabase Edge Function in `supabase/functions/ai/`. It keeps the AI keys secret on the server, so they never reach the browser.
- **AI models:** Google Gemini for the live interview and Groq for written answers.
- **Hosting:** [Cloudflare Workers](https://workers.cloudflare.com), serving the static files.
- **CV reading:** [PDF.js](https://mozilla.github.io/pdf.js/), in `vendor/`.

## Privacy and safety

- Your CV and answers are only visible to you.
- Secret keys are never stored in this code. Only public keys, which are designed to be shared, appear in `config.js`.
- The app is for preparation, not for use during a real interview.

## Running it yourself

1. Create a free [Supabase](https://supabase.com) project and run `supabase/schema.sql` in its SQL editor.
2. Put your project URL and public key in `config.js`.
3. Deploy `supabase/functions/ai/` as an Edge Function and add your AI keys as its secrets.
4. Serve the folder with any static host, or run `python -m http.server 5500` and open http://localhost:5500.

## Status

A working version used by testers. Still being improved: spoken interview timing, and sign-in with Google.

Built by Akorede Ayomide.
