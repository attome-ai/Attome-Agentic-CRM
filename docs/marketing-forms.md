# Forms on your website

A marketing form (`marketing_form`, **Marketing > Forms**) asks the visitors of a website a few
questions, creates or updates a lead or a contact with the answers, and keeps what they agreed to.

## Setting one up

1. Set `marketing.form_intake.user`: entries are saved in the name of this person. While it is empty,
   no form takes entries.
2. Add a form and say whether it makes leads or contacts. Under **What it asks**, choose the fields and
   write each question in the words visitors should read. The email address has to be among them: it is
   how a person who is known already is found. A new contact also needs a name; a new lead without one is
   named by the email address.
3. Tick the consent purposes to ask for. Each becomes a box that visitors tick themselves, and each tick
   is recorded in the consent ledger with the form as its proof.
4. Choose what follows: a message, or an address the visitor is sent to.
5. Save, switch on **Published**, and copy the code from the tab **On your website** into the page.

A website on another origin than this deployment must be listed in `cors.allowed_origins`.

## What the website sends

`POST /api/v1/marketing/forms/{id}/submit` `{fields, captcha_token?}` answers
`{thank_you, redirect_url}`. `fields` holds the answers under the questions' own names, and optionally
`consent_<purpose>` (`on`), `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content` (kept when
the form captures them) and `page_url`. Anything the form does not name is ignored.

A form that does not exist, is not published or has nobody to save its entries answers the same 404. An
address may send five entries a minute, and a form takes 120.

Every entry is a `marketing_form_submission`, linked to the lead or contact it made.
