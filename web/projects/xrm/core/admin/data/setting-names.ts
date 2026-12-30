/** Each setting's name, English then Arabic. One not listed shows a name made from its key. */
export const SETTING_NAMES: Readonly<Record<string, readonly [en: string, ar: string]>> = {
  'ai.mcp_entity_admission': ['Records outside agents can reach', 'السجلات المتاحة للوكلاء الخارجيين'],
  'ai.meeting_briefs': ['Meeting briefs', 'موجزات الاجتماعات'],
  'ai.memory_retention_days': ['Keep AI memory for (days)', 'مدة حفظ ذاكرة الذكاء الاصطناعي (بالأيام)'],
  'ai.record_update_field_allowlist': ['Fields AI may change', 'الحقول التي يجوز للذكاء الاصطناعي تعديلها'],
  'approval.email_decide_actions': ['Approvals decided from email', 'الموافقات التي تُحسم من البريد'],
  'approval.email_links': ['Approval links by email', 'روابط الموافقة بالبريد'],
  'billing.credit.auto_hold': ['Hold credit automatically', 'إيقاف الائتمان تلقائياً'],
  'billing.credit.block_overdue': ['Block credit sales to overdue accounts', 'منع البيع الآجل للحسابات المتأخرة'],
  'billing.credit.hold_after_days': ['Hold credit after (days overdue)', 'إيقاف الائتمان بعد (أيام تأخر)'],
  'billing.gateway.rules': ['Payment gateway rules', 'قواعد بوابات الدفع'],
  'billing.issue_approval_threshold': ['Invoice amount that needs approval', 'مبلغ الفاتورة الذي يتطلب موافقة'],
  'billing.portal.payments': ['Payments in the portal', 'الدفع من البوابة'],
  'billing.portal.subscriptions': ['Subscriptions in the portal', 'الاشتراكات في البوابة'],
  'billing.refund.approval_threshold': ['Refund amount that needs approval', 'مبلغ الاسترداد الذي يتطلب موافقة'],
  'billing.renewal.lead_days': ['Prepare renewals ahead by (days)', 'تجهيز التجديد قبل (بالأيام)'],
  'billing.renewal.uplift_percent': ['Renewal price increase (%)', 'زيادة سعر التجديد (%)'],
  'billing.retry.days': ['Retry failed payments on days', 'أيام إعادة محاولة الدفع الفاشل'],
  'billing.saved_methods.enabled': ['Saved payment methods', 'وسائل الدفع المحفوظة'],
  'billing.seller_building_number': ['Seller building number', 'رقم مبنى البائع'],
  'billing.seller_city': ['Seller city', 'مدينة البائع'],
  'billing.seller_country': ['Seller country', 'بلد البائع'],
  'billing.seller_crn': ['Seller commercial registration number', 'رقم السجل التجاري للبائع'],
  'billing.seller_district': ['Seller district', 'حي البائع'],
  'billing.seller_name': ['Seller name', 'اسم البائع'],
  'billing.seller_postal_zone': ['Seller postal code', 'الرمز البريدي للبائع'],
  'billing.seller_street': ['Seller street', 'شارع البائع'],
  'billing.seller_vat_number': ['Seller VAT number', 'الرقم الضريبي للبائع'],
  'billing.trial.convert': ['Turn trials into subscriptions', 'تحويل التجارب إلى اشتراكات'],
  'billing.trial.reminder_days': ['Remind before a trial ends (days)', 'التذكير قبل انتهاء التجربة (بالأيام)'],
  'billing.write_off_approval_threshold': ['Write-off amount that needs approval', 'مبلغ الشطب الذي يتطلب موافقة'],
  'callintel.enabled': ['Call analysis', 'تحليل المكالمات'],
  'callintel.staff_notice_text': ['Call analysis notice to staff', 'إشعار الموظفين بتحليل المكالمات'],
  'catalog.export_enabled': ['Data catalogue export', 'تصدير دليل البيانات'],
  'catalog.show_hidden_existence': ['Show that hidden data exists', 'إظهار وجود البيانات المخفية'],
  'commerce.abandoned_cart.enabled': ['Abandoned cart reminders', 'تذكيرات السلة المتروكة'],
  'commerce.abandoned_cart.idle_minutes': ['Cart counts as abandoned after (minutes)', 'تُعد السلة متروكة بعد (بالدقائق)'],
  'commerce.approval_limit': ['Order amount that needs approval', 'مبلغ الطلب الذي يتطلب موافقة'],
  'commerce.currency': ['Store currency', 'عملة المتجر'],
  'commerce.enabled': ['Online store', 'المتجر الإلكتروني'],
  'commerce.guest_account': ['Account for guest orders', 'حساب طلبات الزوار'],
  'commerce.low_stock': ['Low stock level', 'حد المخزون المنخفض'],
  'commerce.risk.cod_limit': ['Cash on delivery limit', 'حد الدفع عند الاستلام'],
  'commerce.stock_location': ['Store stock location', 'موقع مخزون المتجر'],
  'commerce.vat_rate': ['Store VAT rate (0.15 is 15%)', 'نسبة ضريبة المتجر (0.15 تعني 15%)'],
  'commission.adjustment_approval_amount': ['Commission adjustment that needs approval', 'تعديل العمولة الذي يتطلب موافقة'],
  'commission.clawback_days': ['Commission clawback period (days)', 'مدة استرداد العمولة (بالأيام)'],
  'compliance.consent_expiry_days': ['Consent expires after (days)', 'تنتهي الموافقة على البيانات بعد (بالأيام)'],
  'compliance.double_opt_in_countries': ['Countries that need double opt-in', 'البلدان التي تتطلب تأكيداً مزدوجاً'],
  'compliance.dsr_response_days': ['Answer privacy requests within (days)', 'الرد على طلبات الخصوصية خلال (بالأيام)'],
  'contract.review_link_days': ['Contract review link lasts (days)', 'صلاحية رابط مراجعة العقد (بالأيام)'],
  'core.base_currency': ['Main currency', 'العملة الرئيسية'],
  'core.calendar': ['Calendar', 'التقويم'],
  'core.country': ['Country', 'البلد'],
  'core.dark_mode_default': ['Dark mode by default', 'الوضع الداكن افتراضياً'],
  'core.date_format': ['Date order', 'ترتيب التاريخ'],
  'core.default_country': ['Default country for new records', 'البلد الافتراضي للسجلات الجديدة'],
  'core.digits': ['Digits', 'الأرقام'],
  'core.fx_source': ['Exchange rate source', 'مصدر أسعار الصرف'],
  'core.list_page_size': ['Rows per page in lists', 'عدد الصفوف في صفحة القائمة'],
  'core.locale': ['Language and region', 'اللغة والمنطقة'],
  'core.reduced_motion': ['Reduce motion', 'تقليل الحركة'],
  'core.simple_mode': ['Simple mode', 'الوضع المبسط'],
  'core.start_page': ['Start page', 'صفحة البداية'],
  'core.text_size': ['Text size', 'حجم النص'],
  'core.theme': ['Theme', 'المظهر'],
  'core.time_zone': ['Time zone', 'المنطقة الزمنية'],
  'core.tours_seen': ['Guided tours already seen', 'الجولات الإرشادية التي شوهدت'],
  'customer_tests.require_pass_before_publish': ['Tests must pass before publishing', 'اشتراط نجاح الاختبارات قبل النشر'],
  'data_profile.retention_days': ['Keep data profiles for (days)', 'مدة حفظ ملفات تحليل البيانات (بالأيام)'],
  'data_profile.schedule': ['Data profiling schedule', 'جدول تحليل البيانات'],
  'email.tracking.enabled': ['Email open and click tracking', 'تتبع فتح الرسائل والنقر عليها'],
  'enrichment.contact_data': ['Contact data lookup', 'استكمال بيانات جهات الاتصال'],
  'enrichment.daily_limits': ['Daily data lookup limits', 'الحدود اليومية لاستكمال البيانات'],
  'enrichment.free_sources': ['Free data sources', 'مصادر البيانات المجانية'],
  'enrichment.rules': ['Data lookup rules', 'قواعد استكمال البيانات'],
  'feature.content.instant_indexing': ['Instant search indexing', 'الفهرسة الفورية في محركات البحث'],
  'feature.content.search_console': ['Search Console', 'أداة Search Console'],
  'feature.content.seo_agent': ['SEO agent', 'وكيل تحسين محركات البحث'],
  'feature.content.seo_arabic_paths': ['Arabic page addresses', 'عناوين الصفحات بالعربية'],
  'feature.content.seo_audit': ['SEO audit', 'تدقيق تحسين محركات البحث'],
  'feature.content.seo_clusters': ['SEO topic clusters', 'مجموعات مواضيع البحث'],
  'feature.core.beta_ui': ['Beta interface', 'الواجهة التجريبية'],
  'feature.core.beta_ui_advanced_panels': ['Beta interface: advanced panels', 'الواجهة التجريبية: اللوحات المتقدمة'],
  'feature.marketing.tracking': ['Website tracking', 'تتبع الموقع'],
  'feature.marketing.tracking_alerts': ['Website visit alerts', 'تنبيهات زيارات الموقع'],
  'feature.marketing.tracking_company': ['Recognise visiting companies', 'التعرف على الشركات الزائرة'],
  'feature.marketing.tracking_custom_events': ['Custom website events', 'أحداث الموقع المخصصة'],
  'feature.marketing.tracking_external_sites': ['Tracking on other websites', 'التتبع في المواقع الأخرى'],
  'feature.marketing.tracking_identify': ['Link visits to known people', 'ربط الزيارات بالأشخاص المعروفين'],
  'feature.project.gantt_v2_preview': ['New Gantt chart (preview)', 'مخطط جانت الجديد (معاينة)'],
  'feature.revrec.basic': ['Revenue recognition', 'الاعتراف بالإيراد'],
  'feature.revrec.change_rules': ['Revenue contract change rules', 'قواعد تغيير عقود الإيراد'],
  'feature.revrec.contracts': ['Revenue contracts', 'عقود الإيراد'],
  'feature.revrec.disclosure': ['Revenue disclosures', 'إفصاحات الإيراد'],
  'feature.revrec.ssp_allocation': ['Split revenue by standalone price', 'توزيع الإيراد حسب السعر المستقل'],
  'feature.revrec.usage_completion': ['Revenue by usage and completion', 'الإيراد حسب الاستخدام والإنجاز'],
  'feature.sales.deal_teams': ['Deal teams', 'فرق الصفقات'],
  'feature.sales.line_splits': ['Split credit by line', 'تقسيم الحصص حسب البند'],
  'feature.sales.opportunity_lines': ['Products on opportunities', 'المنتجات في الفرص'],
  'feature.sales.partner_members': ['Partners on deals', 'الشركاء في الصفقات'],
  'feature.sales.product_suggestions': ['Product suggestions', 'اقتراحات المنتجات'],
  'feature.sales.quote_sync': ['Keep quotes and opportunities in step', 'مزامنة عروض الأسعار والفرص'],
  'feature.sales.recurring_lines': ['Recurring products', 'المنتجات المتكررة'],
  'feature.sales.schedules': ['Delivery and revenue schedules', 'جداول التسليم والإيراد'],
  'feature.sales.splits': ['Split deal credit', 'تقسيم حصص الصفقات'],
  'feature.sales.team_suggestions': ['Deal team suggestions', 'اقتراحات فريق الصفقة'],
  'feature.scan.actions_enabled': ['Actions after scanning', 'إجراءات بعد المسح'],
  'feature.scan.continuous_enabled': ['Continuous scanning', 'المسح المتواصل'],
  'feature.scan.enabled': ['Barcode scanning', 'مسح الرموز'],
  'feature.security.child_units': ['Access to child business units', 'الوصول إلى الوحدات الفرعية'],
  'feature.security.grant_end_dates': ['End dates on access', 'تواريخ انتهاء الصلاحيات'],
  'feature.security.permission_sets': ['Permission sets', 'مجموعات الأذونات'],
  'feature.security.role_conflicts': ['Conflicting role checks', 'فحص تعارض الأدوار'],
  'forms.runtime_entities': ['Record types on the new forms', 'أنواع السجلات على النماذج الجديدة'],
  'fulfilment.customer_updates': ['Delivery updates to customers', 'تحديثات التسليم للعملاء'],
  'fulfilment.default_location_id': ['Default shipping location', 'موقع الشحن الافتراضي'],
  'fulfilment.delivery.otp': ['Delivery confirmation code', 'رمز تأكيد التسليم'],
  'fulfilment.portal': ['Delivery tracking in the portal', 'تتبع التسليم في البوابة'],
  'fulfilment.sourcing.rules': ['Stock sourcing rules', 'قواعد اختيار مصدر المخزون'],
  'fulfilment.stuck_hours': ['Flag deliveries stuck for (hours)', 'تنبيه التسليم المتوقف بعد (بالساعات)'],
  'geocode.base_url': ['Address lookup service', 'خدمة البحث عن العناوين'],
  'geocode.targets': ['Records placed on the map', 'السجلات التي تظهر على الخريطة'],
  'grc.max_admins': ['Most administrators allowed', 'الحد الأقصى للمسؤولين'],
  'i18n.draft_locales': ['Languages still being translated', 'اللغات قيد الترجمة'],
  'integration.warehouse_entities': ['Records sent to the data warehouse', 'السجلات المرسلة إلى مستودع البيانات'],
  'jobs.quiet_windows': ['Quiet hours for heavy work', 'ساعات الهدوء للأعمال الثقيلة'],
  'limits.bulk.max_records_per_request': ['Most records in one bulk request', 'الحد الأقصى للسجلات في الطلب الجماعي'],
  'limits.heavy_op.agent_confirm_rows': ['Agents confirm above (rows)', 'يؤكد الوكيل فوق (عدد الصفوف)'],
  'limits.heavy_op.inline_max_rows': ['Run in the background above (rows)', 'التنفيذ في الخلفية فوق (عدد الصفوف)'],
  'limits.heavy_op.measured_rps.delete': ['Measured delete speed (rows a second)', 'سرعة الحذف المقاسة (صف في الثانية)'],
  'limits.heavy_op.measured_rps.reassign': ['Measured reassign speed (rows a second)', 'سرعة إعادة الإسناد المقاسة (صف في الثانية)'],
  'limits.heavy_op.measured_rps.restore': ['Measured restore speed (rows a second)', 'سرعة الاستعادة المقاسة (صف في الثانية)'],
  'limits.heavy_op.measured_rps.update': ['Measured update speed (rows a second)', 'سرعة التحديث المقاسة (صف في الثانية)'],
  'limits.heavy_op.undo_retention_days': ['Bulk changes can be undone for (days)', 'مدة إمكان التراجع عن التغييرات الجماعية (بالأيام)'],
  'limits.query.timeout_ms.export': ['Export query time limit (ms)', 'مهلة استعلام التصدير (مللي ثانية)'],
  'limits.query.timeout_ms.interactive': ['Screen query time limit (ms)', 'مهلة استعلام الشاشات (مللي ثانية)'],
  'limits.query.timeout_ms.report': ['Report query time limit (ms)', 'مهلة استعلام التقارير (مللي ثانية)'],
  'limits.warn_at_percent': ['Warn at (% of a limit)', 'التنبيه عند (% من الحد)'],
  'limits.workflow.max_loop_items': ['Most items in a loop of a flow', 'الحد الأقصى لعناصر الحلقة في مسار العمل'],
  'limits.workflow.max_nesting': ['Most flows inside one another', 'الحد الأقصى لتداخل مسارات العمل'],
  'limits.workflow.max_run_minutes': ['Longest run of a flow (minutes)', 'أطول تشغيل لمسار العمل (بالدقائق)'],
  'limits.workflow.max_steps_per_run': ['Most steps in a run of a flow', 'الحد الأقصى لخطوات تشغيل مسار العمل'],
  'lineage.export_enabled': ['Data lineage export', 'تصدير مسار البيانات'],
  'mail_capture.enabled': ['Save emails to records', 'حفظ الرسائل في السجلات'],
  'mail_capture.excluded_domains': ['Email domains not saved', 'نطاقات البريد التي لا تُحفظ'],
  'maps.attribution': ['Map credit text', 'نص حقوق الخريطة'],
  'maps.tile_url': ['Map image address', 'عنوان صور الخريطة'],
  'marketing.blocklist_ips': ['Sending addresses to check on blocklists', 'عناوين الإرسال التي تُفحص في قوائم الحظر'],
  'marketing.blocklist_zones': ['Blocklists to check', 'قوائم الحظر التي تُفحص'],
  'marketing.form_intake.user': ['User who owns form entries', 'المستخدم المالك لإدخالات النماذج'],
  'marketing.journey_calendar_ref': ['Working calendar for journeys', 'تقويم العمل للرحلات التسويقية'],
  'marketing.journey_quiet_hours': ['Quiet hours for journeys', 'ساعات الهدوء للرحلات التسويقية'],
  'marketing.profile_event_retention_months': ['Keep visitor activity for (months)', 'مدة حفظ نشاط الزوار (بالأشهر)'],
  'marketing.segment_user': ['User whose access builds segments', 'المستخدم الذي تُبنى الشرائح بصلاحياته'],
  'marketing.sms_price_per_segment': ['Price per SMS part', 'سعر جزء الرسالة النصية'],
  'marketing.sms_quiet_hours': ['Quiet hours for SMS', 'ساعات الهدوء للرسائل النصية'],
  'marketing.social_post_approval': ['Social posts need approval', 'المنشورات الاجتماعية تتطلب موافقة'],
  'marketing.weekly_message_cap': ['Most marketing messages a week', 'الحد الأسبوعي للرسائل التسويقية'],
  'master.certified_only': ['Record types that need certified data', 'أنواع السجلات التي تتطلب بيانات معتمدة'],
  'model.publish.quality_gate': ['Quality check before publishing', 'فحص الجودة قبل النشر'],
  'notification.digest': ['Notification summary', 'ملخص الإشعارات'],
  'notification.quiet_hours': ['Quiet hours for notifications', 'ساعات الهدوء للإشعارات'],
  'omnichannel.web_chat_calendar_ref': ['Web chat working hours', 'ساعات عمل محادثة الموقع'],
  'omnichannel.web_chat_default_queue_ref': ['Web chat queue', 'قائمة انتظار محادثة الموقع'],
  'omnichannel.web_chat_offline_message': ['Web chat message when closed', 'رسالة محادثة الموقع خارج الدوام'],
  'ops.read_only': ['Read-only mode', 'وضع القراءة فقط'],
  'ops.status.bucket': ['Status page storage', 'مساحة تخزين صفحة الحالة'],
  'ops.status.bucket_credentials_file': ['Status page storage sign-in file', 'ملف دخول مساحة صفحة الحالة'],
  'ops.status.enabled': ['Status page', 'صفحة الحالة'],
  'ops.status.webhook_url': ['Send status changes to', 'إرسال تغييرات الحالة إلى'],
  'ops.status_auto_publish_minutes': ['Publish incidents after (minutes)', 'نشر الأعطال بعد (بالدقائق)'],
  'ops.status_watch': ['Watch for incidents', 'مراقبة الأعطال'],
  'packages.partner_catalogues': ['Partner package catalogues', 'أدلة حزم الشركاء'],
  'packages.trusted_publishers': ['Trusted package publishers', 'ناشرو الحزم الموثوقون'],
  'partner.lead_stale_days': ['Partner lead goes stale after (days)', 'يُعد عميل الشريك راكداً بعد (بالأيام)'],
  'quality.drop_alert_points': ['Alert when data quality drops by (points)', 'التنبيه عند انخفاض جودة البيانات بمقدار (نقاط)'],
  'quality.max_issues_per_entity': ['Most quality issues per record type', 'الحد الأقصى لمشكلات الجودة لكل نوع سجل'],
  'quality.max_issues_per_run': ['Most quality issues per check', 'الحد الأقصى لمشكلات الجودة في كل فحص'],
  'records.bulk_actions': ['Bulk actions by record type', 'الإجراءات الجماعية حسب نوع السجل'],
  'records.bulk_edit_approval_count': ['Bulk edits need approval above (records)', 'التعديل الجماعي يتطلب موافقة فوق (سجلات)'],
  'records.contract_period_hours': ['Wait before removing old fields (hours)', 'الانتظار قبل إزالة الحقول القديمة (بالساعات)'],
  'records.export_formula_guard': ['Block formulas in exports', 'منع الصيغ في الملفات المصدّرة'],
  'records.partition_row_threshold': ['Split large tables above (rows)', 'تقسيم الجداول الكبيرة فوق (صفوف)'],
  'records.timeline_roll_in': ['Related records shown on the timeline', 'السجلات المرتبطة في المخطط الزمني'],
  'revrec.loyalty_breakage_percent': ['Loyalty points never used (%)', 'نقاط الولاء غير المستخدمة (%)'],
  'revrec.loyalty_point_value': ['Value of a loyalty point', 'قيمة نقطة الولاء'],
  'revrec.posting_target': ['Where revenue entries are posted', 'وجهة ترحيل قيود الإيراد'],
  'revrec.ssp_cost_margin_percent': ['Standalone price: margin over cost (%)', 'السعر المستقل: الهامش فوق التكلفة (%)'],
  'revrec.ssp_list_discount_percent': ['Standalone price: discount from list (%)', 'السعر المستقل: الخصم من سعر القائمة (%)'],
  'sales.discount_policy': ['Discount rules', 'قواعد الخصم'],
  'sales.first_touch_minutes': ['Contact new leads within (minutes)', 'التواصل مع العملاء الجدد خلال (بالدقائق)'],
  'sales.lead_conversion_map': ['Lead conversion fields', 'حقول تحويل العميل المحتمل'],
  'sales.stale_lead_days': ['Lead goes stale after (days)', 'يُعد العميل المحتمل راكداً بعد (بالأيام)'],
  'scan.record_location': ['Save where scans happen', 'حفظ موقع المسح'],
  'search.personal_weights': ['Personal search ranking', 'ترتيب البحث الشخصي'],
  'search.semantic_entities': ['Record types searched by meaning', 'أنواع السجلات في البحث بالمعنى'],
  'service.anonymous_intake.offerings': ['Services open without sign-in', 'الخدمات المتاحة دون تسجيل دخول'],
  'service.anonymous_intake.user': ['User who owns anonymous requests', 'المستخدم المالك للطلبات المجهولة'],
  'service.email_thread_days': ['Reopen a case by email for (days)', 'إعادة فتح الحالة بالبريد خلال (بالأيام)'],
  'service.presence': ['Service availability', 'حالة التوفر للخدمة'],
  'service.quality_review.sample_size': ['Cases sampled for review', 'عدد الحالات المختارة للمراجعة'],
  'voice.agent_number': ['Phone extension', 'رقم الهاتف الداخلي'],
  'workforce.adherence_tolerance_minutes': ['Schedule tolerance (minutes)', 'هامش الالتزام بالجدول (بالدقائق)'],
};

/** `some_word` -> `Some word`. */
export function humanise(text: string): string {
  const words = text.replace(/[._-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The setting's name in `lang` (`ar`, else English). */
export function settingName(key: string, lang: string): string {
  const name = SETTING_NAMES[key];
  if (name) return lang === 'ar' ? name[1] : name[0];
  return humanise(key.split('.').slice(1).join(' ') || key);
}

/** A description without the internal task and decision numbers some carry. */
export function plainDescription(text: string): string {
  return text.replace(/\s*\([^()]*\b(?:[A-Z]{1,3}\d{0,2}-T?\d+|M\d{2})\b[^()]*\)/g, '').trim();
}

/** A plainer description for settings whose own one explains their stored form
 * or the API: English, and Arabic where the setting's own one is not plain either. */
const SETTING_HELP: Record<string, readonly [string, string?]> = {
  'ai.mcp_entity_admission': [
    'Record types an outside AI agent may use, and what it may do with each. None by default.',
    'أنواع السجلات التي يستطيع وكيل خارجي استخدامها، وما يُسمح له بفعله في كل منها. لا شيء افتراضيًا.',
  ],
  'ai.record_update_field_allowlist': [
    'Fields an AI agent may change, for each record type. Any other field is refused. None by default.',
    'الحقول التي يستطيع الوكيل تغييرها في كل نوع سجل. يُرفض أي حقل آخر. لا شيء افتراضيًا.',
  ],
  'approval.email_decide_actions': [
    'Requests simple enough to approve or reject straight from the email. Any other request opens its page and asks for sign-in.',
    'الطلبات البسيطة التي يمكن الموافقة عليها أو رفضها من البريد مباشرة. أي طلب آخر يفتح صفحته ويطلب تسجيل الدخول.',
  ],
  'billing.gateway.rules': [
    'Which payment system takes a payment. The first row that matches the currency, country and amount is used.',
    'نظام الدفع الذي يستقبل الدفعة. يُستخدم أول صف يطابق العملة والبلد والمبلغ.',
  ],
  'core.base_currency': [
    'The currency of an amount written without one.',
    'عملة المبلغ المكتوب دون عملة.',
  ],
  'data_profile.schedule': [
    'Record types whose data quality is checked on a schedule, each with its timetable in cron form (0 2 * * * is every day at 02:00).',
    'أنواع السجلات التي تُفحص جودة بياناتها وفق جدول، ولكل منها موعد بصيغة cron ‏(0 2 * * * يعني يوميًا الساعة 02:00).',
  ],
  'email.tracking.enabled': [
    'Whether emails sent from records show when they are opened and which links are used. People who withdrew consent are never tracked.',
    'هل يظهر متى فُتحت رسائل السجلات وأي روابطها استُخدمت. لا يُتتبَّع من سحب موافقته أبدًا.',
  ],
  'enrichment.daily_limits': [
    'How many times a day each data provider may be asked. A provider not listed gets 100.',
    'عدد المرات التي يُسأل فيها كل مزوّد بيانات يوميًا. المزوّد غير المذكور له 100.',
  ],
  'forms.runtime_entities': [
    'Record types that open with a form you published, by the form\'s ID. Any other type keeps its own form.',
    'أنواع السجلات التي تُفتح بنموذج نشرته أنت، بمعرّف النموذج. يبقى أي نوع آخر على نموذجه.',
  ],
  'fulfilment.customer_updates': [
    'Whether the order\'s contact is told by email and SMS when it ships, is out for delivery, arrives or is late. Only with their consent.',
    'هل تُبلَّغ جهة الاتصال بالبريد والرسائل النصية عند شحن الطلب وخروجه للتسليم ووصوله وتأخره. بموافقتها فقط.',
  ],
  'fulfilment.sourcing.rules': [
    'Which stock location an order ships from. Rules are tried from the top; one with no condition fits every order.',
    'موقع المخزون الذي يُشحن منه الطلب. تُجرَّب القواعد من الأعلى؛ والقاعدة بلا شرط تناسب كل الطلبات.',
  ],
  'geocode.targets': [
    'Record types whose address is placed on the map: the address fields in order, and the field that keeps the location.',
    'أنواع السجلات التي يُحدَّد عنوانها على الخريطة: حقول العنوان بالترتيب، والحقل الذي يحفظ الموقع.',
  ],
  'integration.warehouse_entities': [
    'Record types whose changes are exported to file storage every few minutes for your data warehouse.',
    'أنواع السجلات التي تُصدَّر تغييراتها إلى مخزن الملفات كل بضع دقائق لمستودع بياناتك.',
  ],
  'jobs.quiet_windows': [
    'Hours when heavy scheduled work waits, such as large flows and report delivery. It starts once they end.',
    'ساعات تنتظر فيها الأعمال المجدولة الثقيلة، مثل التدفقات الكبيرة وتسليم التقارير، وتبدأ عند انتهائها.',
  ],
  'maps.tile_url': [
    'Where map images come from. The default is the public OpenStreetMap service, for light use; enter your own map server for more.',
    'مصدر صور الخرائط. الافتراضي خدمة OpenStreetMap العامة للاستخدام الخفيف؛ أدخل خادم خرائطك لما هو أكثر.',
  ],
  'marketing.blocklist_zones': [
    'Blocklists the daily check may look in. Add only those whose terms allow your use.',
    'قوائم الحظر التي يبحث فيها الفحص اليومي. أضف فقط ما تسمح شروطه باستخدامك.',
  ],
  'marketing.sms_quiet_hours': [
    'Hours when campaign SMS wait, in the recipient\'s local time, for each country.',
    'ساعات تنتظر فيها رسائل الحملات النصية، بالتوقيت المحلي للمستلم، لكل بلد.',
  ],
  'master.certified_only': [
    'Record types whose changes are shared with other systems only once the master record is certified.',
    'أنواع السجلات التي لا تُشارك تغييراتها مع الأنظمة الأخرى إلا بعد اعتماد السجل الرئيسي.',
  ],
  'notification.quiet_hours': [
    'Hours when low and normal priority notifications wait, in your time zone. High and urgent ones still arrive.',
    'ساعات تنتظر فيها الإشعارات منخفضة وعادية الأولوية، بتوقيتك. تصل العالية والعاجلة فورًا.',
  ],
  'omnichannel.web_chat_calendar_ref': [
    'The ID of the calendar whose working hours the web chat follows. Empty: always open.',
    'معرّف التقويم الذي تتبع المحادثة ساعات عمله. فارغ: مفتوحة دائمًا.',
  ],
  'omnichannel.web_chat_default_queue_ref': [
    'The ID of the queue that new web chats go to. Empty: none.',
    'معرّف القائمة التي تذهب إليها المحادثات الجديدة. فارغ: لا شيء.',
  ],
  'omnichannel.web_chat_offline_message': [
    'The reply a visitor gets outside working hours.',
    'الرد الذي يصل الزائر خارج ساعات العمل.',
  ],
  'ops.status.bucket': [
    'Where the public status page is copied when it changes.',
    'المكان الذي تُنسخ إليه صفحة الحالة العامة عند تغيّرها.',
  ],
  'ops.status.bucket_credentials_file': [
    'The file on the server that holds the access keys for the status page\'s storage. They are never kept in the database.',
    'الملف على الخادم الذي يحمل مفاتيح الوصول لمخزن صفحة الحالة. لا تُحفظ في قاعدة البيانات أبدًا.',
  ],
  'packages.partner_catalogues': [
    'Partner catalogues you can install packages from.',
    'كتالوجات الشركاء التي يمكنك تثبيت الحزم منها.',
  ],
  'packages.trusted_publishers': [
    'Publishers whose signed packages may be installed here. None: no package can be installed.',
    'الناشرون الذين يُسمح بتثبيت حزمهم الموقّعة هنا. بلا ناشرين: لا يمكن تثبيت أي حزمة.',
  ],
  'records.timeline_roll_in': [
    'Related records whose activity also shows on a record\'s timeline.',
    'السجلات المرتبطة التي يظهر نشاطها أيضًا في الخط الزمني للسجل.',
  ],
  'revrec.posting_target': [
    'Where approved revenue entries are posted: ledger for Attome\'s own books, or connector: followed by the integration system\'s ID.',
    'أين تُرحَّل قيود الإيراد المعتمدة: اكتب ledger لدفاتر Attome، أو connector: يليها معرّف نظام التكامل.',
  ],
  'sales.discount_policy': [
    'Discounts that need approval. A quote over any row goes to the approval process of the strictest one.',
    'الخصومات التي تحتاج موافقة. يذهب عرض السعر الذي يتجاوز أي صف إلى مسار موافقة أشدّها.',
  ],
  'sales.lead_conversion_map': [
    'Which lead field fills each field of the account, contact and opportunity a lead becomes. Enter the new record\'s field, then the lead\'s.',
    'أي حقل من العميل المحتمل يملأ كل حقل في الحساب وجهة الاتصال والفرصة الناتجة عنه. أدخل حقل السجل الجديد ثم حقل العميل المحتمل.',
  ],
  'search.personal_weights': [
    'How much higher a person\'s own records come in their search results, from 0 to 1.',
    'مقدار تقديم سجلات الشخص في نتائج بحثه، من 0 إلى 1.',
  ],
  'search.semantic_entities': [
    'Record types that search also finds by meaning, not only by words.',
    'أنواع السجلات التي يجدها البحث بالمعنى أيضًا وليس بالكلمات فقط.',
  ],
  'ai.meeting_briefs': [
    'Whether AI writes a short brief for a meeting\'s owner an hour before it starts. A person\'s own choice comes first.',
  ],
  'ai.memory_retention_days': [
    'How many days AI keeps something it remembered before it is put forward for deletion. For no practical limit, enter a very large number.',
  ],
  'core.calendar': [
    'The calendar dates are shown in: Gregorian, Hijri (Umm al-Qura) or both. A field with its own calendar keeps it.',
  ],
  'core.date_format': [
    'The order of day, month and year in a short date.',
  ],
  'core.digits': [
    'The digits that numbers and dates are written with.',
  ],
  'core.locale': [
    'The language, and how dates and numbers are written. A person\'s own choice comes first, then their organization\'s, then this one.',
  ],
  'core.start_page': [
    'The page that opens after signing in, as its address inside Attome, starting with /.',
  ],
  'core.time_zone': [
    'The time zone dates and times are shown in.',
    'المنطقة الزمنية التي تُعرض بها التواريخ والأوقات.',
  ],
  'voice.agent_number': [
    'Your own phone number, with its country code, or your extension. A call placed from Attome rings it first, then the customer.',
    'رقم هاتفك مع رمز البلد، أو رقم تحويلتك. ترن المكالمة من Attome عليه أولًا ثم على العميل.',
  ],
  'ops.read_only': [
    'While on, nobody can change anything. Reading, signing in and this switch keep working.',
  ],
  'ops.status.enabled': [
    'Whether anyone can see the status page (public components, incidents and maintenance) without signing in. Off by default.',
    'هل يستطيع أي شخص رؤية صفحة الحالة (المكونات والحوادث والصيانة العامة) دون تسجيل دخول. معطّل افتراضيًا.',
  ],
  'ops.status.webhook_url': [
    'The address of a status tool that is told when the public status changes. Empty: nothing is sent.',
    'عنوان أداة حالة تُبلَّغ عند تغيّر الحالة العامة. فارغ: لا يُرسل شيء.',
  ],
  'ops.status_auto_publish_minutes': [
    'Minutes after which an incident that Attome drafted is published by itself, in both languages. 0: a person publishes each one.',
  ],
  'ops.status_watch': [
    'Whether a part of the status page that stays down for three minutes gets a draft incident, seen only by your team.',
  ],
  'billing.credit.auto_hold': [
    'Each night, put on credit hold every account whose invoice is overdue by more than the days set in "Hold credit after".',
  ],
  'billing.portal.payments': [
    'Whether portal users see their own account\'s open invoices and saved payment methods. Off by default.',
  ],
  'billing.portal.subscriptions': [
    'Whether portal users see their own account\'s subscriptions and the charges still to come. Off by default.',
  ],
  'billing.seller_country': [
    'Your company\'s country: the seller\'s side of VAT on every invoice line.',
  ],
  'commerce.abandoned_cart.enabled': [
    'Whether shop carts left idle can start a marketing journey for the buyer, only with their marketing consent. Off by default.',
    'هل تبدأ السلال المتروكة رحلة تسويقية للمشتري، بموافقته على التسويق فقط. معطّل افتراضيًا.',
  ],
  'commerce.currency': [
    'The currency the shop shows prices and takes orders in.',
  ],
  'commerce.guest_account': [
    'The ID of the account that orders placed without signing in go under. Empty: guests cannot check out.',
  ],
  'commerce.stock_location': [
    'The ID of the stock location whose free stock the shop shows as in stock, low or sold out. Empty: stock is not shown.',
  ],
  'fulfilment.portal': [
    'Whether portal users see their own account\'s orders, with shipments and tracking numbers. Off by default.',
  ],
  'marketing.form_intake.user': [
    'The service account that marketing form entries are filed under. It needs permission to create and edit leads or contacts; never use a person\'s account. Empty: forms take no entries.',
  ],
  'marketing.journey_quiet_hours': [
    'Hours and weekend days when journeys hold their messages, in your organization\'s time zone. None by default.',
    'الساعات وأيام العطلة التي تؤجّل فيها الرحلات رسائلها، بتوقيت مؤسستك. لا شيء افتراضيًا.',
  ],
  'marketing.segment_user': [
    'The ID of the user whose access is used to refresh lists that were given wide access. Empty: such lists are not refreshed.',
  ],
  'marketing.social_post_approval': [
    'Whether social posts publish only after someone approves them. Off: a scheduled post publishes at its time.',
  ],
  'service.anonymous_intake.offerings': [
    'The IDs of the services people can request from a web form without signing in. Empty: none.',
  ],
  'service.anonymous_intake.user': [
    'The service account that requests made without signing in are filed under. It needs permission to create work requests; never use a person\'s account. Empty: none are taken.',
  ],
  'catalog.export_enabled': [
    'Whether other data catalogue tools, such as Purview or Collibra, may read this catalogue. Descriptions only, never record values. Off by default.',
    'هل يجوز لأدوات فهارس البيانات الأخرى مثل Purview أو Collibra قراءة هذا الفهرس. الأوصاف فقط دون قيم السجلات. معطّل افتراضيًا.',
  ],
  'enrichment.contact_data': [
    'Whether data about people may be looked up. Off by default. Turning it on needs the ID of the processing record that states its legal basis.',
    'هل يجوز البحث عن بيانات الأشخاص. معطّل افتراضيًا. يتطلب تفعيله معرّف سجل المعالجة الذي يذكر الأساس النظامي.',
  ],
  'enrichment.rules': [
    'When data is looked up by itself: for new accounts and leads, and again after some days for records that are still active. A provider runs only once its connection is set up.',
  ],
  'lineage.export_enabled': [
    'Whether administrators may export the map of where data comes from. Names only, never record values. Off by default.',
    'هل يستطيع المسؤولون تصدير خريطة مصادر البيانات. الأسماء فقط دون أي قيمة من السجلات. معطّل افتراضيًا.',
  ],
  'model.publish.quality_gate': [
    'What happens when a form or page with accessibility or speed problems is published.',
    'ما يحدث عند نشر نموذج أو صفحة فيها مشكلات في سهولة الوصول أو السرعة.',
  ],
  'records.contract_period_hours': [
    'Hours the data of a deleted field is kept before it is removed for good. 168 (a week) by default.',
  ],
  'records.export_formula_guard': [
    'Whether exported files write a cell that looks like a formula as plain text, so a spreadsheet does not run it.',
  ],
  'records.partition_row_threshold': [
    'How many rows a record type must hold before its table may be split by date. 50,000,000 by default.',
  ],
  'compliance.double_opt_in_countries': [
    'Countries where marketing consent from a public form counts only once the person confirms it from an email. Empty: consent counts when given.',
  ],
  'compliance.dsr_response_days': [
    'Days in which a person\'s privacy request (to see, correct or erase their data) must be answered. 0: the limit in your country\'s law, or 30.',
  ],
  'grc.max_admins': [
    'The most active administrators allowed. More than this, or none, is reported as a finding.',
  ],
  'core.country': [
    'The country you work in.',
  ],
  'core.dark_mode_default': [
    'Whether new users start in dark mode. A person\'s own choice comes first.',
  ],
  'core.default_country': [
    'The country of a phone number written without its country code.',
  ],
  'core.fx_source': [
    'The exchange rate source to use when two give a rate for the same day: manual for rates typed in by an administrator, or the source\'s name. Empty: no preference.',
  ],
  'core.list_page_size': [
    'How many rows an administration list shows on a page.',
  ],
  'geocode.base_url': [
    'The address of the service that finds places on the map (Nominatim, or one that works the same way). Empty: addresses are not looked up.',
    'عنوان الخدمة التي تحدد المواقع على الخريطة (Nominatim أو خدمة تعمل بطريقتها). فارغ: لا تُحدَّد المواقع.',
  ],
  'i18n.draft_locales': [
    'Languages for which an agent drafts missing translations every hour, for a person to review. None by default.',
  ],
};

export function settingHelp(key: string, lang: string): string | null {
  return SETTING_HELP[key]?.[lang === 'ar' ? 1 : 0] ?? null;
}
