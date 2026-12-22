/* ============================================================
   إعدادات متجر LOCKER — الملف الوحيد اللي تعدّل فيه المفاتيح
   ------------------------------------------------------------
   1) سيب القيم فاضية = وضع تجريبي محلي (بيشتغل على جهاز واحد
      للتجربة: طلبات وحجز وبيع وأكواد وفلترة، محفوظة في المتصفح).
   2) للتشغيل الحقيقي: اعمل مشروع Supabase مجاني (الخطوات في
      دليل الـPDF و supabase/README-SUPABASE.md)، شغّل schema.sql،
      وبعدين الصق هنا:
        supabaseUrl     : Project URL  (https://xxxx.supabase.co)
        supabaseAnonKey : anon public key
      ممنوع تحط service_role key هنا أبدًا — ده مفتاح سري للسيرفر بس.
   ============================================================ */
window.LOCKER_CONFIG = {
  supabaseUrl: '',        // مثال: 'https://abcdefgh.supabase.co'
  supabaseAnonKey: '',    // anon public key من Settings > API
  whatsapp: '',           // رقم واتساب الطلبات بصيغة دولية، مثال '2010xxxxxxxx'
                          // (لو فاضي بيستخدم الرقم المحفوظ في لوحة التحكم)
  holdMinutes: 120,       // مدة حجز القطعة بعد الطلب قبل ما تتحرر لوحدها
  storeName: 'LOCKER'
};
