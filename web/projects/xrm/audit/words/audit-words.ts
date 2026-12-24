import type { LangService } from '@attome/base';
import { humanise } from '@attome/xrm/core/admin/data';
import { EVENTS, type Words } from './audit-events';

/** Every operation by its stored code (`attome_audit::model::AuditOperation`). */
export const OPERATIONS = [
  'create', 'update', 'soft_delete', 'hard_delete', 'restore', 'merge', 'clone', 'import', 'export',
  'login', 'logout', 'failed_login', 'permission_change', 'role_change', 'owner_change',
  'approved', 'rejected', 'submitted', 'cancelled', 'closed', 'activated', 'erasure', 'mfa_reset',
  'account_disabled', 'account_enabled', 'file_scanned', 'escalated', 'decision_digest',
  'grant', 'revoke', 'rotate', 'view', 'download', 'config_change', 'execute', 'password_reset',
  'session_revoked', 'mfa_enrolled', 'mfa_disabled', 'bulk_accepted', 'bulk_completed', 'attached',
] as const;

/** Events whose name carries a value of its own, like the way somebody signed in. The first that fits counts. */
const PATTERNS: readonly (readonly [RegExp, Words])[] = [
  [/^login_.*refused_session_limit$/, ['Sign-in refused: too many sessions', 'رفض تسجيل الدخول لكثرة الجلسات']],
  [/^login_.*refused/, ['Sign-in refused', 'رفض تسجيل الدخول']],
  [/^login_/, ['Signed in', 'تسجيل الدخول']],
  [/^step_up_failed/, ['Could not prove who they are', 'فشل إثبات الهوية']],
  [/^trusted_server_login/, ['Portal: signed in through the company’s own site', 'البوابة: تسجيل الدخول عبر موقع الشركة']],
  [/^granted_by_sign_in_provider/, ['Role given by the sign-in provider', 'منح دور من مزوّد الدخول']],
  [/^revoked_by_sign_in_provider/, ['Role taken away by the sign-in provider', 'سحب دور من مزوّد الدخول']],
  [/^absence_/, ['Stand-in for approvals changed', 'تغيير بديل الموافقات']],
  [/^s2s_key_/, ['Key of an integration client set', 'تعيين مفتاح تطبيق تكامل']],
  [/^s2s_permission_/, ['What an integration client may do changed', 'تغيير صلاحيات تطبيق تكامل']],
  [/^s2s_client_expired/, ['Integration client ended on its last day', 'انتهاء تطبيق تكامل في يومه الأخير']],
  [/^portal_grant_on_.*removed$/, ['Portal: access to a record type taken away', 'البوابة: سحب الوصول إلى نوع سجل']],
  [/^portal_grant_on_/, ['Portal: access to a record type given', 'البوابة: منح الوصول إلى نوع سجل']],
  [/^portal_entity_configuration/, ['Portal: record type set up', 'البوابة: إعداد نوع سجل']],
  [/^portal_bot_may_no_longer_run/, ['Portal: action taken from the chat assistant', 'البوابة: منع إجراء من مساعد المحادثة']],
  [/^portal_bot_may_run/, ['Portal: action allowed to the chat assistant', 'البوابة: السماح بإجراء لمساعد المحادثة']],
  [/^portal_refresh_token_reused/, ['Portal: a copied sign-in was used, so its sessions were ended', 'البوابة: استُخدم تسجيل دخول منسوخ فأُنهيت جلساته']],
  [/^portal_/, ['Portal: access changed', 'البوابة: تغيير الوصول']],
  [/^agent_session_start/, ['AI agent started', 'بدء عمل وكيل ذكاء اصطناعي']],
  [/^audit_export/, ['Audit trail downloaded', 'تنزيل سجل التدقيق']],
  [/^dsr_.*_export$/, ['Personal data downloaded for a request', 'تنزيل بيانات شخصية لطلب']],
  [/^rewrap_/, ['Secrets locked with the new key', 'تشفير الأسرار بالمفتاح الجديد']],
  [/^content_site_robots/, ['Rules for search engines changed', 'تغيير قواعد محركات البحث']],
  [/^hijri_month_sighting/, ['Sighting of the moon confirmed', 'تأكيد رؤية الهلال']],
  [/^fleet_report_item/, ['Point of an update’s report settled', 'البت في بند من تقرير تحديث']],
  [/^workflow_node_run/, ['Step of a flow ran', 'تنفيذ خطوة من مسار عمل']],
];

function wordsOf(event: string): Words | undefined {
  const key = event.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  return EVENTS[key] ?? PATTERNS.find(([pattern]) => pattern.test(key))?.[1];
}

/** What a row of the audit trail says was done, in the reader's language. An event without words of its own goes by its operation. */
export function auditAction(event: string | null | undefined, operation: number | null | undefined, lang: LangService): string {
  const words = (event ? wordsOf(event) : undefined) ?? EVENTS[OPERATIONS[operation ?? -1] ?? ''];
  return words ? words[lang.current() === 'ar' ? 1 : 0] : humanise(event ?? '');
}
