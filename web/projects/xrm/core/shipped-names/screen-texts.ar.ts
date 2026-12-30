/** Arabic for the labels and hints of the page editor, the
 * security overview and the entity editor, whose lists are kept in code. */
export const SCREEN_TEXTS_AR: Readonly<Record<string, string>> = {
  // Words that several screens share
  Schedule: 'الجدولة', Entity: 'نوع السجل', equals: 'يساوي', Stop: 'توقف', Strategy: 'طريقة الإسناد', Subject: 'الموضوع', Locale: 'اللغة', Calendar: 'التقويم', URL: 'الرابط', Method: 'الطريقة', Operation: 'العملية', Arguments: 'المدخلات', Mode: 'الوضع',
  // Page editor
  Heading: 'عنوان', 'Page titles and section headings.': 'عناوين الصفحات والأقسام.', 'Rich text': 'نص منسق', 'Paragraphs, links and formatting.': 'فقرات وروابط وتنسيق.', Alert: 'تنبيه', 'Contextual notices and messages.': 'ملاحظات ورسائل حسب السياق.', Image: 'صورة', 'Responsive image block.': 'صورة تتكيف مع حجم الشاشة.',
  Columns: 'أعمدة', 'Build multi-column layouts.': 'تخطيط بعدة أعمدة.', 'Data table': 'جدول بيانات', 'Static or query-backed records.': 'سجلات ثابتة أو من استعلام.', Chart: 'مخطط', 'Visualize metrics and query results.': 'عرض المؤشرات ونتائج الاستعلامات.', Form: 'نموذج', 'Create or update records.': 'إنشاء السجلات أو تعديلها.', Component: 'مكوّن', 'Reusable application component.': 'مكوّن قابل لإعادة الاستخدام.',
  Basic: 'أساسي', Media: 'وسائط', Layout: 'تخطيط', Data: 'بيانات', Forms: 'نماذج', Advanced: 'متقدم',
  // Project tabs
  'Work plan': 'خطة العمل', Communications: 'المراسلات', Team: 'الفريق', Settings: 'الإعدادات',
  // Security overview
  Sharing: 'المشاركة', 'Role Access Levels': 'مستويات وصول الأدوار', MFA: 'التحقق بخطوتين',
  'The unified Role form — privilege grants, record access, assignments, and notes for one role.': 'نموذج الدور: الصلاحيات والوصول إلى السجلات والإسنادات والملاحظات لدور واحد.', "How far a role's read/write/delete reach extends, per entity (None/Team/Business Unit/Global).": 'مدى قراءة الدور وتعديله وحذفه لكل نوع سجل (لا شيء، الفريق، وحدة العمل، الكل).',
  'Per-field read grants for sensitive attributes, assigned to roles.': 'صلاحيات قراءة الحقول الحساسة، تُسند إلى الأدوار.', 'Direct role assignment, business-unit membership, and effective access preview for one user.': 'إسناد الأدوار وعضوية وحدات العمل ومعاينة الوصول الفعلي لمستخدم واحد.', 'The full privilege catalog — every key a role or user grant can assign.': 'قائمة الصلاحيات الكاملة التي يمكن منحها لدور أو مستخدم.',
  'What the current session is authorized to do.': 'ما يُسمح لك بفعله في الجلسة الحالية.', 'Manage your own two-factor enrollment.': 'إدارة التحقق بخطوتين لحسابك.', 'Browse and edit team records.': 'استعراض الفرق وتعديلها.', 'Per-record shares/denies, entity-wide default shares, and owner reassignment.': 'مشاركة السجلات ومنعها، والمشاركة الافتراضية لنوع السجل، وتغيير المالك.',
  // Entity editor: the fields every record type has
  ID: 'المعرّف', 'Created On': 'تاريخ الإنشاء', 'Created By': 'أنشأه', 'Modified On': 'تاريخ التعديل', 'Modified By': 'عدّله', Owner: 'المالك', Active: 'نشط', System: 'النظام', Date: 'تاريخ', Lookup: 'ربط بسجل', 'Yes/No': 'نعم/لا',
  'Unique identifier, assigned automatically when the item is created.': 'معرّف فريد يُنشأ تلقائيًا مع السجل.', 'When the item was first created.': 'وقت إنشاء السجل.', 'Links to: User': 'يرتبط بـ: المستخدم', 'When the item was last changed.': 'وقت آخر تعديل.', 'Whether the item is active, or has been deleted.': 'هل السجل نشط أم محذوف.',
  // Flow templates
  'Journey abandoned form': 'رحلة: نموذج لم يكتمل', 'Journey event reminder': 'رحلة: تذكير بفعالية', 'Journey onboarding': 'رحلة: تهيئة العميل',
  'Journey post purchase feedback': 'رحلة: رأي العميل بعد الشراء', 'Journey re engagement': 'رحلة: استعادة التفاعل', 'Journey renewal reminder': 'رحلة: تذكير بالتجديد', 'Journey welcome': 'رحلة: ترحيب',
  'Nurture content download': 'رعاية: من نزّلوا محتوى', 'Nurture lost deal': 'رعاية: صفقة خاسرة', 'Nurture new subscriber': 'رعاية: مشترك جديد',
  'Nurture recycled lead': 'رعاية: عميل محتمل معاد', 'Nurture webinar attendee': 'رعاية: حضور ندوة',
};
