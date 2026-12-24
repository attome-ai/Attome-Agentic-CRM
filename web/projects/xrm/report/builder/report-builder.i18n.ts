/**
 * Y14-T4: the report builder's own words, registered on its route
 * (`provideLayerCatalog`), so that no other page carries them.
 */
export const reportBuilderEn = {
  reportBuilder: {
    title: 'Report builder', lead: 'Make a report by choosing what it shows, or open one that is ready.',
    new: 'New report', what: 'What is it about?', aboutType: 'About: {type}',
    ready: 'Ready reports', noneReady: 'No ready reports yet', noneReadyText: 'Reports that are shared with your roles or teams appear here.',
    name: 'Name', about: 'About', youCan: 'Access', access: { read: 'Can open it', edit: 'Can open and change it' },
    showAs: 'Show as', layouts: { list: 'List', totals: 'Totals', cross: 'Cross table' },
    figure: 'Figure', figureOf: 'Field for the figure',
    figures: { count: 'Number of records', sum: 'Sum of', avg: 'Average of', min: 'Lowest', max: 'Highest', count_distinct: 'Number of different' },
    down: 'One row for each', across: 'One column for each', by: 'By',
    buckets: { day: 'by day', week: 'by week', month: 'by month', quarter: 'by quarter', year: 'by year' },
    questions: 'Ask when it is opened', questionsText: 'Whoever opens the report answers first, and it shows only the records that fit.',
    addQuestion: 'Ask for a field', askedAs: 'How {field} is asked for', dropQuestion: 'No longer ask for {field}', choose: 'Choose…',
    ways: { is: 'is', contains: 'contains', least: 'is at least', most: 'is at most', from: 'from a day on', until: 'until a day', on: 'on a day' },
    ask: { is: '{field}', contains: '{field} contains', least: '{field}, at least', most: '{field}, at most', from: '{field} from', until: '{field} until', on: '{field} on' },
    nothingYet: 'Nothing to show yet', nothingYetText: 'Add a column, or choose what to add up and for which groups.', unanswered: 'Answer the questions above to see the report',
    chart: 'Chart', noChart: 'No chart', charts: { bar: 'Bars', line: 'Line', area: 'Area', donut: 'Ring', funnel: 'Funnel' },
    total: 'Total', overall: 'Overall', empty: 'Not filled in',
    change: 'Change the report', save: 'Save', saveTitle: 'Save the report', saved: 'The report is saved.', pending: 'Somebody has to approve this report before it can be used.',
    nameTaken: 'There is already a report or query with this name.', onlyAdmins: 'Only administrators can save a new report.',
    share: {
      open: 'Share', title: 'Share “{name}”', lead: 'Everybody sees only the records they may see anyway.', nobody: 'It is not shared with anybody yet. Administrators can always open it.',
      role: 'Role', team: 'Team', add_role: 'Add a role', add_team: 'Add a team', stop: 'Stop sharing', done: 'The report is shared.', none: 'The report is no longer shared.',
    },
  },
};

export const reportBuilderAr: typeof reportBuilderEn = {
  reportBuilder: {
    title: 'منشئ التقارير', lead: 'أنشئ تقريرًا باختيار ما يعرضه، أو افتح تقريرًا جاهزًا.',
    new: 'تقرير جديد', what: 'عمّ يتحدث التقرير؟', aboutType: 'عن: {type}',
    ready: 'التقارير الجاهزة', noneReady: 'لا توجد تقارير جاهزة بعد', noneReadyText: 'تظهر هنا التقارير المشارَكة مع أدوارك أو فرقك.',
    name: 'الاسم', about: 'عن', youCan: 'الصلاحية', access: { read: 'يمكن فتحه', edit: 'يمكن فتحه وتغييره' },
    showAs: 'طريقة العرض', layouts: { list: 'قائمة', totals: 'إجماليات', cross: 'جدول متقاطع' },
    figure: 'الرقم', figureOf: 'حقل الرقم',
    figures: { count: 'عدد السجلات', sum: 'مجموع', avg: 'متوسط', min: 'الأدنى', max: 'الأعلى', count_distinct: 'عدد القيم المختلفة' },
    down: 'صف لكل', across: 'عمود لكل', by: 'حسب',
    buckets: { day: 'حسب اليوم', week: 'حسب الأسبوع', month: 'حسب الشهر', quarter: 'حسب الربع', year: 'حسب السنة' },
    questions: 'أسئلة عند الفتح', questionsText: 'يجيب من يفتح التقرير أولًا، فيعرض السجلات المطابقة فقط.',
    addQuestion: 'السؤال عن حقل', askedAs: 'طريقة السؤال عن {field}', dropQuestion: 'عدم السؤال عن {field}', choose: 'اختر…',
    ways: { is: 'يساوي', contains: 'يحتوي على', least: 'لا يقل عن', most: 'لا يزيد عن', from: 'من يوم فصاعدًا', until: 'حتى يوم', on: 'في يوم' },
    ask: { is: '{field}', contains: '{field} يحتوي على', least: '{field}، على الأقل', most: '{field}، على الأكثر', from: '{field} من', until: '{field} حتى', on: '{field} في' },
    nothingYet: 'لا شيء لعرضه بعد', nothingYetText: 'أضف عمودًا، أو اختر ما يُجمع ولأي مجموعات.', unanswered: 'أجب عن الأسئلة أعلاه لعرض التقرير',
    chart: 'المخطط', noChart: 'بلا مخطط', charts: { bar: 'أعمدة', line: 'خط', area: 'مساحة', donut: 'حلقة', funnel: 'قمع' },
    total: 'الإجمالي', overall: 'المجمل', empty: 'غير معبأ',
    change: 'تغيير التقرير', save: 'حفظ', saveTitle: 'حفظ التقرير', saved: 'حُفظ التقرير.', pending: 'يجب أن يعتمد شخص آخر هذا التقرير قبل استخدامه.',
    nameTaken: 'يوجد تقرير أو استعلام بهذا الاسم.', onlyAdmins: 'يمكن للمسؤولين فقط حفظ تقرير جديد.',
    share: {
      open: 'مشاركة', title: 'مشاركة «{name}»', lead: 'لا يرى كل شخص إلا السجلات المسموح له برؤيتها أصلًا.', nobody: 'لم يُشارَك مع أحد بعد. ويمكن للمسؤولين فتحه دائمًا.',
      role: 'دور', team: 'فريق', add_role: 'إضافة دور', add_team: 'إضافة فريق', stop: 'إيقاف المشاركة', done: 'شورك التقرير.', none: 'لم يعد التقرير مشارَكًا.',
    },
  },
};
