/*
 * إعدادات الاتصال بقاعدة البيانات (Supabase).
 * انسخ القيمتين من: Supabase → Project Settings → API
 *   - Project URL        → SUPABASE_URL
 *   - anon public key    → SUPABASE_ANON_KEY
 * مفتاح anon مصمم ليكون علنياً في الموقع؛ الحماية تأتي من قواعد Row Level Security.
 * إذا تُركت القيم فارغة يعمل الموقع بدون حسابات ويحفظ البيانات في المتصفح فقط.
 */
window.APP_CONFIG = {
  SUPABASE_URL: 'https://qtleismrdwqysbfrpdig.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InF0bGVpc21yZHdxeXNiZnJwZGlnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY5OTY3NTAsImV4cCI6MjExMjU3Mjc1MH0.rEqjuRko-tYJPL8Igo-n9nE2d4Qd7x3ydP4iSD98Qj4',
};
