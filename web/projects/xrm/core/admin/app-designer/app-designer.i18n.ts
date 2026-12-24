/**
 * The texts of the Apps page and the app designer, registered on their routes
 * (`provideLayerCatalog`). Their namespace, `appDesigner`, is owned by this
 * layer only.
 */
export const appDesignerEn = {
  appDesigner: {
    title: 'Apps',
    lead: 'An app is a menu of its own for one kind of work. People pick it above their menu.',
    new: 'New app', none: 'No apps yet', noneText: 'Make one for the people who need only a part of the system, such as technicians or a sales team.',
    edit: 'Change', use: 'Open the app', changed: 'Changed {when}', waits: 'The last change is not published',
    all: 'All apps', noApp: 'This app does not exist', menuOf: 'Menu of an app',

    add: 'What to add',
    opens: { page: 'Page', list: 'List of records', new: 'New record', dashboard: 'Dashboard', report: 'Report', link: 'Address' },
    group: 'Group', groupNote: 'Entries that belong together', newGroup: 'New group', linkNote: 'Any page, also of another website',
    customPage: 'Custom page', notPublished: 'not published',
    nothingThere: 'There is nothing of this kind yet.',
    empty: 'Add a group, or something to open.', emptyGroup: 'Drop entries here',

    entry: 'Entry of the menu', label: 'Name in the menu', opensWhat: 'What it opens', which: 'Which one',
    address: 'Address', addressHint: 'A page of this system, such as {example}, or a whole address that starts with https://.',
    isGone: 'What this entry opened is gone. Choose something else.', isWaiting: 'It is not published yet, so people cannot open it.',
    who: 'Who sees it', everybody: 'Everybody who uses this app', onlyRole: 'Show it only to a role',
    whoHint: 'Seeing an entry gives nobody more access than they have.',
    onlyFor: 'Only for {roles}', startFor: 'First page of {roles}',
    used: '{count, plural, =0 {Nobody opened it in the last {days} days.} one {Opened once in the last {days} days.} other {Opened {n} times in the last {days} days.}}',

    theApp: 'The app', name: 'Name', icon: 'Icon', history: 'Versions of this app',
    starts: 'First page', startsLead: 'People begin on the first entry they see. A role can begin somewhere else.', addStart: 'Add a role',

    seeAs: 'See it as', administrator: 'Administrator',
    seesNothing: 'This role sees nothing here', seesNothingText: 'People who have only this role are not offered the app.',

    published: 'Published. People can pick the app above their menu now.',
    check: {
      noName: 'The app has no name', empty: 'The menu is empty, so nobody is offered the app', tooMany: 'The menu has too many entries',
      noLabel: 'Something in the menu has no name', duplicate: '{name} is there twice in one group', nothing: '{name} does not open anything yet',
      badAddress: 'The address of {name} must start with https://, http:// or /', gone: 'What {name} opened is gone', waiting: 'What {name} opens is not published yet',
      emptyGroup: '{name} is empty, so nobody sees it',
    },
  },
};

export const appDesignerAr = {
  appDesigner: {
    title: 'التطبيقات',
    lead: 'التطبيق قائمة خاصة بنوع واحد من العمل. يختاره المستخدمون من أعلى قائمتهم.',
    new: 'تطبيق جديد', none: 'لا توجد تطبيقات بعد', noneText: 'أنشئ تطبيقًا لمن يحتاجون جزءًا من النظام فقط، كالفنيين أو فريق المبيعات.',
    edit: 'تعديل', use: 'فتح التطبيق', changed: 'عُدّل {when}', waits: 'آخر تعديل لم يُنشر',
    all: 'كل التطبيقات', noApp: 'هذا التطبيق غير موجود', menuOf: 'قائمة تطبيق',

    add: 'ما تريد إضافته',
    opens: { page: 'صفحة', list: 'قائمة سجلات', new: 'سجل جديد', dashboard: 'لوحة معلومات', report: 'تقرير', link: 'عنوان' },
    group: 'مجموعة', groupNote: 'عناصر يجمعها موضوع واحد', newGroup: 'مجموعة جديدة', linkNote: 'أي صفحة، ولو في موقع آخر',
    customPage: 'صفحة مخصصة', notPublished: 'غير منشورة',
    nothingThere: 'لا يوجد شيء من هذا النوع بعد.',
    empty: 'أضف مجموعة أو شيئًا يُفتح.', emptyGroup: 'أفلت العناصر هنا',

    entry: 'عنصر في القائمة', label: 'الاسم في القائمة', opensWhat: 'ما الذي يفتحه', which: 'أيّها',
    address: 'العنوان', addressHint: 'صفحة من هذا النظام مثل {example}، أو عنوان كامل يبدأ بـ https://.',
    isGone: 'ما كان يفتحه هذا العنصر لم يعد موجودًا. اختر شيئًا آخر.', isWaiting: 'لم يُنشر بعد، فلا يستطيع المستخدمون فتحه.',
    who: 'من يراه', everybody: 'كل من يستخدم هذا التطبيق', onlyRole: 'إظهاره لدور محدد فقط',
    whoHint: 'رؤية العنصر لا تمنح أحدًا صلاحيات أكثر مما لديه.',
    onlyFor: 'فقط لـ {roles}', startFor: 'الصفحة الأولى لـ {roles}',
    used: '{count, plural, =0 {لم يفتحه أحد خلال آخر {days} يومًا.} one {فُتح مرة واحدة خلال آخر {days} يومًا.} two {فُتح مرتين خلال آخر {days} يومًا.} few {فُتح {n} مرات خلال آخر {days} يومًا.} many {فُتح {n} مرة خلال آخر {days} يومًا.} other {فُتح {n} مرة خلال آخر {days} يومًا.}}',

    theApp: 'التطبيق', name: 'الاسم', icon: 'الأيقونة', history: 'إصدارات هذا التطبيق',
    starts: 'الصفحة الأولى', startsLead: 'يبدأ المستخدمون بأول عنصر يرونه. ويمكن لدور أن يبدأ من مكان آخر.', addStart: 'إضافة دور',

    seeAs: 'عرضه بصفة', administrator: 'مسؤول النظام',
    seesNothing: 'لا يرى هذا الدور شيئًا هنا', seesNothingText: 'من لديه هذا الدور فقط لا يُعرض عليه التطبيق.',

    published: 'نُشر التطبيق. يمكن للمستخدمين اختياره الآن من أعلى قائمتهم.',
    check: {
      noName: 'التطبيق بلا اسم', empty: 'القائمة فارغة، فلن يُعرض التطبيق على أحد', tooMany: 'في القائمة عناصر أكثر من اللازم',
      noLabel: 'في القائمة شيء بلا اسم', duplicate: '{name} مكرر في المجموعة نفسها', nothing: '{name} لا يفتح شيئًا بعد',
      badAddress: 'يجب أن يبدأ عنوان {name} بـ https:// أو http:// أو /', gone: 'ما كان يفتحه {name} لم يعد موجودًا', waiting: 'ما يفتحه {name} لم يُنشر بعد',
      emptyGroup: '{name} فارغة، فلا يراها أحد',
    },
  },
};
