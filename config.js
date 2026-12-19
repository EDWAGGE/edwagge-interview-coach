/* Fill in the two Supabase values to switch accounts on. Until then the app works without them.
   Both values are public by design: the database locks protect the data, not this key.
   NEVER put a key that starts with sb_secret_, or the service_role key, in this file. */
window.APP_CONFIG = {
  SUPABASE_URL: 'https://mkivgwyluzfhycwjpolh.supabase.co',        // e.g. https://abcdxyz.supabase.co
  SUPABASE_ANON_KEY: 'sb_publishable_CGymQnz-bAmY2oA-9yAALg_GP6HhKWK',   // the "publishable" key (starts with sb_publishable_)
  SHARED_AI: true,         // true: everyone uses the app's own Groq key, kept on the server, with daily limits
  EMAIL_SIGNIN: true,      // also allow email and password (Supabase needs an email sender to reach everybody)
  GUESTS: true,            // people can try the app without an email (needs Anonymous sign-ins switched on in Supabase)
  GOOGLE_CLIENT_ID: '577379364442-ld4uvpfqi6dle2e4pehtovap2a15pg0s.apps.googleusercontent.com', // public by design
  PLANS: {
    free: { name: 'Free', answers: 10, voice: 20, interviews: 1, price: '₦0' },
    pro:  { name: 'Pro',  answers: 400, voice: 400, interviews: 10, price: '₦2,500' }   // placeholder price, change before launch
  }
};
