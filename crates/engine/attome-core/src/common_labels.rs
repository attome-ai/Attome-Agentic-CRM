//! Arabic for the names the platform's own entities and fields share.
//!
//! The packs carry their own labels (`metadata_label`); the entities the
//! platform provisions itself (account, contact, activity, invoice) have
//! English base names only, so an Arabic form mixed both languages. A stored
//! label always wins; this table answers only when there is none.

/// `(English base name, Arabic)`, sorted by the English name.
const ARABIC: &[(&str, &str)] = &[
    ("API Key", "مفتاح واجهة البرمجة"),
    ("Account", "الحساب"),
    ("Account Name", "اسم الحساب"),
    ("Active", "نشط"),
    ("Activity", "النشاط"),
    ("Activity Date", "تاريخ النشاط"),
    ("Activity Type", "نوع النشاط"),
    ("Address", "العنوان"),
    ("Agent", "الوكيل"),
    ("Agreement", "الاتفاقية"),
    ("Amendment", "التعديل"),
    ("Amount", "المبلغ"),
    ("Annual Revenue", "الإيرادات السنوية"),
    ("Approval Request", "طلب الموافقة"),
    ("Assessment", "التقييم"),
    ("Asset", "الأصل"),
    ("Asset Tag", "رقم الأصل"),
    ("Attachments", "المرفقات"),
    ("Audit Header", "سجل التدقيق"),
    ("Baseline", "الخط المرجعي"),
    ("Body", "النص"),
    ("Branch code", "رمز الفرع"),
    ("Budget", "الميزانية"),
    ("Category", "الفئة"),
    ("Change Request", "طلب التغيير"),
    ("Channel", "القناة"),
    ("Clause", "البند"),
    ("Communication", "الاتصال"),
    ("Company Name", "اسم الشركة"),
    ("Completed", "مكتمل"),
    ("Completed At", "وقت الإكمال"),
    ("Consent", "الموافقة على البيانات"),
    ("Consent Purpose", "غرض الموافقة"),
    ("Contact", "جهة الاتصال"),
    ("Contract", "العقد"),
    ("Contract Value", "قيمة العقد"),
    ("Control", "الضابط"),
    ("Converted Account", "الحساب المحوّل إليه"),
    ("Cost Center", "مركز التكلفة"),
    ("Counterparty", "الطرف المقابل"),
    ("Credit Limit", "الحد الائتماني"),
    ("Currency", "العملة"),
    ("Custodian", "المسؤول عن العهدة"),
    ("Customer", "العميل"),
    ("Dashboard", "لوحة المعلومات"),
    ("Data Source", "مصدر البيانات"),
    ("Decision", "القرار"),
    ("Deliverable", "المخرج"),
    ("Depreciation Method", "طريقة الإهلاك"),
    ("Description", "الوصف"),
    ("Direction", "الاتجاه"),
    ("Discount", "الخصم"),
    ("Discount Percent", "نسبة الخصم"),
    ("Discount Total", "إجمالي الخصم"),
    ("Disposed On", "تاريخ الاستبعاد"),
    ("Document", "المستند"),
    ("Due At", "وقت الاستحقاق"),
    ("Due Date", "تاريخ الاستحقاق"),
    ("Duration (minutes)", "المدة (بالدقائق)"),
    ("Effective Date", "تاريخ السريان"),
    ("Email", "البريد الإلكتروني"),
    ("Email Domain", "نطاق البريد"),
    ("End Date", "تاريخ الانتهاء"),
    ("Entity Name", "اسم الكيان"),
    ("Evidence", "الدليل"),
    ("Expected Close Date", "تاريخ الإغلاق المتوقع"),
    ("Expense", "المصروف"),
    ("Expires On", "ينتهي في"),
    ("External System Id", "معرّف النظام الخارجي"),
    ("Finding", "الملاحظة"),
    ("Full Name", "الاسم الكامل"),
    ("Grand Total", "الإجمالي الكلي"),
    ("Industry", "القطاع"),
    ("Invoice", "الفاتورة"),
    ("Invoice Number", "رقم الفاتورة"),
    ("Is Active", "نشط"),
    ("Issue", "المشكلة"),
    ("Issued Date", "تاريخ الإصدار"),
    ("Job Title", "المسمى الوظيفي"),
    ("Key", "المفتاح"),
    ("Label", "التسمية"),
    ("Lead", "العميل المحتمل"),
    ("Lead Name", "اسم العميل المحتمل"),
    ("Lead Source", "مصدر العميل المحتمل"),
    ("Lead Status", "حالة العميل المحتمل"),
    ("Lifecycle Status", "حالة دورة الحياة"),
    ("Line Total", "إجمالي البند"),
    ("Location", "الموقع"),
    ("Meeting", "الاجتماع"),
    ("Meeting Id", "معرّف الاجتماع"),
    ("Meeting Link", "رابط الاجتماع"),
    ("Meeting Provider", "مزود الاجتماع"),
    ("Metric", "المؤشر"),
    ("Name", "الاسم"),
    ("Name (Arabic)", "الاسم بالعربية"),
    ("Net Total", "الصافي"),
    ("Note", "الملاحظة"),
    ("Notes", "الملاحظات"),
    ("Obligation", "الالتزام"),
    ("Offering", "الخدمة المقدمة"),
    ("One-time Total", "إجمالي لمرة واحدة"),
    ("Open Balance", "الرصيد المفتوح"),
    ("Opportunity", "الفرصة"),
    ("Opportunity Name", "اسم الفرصة"),
    ("Order", "الطلب"),
    ("Ordered On", "تاريخ الطلب"),
    ("Organisation", "المؤسسة"),
    ("Organization", "المؤسسة"),
    ("Owner", "المالك"),
    ("Paid", "المدفوع"),
    ("Parent Account", "الحساب الرئيسي"),
    ("Parent Asset (Component Of)", "الأصل الرئيسي (جزء من)"),
    ("Party", "الطرف"),
    ("Payment", "الدفعة"),
    ("Period", "الفترة"),
    ("Person", "الشخص"),
    ("Phone", "الهاتف"),
    ("Policy", "السياسة"),
    ("Price List", "قائمة الأسعار"),
    ("Price List Item", "بند قائمة الأسعار"),
    ("Priority", "الأولوية"),
    ("Privilege", "الصلاحية"),
    ("Product", "المنتج"),
    ("Program", "البرنامج"),
    ("Project", "المشروع"),
    ("Purchase Cost", "تكلفة الشراء"),
    ("Purchased On", "تاريخ الشراء"),
    ("Quote", "عرض السعر"),
    ("Quote Line", "بند عرض السعر"),
    ("Record Id", "معرّف السجل"),
    ("Recurring (annual)", "المتكرر (سنوياً)"),
    ("Reference", "المرجع"),
    ("Regarding Entity", "الكيان المعني"),
    ("Regarding Id", "معرّف السجل المعني"),
    ("Regulation", "اللائحة"),
    ("Reminder", "التذكير"),
    ("Renewal Date", "تاريخ التجديد"),
    ("Report", "التقرير"),
    ("Requirement", "المتطلب"),
    ("Risk", "الخطر"),
    ("Role", "الدور"),
    ("SLA Policy", "سياسة مستوى الخدمة"),
    ("Salvage Value", "القيمة المتبقية"),
    ("Scenario", "السيناريو"),
    ("Sequence", "التسلسل"),
    ("Service Catalog", "كتالوج الخدمات"),
    ("Service Category", "فئة الخدمة"),
    ("Service Offering", "الخدمة المقدمة"),
    ("Severity", "الخطورة"),
    ("Shipping", "الشحن"),
    ("Source", "المصدر"),
    ("Stage", "المرحلة"),
    ("Start Date", "تاريخ البدء"),
    ("Status", "الحالة"),
    ("Subject", "الموضوع"),
    ("Subtotal", "المجموع الفرعي"),
    ("Tax Total", "إجمالي الضريبة"),
    ("Team", "الفريق"),
    ("Territory", "المنطقة"),
    ("Ticket", "التذكرة"),
    ("Time Entry", "قيد الوقت"),
    ("Timesheet", "سجل الدوام"),
    ("Title", "العنوان"),
    ("Total", "الإجمالي"),
    ("Total Contract Value", "إجمالي قيمة العقد"),
    ("Type", "النوع"),
    ("Unit Price", "سعر الوحدة"),
    ("User", "المستخدم"),
    ("VAT Estimate", "ضريبة القيمة المضافة التقديرية"),
    ("VAT Total", "إجمالي ضريبة القيمة المضافة"),
    ("Vendor", "المورّد"),
    ("Version", "الإصدار"),
    ("Visible", "ظاهر"),
    ("Visit code", "رمز الزيارة"),
    ("Warranty Expires On", "انتهاء الضمان"),
    ("Web Portal", "بوابة الويب"),
    ("Website", "الموقع الإلكتروني"),
    ("Work Item", "عنصر العمل"),
    ("Work Queue", "قائمة العمل"),
    ("Work Request", "طلب العمل"),
    ("Workflow", "سير العمل"),
    ("Written Off", "المشطوب"),
];

/// The Arabic for a platform base name in the asked-for language, or `None`.
/// The currency beside an amount (`Discount currency`) follows the amount's
/// own name. Pure.
pub fn common_label(base_name: &str, requested_locale: Option<&str>) -> Option<String> {
    if requested_locale.map(crate::label_store::language_of) != Some("ar") {
        return None;
    }
    let find = |name: &str| {
        ARABIC
            .binary_search_by(|(english, _)| english.cmp(&name))
            .ok()
            .and_then(|at| ARABIC.get(at))
            .map(|(_, arabic)| *arabic)
    };
    if let Some(label) = find(base_name) {
        return Some(label.to_owned());
    }
    let amount = base_name.strip_suffix(" currency")?;
    find(amount).map(|label| format!("عملة {label}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_table_is_sorted_so_the_search_finds_every_name() {
        assert!(ARABIC.windows(2).all(|w| w[0].0 < w[1].0));
    }

    #[test]
    fn only_an_arabic_reader_gets_the_arabic_name() {
        assert_eq!(common_label("Name", Some("ar-SA")).as_deref(), Some("الاسم"));
        assert_eq!(common_label("Name", Some("en-US")), None);
        assert_eq!(common_label("Name", None), None);
        assert_eq!(common_label("Flux Capacitor", Some("ar")), None);
        assert_eq!(
            common_label("Discount currency", Some("ar")).as_deref(),
            Some("عملة الخصم")
        );
    }
}
