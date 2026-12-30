import { Injectable, Injector, Pipe, PipeTransform, inject, signal } from '@angular/core';
import { LangService } from '@attome/base';
import { plainName } from '@attome/xrm';
import { ARABIC_SIDEBAR_LABELS, AdminService, humanise } from '@attome/xrm/core/admin/data';
import { RecordNames } from './record-names';
import { SCREEN_TEXTS_AR } from './screen-texts.ar';

/** Arabic for the names and texts the product ships with its queries, rules,
 * metrics, state models and limits. A name a person gave is not here and stays. */
const ARABIC: Record<string, string> = {
  'Audit Detail List': 'قائمة تفاصيل التدقيق', 'Audit Header List': 'قائمة سجلات التدقيق', 'Audit Snapshot List': 'قائمة لقطات التدقيق',
  'All Auto Values': 'كل القيم التلقائية', 'All Personalities': 'كل الشخصيات', 'All Tones': 'كل النبرات', 'All Authentication Types': 'كل أنواع المصادقة',
  'My Saved Searches': 'عمليات البحث المحفوظة', 'Integration Events': 'أحداث التكامل', 'S2S Access Log': 'سجل وصول الأنظمة', 'System accounts': 'حسابات النظام',
  'AI Assistant Completion Rate': 'نسبة إكمال المساعد للطلبات', 'AI Assistant Handoffs': 'تحويلات المساعد إلى موظف', 'AI Assistant Thumbs-Up Share': 'نسبة الإعجاب بردود المساعد',
  'AI Assistant Tool Calls': 'استخدام المساعد للأدوات', 'AI Assistant Turns Started': 'الطلبات المرسلة إلى المساعد', 'AI Suggestion Acceptance Rate': 'نسبة قبول اقتراحات الذكاء الاصطناعي',
  'Billing: Payouts with differences': 'الفوترة: دفعات فيها فروقات', 'Payouts with differences': 'دفعات فيها فروقات', 'Payments this month': 'مدفوعات هذا الشهر', 'Policies expiring in 90 days': 'سياسات تنتهي خلال 90 يومًا',
  'CRM: Active Accounts Count': 'العملاء: عدد الحسابات النشطة', 'CRM: Lead Funnel': 'العملاء: قمع العملاء المحتملين', 'CRM: Open Pipeline Value': 'العملاء: قيمة الفرص المفتوحة', 'CRM: Opportunities by Stage': 'العملاء: الفرص حسب المرحلة',
  'CS: Average CSAT': 'الخدمة: متوسط رضا العملاء', 'CS: Backlog Age': 'الخدمة: عمر التذاكر المتراكمة', 'CS: First Contact Resolution': 'الخدمة: الحل من أول تواصل', 'CS: Handle Time by Agent': 'الخدمة: زمن المعالجة حسب الموظف',
  'CS: Open Tickets': 'الخدمة: التذاكر المفتوحة', 'CS: SLA Attainment by Customer': 'الخدمة: تحقيق مستوى الخدمة حسب العميل', 'CS: SLA Compliance': 'الخدمة: الالتزام بمستوى الخدمة',
  'Call scorecard results by team': 'نتائج بطاقات تقييم المكالمات حسب الفريق', 'Call talk share by team': 'نسبة الحديث في المكالمات حسب الفريق', 'Call trackers by week': 'متتبعات المكالمات أسبوعيًا',
  'Calling: Calls per Person per Day': 'الاتصال: المكالمات لكل شخص يوميًا', 'Calling: Connect Rate per Person per Week': 'الاتصال: نسبة الرد لكل شخص أسبوعيًا', 'Calling: Meetings Booked per Person per Week': 'الاتصال: الاجتماعات المحجوزة لكل شخص أسبوعيًا', 'Calling: Talk Time per Person per Day': 'الاتصال: زمن الحديث لكل شخص يوميًا',
  'Communication Events': 'أحداث المراسلات', 'Communications': 'المراسلات', 'Data Items': 'عناصر البيانات', 'Privilege Grants': 'منح الصلاحيات', 'Tag Items': 'عناصر الوسوم', 'Team Memberships': 'عضويات الفرق', 'Teams': 'الفرق', 'Users': 'المستخدمون',
  'Contract: Cycle Time by Stage': 'العقود: زمن الدورة حسب المرحلة', 'Contract: Deviations to Review': 'العقود: مخالفات تحتاج مراجعة', 'Contract: Expiring by Notice Deadline': 'العقود: المنتهية حسب مهلة الإشعار', 'Contract: Expiring in 90 Days': 'العقود: تنتهي خلال 90 يومًا', 'Contract: My Contracts': 'العقود: عقودي',
  'Contract: Obligation On-Time %': 'العقود: نسبة الالتزامات في وقتها', 'Contract: Playbook Deviation Count': 'العقود: عدد مخالفات الدليل', 'Contract: Value Under Management': 'العقود: القيمة المُدارة',
  'Deals: At Risk': 'الصفقات: المعرّضة للخطر', 'Finance: Budget vs Actual': 'المالية: الميزانية مقابل الفعلي', 'Finance: Pending Expense Approvals': 'المالية: مصروفات تنتظر الموافقة',
  'General: Active Organizations Count': 'عام: عدد المؤسسات النشطة', 'General: Active Teams Count': 'عام: عدد الفرق النشطة', 'General: Active Users Count': 'عام: عدد المستخدمين النشطين', 'General: New Users This Month': 'عام: مستخدمون جدد هذا الشهر', 'General: Recent User Logins': 'عام: آخر عمليات الدخول', 'General: System Teams Overview': 'عام: نظرة على الفرق', 'General: User Presence Status': 'عام: حالة تواجد المستخدمين',
  'IT Assets: Licence Position': 'أصول التقنية: وضع التراخيص', 'IT Assets: Over-Deployed Software': 'أصول التقنية: برامج تتجاوز تراخيصها', 'Licenses': 'التراخيص', 'Obligation: Due': 'الالتزامات: المستحقة', 'Open disputes': 'النزاعات المفتوحة',
  'Opportunity Pipeline Board': 'لوحة مراحل الفرص', 'Pipeline Board': 'لوحة المراحل', 'Published Data Items': 'عناصر البيانات المنشورة',
  'Queue Average Wait, Minutes (Currently Unassigned Items)': 'متوسط الانتظار في القائمة بالدقائق (العناصر غير المسندة)', 'Queue Claim-To-Resolve, Minutes': 'من الاستلام إلى الحل بالدقائق', 'Queue Depth (Open, Unassigned Items Per Queue)': 'حجم القائمة (العناصر المفتوحة غير المسندة)',
  'Renewal risk': 'خطر عدم التجديد', 'Renewing in 90 days': 'تتجدد خلال 90 يومًا', 'Resource Utilization % (Actual / Nominal Capacity, Last 28 Days)': 'نسبة استغلال الموارد (الفعلي إلى السعة، آخر 28 يومًا)',
  'SLA Attainment %': 'نسبة تحقيق مستوى الخدمة', 'SLA Breaches By Queue And Priority': 'تجاوزات مستوى الخدمة حسب القائمة والأولوية', 'SLA Mean Time To Resolve, Minutes': 'متوسط زمن الحل بالدقائق',
  'Sales Pipeline': 'مراحل المبيعات', 'Sales Pipeline Board': 'لوحة مراحل المبيعات', 'Sales: Activities per Day': 'المبيعات: الأنشطة يوميًا', 'Sales: Closed-Won Value by Owner': 'المبيعات: قيمة الصفقات المكسوبة حسب المالك', 'Sales: Discount and Sales Cycle by Competitor': 'المبيعات: الخصم ودورة البيع حسب المنافس',
  'Sales: Forecast by Category': 'المبيعات: التوقعات حسب الفئة', 'Sales: Lost on Price by Discount Band': 'المبيعات: الخسارة بسبب السعر حسب شريحة الخصم', 'Sales: Orders This Period': 'المبيعات: طلبات هذه الفترة', 'Sales: Pipeline Value by Stage': 'المبيعات: قيمة الفرص حسب المرحلة', 'Sales: Pipeline by Product': 'المبيعات: الفرص حسب المنتج',
  'Sales: Quote Total (Read-Time)': 'المبيعات: إجمالي عروض الأسعار', 'Sales: Quote to Order Conversion': 'المبيعات: تحويل العروض إلى طلبات', 'Sales: Weighted Pipeline by Close Month': 'المبيعات: الفرص المرجّحة حسب شهر الإغلاق', 'Sales: Win Rate Overall': 'المبيعات: نسبة الفوز الإجمالية', 'Sales: Win Rate Percent by Quarter': 'المبيعات: نسبة الفوز المئوية حسب الربع',
  'Sales: Win Rate by Competitor': 'المبيعات: نسبة الفوز حسب المنافس', 'Sales: Win Rate by Quarter': 'المبيعات: نسبة الفوز حسب الربع', 'Sales: Win-Loss Reasons by Competitor': 'المبيعات: أسباب الفوز والخسارة حسب المنافس', 'Sales: Win-Loss Reasons by Segment, Region and Size': 'المبيعات: أسباب الفوز والخسارة حسب الشريحة والمنطقة والحجم', 'Sales: Won by Product Family': 'المبيعات: المكسوب حسب عائلة المنتجات',
  'Task Board': 'لوحة المهام', 'Template Gallery': 'معرض القوالب', 'Trials ending': 'فترات تجريبية تنتهي', 'Unallocated credit': 'رصيد غير مخصّص', 'Vendors by Classification': 'الموردون حسب التصنيف',
  'Active Issues & Risks': 'المشكلات والمخاطر النشطة', 'Inactive Issues & Risks': 'المشكلات والمخاطر غير النشطة', 'Active Tasks': 'المهام النشطة', 'Inactive Tasks': 'المهام غير النشطة', 'Calling: Outcomes per List': 'الاتصال: النتائج حسب القائمة',
  'Work Order Lines: Parts': 'بنود أوامر العمل: القطع', 'Work Order Tasks: Open': 'مهام أوامر العمل: المفتوحة', 'Work Orders: My Completed Today': 'أوامر العمل: ما أنجزته اليوم', 'Work Orders: My Today': 'أوامر العمل: مهامي اليوم',

  'Contracts are not confidential by default': 'العقود ليست سرية افتراضيًا', 'A new contract is not confidential unless whoever creates it says so.': 'العقد الجديد ليس سريًا ما لم يحدد منشئه ذلك.',
  'Contract ends after it starts': 'ينتهي العقد بعد بدايته', 'A contract cannot end before the day it starts.': 'لا يمكن أن ينتهي العقد قبل يوم بدايته.',
  'Issued invoices are locked': 'الفواتير الصادرة مقفلة', 'Once an invoice is issued its buyer, dates, number and amounts never change; corrections are credit and debit notes. Payment fields stay open for receipts.': 'بعد إصدار الفاتورة لا يتغير مشتريها ولا تواريخها ولا رقمها ولا مبالغها؛ التصحيح بإشعار دائن أو مدين. تبقى حقول الدفع مفتوحة للتحصيل.',
  'Payment status is derived': 'حالة الدفع تُحسب تلقائيًا', "An issued invoice's payment status, paid, open and written-off totals follow its payments, write-offs and due date; nobody marks an invoice paid by hand.": 'تتبع حالة الدفع ومبالغ المدفوع والمتبقي والمشطوب مدفوعات الفاتورة وتاريخ استحقاقها؛ لا أحد يعلّم الفاتورة مدفوعة يدويًا.',
  'Lines of issued invoices are locked': 'بنود الفواتير الصادرة مقفلة', 'A line of an issued invoice never changes; corrections are credit and debit notes.': 'لا يتغير بند فاتورة صادرة أبدًا؛ التصحيح بإشعار دائن أو مدين.',
  'Amount comes from the lines': 'المبلغ من البنود', 'A deal with lines takes its amount from them (one-time total plus a year of recurring value); change the lines, not the amount.': 'تأخذ الصفقة ذات البنود مبلغها منها (الإجمالي لمرة واحدة مع قيمة سنة من المتكرر)؛ غيّر البنود لا المبلغ.',
  'Confirmed orders are locked': 'الطلبات المؤكدة مقفلة', 'Once an order is confirmed its customer, currency, terms and amounts never change; a change is a new order or an amendment.': 'بعد تأكيد الطلب لا يتغير عميله ولا عملته ولا شروطه ولا مبالغه؛ التغيير بطلب جديد أو تعديل.',
  'Confirmed order lines are locked': 'بنود الطلبات المؤكدة مقفلة', 'A line of a confirmed order keeps its product, quantity and prices.': 'يحتفظ بند الطلب المؤكد بمنتجه وكميته وأسعاره.',
  'Quote expires after it starts': 'ينتهي عرض السعر بعد بدايته', 'A quote cannot expire before the day it is valid from.': 'لا يمكن أن ينتهي عرض السعر قبل يوم سريانه.',
  'Decided quotes are locked': 'عروض الأسعار المحسومة مقفلة', 'Once the customer accepts or rejects a quote, its terms, amounts and the decision never change; a change is a new quote version.': 'بعد قبول العميل للعرض أو رفضه لا تتغير شروطه ولا مبالغه ولا القرار؛ التغيير بنسخة جديدة.',

  'Activity Lifecycle': 'مراحل النشاط', 'Asset Lifecycle': 'مراحل الأصل', 'Project Lifecycle': 'مراحل المشروع', 'Contract Lifecycle': 'مراحل العقد', 'Expense Lifecycle': 'مراحل المصروف', 'Invoice Lifecycle': 'مراحل الفاتورة', 'Lead Lifecycle': 'مراحل العميل المحتمل',
  'Opportunity Pipeline': 'مراحل الفرصة', 'Order Lifecycle': 'مراحل الطلب', 'Change Request Decision': 'قرار طلب التغيير', 'Deliverable Lifecycle': 'مراحل المخرج', 'Issue Lifecycle': 'مراحل المشكلة', 'Timesheet Approval': 'الموافقة على سجل الوقت', 'Work Item Lifecycle': 'مراحل عنصر العمل',
  'Quote Lifecycle': 'مراحل عرض السعر', 'Ticket Lifecycle': 'مراحل التذكرة', 'Work Request Lifecycle': 'مراحل طلب العمل', 'Vendor Lifecycle': 'مراحل المورد',

  'requests one signed-in caller may make outside a named category': 'الطلبات المسموحة لمستخدم مسجّل خارج الفئات المحددة', 'requests one address may make before signing in': 'الطلبات المسموحة لعنوان واحد قبل تسجيل الدخول', 'sign-in and credential attempts': 'محاولات تسجيل الدخول',
  'second-factor attempts': 'محاولات التحقق بخطوتين', 'password reset requests': 'طلبات إعادة تعيين كلمة المرور', 'generic API calls': 'طلبات الواجهة البرمجية العامة', 'exports started': 'عمليات التصدير', 'costly queries and searches': 'الاستعلامات وعمليات البحث الثقيلة',
  'file download and upload links': 'روابط تنزيل الملفات ورفعها', 'portal consent captures': 'تسجيل الموافقات في البوابة', 'portal status checks': 'فحوص الحالة في البوابة', 'web chat messages': 'رسائل محادثة الموقع', 'the largest request body read': 'أكبر حجم للطلب الواحد',
  'records one bulk request may carry; more go through a staged import': 'سجلات الطلب المجمّع الواحد؛ والأكثر يمر باستيراد مرحلي', "how long an ordinary request's statement may run": 'أقصى زمن لاستعلام الطلب العادي', "how long a report's statement may run": 'أقصى زمن لاستعلام التقرير', "how long an export's statement may run": 'أقصى زمن لاستعلام التصدير',
  'wrong codes one second-factor challenge accepts before it is spent': 'الرموز الخاطئة المقبولة قبل إلغاء طلب التحقق', 'node executions one flow run may make, retries included': 'خطوات التشغيل الواحد لمسار العمل، مع الإعادات', 'items one for-each step may go through': 'العناصر التي تمر بها خطوة التكرار',
  'sub-flows and for-each runs one run may nest inside each other': 'مستويات التداخل المسموحة في التشغيل الواحد', 'minutes a flow run may last, waits included': 'أقصى مدة لتشغيل مسار العمل، مع الانتظار',
  'what the whole deployment may spend on models in a month': 'ما ينفقه النظام كله على النماذج شهريًا', 'what one person may spend on models in a month': 'ما ينفقه الشخص الواحد على النماذج شهريًا', 'what one agent may spend on models in a month': 'ما ينفقه الوكيل الواحد على النماذج شهريًا',
  'requests per minute': 'طلب في الدقيقة', bytes: 'بايت', records: 'سجل', milliseconds: 'ملّي ثانية', attempts: 'محاولة', 'node runs': 'خطوة', items: 'عنصر', levels: 'مستوى', minutes: 'دقيقة', 'currency units per month': 'وحدة عملة شهريًا',

  'Reads the audit trail through the Audit administration area; changes nothing.': 'يقرأ سجل التدقيق من منطقة إدارة التدقيق؛ ولا يغيّر شيئًا.',
  'Runs the knowledge sources, websites included, and reviews and publishes their items; cannot open intranet hosts or credentials to a crawl.': 'يدير مصادر المعرفة ومنها المواقع، ويراجع عناصرها وينشرها؛ ولا يستطيع فتح المواقع الداخلية أو بيانات الدخول للزحف.',
  "Works the team's accounts, contacts, leads and opportunities; deletes nothing.": 'يعمل على حسابات الفريق وجهات اتصاله وعملائه المحتملين وفرصه؛ ولا يحذف شيئًا.',
  "Works the unit's accounts, contacts, leads and opportunities, and deletes within the team.": 'يعمل على حسابات الوحدة وجهات اتصالها وعملائها المحتملين وفرصها، ويحذف داخل الفريق.',
  core: 'النظام', sales: 'المبيعات',
  'Contract Requester': 'طالب العقود', 'Global Account Manager': 'مدير الحسابات العام', 'Sales Manager': 'مدير المبيعات', 'Sales Representative': 'مندوب المبيعات', 'Service Agent': 'موظف الخدمة', 'Service Manager': 'مدير الخدمة', Administrators: 'المسؤولون',
  'General Support': 'الدعم العام', 'Default customer service intake for general issues and requests.': 'استقبال خدمة العملاء للمشكلات والطلبات العامة.',

  open: 'مفتوح', addressed: 'عولج', dismissed: 'مستبعد', all: 'الكل', draft: 'مسودة', submitted: 'مُرسل', approved: 'معتمد', rejected: 'مرفوض', other: 'أخرى',
  day: 'يوم', week: 'أسبوع', month: 'شهر', quarter: 'ربع سنة', year: 'سنة', query: 'استعلام',
  agent: 'وكيل', attribute: 'حقل', component: 'مكوّن', dependency: 'اعتمادية', entity: 'نوع سجل', form: 'نموذج', macro: 'ماكرو', navigation: 'قائمة تنقل', page: 'صفحة', relationship: 'علاقة', rule: 'قاعدة', survey: 'استبيان', tour: 'جولة', view: 'عرض',
};

function arabic(name: string): string | undefined {
  if (Object.hasOwn(ARABIC, name)) return ARABIC[name];
  if (Object.hasOwn(SCREEN_TEXTS_AR, name)) return SCREEN_TEXTS_AR[name];
  return Object.hasOwn(ARABIC_SIDEBAR_LABELS, name) ? ARABIC_SIDEBAR_LABELS[name] : undefined;
}

const PERIOD = /^(.+) \(Last (\d+) Days\)$/;
const RELATED = /^(.+) \(Related\)$/;
const DEFAULT_LIST = /^(Active|Inactive|All) (.+)$/;

/** A name's words without their plural endings. */
function words(name: string): string[] {
  return name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(w => w.replace(/(ies|es|y|s)$/, ''));
}

/** Whether `plural` ("Data Items") is the plural of `type` ("Data Item"). */
function namesType(plural: string, type: string): boolean {
  const of = words(type);
  return words(plural).every(w => of.some(o => o.startsWith(w) || w.startsWith(o)));
}

/** The Arabic of a shipped name, or null when a person gave it. `type` is the
 * record type it belongs to: its default lists are named after it. */
export function shippedArabic(name: string, type?: { english: string; label: string } | null): string | null {
  const known = arabic(name);
  if (known) return known;
  const period = PERIOD.exec(name);
  const measured = period && arabic(period[1]);
  if (measured) return `${measured} (آخر ${period[2]} يومًا)`;
  const related = RELATED.exec(name);
  const linked = related && arabic(related[1]);
  if (linked) return `${linked} (المرتبطة)`;
  const list = DEFAULT_LIST.exec(name);
  if (!list || !type) return null;
  if (!namesType(list[2], type.english)) return null;
  return `${type.label}: ${list[1] === 'Active' ? 'السجلات النشطة' : list[1] === 'Inactive' ? 'السجلات غير النشطة' : 'كل السجلات'}`;
}

/** A default list in English by what is in it: "Active Invoice" with "Invoices" is "Active invoices". Any other name stays. */
export function shippedList(name: string, type: { english: string } | null, plural: string): string {
  const list = DEFAULT_LIST.exec(name);
  if (!list || !type || !namesType(list[2], type.english)) return name;
  return `${list[1]} ${plural.replace(/\b[A-Z][a-z]+\b/g, word => word.toLowerCase())}`;
}

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Names of the record types: by API name for everyone, and by id for the administration screens. */
@Injectable({ providedIn: 'root' })
export class EntityNames {
  private readonly injector = inject(Injector);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly byId = signal<ReadonlyMap<string, { english: string; label: string }>>(new Map());
  private asked = '';

  of(ref: string): { english: string; label: string } | null {
    if (!ID.test(ref)) {
      const type = this.names.type(ref);
      return type ? { english: type.given_name, label: type.name } : null;
    }
    const lang = this.lang.current();
    if (this.asked !== lang) {
      this.asked = lang;
      // Not while the screen is being drawn: the answer writes a signal.
      queueMicrotask(() => this.injector.get(AdminService).listEntities().subscribe({
        next: all => this.byId.set(new Map(all.map(e => [e.id, { english: e.stored_name ?? e.name, label: plainName(e.name) }] as const))),
        // The screen still works with the names as stored.
        error: () => undefined,
      }));
    }
    return this.byId().get(ref) ?? null;
  }

  /** Its name to show; its API name in words until it is known. */
  label(ref: string): string {
    return this.of(ref)?.label ?? (ID.test(ref) ? '' : humanise(ref));
  }

  /** The name of a view, a query or a rule that came with an app, in the reader's language; any other name as it was written.
   * `plural` is what many records of the type are called, where the screen knows it. */
  shipped(name: string | null | undefined, entity?: string | null, plural?: string | null): string {
    if (!name) return '';
    const type = entity && DEFAULT_LIST.test(name) ? this.of(entity) : null;
    if (this.lang.current() === 'ar') return shippedArabic(name, type) ?? name;
    return plural ? shippedList(name, type, plural) : name;
  }
}

/** `{{ view.name | shippedName: view.entity_name }}`: a shipped name in the reader's language. */
@Pipe({ name: 'shippedName', standalone: true, pure: false })
export class ShippedNamePipe implements PipeTransform {
  private readonly entities = inject(EntityNames);

  transform(name: string | null | undefined, entity?: string | null, plural?: string | null): string {
    return this.entities.shipped(name, entity, plural);
  }
}

/** `{{ rule.entity_logicalname | entityName }}`: a record type by its name. */
@Pipe({ name: 'entityName', standalone: true, pure: false })
export class EntityNamePipe implements PipeTransform {
  private readonly entities = inject(EntityNames);

  transform(ref: string | null | undefined): string {
    return ref ? this.entities.label(ref) : '';
  }
}
