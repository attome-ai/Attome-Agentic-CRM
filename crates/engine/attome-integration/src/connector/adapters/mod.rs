/// E19-T1: Google Ads lead forms, Customer Match and offline conversions.
pub mod ads_google;
/// E19-T1: Meta lead ads, hashed custom audiences and offline conversions.
pub mod ads_meta;
/// D15-T3: two-way calendar sync of meetings.
pub mod calendar_sync;
/// F6-T9: Aramex shipment booking and tracking.
pub mod carrier_aramex;
/// F6-T10: SMSA Express shipment booking and tracking.
pub mod carrier_smsa;
/// K4-T3: DocuSign envelopes and Connect status messages.
pub mod docusign;
/// A24-T1: Dynamics 365 (Dataverse) as a migration source.
pub mod dynamics;
/// D24-T6: the paid enrichment providers of the catalogue (D&B, Apollo,
/// ZoomInfo, ZeroBounce, Twilio Lookup), mapped to the CRM pack's attributes.
pub mod enrichment_providers;
/// S12-T2: what the ERP connectors exchange with Attome.
pub mod erp;
/// B15-T1: addresses geocoded in the background, cached by address.
pub mod geocode;
/// A24-T2: HubSpot as a migration source.
pub mod hubspot;
/// D30-T1: LinkedIn Lead Gen Forms responses mapped onto leads.
pub mod linkedin;
/// J2-T1: the IMAP, Graph and Gmail readers behind `mailbox`.
pub mod mail;
pub mod mailbox;
/// A24: a migration source from a named integration system.
pub mod migration_connect;
/// A24-T3: the mapping a migration follows, drafted from the source model.
pub mod migration_mapping;
/// A24-T1: the migration source-connector trait.
pub mod migration_source;
/// A24-T4 (part): the waves a migration runs in, planned from its mapping.
pub mod migration_waves;
/// AJ5-T1: SPL National Address lookups and standardisation.
pub mod national_address;
/// S12-T2: Odoo over JSON-RPC.
pub mod odoo;
/// A24-T2: Odoo as a migration source.
pub mod odoo_source;
pub mod reputation;
pub mod rest;
/// A24-T1: Salesforce as a migration source.
pub mod salesforce;
/// F8-T3: Salla, on the shop-sync platform trait.
pub mod salla;
/// S12-T2: SAP Business One over its Service Layer.
pub mod sap_b1;
/// E13-T10: Search Console, Bing Webmaster Tools and IndexNow codecs.
pub mod search_console;
/// F8-T2: what an online shop exchanges with Attome, the same for every
/// platform.
pub mod shop_sync;
/// F8-T4: Shopify, on the shop-sync platform trait.
pub mod shopify;
/// C6-T1: a Slack app: install, events, approvals, unfurls, `/attome search`.
pub mod slack;
/// J4-T1: SMS segments, senders and the provider codecs.
pub mod sms;
pub mod sms_twilio;
pub mod sms_unifonic;
/// J8-T1: Messenger, Instagram, Facebook comments and Google reviews.
pub mod social;
/// C5-T1: a Teams bot: Bot Connector messages, approval cards, link unfurling.
pub mod teams;
/// AJ2-T1: UAE Pass sign-in (endpoints, code exchange, profile).
pub mod uae_pass;
/// D15-T1: a person's own mailbox and calendar connection.
pub mod user_mail_sync;
/// J7-T1: Teams, Google Meet, Zoom and Jitsi meetings.
pub mod video;
/// L8-T2: virtual entity sources: an outside Postgres table and an OData set.
pub mod virtual_sources;
/// J6-T1: Twilio Voice and an Asterisk PBX.
pub mod voice;
/// AJ4-T1: Wathq commercial registration lookups mapped to accounts.
pub mod wathq;
pub mod webchat;
/// J5-T1: WhatsApp Cloud API messages, the 24-hour window and webhooks.
pub mod whatsapp;
/// F8-T4: WooCommerce, on the shop-sync platform trait.
pub mod woocommerce;
/// AJ3-T1: Yakeen identity checks with consent, keeping only the outcome.
pub mod yakeen;
/// F8-T3: Zid, on the shop-sync platform trait.
pub mod zid;
/// A24-T2: Zoho CRM as a migration source.
pub mod zoho;
