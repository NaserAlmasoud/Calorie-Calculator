/*
 * إعدادات الاتصال بقاعدة البيانات (Supabase).
 * انسخ القيمتين من: Supabase → Project Settings → API
 *   - Project URL        → SUPABASE_URL
 *   - anon public key    → SUPABASE_ANON_KEY
 * مفتاح anon مصمم ليكون علنياً في الموقع؛ الحماية تأتي من قواعد Row Level Security.
 * إذا تُركت القيم فارغة يعمل الموقع بدون حسابات ويحفظ البيانات في المتصفح فقط.
 */
window.APP_CONFIG = {
  SUPABASE_URL: '',
  SUPABASE_ANON_KEY: '',
};
