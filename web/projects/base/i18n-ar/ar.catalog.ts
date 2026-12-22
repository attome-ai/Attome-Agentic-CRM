// Arabic catalog for @attome/base — mirrors i18n/en.catalog.ts key-for-key.
// Base-owned namespaces only (NGB-5.2, D-761); the xrm and host layers keep
// their own Arabic catalogs beside their English ones.

export const ar = {
  qrImage: { alt: 'رمز QR لمسحه بتطبيق المصادقة' },
  recoveryCodes: { copy: 'نسخ الرموز', copied: 'تم النسخ', download: 'تنزيل الرموز' },
  // NGB-3.2/3.3 — mirrors the `dialog` namespace in en.catalog.ts key-for-key.
  dialog: {
    confirmTitle: 'تأكيد الإجراء',
    cancel:       'إلغاء',
    confirm:      'تأكيد',
    save:         'حفظ',
    errorTitle:   'فشل الإجراء',
    close:        'إغلاق',
    emptyValue:   'لا يمكن أن تكون القيمة فارغة.',
  },
// NGB-2.3 / OD-8 — mirrors the `errors` namespace in en.catalog.ts key-for-key.
  errors: {
  validation:                   'يرجى التحقق من الحقول المميّزة.',
  not_found:                    'لم يعد هذا العنصر موجودًا.',
  unauthorized:                 'انتهت صلاحية جلستك. يرجى تسجيل الدخول من جديد.',
  forbidden:                    'ليس لديك صلاحية للقيام بذلك.',
  conflict:                     'قام شخص آخر بالتغيير أولًا. أعد التحميل ثم حاول مرة أخرى.',
  version_conflict:             'قام شخص آخر بتعديل هذا السجل. أعد التحميل ثم حاول مرة أخرى.',
  internal:                     'حدث خطأ في الخادم. يرجى المحاولة مرة أخرى.',
  reauth_required:              'يرجى تأكيد هويتك للمتابعة.',
  rate_limited:                 'عدد الطلبات كبير جدًا. يرجى الانتظار قليلًا ثم المحاولة مرة أخرى.',
  unavailable:                  'الخدمة غير متاحة مؤقتًا. يرجى المحاولة بعد قليل.',
  payload_too_large:            'حجم الملف أو الطلب كبير جدًا.',
  feature_hidden:               'هذه الميزة غير متوفرة في هذا التنصيب.',
  idempotency_conflict:         'أُرسل هذا الطلب سابقًا بمحتوى مختلف.',
  idempotency_outcome_unknown:  'قد تكون المحاولة السابقة قد اكتملت. تحقق من السجل قبل إعادة المحاولة.',
  idempotency_replay_unavailable: 'هذا الطلب مكتمل بالفعل.',
  rule_violation:               'رفضت إحدى قواعد العمل هذا التغيير.',
  transition_not_allowed:       'هذا التغيير في الحالة غير مسموح.',
  authoring_locked:             'تحرير الإعدادات معطّل في هذا التنصيب.',
  read_only:                    'النظام للقراءة فقط حاليًا. يمكنك الاطلاع على البيانات، وسيعود الحفظ قريبًا.',
  unknown:                      'حدث خطأ غير متوقع.',
  too_many_pages:               'هذه القائمة كبيرة جدًا لتحميلها بالكامل. ضيّق البحث أو استخدم عرضًا مُرشّحًا.',
  changeset_required:           'يجب تسجيل هذا التغيير في مجموعة تغييرات مفتوحة. افتح مجموعة تغييرات أو اخترها ثم حاول مرة أخرى.',
  changeset_ambiguous:          'لديك أكثر من مجموعة تغييرات مفتوحة. اختر المجموعة التي يُسجَّل فيها هذا التغيير ثم حاول مرة أخرى.',
  changeset_not_open:           'مجموعة التغييرات المختارة مغلقة أو لم تعد موجودة. اختر مجموعة تغييرات مفتوحة ثم حاول مرة أخرى.',
  layer_mismatch:               'هذا العنصر مملوك لطبقة أخرى ولا يمكن تغييره هنا. غيّره ضمن مجموعة تغييرات للطبقة المالكة له.',
  hard_delete_not_recordable:   'لا يمكن تسجيل الحذف النهائي في مجموعة تغييرات. قم بإيقاف العنصر بدلًا من ذلك.',
},
  auth: {
    back:       'رجوع',
    signingIn:  'جاري تسجيل الدخول…',
    signInWith: 'تسجيل الدخول باستخدام',
    or:         'أو',
    error:      'فشل تسجيل الدخول. حاول مرة أخرى.',
  },
  forgotPassword: {
    back:      'العودة لتسجيل الدخول',
    title:     'نسيت كلمة المرور؟',
    subtitle:  'أدخل البريد الإلكتروني لحسابك وسنرسل لك رابط إعادة التعيين.',
    emailLabel:'البريد الإلكتروني',
    submit:    'إرسال رابط إعادة التعيين',
    sending:   'جاري الإرسال…',
    sentTitle: 'تحقق من بريدك الوارد',
    sentBody:  'إذا كان هناك حساب مرتبط بهذا البريد، فسيصلك رابط إعادة التعيين.',
    error:     'حدث خطأ ما. يرجى المحاولة مرة أخرى.',
  },
  resetPassword: {
    back:          'العودة لتسجيل الدخول',
    title:         'تعيين كلمة مرور جديدة',
    subtitle:      'اختر كلمة مرور جديدة لحسابك.',
    passwordLabel: 'كلمة المرور الجديدة',
    confirmLabel:  'تأكيد كلمة المرور',
    // Full CLDR Arabic plural categories (zero/one/two/few/many/other) —
    // deliberately not just "other", to actually exercise the formatter
    // and its Arabic plural-rule handling, not just parse a passthrough.
    minLength: '{count, plural, zero {لا حاجة لأي حرف} one {حرف واحد على الأقل} two {حرفان على الأقل} few {# أحرف على الأقل} many {# حرفًا على الأقل} other {# حرف على الأقل}}',
    submit:        'إعادة تعيين كلمة المرور',
    submitting:    'جاري إعادة التعيين…',
    mismatch:      'كلمتا المرور غير متطابقتين.',
    invalidLink:   'رابط إعادة التعيين هذا غير صالح أو منتهي الصلاحية أو تم استخدامه بالفعل. يرجى طلب رابط جديد.',
    doneTitle:     'تم تحديث كلمة المرور',
    doneBody:      'يمكنك الآن تسجيل الدخول بكلمة المرور الجديدة.',
    signInLink:    'الذهاب لتسجيل الدخول',
    error:         'حدث خطأ ما. يرجى المحاولة مرة أخرى.',
  },
  verifyEmail: {
    back:        'العودة لتسجيل الدخول',
    verifying:   'جاري التحقق من بريدك الإلكتروني…',
    doneTitle:   'تم التحقق من البريد الإلكتروني',
    doneBody:    'تم التحقق من عنوان بريدك الإلكتروني.',
    signInLink:  'الذهاب لتسجيل الدخول',
    invalidLink: 'رابط التحقق هذا غير صالح أو منتهي الصلاحية أو تم استخدامه بالفعل.',
  },
  // D-510 — انظر en.catalog.ts (نافذة تأكيد الهوية، attome-auth 2.1d)
  stepUp: {
    title: 'تأكيد هويتك',
    intro: 'أكّد هويتك مرة أخرى من أجل {operation}.',
    operation: {
      identity_link: 'ربط طريقة تسجيل دخول',
      api_key_create: 'إنشاء مفتاح API',
      default: 'المتابعة',
    },
    chooseFactor: 'التأكيد باستخدام',
    factor: { password: 'كلمة المرور', totp: 'رمز تطبيق المصادقة', recovery_code: 'رمز الاسترداد' },
    verify: 'تأكيد', verifying: 'جاري التأكيد…', cancel: 'إلغاء', close: 'إغلاق',
    federatedIntro: 'أكّد باستخدام مزوّد تسجيل دخول مرتبط بحسابك.',
    usePasskey: 'استخدام مفتاح مرور',
    providersLoading: 'جاري تحميل مزوّدي تسجيل الدخول…',
    noProviders: 'لا يتوفر مزوّد تسجيل دخول مرتبط.',
    continueWith: 'المتابعة باستخدام {provider}',
    enrollmentRequired: 'أعدّ تطبيق مصادقة في إعدادات الأمان أولاً، ثم حاول مرة أخرى.',
    failed: 'لم تنجح العملية. تحقق مما أدخلته وحاول مرة أخرى.',
    tooManyAttempts: 'محاولات كثيرة جداً. انتظر بضع دقائق وحاول مرة أخرى.',
  },
  // C4-T2 — منتقي الإشارات في محررات النص.
  // Q8-T9: the warning a minute before an idle sign-out.
  idleWarning: {
    text: '{seconds, plural, zero {سيُسجَّل خروجك الآن لعدم النشاط.} one {سيُسجَّل خروجك بعد ثانية واحدة لعدم النشاط.} two {سيُسجَّل خروجك بعد ثانيتين لعدم النشاط.} few {سيُسجَّل خروجك بعد # ثوانٍ لعدم النشاط.} many {سيُسجَّل خروجك بعد # ثانية لعدم النشاط.} other {سيُسجَّل خروجك بعد # ثانية لعدم النشاط.}}',
    stay: 'البقاء مسجلًا للدخول',
  },
  mentionPicker: {
    label: 'أشر إلى شخص أو فريق أو سجل',
    searching: 'جارٍ البحث…',
    none: 'لا توجد نتائج',
    kind: {
      user: 'شخص',
      team: 'فريق',
      record: 'سجل',
    },
  },
};
