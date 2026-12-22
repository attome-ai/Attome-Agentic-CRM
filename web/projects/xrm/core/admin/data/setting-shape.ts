import { humanise } from './setting-names';

/** What a word in a setting names, so it is picked by name and not typed. */
export type WordOf = 'entity' | 'country' | 'currency' | 'locale' | 'timezone' | 'action' | 'provider';

/** How one value of a structured setting is edited. */
export type SettingShape =
  | { is: 'text' | 'time' | 'number' | 'switch' }
  | { is: 'choice'; options?: (string | number)[]; of?: WordOf }
  /** Fields with fixed names. */
  | { is: 'group'; fields: { key: string; shape: SettingShape; required: boolean }[]; nullable: boolean }
  /** Rows a person adds, each a name and a value. */
  | { is: 'map'; key: SettingShape; value: SettingShape }
  | { is: 'list'; item: SettingShape };

type Schema = Record<string, unknown>;

const word = (of: WordOf): SettingShape => ({ is: 'choice', of });
const list = (item: SettingShape): SettingShape => ({ is: 'list', item });
const map = (key: SettingShape, value: SettingShape): SettingShape => ({ is: 'map', key, value });
const group = (fields: Record<string, SettingShape>, required: string[] = Object.keys(fields)): SettingShape =>
  ({ is: 'group', nullable: false, fields: Object.entries(fields).map(([key, shape]) => ({ key, shape, required: required.includes(key) })) });
const text: SettingShape = { is: 'text' };
const time: SettingShape = { is: 'time' };
const number: SettingShape = { is: 'number' };
const onCreate = group({ enabled: { is: 'switch' }, providers: list(word('provider')) }, []);
const refresh = group({ enabled: { is: 'switch' }, every_days: number, providers: list(word('provider')) }, []);

/** Settings whose schema does not say all a person needs: which words name a
 * record type, a country or an action, and the shape of an open object. */
const SHAPES: Record<string, SettingShape> = {
  'ai.mcp_entity_admission': map(word('entity'), list({ is: 'choice', options: ['read', 'create', 'update', 'delete'] })),
  'ai.record_update_field_allowlist': map(word('entity'), list(text)),
  'approval.email_decide_actions': list(word('action')),
  'billing.gateway.rules': list(group({ system_id: text, currency: word('currency'), country: word('country'), min: text, max: text }, ['system_id'])),
  'billing.seller_country': word('country'),
  'commerce.currency': word('currency'),
  'compliance.double_opt_in_countries': list(word('country')),
  'core.base_currency': word('currency'),
  'core.country': word('country'),
  'core.default_country': word('country'),
  'core.locale': word('locale'),
  'core.time_zone': word('timezone'),
  'data_profile.schedule': map(word('entity'), text),
  'enrichment.daily_limits': map(word('provider'), number),
  'enrichment.rules': group({ account_on_create: onCreate, lead_on_create: onCreate, refresh_company: refresh, refresh_contact: refresh, active_within_days: number }, []),
  'forms.runtime_entities': map(word('entity'), text),
  'geocode.targets': list(group({ entity: word('entity'), address: list(text), location: text })),
  'i18n.draft_locales': list(word('locale')),
  'integration.warehouse_entities': list(word('entity')),
  'marketing.journey_quiet_hours': { ...group({ start: time, end: time, weekend_days: list({ is: 'choice', options: [0, 1, 2, 3, 4, 5, 6] }) }, ['start', 'end']), nullable: true } as SettingShape,
  'marketing.sms_quiet_hours': map(word('country'), group({ start: time, end: time })),
  'master.certified_only': list(word('entity')),
  'records.timeline_roll_in': map(word('entity'), list(group({ entity: word('entity'), via: text }))),
  'search.semantic_entities': list(word('entity')),
};

/** What the app itself remembers for a person; it is not set by hand. */
export const APP_KEPT_SETTINGS: ReadonlySet<string> = new Set(['core.tours_seen', 'records.bulk_actions']);

export function shapeOf(schema: Schema, settingKey?: string): SettingShape {
  const known = settingKey ? SHAPES[settingKey] : undefined;
  if (known) return known;
  if (Array.isArray(schema['enum'])) return { is: 'choice', options: schema['enum'] as string[] };
  const types = ([] as unknown[]).concat(schema['type']);
  if (types.includes('boolean')) return { is: 'switch' };
  if (types.includes('object')) {
    const fields = schema['properties'] as Record<string, Schema> | undefined;
    if (!fields) return map(text, shapeOf((schema['additionalProperties'] as Schema | undefined) ?? { type: 'string' }));
    const required = (schema['required'] as string[] | undefined) ?? [];
    return {
      is: 'group', nullable: types.includes('null'),
      fields: Object.entries(fields).map(([key, s]) => ({ key, shape: shapeOf(s), required: required.includes(key) })),
    };
  }
  if (types.includes('array')) return list(shapeOf((schema['items'] as Schema | undefined) ?? { type: 'string' }));
  if (types.includes('string')) return String(schema['pattern'] ?? '').startsWith('^([01][0-9]|2[0-3]):') ? time : text;
  return types.includes('integer') || types.includes('number') ? { is: 'number' } : text;
}

/** An empty value to start a new row with. */
export function blank(shape: SettingShape): unknown {
  switch (shape.is) {
    case 'list': case 'map': return [];
    case 'group': return Object.fromEntries(shape.fields.map(f => [f.key, blank(f.shape)]));
    case 'switch': return false;
    case 'number': return null;
    default: return '';
  }
}

/** `value` as the editor holds it: a map is a list of `[name, value]` rows. */
export function openValue(shape: SettingShape, value: unknown): unknown {
  if (value === null || value === undefined) return blank(shape);
  switch (shape.is) {
    case 'list': return (value as unknown[]).map(v => openValue(shape.item, v));
    case 'map': return Object.entries(value as object).map(([k, v]) => [k, openValue(shape.value, v)]);
    case 'group': {
      const from = value as Record<string, unknown>;
      const known = Object.fromEntries(shape.fields.map(f => [f.key, openValue(f.shape, from[f.key])]));
      return { ...from, ...known };
    }
    default: return value;
  }
}

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  return typeof value === 'object' && Object.values(value).every(isEmpty);
}

/** The value to save: empty rows and empty optional fields are left out. */
export function closeValue(shape: SettingShape, held: unknown): unknown {
  switch (shape.is) {
    case 'list':
      return (held as unknown[]).map(v => closeValue(shape.item, v)).filter(v => !isEmpty(v));
    case 'map':
      return Object.fromEntries((held as [string, unknown][])
        .filter(([k]) => String(k).trim() !== '').map(([k, v]) => [String(k).trim(), closeValue(shape.value, v)]));
    case 'group': {
      const out: Record<string, unknown> = { ...(held as object) };
      for (const f of shape.fields) {
        out[f.key] = closeValue(f.shape, out[f.key]);
        if (!f.required && isEmpty(out[f.key])) delete out[f.key];
      }
      return shape.nullable && isEmpty(out) ? null : out;
    }
    case 'text': case 'choice': case 'time': return typeof held === 'string' ? held.trim() : held;
    default: return held;
  }
}

/** Names of the fields and choices inside settings: `[English, Arabic]`. */
const VALUE_NAMES: Record<string, readonly [string, string]> = {
  start: ['From', 'من'], end: ['To', 'إلى'], ar: ['Arabic', 'العربية'], en: ['English', 'الإنجليزية'],
  system_id: ['Payment system ID', 'معرّف نظام الدفع'], currency: ['Currency', 'العملة'], country: ['Country', 'البلد'],
  min: ['Amount from', 'المبلغ من'], max: ['Amount up to', 'المبلغ حتى'],
  strategy: ['How to choose the location', 'طريقة اختيار الموقع'], condition: ['Applies when', 'ينطبق عندما'],
  location_id: ['Stock location ID', 'معرّف موقع المخزون'], fixed: ['Always this location', 'هذا الموقع دائمًا'],
  nearest_with_stock: ['Nearest with stock', 'الأقرب الذي لديه مخزون'], fewest_shipments: ['Fewest shipments', 'أقل عدد من الشحنات'],
  entity: ['Record type', 'نوع السجل'], address: ['Address fields', 'حقول العنوان'], location: ['Location field', 'حقل الموقع'],
  name: ['Name', 'الاسم'], zone: ['List address', 'عنوان القائمة'], kind: ['Checks', 'يفحص'], domain: ['Domains', 'النطاقات'],
  ip: ['IP addresses', 'عناوين IP'], licence_note: ['Terms of use note', 'ملاحظة شروط الاستخدام'],
  bucket: ['Bucket', 'الحاوية'], endpoint: ['Server address', 'عنوان الخادم'], prefix: ['Folder', 'المجلد'], region: ['Region', 'المنطقة'],
  url: ['Web address', 'الرابط'], publisher: ['Publisher', 'الناشر'], key: ['Public key', 'المفتاح العام'], via: ['Linked by field', 'مرتبط عبر الحقل'],
  approval_process: ['Approval process step', 'خطوة في مسار موافقة'], 'approval_process.change': ['Change to a record under approval', 'تغيير سجل قيد الموافقة'],
  family: ['Product family ID', 'معرّف عائلة المنتجات'], level: ['Level', 'المستوى'], role: ['Role', 'الدور'],
  max_line_discount_pct: ['Highest line discount (%)', 'أعلى خصم للبند (%)'], max_total_discount_pct: ['Highest total discount (%)', 'أعلى خصم إجمالي (%)'],
  min_deal_total: ['Deals from', 'الصفقات من'],
  account: ['Account', 'الحساب'], contact: ['Contact', 'جهة الاتصال'], opportunity: ['Opportunity', 'الفرصة'],
  weekend_days: ['Weekend days', 'أيام العطلة'], enabled: ['On', 'مفعّل'], processing_activity: ['Processing record ID', 'معرّف سجل المعالجة'],
  account_on_create: ['New accounts', 'الحسابات الجديدة'], lead_on_create: ['New leads', 'العملاء المحتملون الجدد'],
  refresh_company: ['Look up accounts again', 'تحديث بيانات الحسابات'], refresh_contact: ['Look up people again', 'تحديث بيانات الأشخاص'],
  providers: ['Providers', 'المزوّدون'], every_days: ['Every (days)', 'كل (أيام)'], active_within_days: ['Only if active in the last (days)', 'فقط إن كان نشطًا خلال (أيام)'],
  registry: ['Commercial register', 'السجل التجاري'], national_address: ['National Address', 'العنوان الوطني'], website: ['Company website', 'موقع الشركة'],
  dun_bradstreet: ['Dun & Bradstreet', 'Dun & Bradstreet'], apollo: ['Apollo (companies)', 'Apollo (الشركات)'], zoominfo: ['ZoomInfo', 'ZoomInfo'],
  apollo_people: ['Apollo (people)', 'Apollo (الأشخاص)'], email_verifier: ['Email check', 'التحقق من البريد'], phone_verifier: ['Phone check', 'التحقق من الهاتف'],
  opened: ['Records they opened', 'سجلات فتحها'], owner: ['Records they own', 'سجلات يملكها'], team: ["Their team's records", 'سجلات فريقه'],
  read: ['View', 'عرض'], create: ['Create', 'إنشاء'], update: ['Edit', 'تعديل'], delete: ['Delete', 'حذف'],
  warn: ['Warn and publish', 'التنبيه مع النشر'], block: ['Refuse until fixed', 'الرفض حتى الإصلاح'],
  'billing.issue': ['Issue an invoice', 'إصدار فاتورة'], 'billing.write_off': ['Write off an invoice', 'شطب فاتورة'],
  'procurement.requisition_approve': ['Purchase request', 'طلب شراء'], 'procurement.po_change': ['Change to a purchase order', 'تغيير أمر شراء'],
  'commission.adjustment_apply': ['Commission adjustment', 'تسوية عمولة'], 'commission.period_close': ['Close a commission period', 'إقفال فترة عمولات'],
  'sales.split_change': ['Change to a sales split', 'تغيير تقسيم المبيعات'], 'hr.leave_decide': ['Leave request', 'طلب إجازة'],
  'records.bulk_edit': ['Edit many records', 'تعديل سجلات كثيرة'], 'records.import_apply': ['Large import', 'استيراد كبير'],
  'query.publish': ['Publish a query', 'نشر استعلام'], 'dashboard.publish': ['Publish a dashboard', 'نشر لوحة معلومات'],
  'service.order_item': ['Service order item', 'بند طلب خدمة'], 'content.page_publish': ['Publish a page', 'نشر صفحة'],
};

/** The name of a field or choice inside a setting, in `lang`; a number is a day, 0 being Monday. */
export function valueName(word: string | number, lang: string): string {
  if (typeof word === 'number') {
    return new Intl.DateTimeFormat(lang, { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, 1 + word)));
  }
  const name = VALUE_NAMES[word];
  return name ? name[lang === 'ar' ? 1 : 0] : humanise(word);
}

/** Who data is looked up with. */
const PROVIDERS = [
  'registry', 'national_address', 'website', 'dun_bradstreet', 'apollo', 'zoominfo', 'apollo_people', 'email_verifier', 'phone_verifier',
];

/** Requests light enough to decide straight from an email. */
const EMAIL_ACTIONS = [
  'approval_process', 'approval_process.change', 'hr.leave_decide', 'procurement.requisition_approve', 'procurement.po_change',
  'billing.issue', 'billing.write_off', 'commission.adjustment_apply', 'commission.period_close', 'sales.split_change',
  'records.bulk_edit', 'records.import_apply', 'query.publish', 'dashboard.publish',
];
const LOCALES = [
  'ar-SA', 'ar-AE', 'ar-EG', 'ar-KW', 'ar-QA', 'ar-BH', 'ar-OM', 'ar-JO', 'ar-LB', 'ar-IQ', 'ar-MA', 'ar',
  'en-US', 'en-GB', 'en-AE', 'en', 'fr-FR', 'de-DE', 'es-ES', 'tr-TR', 'ur-PK', 'hi-IN',
];

function countryCodes(): string[] {
  const names = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  const notCountries = new Set(['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ', 'AC', 'CP', 'DG', 'EA', 'IC', 'TA', 'CQ']);
  return letters.flatMap(a => letters.map(b => a + b)).filter(c => {
    if (notCountries.has(c) || !names.of(c)) return false;
    // A retired code (DD, SU, YU) canonicalises to today's country.
    return new Intl.Locale(`und-${c}`).region === c && Intl.getCanonicalLocales(`und-${c}`)[0] === `und-${c}`;
  });
}

/** The choices for `of`, named in `lang` and sorted by name (`entity` comes from the server). */
export function wordChoices(of: Exclude<WordOf, 'entity'>, lang: string): { value: string; label: string }[] {
  if (of === 'action') return EMAIL_ACTIONS.map(value => ({ value, label: valueName(value, lang) }));
  if (of === 'provider') return PROVIDERS.map(value => ({ value, label: valueName(value, lang) }));
  if (of === 'timezone') {
    return Intl.supportedValuesOf('timeZone').map(value => ({ value, label: value.replace(/_/g, ' ') }));
  }
  const type = of === 'country' ? 'region' : of === 'currency' ? 'currency' : 'language';
  const names = new Intl.DisplayNames(lang, { type });
  const values = of === 'country' ? countryCodes() : of === 'currency' ? Intl.supportedValuesOf('currency') : LOCALES;
  const named = values.map(value => ({ value, label: names.of(value) ?? value }));
  return of === 'locale' ? named : named.sort((a, b) => a.label.localeCompare(b.label, lang));
}
